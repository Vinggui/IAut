package api

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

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
