// Package automation holds the rule graph model, its validation and the engine that runs rules.
package automation

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
)

const (
	TriggerState = "trigger.state"
	TriggerTime  = "trigger.time"
	CondState    = "condition.state"
	CondIf       = "condition.ifelse" // two outputs: branch "true" and branch "false"
	ActCommand   = "action.command"
	ActDelay     = "action.delay"
	ActAI        = "action.ai" // sends a text prompt to the local AI, then continues with the next blocks

	maxNodes  = 100
	maxPrompt = 2000
	maxDelay  = 30 * 24 * 3600 // 30 days
)

// Node is one block in the visual editor. X/Y are editor layout only. Data holds the block's settings.
type Node struct {
	ID   string            `json:"id"`
	Type string            `json:"type"`
	X    float64           `json:"x"`
	Y    float64           `json:"y"`
	Data map[string]string `json:"data"`
}

// Edge connects the output of From to the input of To.
type Edge struct {
	From string `json:"from"`
	To   string `json:"to"`
	// Branch is "true" or "false" for edges leaving an if/else block, empty otherwise.
	Branch string `json:"branch,omitempty"`
}

type Graph struct {
	Nodes []Node `json:"nodes"`
	Edges []Edge `json:"edges"`
}

func ParseGraph(raw []byte) (Graph, error) {
	var g Graph
	if err := json.Unmarshal(raw, &g); err != nil {
		return g, fmt.Errorf("invalid graph: %w", err)
	}
	return g, g.Validate()
}

var weekdays = map[string]time.Weekday{"sun": 0, "mon": 1, "tue": 2, "wed": 3, "thu": 4, "fri": 5, "sat": 6}

// Validate checks structure so the engine never has to guess: known node types, required settings,
// edges that point at real nodes, triggers without inputs and no cycles.
func (g Graph) Validate() error {
	if len(g.Nodes) == 0 || len(g.Nodes) > maxNodes {
		return fmt.Errorf("a rule needs between 1 and %d blocks", maxNodes)
	}
	byID := map[string]Node{}
	triggers, actions := 0, 0
	for _, n := range g.Nodes {
		if n.ID == "" {
			return errors.New("block without id")
		}
		if _, dup := byID[n.ID]; dup {
			return fmt.Errorf("duplicate block id %q", n.ID)
		}
		byID[n.ID] = n
		if err := n.validate(); err != nil {
			return fmt.Errorf("block %q: %w", n.ID, err)
		}
		switch {
		case strings.HasPrefix(n.Type, "trigger."):
			triggers++
		case strings.HasPrefix(n.Type, "action."):
			actions++
		}
	}
	if triggers == 0 {
		return errors.New("a rule needs at least one trigger")
	}
	if actions == 0 {
		return errors.New("a rule needs at least one action")
	}
	next := map[string][]string{}
	for _, e := range g.Edges {
		from, ok1 := byID[e.From]
		to, ok2 := byID[e.To]
		if !ok1 || !ok2 {
			return fmt.Errorf("edge %s→%s points at a missing block", e.From, e.To)
		}
		if strings.HasPrefix(to.Type, "trigger.") {
			return fmt.Errorf("trigger %q cannot have an input", to.ID)
		}
		if from.Type == CondIf && e.Branch != "true" && e.Branch != "false" {
			return fmt.Errorf("links from %q must be the true or the false branch", from.ID)
		}
		if from.Type != CondIf && e.Branch != "" {
			return fmt.Errorf("only if/else blocks have branches (%q)", from.ID)
		}
		next[e.From] = append(next[e.From], e.To)
	}
	state := map[string]int{}
	var visit func(string) bool
	visit = func(id string) bool {
		switch state[id] {
		case 1:
			return false
		case 2:
			return true
		}
		state[id] = 1
		for _, t := range next[id] {
			if !visit(t) {
				return false
			}
		}
		state[id] = 2
		return true
	}
	for id := range byID {
		if !visit(id) {
			return errors.New("the rule contains a loop")
		}
	}
	return nil
}

func (n Node) validate() error {
	d := n.Data
	need := func(keys ...string) error {
		for _, k := range keys {
			if strings.TrimSpace(d[k]) == "" {
				return fmt.Errorf("%q is required", k)
			}
		}
		return nil
	}
	switch n.Type {
	case TriggerState, CondState, CondIf:
		if err := need("device", "io"); err != nil {
			return err
		}
		switch d["op"] {
		case "", "any", "eq", "ne", "gt", "lt":
		default:
			return fmt.Errorf("unknown operator %q", d["op"])
		}
		if n.Type != TriggerState && (d["op"] == "" || d["op"] == "any") {
			return errors.New("a condition needs an operator")
		}
		if d["op"] != "" && d["op"] != "any" {
			return need("value")
		}
	case TriggerTime:
		if d["time"] != "sunrise" && d["time"] != "sunset" {
			if _, err := time.Parse("15:04", d["time"]); err != nil {
				return errors.New("time must be HH:MM, sunrise, or sunset")
			}
		} else if d["latitude"] != "" || d["longitude"] != "" {
			lat, errLat := strconv.ParseFloat(d["latitude"], 64)
			lon, errLon := strconv.ParseFloat(d["longitude"], 64)
			if errLat != nil || errLon != nil || math.IsNaN(lat) || math.IsNaN(lon) ||
				math.IsInf(lat, 0) || math.IsInf(lon, 0) || math.Abs(lat) > 90 || math.Abs(lon) > 180 {
				return errors.New("sunrise and sunset need valid latitude and longitude")
			}
		}
		if (d["time"] == "sunrise" || d["time"] == "sunset") && d["timezone"] != "" {
			if _, err := time.LoadLocation(d["timezone"]); err != nil {
				return errors.New("sunrise and sunset need a valid IANA time zone")
			}
		}
		for _, day := range splitList(d["days"]) {
			if _, ok := weekdays[day]; !ok {
				return fmt.Errorf("unknown day %q", day)
			}
		}
	case ActCommand:
		if err := need("device", "io"); err != nil {
			return err
		}
		if _, ok := d["value"]; !ok {
			return errors.New(`"value" is required`)
		}
	case ActDelay:
		s, err := strconv.Atoi(d["seconds"])
		if err != nil || s < 1 || s > maxDelay {
			return fmt.Errorf("seconds must be 1..%d", maxDelay)
		}
	case ActAI:
		if p := strings.TrimSpace(d["prompt"]); p == "" || len(p) > maxPrompt {
			return fmt.Errorf("prompt is required (max %d characters)", maxPrompt)
		}
	default:
		return fmt.Errorf("unknown block type %q", n.Type)
	}
	return nil
}

func splitList(s string) []string {
	var out []string
	for _, p := range strings.Split(strings.ToLower(s), ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// compare applies op between a live value and the configured one: numerically when both are numbers.
func compare(op, have, want string) bool {
	switch op {
	case "", "any":
		return true
	case "eq", "ne":
		eq := have == want
		if a, e1 := strconv.ParseFloat(have, 64); e1 == nil {
			if b, e2 := strconv.ParseFloat(want, 64); e2 == nil {
				eq = a == b
			}
		}
		if !eq {
			eq = strings.EqualFold(have, want)
		}
		return eq == (op == "eq")
	case "gt", "lt":
		a, e1 := strconv.ParseFloat(have, 64)
		b, e2 := strconv.ParseFloat(want, 64)
		if e1 != nil || e2 != nil {
			return false
		}
		if op == "gt" {
			return a > b
		}
		return a < b
	}
	return false
}
