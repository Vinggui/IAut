package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

func TestAIWorkflowPermissionsConfirmationAndRevocation(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	u, err := st.CreateUser(ctx, "owner", "Owner", "unused", store.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	viewer, _ := st.CreateUser(ctx, "viewer", "Viewer", "unused", store.RoleUser)
	st.SetGrants(ctx, viewer.ID, []store.Grant{{Scope: "device", ScopeID: "d/lamp", Level: store.LevelRead}})
	hub := &fakeHub{devs: map[string]devices.Device{
		"d/lamp":   {Key: "d/lamp", Online: true, IOs: []devices.IO{{ID: "power", Writable: true, Value: "off"}}},
		"d/secret": {Key: "d/secret", Name: "hidden-device", Online: true},
	}}
	reply := `{"reply":"Proposed turning on the lamp.","actions":[{"device":"d/lamp","io":"power","value":"on"}]}`
	seen := ""
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		json.NewDecoder(r.Body).Decode(&req)
		seen = req.Messages[0].Content
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": reply}})
	}))
	defer model.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyActuate, Local: ai.Endpoint{Endpoint: model.URL, Model: "test"}}
	save := func() {
		b, _ := json.Marshal(cfg)
		if err := st.SetSetting(ctx, aiSettingKey, string(b)); err != nil {
			t.Fatal(err)
		}
	}
	save()
	r, err := s.runAI(ctx, u.ID, "web", "turn on lamp", "")
	if err != nil || r.Confirmation == "" || len(hub.sent) != 0 {
		t.Fatalf("proposal: %+v %v", r, err)
	}
	if _, err := s.runAI(ctx, u.ID, "other", "", r.Confirmation); err == nil {
		t.Fatal("cross-channel confirmation accepted")
	}
	if _, err := s.runAI(ctx, viewer.ID, "web", "", r.Confirmation); err == nil {
		t.Fatal("cross-user confirmation accepted")
	}
	if _, err := s.runAI(ctx, u.ID, "web", "", r.Confirmation); err != nil || len(hub.sent) != 1 {
		t.Fatalf("confirmation: %v %v", hub.sent, err)
	}
	if _, err := s.runAI(ctx, u.ID, "web", "", r.Confirmation); err == nil {
		t.Fatal("confirmation replayed")
	}
	if _, err := s.runAI(ctx, viewer.ID, "web", "turn on lamp", ""); err == nil {
		t.Fatal("read-only user actuated")
	}
	if strings.Contains(seen, "hidden-device") {
		t.Fatal("hidden catalogue leaked to model")
	}
	if _, err := s.RunRuleAI(ctx, u.ID, "turn on lamp"); err == nil {
		t.Fatal("rule AI accepted actions")
	}
	if !strings.Contains(seen, "Autonomy: query") {
		t.Fatal("rule prompt did not force read-only mode")
	}
	cfg.Autonomy = ai.AutonomyQuery
	save()
	if _, err := s.runAI(ctx, u.ID, "web", "turn on lamp", ""); err == nil {
		t.Fatal("query mode accepted action")
	}
	cfg.Autonomy = ai.AutonomyActuate
	save()
	r, err = s.runAI(ctx, u.ID, "web", "turn on lamp", "")
	if err != nil {
		t.Fatal(err)
	}
	cfg.Mode = ai.ModeDisabled
	save()
	if _, err := s.runAI(ctx, u.ID, "web", "", r.Confirmation); err == nil {
		t.Fatal("disabled AI executed")
	}
	cfg.Mode = ai.ModeLocal
	save()
	s.workflow.mu.Lock()
	p := s.workflow.pending[auth.HashSecret(r.Confirmation)]
	p.Until = time.Now().Add(-time.Second)
	s.workflow.pending[auth.HashSecret(r.Confirmation)] = p
	s.workflow.mu.Unlock()
	if _, err := s.runAI(ctx, u.ID, "web", "", r.Confirmation); err == nil {
		t.Fatal("expired confirmation executed")
	}
	reply = `{"reply":"The lamp is off.","actions":[]}`
	r, err = s.runAI(ctx, viewer.ID, "telegram", "is lamp on?", "")
	if err != nil || r.Reply != "The lamp is off." {
		t.Fatalf("%+v %v", r, err)
	}
	reply = `not json`
	if _, err := s.runAI(ctx, u.ID, "web", "hi", ""); err == nil {
		t.Fatal("malformed output accepted")
	}
	reply = `{"reply":"Proposed turning on the lamp.","actions":[{"device":"d/lamp","io":"power","value":"on"}]}`
	s.hub = asyncAIHub{hub}
	proposal, err := s.runAI(ctx, u.ID, "web", "turn on lamp", "")
	if err != nil {
		t.Fatal(err)
	}
	accepted, err := s.runAI(ctx, u.ID, "web", "", proposal.Confirmation)
	if err != nil || !strings.Contains(accepted.Reply, "submitted") {
		t.Fatalf("async command: %+v %v", accepted, err)
	}
}

func TestAIConfirmRechecksControlAndDeviceState(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	u, err := st.CreateUser(ctx, "controller", "Controller", "unused", store.RoleUser)
	if err != nil {
		t.Fatal(err)
	}
	grant := func(level store.Level) {
		if err := st.SetGrants(ctx, u.ID, []store.Grant{{Scope: "device", ScopeID: "d/lamp", Level: level}}); err != nil {
			t.Fatal(err)
		}
	}
	grant(store.LevelControl)
	hub := &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp", Online: true, IOs: []devices.IO{{ID: "power", Writable: true}}}}}
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": `{"reply":"Proposed turning on the lamp.","actions":[{"device":"d/lamp","io":"power","value":"on"}]}`}})
	}))
	defer model.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	b, _ := json.Marshal(ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyActuate, Local: ai.Endpoint{Endpoint: model.URL, Model: "test"}})
	if err := st.SetSetting(ctx, aiSettingKey, string(b)); err != nil {
		t.Fatal(err)
	}
	r, err := s.runAI(ctx, u.ID, "web", "turn on lamp", "")
	if err != nil {
		t.Fatal(err)
	}
	grant(store.LevelRead)
	if _, err := s.runAI(ctx, u.ID, "web", "", r.Confirmation); err == nil {
		t.Fatal("revoked control was accepted")
	}
	grant(store.LevelControl)
	r, err = s.runAI(ctx, u.ID, "web", "turn on lamp", "")
	if err != nil {
		t.Fatal(err)
	}
	d := hub.devs["d/lamp"]
	d.Online = false
	hub.devs["d/lamp"] = d
	if _, err := s.runAI(ctx, u.ID, "web", "", r.Confirmation); err == nil {
		t.Fatal("offline device command accepted")
	}
	d.Online = true
	d.IOs[0].Writable = false
	hub.devs["d/lamp"] = d
	if _, err := s.runAI(ctx, u.ID, "web", "turn on lamp", ""); err == nil {
		t.Fatal("read-only input accepted")
	}
	if len(hub.sent) != 0 {
		t.Fatal("unsafe command executed")
	}
}

type asyncAIHub struct{ *fakeHub }

func (h asyncAIHub) Command(ctx context.Context, key, io, value, user string) (string, error) {
	_, err := h.fakeHub.Command(ctx, key, io, value, user)
	return "accepted", err
}
