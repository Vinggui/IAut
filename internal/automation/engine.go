package automation

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

// Hub is what the engine needs from the device hub.
type Hub interface {
	Get(key string) (devices.Device, bool)
	Command(ctx context.Context, key, ioID, value, user string) (string, error)
	Subscribe() (<-chan devices.Event, func())
}

// Rules is what the engine needs from the store.
type Rules interface {
	ListRules(ctx context.Context) ([]store.Rule, error)
}

// Step is one evaluated block of a run (live or simulated).
type Step struct {
	Node   string `json:"node"`
	Type   string `json:"type"`
	Status string `json:"status"` // ok, skipped (condition false / dry-run), error
	Detail string `json:"detail,omitempty"`
	// Branch is the answer of an if/else block: "true" or "false".
	Branch string `json:"branch,omitempty"`
}

// Run is a recorded execution, kept in memory for the UI.
type Run struct {
	RuleID  string `json:"ruleId"`
	Rule    string `json:"rule"`
	At      int64  `json:"at"`
	Trigger string `json:"trigger"`
	Steps   []Step `json:"steps"`
}

const (
	historySize = 50
	cooldown    = time.Second
)

type compiled struct {
	rule  store.Rule
	graph Graph
}

type Engine struct {
	aiPrompt func(context.Context, string, string) (string, error)
	aiGuard  func(context.Context, store.Rule, Graph, func() error) error
	hub      Hub
	rules    Rules
	log      *slog.Logger
	now      func() time.Time

	mu      sync.Mutex
	loaded  []compiled
	running map[string]bool
	last    map[string]time.Time // rule id -> last start, for the loop-protection cooldown
	fired   map[string]string    // rule|node -> minute already fired
	history []Run
	wg      sync.WaitGroup
}

// SetAI wires the optional read-only prompt runner before the engine starts.
func (e *Engine) SetAI(f func(context.Context, string, string) (string, error)) { e.aiPrompt = f }

// SetAIGuard checks AI-activated rules immediately before execution and each device write.
func (e *Engine) SetAIGuard(f func(context.Context, store.Rule, Graph, func() error) error) {
	e.aiGuard = f
}

type ruleOwnerKey struct{}
type ruleGuardKey struct{}

type guardedRule struct {
	rule  store.Rule
	graph Graph
}

func NewEngine(hub Hub, rules Rules, log *slog.Logger) *Engine {
	if log == nil {
		log = slog.Default()
	}
	return &Engine{hub: hub, rules: rules, log: log, now: time.Now,
		running: map[string]bool{}, last: map[string]time.Time{}, fired: map[string]string{}}
}

// Reload re-reads the enabled rules; call it after any rule change.
func (e *Engine) Reload(ctx context.Context) error {
	list, err := e.rules.ListRules(ctx)
	if err != nil {
		return err
	}
	var out []compiled
	for _, r := range list {
		if !r.Enabled {
			continue
		}
		g, err := ParseGraph(r.Graph)
		if err != nil {
			e.log.Warn("rule skipped: invalid graph", "rule", r.Name, "err", err)
			continue
		}
		out = append(out, compiled{r, g})
	}
	e.mu.Lock()
	e.loaded = out
	e.mu.Unlock()
	return nil
}

// History returns the most recent runs, newest first.
func (e *Engine) History() []Run {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := make([]Run, len(e.history))
	for i, r := range e.history {
		out[len(out)-1-i] = r
	}
	return out
}

// Run processes device events and the clock until ctx ends, then waits for running rules.
func (e *Engine) Run(ctx context.Context) {
	if err := e.Reload(ctx); err != nil {
		e.log.Error("loading rules failed", "err", err)
	}
	ch, cancel := e.hub.Subscribe()
	defer cancel()
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			e.wg.Wait()
			return
		case ev := <-ch:
			switch ev.Kind {
			case "state":
				e.onState(ctx, ev)
			}
		case <-tick.C:
			e.onTick(ctx, e.now())
		}
	}
}

func (e *Engine) snapshot() []compiled {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]compiled(nil), e.loaded...)
}

func (e *Engine) onState(ctx context.Context, ev devices.Event) {
	for _, c := range e.snapshot() {
		for _, n := range c.graph.Nodes {
			if n.Type == TriggerState && n.Data["device"] == ev.Device && n.Data["io"] == ev.IO && compare(n.Data["op"], ev.Value, n.Data["value"]) {
				e.start(ctx, c, n, fmt.Sprintf("%s.%s=%s", ev.Device, ev.IO, ev.Value))
			}
		}
	}
}

func (e *Engine) onTick(ctx context.Context, now time.Time) {
	for _, c := range e.snapshot() {
		for _, n := range c.graph.Nodes {
			if n.Type != TriggerTime {
				continue
			}
			local := now
			if (n.Data["time"] == "sunrise" || n.Data["time"] == "sunset") && n.Data["timezone"] != "" {
				loc, err := time.LoadLocation(n.Data["timezone"])
				if err != nil {
					e.log.Warn("solar rule has an invalid time zone", "rule", c.rule.Name, "trigger", n.ID, "err", err)
					continue
				}
				local = now.In(loc)
			}
			if !dayMatches(n.Data["days"], local) {
				continue
			}
			at, fallback, ok := triggerTime(n.Data, local)
			if !ok || at != local.Format("15:04") {
				continue
			}
			key := c.rule.ID + "|" + n.ID
			minute := local.Format("2006-01-02T15:04")
			e.mu.Lock()
			already := e.fired[key] == minute
			e.fired[key] = minute
			e.mu.Unlock()
			if !already {
				if fallback {
					e.log.Warn("solar rule has no location; using approximate fallback", "rule", c.rule.Name, "trigger", n.ID, "time", at)
				}
				e.start(ctx, c, n, "time "+n.Data["time"])
			}
		}
	}
}

func dayMatches(days string, now time.Time) bool {
	l := splitList(days)
	if len(l) == 0 {
		return true
	}
	for _, d := range l {
		if weekdays[d] == now.Weekday() {
			return true
		}
	}
	return false
}

// start launches one execution unless the rule is already running or fired within the cooldown
// (this is what stops a rule that reacts to its own action from looping).
func (e *Engine) start(ctx context.Context, c compiled, trig Node, why string) {
	e.mu.Lock()
	if e.running[c.rule.ID] || e.now().Sub(e.last[c.rule.ID]) < cooldown {
		e.mu.Unlock()
		return
	}
	e.running[c.rule.ID] = true
	e.last[c.rule.ID] = e.now()
	e.wg.Add(1)
	e.mu.Unlock()
	go func() {
		defer e.wg.Done()
		runCtx := context.WithValue(ctx, ruleOwnerKey{}, c.rule.CreatedBy)
		var steps []Step
		if c.rule.AIGuarded {
			guard := guardedRule{rule: c.rule, graph: c.graph}
			runCtx = context.WithValue(runCtx, ruleGuardKey{}, guard)
			if e.aiGuard == nil {
				steps = []Step{{Node: trig.ID, Type: trig.Type, Status: "error", Detail: "AI rule safety guard is unavailable"}}
			} else if err := e.aiGuard(runCtx, c.rule, c.graph, nil); err != nil {
				steps = []Step{{Node: trig.ID, Type: trig.Type, Status: "error", Detail: err.Error()}}
			}
		}
		if steps == nil {
			steps = e.walk(runCtx, c.graph, trig, false)
		}
		e.mu.Lock()
		delete(e.running, c.rule.ID)
		e.history = append(e.history, Run{RuleID: c.rule.ID, Rule: c.rule.Name, At: e.now().Unix(), Trigger: why, Steps: steps})
		if len(e.history) > historySize {
			e.history = e.history[len(e.history)-historySize:]
		}
		e.mu.Unlock()
	}()
}

// DryRun simulates a trigger firing: conditions use real current state, actions are only described.
func (e *Engine) DryRun(g Graph, trigger string) ([]Step, error) {
	if err := g.Validate(); err != nil {
		return nil, err
	}
	var out []Step
	for _, n := range g.Nodes {
		isTrigger := strings.HasPrefix(n.Type, "trigger.")
		if trigger != "" && n.ID == trigger && !isTrigger {
			return nil, fmt.Errorf("%q is not a trigger", trigger)
		}
		if (trigger == "" && isTrigger) || (trigger != "" && n.ID == trigger) {
			out = append(out, e.walk(context.Background(), g, n, true)...)
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("trigger %q not found", trigger)
	}
	return out, nil
}

// walk executes (or simulates) everything downstream of the trigger node, depth first.
func (e *Engine) walk(ctx context.Context, g Graph, trig Node, dry bool) []Step {
	byID := map[string]Node{}
	for _, n := range g.Nodes {
		byID[n.ID] = n
	}
	next := map[string][]Edge{}
	for _, ed := range g.Edges {
		next[ed.From] = append(next[ed.From], ed)
	}
	steps := []Step{{Node: trig.ID, Type: trig.Type, Status: "ok"}}
	lastBranch := map[string]string{}
	var follow func(id string)
	follow = func(id string) {
		for _, ed := range next[id] {
			if ctx.Err() != nil {
				return
			}
			// An if/else only follows the branch that matches its answer.
			if from := byID[id]; from.Type == CondIf && ed.Branch != lastBranch[id] {
				continue
			}
			n := byID[ed.To]
			st := e.exec(ctx, n, dry)
			steps = append(steps, st)
			if n.Type == CondIf {
				lastBranch[n.ID] = st.Branch
				if st.Status != "error" {
					follow(ed.To)
				}
				continue
			}
			if st.Status != "error" && !(n.Type == CondState && st.Status == "skipped") {
				follow(ed.To)
			}
		}
	}
	follow(trig.ID)
	return steps
}

func (e *Engine) exec(ctx context.Context, n Node, dry bool) Step {
	st := Step{Node: n.ID, Type: n.Type, Status: "ok"}
	d := n.Data
	switch n.Type {
	case CondState, CondIf:
		dev, ok := e.hub.Get(d["device"])
		have, found := "", false
		if ok {
			for _, io := range dev.IOs {
				if io.ID == d["io"] {
					have, found = io.Value, true
				}
			}
		}
		switch {
		case !found:
			st.Status, st.Detail = "error", "device or io not found"
		case compare(d["op"], have, d["value"]):
			st.Detail = "now " + have
		default:
			st.Status, st.Detail = "skipped", "condition false (now "+have+")"
		}
		if n.Type == CondIf && st.Status != "error" {
			st.Branch = "true"
			if st.Status == "skipped" {
				st.Status, st.Branch = "ok", "false"
			}
			st.Detail = st.Branch + " (now " + have + ")"
		}
	case ActCommand:
		if dry {
			st.Status, st.Detail = "skipped", fmt.Sprintf("would set %s.%s=%s", d["device"], d["io"], d["value"])
			break
		}
		command := func() error {
			_, err := e.hub.Command(ctx, d["device"], d["io"], d["value"], "rule")
			return err
		}
		var err error
		if guarded, ok := ctx.Value(ruleGuardKey{}).(guardedRule); ok {
			if e.aiGuard == nil {
				err = fmt.Errorf("AI rule safety guard is unavailable")
			} else {
				err = e.aiGuard(ctx, guarded.rule, guarded.graph, command)
			}
		} else {
			err = command()
		}
		if err != nil {
			st.Status, st.Detail = "error", err.Error()
			e.log.Warn("rule action failed", "device", d["device"], "err", err)
		}
	case ActAI:
		if dry {
			st.Status, st.Detail = "skipped", "would query the configured local AI (read-only)"
		} else if e.aiPrompt == nil {
			st.Status, st.Detail = "error", "AI gateway is unavailable"
		} else {
			owner, _ := ctx.Value(ruleOwnerKey{}).(string)
			reply, err := e.aiPrompt(ctx, owner, d["prompt"])
			if err != nil {
				st.Status, st.Detail = "error", err.Error()
				e.log.Warn("rule AI prompt failed", "err", err)
			} else {
				st.Detail = reply
			}
		}
	case ActDelay:
		var secs int
		fmt.Sscan(d["seconds"], &secs)
		if dry {
			st.Status, st.Detail = "skipped", fmt.Sprintf("would wait %ds", secs)
			break
		}
		select {
		case <-time.After(time.Duration(secs) * time.Second):
		case <-ctx.Done():
			st.Status, st.Detail = "error", "cancelled"
		}
	}
	return st
}
