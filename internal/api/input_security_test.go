package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

func TestAIInputSecurityGroups(t *testing.T) {
	for _, tc := range []struct {
		name                   string
		first, second          int
		override               int
		wantCommands           int
		wantConfirm, wantError bool
	}{
		{"all low", 1, 1, 0, 2, false, false},
		{"medium holds whole batch", 1, 2, 0, 0, true, false},
		{"medium first holds whole batch", 2, 1, 0, 0, true, false},
		{"high blocks whole batch", 1, 3, 0, 0, false, true},
		{"high first blocks whole batch", 3, 1, 0, 0, false, true},
		{"old driver defaults medium", 1, 0, 0, 0, true, false},
		{"unknown driver defaults medium", 1, 99, 0, 0, true, false},
		{"override high", 1, 1, 3, 0, false, true},
		{"override medium", 1, 1, 2, 0, true, false},
		{"override low", 1, 3, 1, 2, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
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
			hub := &fakeHub{devs: map[string]devices.Device{
				"d/lamp":  {Key: "d/lamp", Online: true, IOs: []devices.IO{{ID: "power", Writable: true, AISecurityLevel: tc.first}}},
				"d/other": {Key: "d/other", Online: true, IOs: []devices.IO{{ID: "power", Writable: true, AISecurityLevel: tc.second}}},
			}}
			model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": `{"reply":"Proposed changes.","actions":[{"device":"d/lamp","io":"power","value":"on"},{"device":"d/other","io":"power","value":"on"}]}`}})
			}))
			defer model.Close()
			s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
			raw, _ := json.Marshal(ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyActuate, Local: ai.Endpoint{Endpoint: model.URL, Model: "test"}})
			if err := st.SetSetting(ctx, aiSettingKey, string(raw)); err != nil {
				t.Fatal(err)
			}
			if tc.override != 0 {
				if err := st.SetInputAISecurity(ctx, "d/other", map[string]int{"power": tc.override}); err != nil {
					t.Fatal(err)
				}
			}
			reply, err := s.runAI(ctx, u.ID, "web", "turn on both", "")
			if (err != nil) != tc.wantError || (reply.Confirmation != "") != tc.wantConfirm || len(hub.sent) != tc.wantCommands {
				t.Fatalf("reply=%+v err=%v commands=%v", reply, err, hub.sent)
			}
			if tc.wantConfirm {
				// Tightening any member of a pending batch must block every command.
				if err := st.SetInputAISecurity(ctx, "d/other", map[string]int{"power": 3}); err != nil {
					t.Fatal(err)
				}
				if _, err := s.runAI(ctx, u.ID, "web", "", reply.Confirmation); err == nil || len(hub.sent) != 0 {
					t.Fatal("high-policy batch executed")
				}
				st.SetInputAISecurity(ctx, "d/other", map[string]int{"power": 2})
				proposal, err := s.runAI(ctx, u.ID, "web", "turn on both", "")
				if err != nil {
					t.Fatal(err)
				}
				if _, err := s.runAI(ctx, u.ID, "web", "", proposal.Confirmation); err != nil || len(hub.sent) != 2 {
					t.Fatalf("confirmed batch: %v %v", hub.sent, err)
				}
			}
			if tc.wantCommands > 0 {
				raw, _ := json.Marshal(ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyQuery, Local: ai.Endpoint{Endpoint: model.URL, Model: "test"}})
				st.SetSetting(ctx, aiSettingKey, string(raw))
				if _, err := s.runAI(ctx, u.ID, "web", "turn on both", ""); err == nil || len(hub.sent) != 2 {
					t.Fatal("query-only executed low input")
				}
			}
		})
	}
}

func TestInputAISecurityAPI(t *testing.T) {
	e, hub, s := newHubEnv(t)
	admin := e.adminToken()
	path := "/api/v1/devices/d/lamp/ai-security"
	e.expect(409, "PUT", path, admin, map[string]any{"levels": map[string]int{"power": 1}})
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{"mode": "local", "autonomy": "actuate", "local": map[string]string{"endpoint": "http://127.0.0.1:11434", "model": "test"}})
	e.expect(400, "PUT", path, admin, map[string]any{"levels": map[string]int{"power": 4}})
	e.expect(400, "PUT", path, admin, map[string]any{"levels": map[string]int{"lux": 1}})
	e.expect(400, "PUT", path, admin, map[string]any{"levels": map[string]int{"unknown": 1}})
	e.expect(400, "PUT", path, admin, map[string]any{})
	e.expect(400, "PUT", path, admin, map[string]any{"levels": nil})
	e.expect(404, "PUT", "/api/v1/devices/d/missing/ai-security", admin, map[string]any{"levels": map[string]int{"power": 1}})
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "user", "password": "password1", "role": "user"})
	user := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "user", "password": "password1"})["token"].(string)
	e.expect(403, "PUT", path, user, map[string]any{"levels": map[string]int{"power": 1}})
	e.expect(204, "PUT", path, admin, map[string]any{"levels": map[string]int{"power": 3}})
	_, _, raw := e.do("GET", "/api/v1/devices", admin, nil)
	var list []deviceView
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatal(err)
	}

	for _, d := range list {
		if !d.AIEnabled {
			t.Fatal("AI not exposed")
		}
		if d.Key == "d/lamp" && (d.IOs[0].AISecurityLevel != 3 || d.IOs[0].AISuggestedLevel != 2 || d.IOs[0].AIOverrideLevel == nil || *d.IOs[0].AIOverrideLevel != 3) {
			t.Fatalf("%+v", d.IOs[0])
		}
	}
	// Restarting the API/driver catalogue must not erase the local override.
	restarted := New(s.st, s.au, fakeDrivers{}).SetDevices(hub)
	levels, err := restarted.st.InputAISecurity(context.Background(), "d/lamp")
	if err != nil || levels["power"] != 3 {
		t.Fatalf("%v %v", levels, err)
	}
	// Manual control is independent of AI security.
	e.expect(200, "POST", "/api/v1/devices/d/lamp/commands", admin, map[string]string{"io": "power", "value": "on"})
	e.expect(204, "PUT", path, admin, map[string]any{"levels": map[string]int{}})
	levels, err = s.st.InputAISecurity(context.Background(), "d/lamp")
	if err != nil || len(levels) != 0 {
		t.Fatal("driver reset failed")
	}
	audit, err := s.st.ListAudit(context.Background(), 100)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, a := range audit {
		found = found || a.Action == "device.ai-security" && strings.Contains(a.Detail, "power")
	}
	if !found {
		t.Fatal("missing policy audit")
	}
}

func TestLowAIActionRechecksChangesDuringInference(t *testing.T) {
	for _, change := range []string{"high policy", "query mode", "revoked control", "revoked telegram"} {
		t.Run(change, func(t *testing.T) {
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
			st.SetGrants(ctx, u.ID, []store.Grant{{Scope: "device", ScopeID: "d/lamp", Level: store.LevelControl}})
			hub := &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp", Online: true, IOs: []devices.IO{{ID: "power", Writable: true, AISecurityLevel: 1}}}}}
			started, release := make(chan struct{}), make(chan struct{})
			model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				close(started)
				<-release
				json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": `{"reply":"Proposed turning on the lamp.","actions":[{"device":"d/lamp","io":"power","value":"on"}]}`}})
			}))
			defer model.Close()
			s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
			cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyActuate, Local: ai.Endpoint{Endpoint: model.URL, Model: "test"}, Messaging: ai.Messaging{TelegramEnabled: true, TelegramToken: "test"}}
			save := func() {
				raw, _ := json.Marshal(cfg)
				if err := st.SetSetting(ctx, aiSettingKey, string(raw)); err != nil {
					t.Fatal(err)
				}
			}
			save()
			scope := "web"
			if change == "revoked telegram" {
				bot := auth.HashSecret("test")
				scope = "telegram:" + bot + ":123:"
				binding, _ := json.Marshal(savedBotBinding{botBinding: botBinding{UserID: u.ID, ChatID: 123}})
				st.SetSetting(ctx, "telegram.binding."+bot+".123", string(binding))
			}
			done := make(chan error, 1)
			go func() { _, err := s.runAI(ctx, u.ID, scope, "turn on lamp", ""); done <- err }()
			<-started
			switch change {
			case "high policy":
				st.SetInputAISecurity(ctx, "d/lamp", map[string]int{"power": 3})
			case "query mode":
				cfg.Autonomy = ai.AutonomyQuery
				save()
			case "revoked control":
				st.SetGrants(ctx, u.ID, nil)
			case "revoked telegram":
				st.SetSetting(ctx, "telegram.generation."+u.ID, "revoked")
			}
			close(release)
			if err := <-done; err == nil || len(hub.sent) != 0 {
				t.Fatalf("stale authorization executed: %v %v", err, hub.sent)
			}
		})
	}
}
