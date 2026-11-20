package automation

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

type fakeHub struct {
	mu   sync.Mutex
	devs map[string]devices.Device
	cmds []string
	ch   chan devices.Event
}

func newFakeHub() *fakeHub {
	return &fakeHub{ch: make(chan devices.Event, 16), devs: map[string]devices.Device{
		"d/lamp":   {Key: "d/lamp", IOs: []devices.IO{{ID: "power", Value: "off", Writable: true}}},
		"d/sensor": {Key: "d/sensor", IOs: []devices.IO{{ID: "lux", Value: "5"}, {ID: "motion", Value: "off"}}},
	}}
}
func (f *fakeHub) Get(k string) (devices.Device, bool) { d, ok := f.devs[k]; return d, ok }
func (f *fakeHub) Command(_ context.Context, k, io, v, u string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cmds = append(f.cmds, k+"."+io+"="+v+"@"+u)
	return "ok", nil
}
func (f *fakeHub) Subscribe() (<-chan devices.Event, func()) { return f.ch, func() {} }
func (f *fakeHub) sent() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.cmds...)
}

type fakeRules []store.Rule

func (f fakeRules) ListRules(context.Context) ([]store.Rule, error) { return f, nil }

const motionRule = `{"nodes":[
 {"id":"t","type":"trigger.state","data":{"device":"d/sensor","io":"motion","op":"eq","value":"on"}},
 {"id":"c","type":"condition.state","data":{"device":"d/sensor","io":"lux","op":"lt","value":"10"}},
 {"id":"a","type":"action.command","data":{"device":"d/lamp","io":"power","value":"on"}}],
 "edges":[{"from":"t","to":"c"},{"from":"c","to":"a"}]}`

func TestValidate(t *testing.T) {
	bad := map[string]string{
		"empty":        `{"nodes":[],"edges":[]}`,
		"no trigger":   `{"nodes":[{"id":"a","type":"action.delay","data":{"seconds":"2"}}],"edges":[]}`,
		"no action":    `{"nodes":[{"id":"t","type":"trigger.time","data":{"time":"07:30"}}],"edges":[]}`,
		"bad time":     `{"nodes":[{"id":"t","type":"trigger.time","data":{"time":"7h"}},{"id":"a","type":"action.delay","data":{"seconds":"2"}}],"edges":[]}`,
		"unknown type": `{"nodes":[{"id":"t","type":"trigger.moon","data":{}}],"edges":[]}`,
		"missing edge": `{"nodes":[{"id":"t","type":"trigger.time","data":{"time":"07:30"}},{"id":"a","type":"action.delay","data":{"seconds":"2"}}],"edges":[{"from":"t","to":"zz"}]}`,
		"into trigger": `{"nodes":[{"id":"t","type":"trigger.time","data":{"time":"07:30"}},{"id":"a","type":"action.delay","data":{"seconds":"2"}}],"edges":[{"from":"a","to":"t"}]}`,
		"loop":         `{"nodes":[{"id":"t","type":"trigger.time","data":{"time":"07:30"}},{"id":"a","type":"action.delay","data":{"seconds":"2"}},{"id":"b","type":"action.delay","data":{"seconds":"2"}}],"edges":[{"from":"t","to":"a"},{"from":"a","to":"b"},{"from":"b","to":"a"}]}`,
		"huge delay":   `{"nodes":[{"id":"t","type":"trigger.time","data":{"time":"07:30"}},{"id":"a","type":"action.delay","data":{"seconds":"99999999"}}],"edges":[]}`,
		"dup id":       `{"nodes":[{"id":"t","type":"trigger.time","data":{"time":"07:30"}},{"id":"t","type":"action.delay","data":{"seconds":"2"}}],"edges":[]}`,
		"cond any":     `{"nodes":[{"id":"t","type":"trigger.time","data":{"time":"07:30"}},{"id":"c","type":"condition.state","data":{"device":"a","io":"b"}},{"id":"a","type":"action.delay","data":{"seconds":"2"}}],"edges":[]}`,
		"garbage":      `[1,2`,
	}
	for name, raw := range bad {
		if _, err := ParseGraph([]byte(raw)); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
	if _, err := ParseGraph([]byte(motionRule)); err != nil {
		t.Fatal(err)
	}
}

func TestCompare(t *testing.T) {
	cases := []struct {
		op, have, want string
		ok             bool
	}{
		{"eq", "on", "ON", true}, {"eq", "1.0", "1", true}, {"ne", "on", "off", true}, {"ne", "on", "on", false},
		{"gt", "11", "9", true}, {"gt", "x", "9", false}, {"lt", "3", "9", true}, {"any", "z", "", true}, {"bogus", "a", "a", false},
	}
	for _, c := range cases {
		if compare(c.op, c.have, c.want) != c.ok {
			t.Errorf("%+v", c)
		}
	}
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	for i := 0; i < 300; i++ {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("timeout")
}

func TestEngineRunsRuleOnStateEvent(t *testing.T) {
	h := newFakeHub()
	e := NewEngine(h, fakeRules{{ID: "r1", Name: "Motion light", Enabled: true, Graph: []byte(motionRule)}, {ID: "r2", Name: "off", Enabled: false, Graph: []byte(motionRule)}}, nil)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { e.Run(ctx); close(done) }()

	h.ch <- devices.Event{Kind: "state", Device: "d/sensor", IO: "motion", Value: "off"} // no match
	h.ch <- devices.Event{Kind: "state", Device: "d/sensor", IO: "motion", Value: "on"}
	waitFor(t, func() bool { return len(e.History()) == 1 })
	if got := h.sent(); len(got) != 1 || got[0] != "d/lamp.power=on@rule" {
		t.Fatalf("commands: %v (disabled rules must not run, non-matching events ignored)", got)
	}
	if r := e.History()[0]; r.Rule != "Motion light" || len(r.Steps) != 3 {
		t.Fatalf("%+v", r)
	}

	// Cooldown: an immediate second trigger (a rule reacting to itself) is dropped.
	h.ch <- devices.Event{Kind: "state", Device: "d/sensor", IO: "motion", Value: "on"}
	time.Sleep(100 * time.Millisecond)
	if len(h.sent()) != 1 {
		t.Fatal("cooldown should suppress the immediate re-trigger")
	}
	cancel()
	<-done
}

func TestGuardedRuleFailsClosedWithoutGuard(t *testing.T) {
	h := newFakeHub()
	e := NewEngine(h, fakeRules{{ID: "guarded", Name: "Guarded", Enabled: true, AIGuarded: true, Graph: []byte(motionRule)}}, nil)
	if err := e.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	e.onState(context.Background(), devices.Event{Kind: "state", Device: "d/sensor", IO: "motion", Value: "on"})
	waitFor(t, func() bool { return len(e.History()) == 1 })
	if len(h.sent()) != 0 || e.History()[0].Steps[0].Status != "error" {
		t.Fatal("guarded rule ran without a safety guard")
	}
}

func TestConditionFalseStopsBranch(t *testing.T) {
	h := newFakeHub()
	h.devs["d/sensor"] = devices.Device{Key: "d/sensor", IOs: []devices.IO{{ID: "lux", Value: "500"}, {ID: "motion", Value: "off"}}}
	e := NewEngine(h, fakeRules{}, nil)
	g, _ := ParseGraph([]byte(motionRule))
	steps, err := e.DryRun(g, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 2 || steps[1].Status != "skipped" || !strings.Contains(steps[1].Detail, "500") {
		t.Fatalf("%+v", steps)
	}
	if len(h.sent()) != 0 {
		t.Fatal("dry run must never send commands")
	}
}

func TestDryRunDescribesActions(t *testing.T) {
	h := newFakeHub()
	e := NewEngine(h, fakeRules{}, nil)
	g, _ := ParseGraph([]byte(motionRule))
	steps, err := e.DryRun(g, "t")
	if err != nil || len(steps) != 3 || steps[2].Status != "skipped" || !strings.Contains(steps[2].Detail, "would set d/lamp.power=on") {
		t.Fatalf("%+v %v", steps, err)
	}
	if _, err := e.DryRun(g, "a"); err == nil {
		t.Fatal("non-trigger must be rejected")
	}
	if _, err := e.DryRun(g, "nope"); err == nil {
		t.Fatal("unknown trigger must be rejected")
	}
}

func TestMissingDeviceInConditionIsAnError(t *testing.T) {
	h := newFakeHub()
	delete(h.devs, "d/sensor")
	e := NewEngine(h, fakeRules{}, nil)
	g, _ := ParseGraph([]byte(motionRule))
	steps, _ := e.DryRun(g, "")
	if steps[1].Status != "error" || len(steps) != 2 {
		t.Fatalf("%+v", steps)
	}
}

func TestTimeTriggerFiresOncePerMinuteOnMatchingDays(t *testing.T) {
	h := newFakeHub()
	raw := `{"nodes":[{"id":"t","type":"trigger.time","data":{"time":"07:30","days":"mon,tue"}},{"id":"a","type":"action.command","data":{"device":"d/lamp","io":"power","value":"on"}}],"edges":[{"from":"t","to":"a"}]}`
	e := NewEngine(h, fakeRules{{ID: "r", Name: "Wake", Enabled: true, Graph: []byte(raw)}}, nil)
	if err := e.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	mon := time.Date(2026, 11, 2, 7, 30, 10, 0, time.UTC) // a Monday
	e.onTick(context.Background(), mon)
	waitFor(t, func() bool { return len(h.sent()) == 1 })
	e.onTick(context.Background(), mon.Add(20*time.Second))
	time.Sleep(50 * time.Millisecond)
	e.onTick(context.Background(), time.Date(2026, 11, 4, 7, 30, 0, 0, time.UTC)) // Wednesday
	e.onTick(context.Background(), time.Date(2026, 11, 3, 7, 31, 0, 0, time.UTC)) // wrong minute
	time.Sleep(50 * time.Millisecond)
	if len(h.sent()) != 1 {
		t.Fatalf("fired %v", h.sent())
	}
}

func TestInvalidStoredGraphIsSkipped(t *testing.T) {
	e := NewEngine(newFakeHub(), fakeRules{{ID: "x", Name: "bad", Enabled: true, Graph: []byte(`{"nodes":[]}`)}}, nil)
	if err := e.Reload(context.Background()); err != nil || len(e.snapshot()) != 0 {
		t.Fatal("invalid rules must not load")
	}
}

const ifElseRule = `{"nodes":[
 {"id":"t","type":"trigger.state","data":{"device":"d/sensor","io":"motion","op":"eq","value":"on"}},
 {"id":"i","type":"condition.ifelse","data":{"device":"d/sensor","io":"lux","op":"lt","value":"10"}},
 {"id":"on","type":"action.command","data":{"device":"d/lamp","io":"power","value":"on"}},
 {"id":"off","type":"action.command","data":{"device":"d/lamp","io":"power","value":"off"}}],
 "edges":[{"from":"t","to":"i"},{"from":"i","to":"on","branch":"true"},{"from":"i","to":"off","branch":"false"}]}`

func TestIfElseFollowsOnlyTheMatchingBranch(t *testing.T) {
	for lux, want := range map[string]string{"5": "would set d/lamp.power=on", "500": "would set d/lamp.power=off"} {
		h := newFakeHub()
		h.devs["d/sensor"] = devices.Device{Key: "d/sensor", IOs: []devices.IO{{ID: "lux", Value: lux}, {ID: "motion"}}}
		g, err := ParseGraph([]byte(ifElseRule))
		if err != nil {
			t.Fatal(err)
		}
		steps, err := NewEngine(h, fakeRules{}, nil).DryRun(g, "")
		if err != nil || len(steps) != 3 || !strings.Contains(steps[2].Detail, want) || steps[1].Status != "ok" {
			t.Fatalf("lux %s: %+v %v", lux, steps, err)
		}
	}
}

func TestIfElseRunsRealCommandOnElseBranch(t *testing.T) {
	h := newFakeHub()
	h.devs["d/sensor"] = devices.Device{Key: "d/sensor", IOs: []devices.IO{{ID: "lux", Value: "500"}, {ID: "motion"}}}
	e := NewEngine(h, fakeRules{{ID: "r", Name: "ie", Enabled: true, Graph: []byte(ifElseRule)}}, nil)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { e.Run(ctx); close(done) }()
	h.ch <- devices.Event{Kind: "state", Device: "d/sensor", IO: "motion", Value: "on"}
	waitFor(t, func() bool { return len(h.sent()) == 1 })
	if h.sent()[0] != "d/lamp.power=off@rule" {
		t.Fatal(h.sent())
	}
	cancel()
	<-done
}

func TestIfElseBranchValidation(t *testing.T) {
	noBranch := strings.Replace(ifElseRule, `,"branch":"true"`, "", 1)
	if _, err := ParseGraph([]byte(noBranch)); err == nil {
		t.Fatal("if/else links need a branch")
	}
	stray := strings.Replace(motionRule, `{"from":"t","to":"c"}`, `{"from":"t","to":"c","branch":"true"}`, 1)
	if _, err := ParseGraph([]byte(stray)); err == nil {
		t.Fatal("branch on a normal link must be rejected")
	}
	anyOp := strings.Replace(ifElseRule, `"op":"lt","value":"10"`, `"op":"any"`, 1)
	if _, err := ParseGraph([]byte(anyOp)); err == nil {
		t.Fatal("if/else needs an operator")
	}
}

func TestAIPromptDryRunAndLiveFlow(t *testing.T) {
	const rule = `{"nodes":[
	 {"id":"t","type":"trigger.state","data":{"device":"d/sensor","io":"motion","op":"any"}},
	 {"id":"q","type":"action.ai","data":{"prompt":"Is it night time?"}},
	 {"id":"c","type":"condition.state","data":{"device":"d/sensor","io":"motion","op":"eq","value":"off"}},
	 {"id":"a","type":"action.command","data":{"device":"d/lamp","io":"power","value":"on"}}],
	 "edges":[{"from":"t","to":"q"},{"from":"q","to":"c"},{"from":"c","to":"a"}]}`
	h := newFakeHub()
	e := NewEngine(h, fakeRules{}, nil)
	g, err := ParseGraph([]byte(rule))
	if err != nil {
		t.Fatal(err)
	}
	steps, err := e.DryRun(g, "t")
	if err != nil || len(steps) != 4 {
		t.Fatalf("the flow must continue after the AI block: %+v %v", steps, err)
	}
	if steps[1].Type != ActAI || steps[1].Status != "skipped" || !strings.Contains(steps[1].Detail, "would query") {
		t.Fatalf("%+v", steps[1])
	}
	if len(h.sent()) != 0 {
		t.Fatal("a no-op must not send anything")
	}
	called := false
	e.SetAI(func(ctx context.Context, userID, prompt string) (string, error) {
		called = true
		if userID != "owner" || prompt != "Is it night time?" {
			t.Fatalf("unexpected prompt: %s %s", userID, prompt)
		}
		return "It is night.", nil
	})
	live := e.walk(context.WithValue(context.Background(), ruleOwnerKey{}, "owner"), g, g.Nodes[0], false)
	if !called || len(live) != 4 || live[1].Status != "ok" || live[1].Detail != "It is night." {
		t.Fatalf("live prompt: %+v", live)
	}
	e.SetAI(func(context.Context, string, string) (string, error) { return "", fmt.Errorf("model unavailable") })
	failed := e.walk(context.Background(), g, g.Nodes[0], false)
	if len(failed) != 2 || failed[1].Status != "error" {
		t.Fatalf("failed prompt must stop downstream: %+v", failed)
	}
}

func TestAIPromptValidation(t *testing.T) {
	mk := func(p string) string {
		return `{"nodes":[{"id":"t","type":"trigger.time","data":{"time":"07:30"}},{"id":"q","type":"action.ai","data":{"prompt":"` + p + `"}}],"edges":[{"from":"t","to":"q"}]}`
	}
	if _, err := ParseGraph([]byte(mk("  "))); err == nil {
		t.Fatal("empty prompt must be rejected")
	}
	if _, err := ParseGraph([]byte(mk(strings.Repeat("x", maxPrompt+1)))); err == nil {
		t.Fatal("long prompt must be rejected")
	}
	if _, err := ParseGraph([]byte(mk("hello"))); err != nil {
		t.Fatal(err)
	}
}
