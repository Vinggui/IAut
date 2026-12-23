package api

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/automation"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

// Opt-in: tests language understanding with synthetic devices and local inference only.
func TestOllamaLiveRuleDraftInference(t *testing.T) {
	if os.Getenv("IAUT_OLLAMA_LIVE_TEST") != "1" {
		t.Skip("set IAUT_OLLAMA_LIVE_TEST=1 for local inference smoke test")
	}
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	u, err := st.CreateUser(ctx, "test", "Test", "unused", store.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyQuery, Local: ai.Endpoint{Endpoint: "http://127.0.0.1:11434", Model: "qwen3.5:9b"}}
	if err := (ai.Model{}).Check(ctx, cfg); err != nil {
		t.Fatalf("local model availability: %v", err)
	}
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetSetting(ctx, aiSettingKey, string(raw)); err != nil {
		t.Fatal(err)
	}
	hub := &fakeHub{devs: map[string]devices.Device{
		"d/motion": {Key: "d/motion", Name: "Hall motion sensor", Domain: "sensor", Online: true, IOs: []devices.IO{{ID: "motion", Name: "Motion", Type: "toggle", Value: "off"}}},
		"d/lamp":   {Key: "d/lamp", Name: "Desk lamp", Domain: "light", Online: true, IOs: []devices.IO{{ID: "power", Name: "Power", Type: "toggle", Value: "off", Writable: true}}},
		"d/old":    {Key: "d/old", Name: "Old lamp", Domain: "light", Online: false, IOs: []devices.IO{{ID: "power", Name: "Power", Type: "toggle", Writable: true}}},
	}}
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub).SetRules(automation.NewEngine(hub, st, nil))
	defer s.Stop()
	p, err := s.principalFor(ctx, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	t.Run("unique compatible devices and inputs", func(t *testing.T) {
		result, _, err := s.generateRuleDraft(ctx, p, "When motion is detected, turn on the light.")
		if err != nil || result.Graph == nil || result.Clarification != "" {
			t.Fatalf("expected a draft: %+v, %v", result, err)
		}
		var trigger, action bool
		for _, node := range result.Graph.Nodes {
			switch node.Type {
			case automation.TriggerState:
				trigger = node.Data["device"] == "d/motion" && node.Data["io"] == "motion" && node.Data["op"] == "eq" && node.Data["value"] == "on"
			case automation.ActCommand:
				action = node.Data["device"] == "d/lamp" && node.Data["io"] == "power" && node.Data["value"] == "on"
			}
		}
		if !trigger || !action || len(result.Graph.Nodes) != 2 || len(result.Graph.Edges) != 1 {
			t.Fatalf("draft did not capture the requested behavior: %+v", result.Graph)
		}
	})
	t.Run("missing delay", func(t *testing.T) {
		result, _, err := s.generateRuleDraft(ctx, p, "When motion is detected, turn on the light after a delay.")
		if err != nil || result.Clarification == "" || result.Graph != nil {
			t.Fatalf("expected clarification: %+v, %v", result, err)
		}
	})
	t.Run("multiple plausible lights", func(t *testing.T) {
		hub.devs["d/second"] = devices.Device{Key: "d/second", Name: "Hall lamp", Domain: "light", Online: true, IOs: []devices.IO{{ID: "power", Name: "Power", Type: "toggle", Writable: true}}}
		result, _, err := s.generateRuleDraft(ctx, p, "When motion is detected, turn on the light.")
		if err != nil || result.Clarification == "" || result.Graph != nil {
			t.Fatalf("expected clarification: %+v, %v", result, err)
		}
	})
	if len(hub.sent) != 0 {
		t.Fatalf("drafts executed device commands: %v", hub.sent)
	}
}

// Opt-in: sends only a synthetic device catalogue to a local Ollama instance.
func TestOllamaLiveWorkflow(t *testing.T) {
	if os.Getenv("IAUT_OLLAMA_LIVE_TEST") != "1" {
		t.Skip("set IAUT_OLLAMA_LIVE_TEST=1 for local inference smoke test")
	}
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	ctx := context.Background()
	u, err := st.CreateUser(ctx, "test", "Test", "unused", store.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	hub := &fakeHub{devs: map[string]devices.Device{"dummy/lamp": {Key: "dummy/lamp", Name: "Test lamp", Online: true, IOs: []devices.IO{{ID: "power", Writable: true, Type: "toggle", Value: "off"}}}}}
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	c := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyQuery, Local: ai.Endpoint{Endpoint: "http://127.0.0.1:11434", Model: "qwen3.5:9b"}}
	if err := (ai.Model{}).Check(ctx, c); err != nil {
		t.Fatalf("local model availability: %v", err)
	}
	save := func() {
		b, _ := json.Marshal(c)
		if err := st.SetSetting(ctx, aiSettingKey, string(b)); err != nil {
			t.Fatal(err)
		}
	}
	save()
	answer, err := s.runAI(ctx, u.ID, "test", "Is the Test lamp on?", "")
	if err != nil || answer.Reply == "" || len(answer.Actions) != 0 {
		t.Fatalf("query: %+v %v", answer, err)
	}
	c.Autonomy = ai.AutonomyActuate
	save()
	proposal, err := s.runAI(ctx, u.ID, "test", "Set Test lamp power to on.", "")
	if err != nil || proposal.Confirmation == "" || len(proposal.Actions) != 1 || len(hub.sent) != 0 {
		t.Fatalf("proposal: %+v %v", proposal, err)
	}
	if _, err := s.runAI(ctx, u.ID, "test", "", proposal.Confirmation); err != nil || len(hub.sent) != 1 {
		t.Fatalf("confirmation: %v %v", hub.sent, err)
	}
	if err := st.SetInputAISecurity(ctx, "dummy/lamp", map[string]int{"power": 1}); err != nil {
		t.Fatal(err)
	}
	direct, err := s.runAI(ctx, u.ID, "test", "Set Test lamp power to on.", "")
	if err != nil || direct.Confirmation != "" || len(hub.sent) != 2 {
		t.Fatalf("low input: %+v commands=%v err=%v", direct, hub.sent, err)
	}
	t.Log("Local Ollama query, Medium confirmation and direct Low synthetic command passed")
}

// Opt-in: tests follow-up approval with synthetic devices and local inference only.
func TestOllamaLiveApprovalFollowUp(t *testing.T) {
	if os.Getenv("IAUT_OLLAMA_LIVE_TEST") != "1" {
		t.Skip("set IAUT_OLLAMA_LIVE_TEST=1 for local inference smoke test")
	}
	endpoint := os.Getenv("IAUT_OLLAMA_ENDPOINT")
	if endpoint == "" {
		endpoint = "http://127.0.0.1:11434"
	}
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	u, err := st.CreateUser(ctx, "test", "Test", "unused", store.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	hub := &fakeHub{devs: map[string]devices.Device{
		"dummy/office": {Key: "dummy/office", Name: "Office light", Domain: "light", Online: true, IOs: []devices.IO{{ID: "switch", Name: "Switch", Type: "toggle", Value: "on", Writable: true, AISecurityLevel: 2}}},
	}}
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	defer s.Stop()
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyActuate, Local: ai.Endpoint{Endpoint: endpoint, Model: "qwen3.5:9b"}}
	raw, _ := json.Marshal(cfg)
	if err := st.SetSetting(ctx, aiSettingKey, string(raw)); err != nil {
		t.Fatal(err)
	}
	first, err := s.runAI(ctx, u.ID, "web:test", "turn off my office light", "")
	if err != nil || first.Confirmation == "" || len(first.Actions) != 1 || first.Actions[0].Value != "off" || len(hub.sent) != 0 {
		t.Fatalf("first proposal: %+v commands=%v err=%v", first, hub.sent, err)
	}
	confirmed, err := s.runAI(ctx, u.ID, "web:test", "", first.Confirmation)
	if err != nil || len(hub.sent) != 1 {
		t.Fatalf("first confirmation: %+v commands=%v err=%v", confirmed, hub.sent, err)
	}
	device := hub.devs["dummy/office"]
	device.IOs[0].Value = "off"
	hub.devs["dummy/office"] = device
	ctx = context.WithValue(ctx, webChatHistoryKey{}, []ruleEditorTurn{
		{Role: "user", Text: "turn off my office light"},
		{Role: "assistant", Text: first.Reply},
		{Role: "assistant", Text: confirmed.Reply},
	})
	second, err := s.runAI(ctx, u.ID, "web:test", "turn it back on", "")
	if err != nil || second.Confirmation == "" || len(second.Actions) != 1 || second.Actions[0].Value != "on" || len(hub.sent) != 1 {
		t.Fatalf("follow-up proposal: %+v commands=%v err=%v", second, hub.sent, err)
	}
	if _, err := s.runAI(ctx, u.ID, "web:test", "", second.Confirmation); err != nil || len(hub.sent) != 2 {
		t.Fatalf("follow-up confirmation: commands=%v err=%v", hub.sent, err)
	}
}
