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

func TestAIConfigDefaultsAndAuthorization(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()

	e.expect(401, "GET", "/api/v1/ai/config", "", nil)
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})
	kt := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "kid", "password": "password1"})["token"].(string)
	e.expect(403, "GET", "/api/v1/ai/config", kt, nil)
	e.expect(403, "PUT", "/api/v1/ai/config", kt, map[string]any{"mode": "disabled"})

	cfg := e.expect(200, "GET", "/api/v1/ai/config", admin, nil)
	if cfg["mode"] != "disabled" || cfg["localConfigured"] != false {
		t.Fatalf("fresh install must have AI disabled: %v", cfg)
	}
}

func TestLiteLLMTaskApprovalAndRuntimeSecret(t *testing.T) {
	inferences := 0
	heavyConfigured := false
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer private-proxy-key" {
			t.Error("proxy authentication missing")
			w.WriteHeader(401)
			return
		}
		if r.Method == "GET" {
			models := []any{map[string]string{"id": "light"}}
			if heavyConfigured {
				models = append(models, map[string]string{"id": "heavy"})
			}
			json.NewEncoder(w).Encode(map[string]any{"data": models})
			return
		}
		inferences++
		var in struct {
			Model string `json:"model"`
		}
		json.NewDecoder(r.Body).Decode(&in)
		if in.Model != "light" {
			t.Error("unexpected model", in.Model)
		}
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": `{"reply":"Synthetic routing reply.","actions":[]}`}}}})
	}))
	defer proxy.Close()
	t.Setenv("IAUT_LITELLM_URL", proxy.URL)
	t.Setenv("IAUT_LITELLM_KEY", "private-proxy-key")
	e := newRulesEnv(t)
	token := e.adminToken()
	cfg := e.expect(200, "GET", "/api/v1/ai/config", token, nil)
	if cfg["reasoning"] == nil {
		t.Fatal("fresh configuration omitted runtime routing")
	}
	saved := e.expect(200, "PUT", "/api/v1/ai/config", token, map[string]any{"mode": "local", "autonomy": "query"})
	raw, _ := json.Marshal(saved)
	if strings.Contains(string(raw), "private-proxy-key") || saved["reasoning"] == nil {
		t.Fatal("runtime secret leaked or metadata lost")
	}
	status := e.expect(200, "GET", "/api/v1/ai/status", token, nil)
	if status["connected"] != true || saved["localConfigured"] != true {
		t.Fatal("endpoint-only routed configuration unavailable", status)
	}
	heavyConfigured = true
	models := e.expect(200, "GET", "/api/v1/ai/models", token, nil)
	if models["automatic"] != true || models["default"] != "light" || models["houseDefault"] != "heavy" {
		t.Fatal("two advertised tiers did not enable automatic selection", models)
	}
	heavyConfigured = false
	e.expect(422, "POST", "/api/v1/ai/chat", token, map[string]any{"message": "design a house", "reasoning": "heavy"})
	if inferences != 0 {
		t.Fatal("missing heavy silently ran light")
	}
	e.expect(200, "POST", "/api/v1/ai/chat", token, map[string]any{"message": "design a house", "reasoning": "heavy", "allowLightFallback": true})
	if inferences != 1 {
		t.Fatal("approved fallback did not run light")
	}
	e.expect(400, "POST", "/api/v1/ai/chat", token, map[string]any{"message": "test", "reasoning": "invalid"})
	e.expect(400, "POST", "/api/v1/ai/chat", token, map[string]any{"message": "test", "reasoning": "light", "model": "light"})
}

func TestMessagingSecretsAndAccountLinkAPI(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	e := testEnv(t, s)
	admin := e.adminToken()
	body := map[string]any{"mode": "local", "autonomy": "actuate", "local": map[string]string{"endpoint": "http://127.0.0.1:11434", "model": "test"}, "messaging": map[string]any{"telegramEnabled": true, "telegramToken": "test-token"}}
	out := e.expect(200, "PUT", "/api/v1/ai/config", admin, body)
	if m := out["messaging"].(map[string]any); m["hasTelegramToken"] != true || m["telegramToken"] != nil {
		t.Fatalf("secret returned: %v", m)
	}
	body["messaging"] = map[string]any{"telegramEnabled": true}
	out = e.expect(200, "PUT", "/api/v1/ai/config", admin, body)
	if out["messaging"].(map[string]any)["hasTelegramToken"] != true {
		t.Fatal("token not retained")
	}
	cfg, err := s.loadAI(context.Background())
	if err != nil || cfg.Messaging.TelegramToken != "test-token" {
		t.Fatal("stored token lost", err)
	}
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})
	kid := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "kid", "password": "password1"})["token"].(string)
	e.expect(403, "GET", "/api/v1/ai/config", kid, nil)
	out = e.expect(201, "POST", "/api/v1/ai/telegram/link", kid, nil)
	code := strings.TrimPrefix(out["command"].(string), "/link ")
	if len(s.botLinks) != 1 {
		t.Fatal("link missing")
	}
	e.expect(201, "POST", "/api/v1/ai/telegram/link", kid, nil)
	if len(s.botLinks) != 1 {
		t.Fatal("old code retained")
	}
	if _, ok := s.botLinks[auth.HashSecret(code)]; ok {
		t.Fatal("old link still valid")
	}
	me := e.expect(200, "GET", "/api/v1/me", kid, nil)
	id := me["user"].(map[string]any)["id"].(string)
	s.workflow.pending = map[string]pendingAI{"x": {UserID: id, Scope: "telegram:test:123:"}}
	// Revocation must clear pending commands even when no link code remains.
	s.botLinks = nil
	e.expect(204, "DELETE", "/api/v1/ai/telegram/link", kid, nil)
	if len(s.workflow.pending) != 0 {
		t.Fatal("pending commands survived revoke")
	}
	body["clearTelegramToken"] = true
	body["messaging"] = map[string]any{"telegramEnabled": false}
	out = e.expect(200, "PUT", "/api/v1/ai/config", admin, body)
	if out["messaging"].(map[string]any)["hasTelegramToken"] != false {
		t.Fatal("token not cleared")
	}
	e.expect(409, "POST", "/api/v1/ai/telegram/link", kid, nil)
}

func TestTelegramHistorySettings(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	config := e.expect(200, "GET", "/api/v1/ai/config", admin, nil)["messaging"].(map[string]any)
	if config["telegramHistoryExchanges"] != float64(200) || config["telegramHistoryHours"] != float64(24) {
		t.Fatalf("unexpected default history settings: %v", config)
	}
	body := map[string]any{"mode": "local", "autonomy": "query", "local": map[string]any{"endpoint": "http://localhost:11434"},
		"messaging": map[string]any{"telegramHistoryExchanges": 30, "telegramHistoryHours": 4}}
	config = e.expect(200, "PUT", "/api/v1/ai/config", admin, body)["messaging"].(map[string]any)
	if config["telegramHistoryExchanges"] != float64(30) || config["telegramHistoryHours"] != float64(4) {
		t.Fatalf("history settings were not saved: %v", config)
	}
	body["messaging"] = map[string]any{}
	config = e.expect(200, "PUT", "/api/v1/ai/config", admin, body)["messaging"].(map[string]any)
	if config["telegramHistoryExchanges"] != float64(30) || config["telegramHistoryHours"] != float64(4) {
		t.Fatalf("older client reset saved history settings: %v", config)
	}
	for _, settings := range []map[string]any{
		{"telegramHistoryExchanges": 0}, {"telegramHistoryExchanges": 201},
		{"telegramHistoryHours": 0}, {"telegramHistoryHours": 169},
	} {
		body["messaging"] = settings
		e.expect(400, "PUT", "/api/v1/ai/config", admin, body)
	}
}

func TestModelConnectionTestEndpoint(t *testing.T) {
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": `{"reply":"Connected","actions":[]}`}})
	}))
	defer model.Close()
	e := newRulesEnv(t)
	admin := e.adminToken()
	e.expect(502, "POST", "/api/v1/ai/test", admin, nil)
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{"mode": "local", "autonomy": "query", "local": map[string]string{"endpoint": model.URL, "model": "test"}})
	if out := e.expect(200, "POST", "/api/v1/ai/test", admin, nil); out["connected"] != true {
		t.Fatal(out)
	}
}

func TestAIConfigValidationAndSecrets(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	put := func(code int, body map[string]any) map[string]any {
		return e.expect(code, "PUT", "/api/v1/ai/config", admin, body)
	}
	put(400, map[string]any{"mode": "robot", "autonomy": "query"})
	put(400, map[string]any{"mode": "local", "autonomy": "godmode", "local": map[string]any{"endpoint": "http://127.0.0.1:11434"}})
	put(400, map[string]any{"mode": "local", "autonomy": "query", "local": map[string]any{"endpoint": "ftp://x"}})
	put(400, map[string]any{"mode": "external", "autonomy": "query", "provider": map[string]any{"name": "x", "endpoint": "nope"}})

	out := put(200, map[string]any{"mode": "local_proxy", "autonomy": "actuate",
		"local":    map[string]any{"endpoint": "http://127.0.0.1:11434", "model": "llama"},
		"provider": map[string]any{"name": "Acme", "endpoint": "https://api.example.com/v1", "model": "big", "apiKey": "sk-secret"}})
	if out["mode"] != "local" || out["localConfigured"] != true || out["connected"] != false {
		t.Fatalf("unexpected status: %v", out)
	}
	prov := out["provider"].(map[string]any)
	if prov["hasKey"] != true || prov["apiKey"] != nil {
		t.Fatalf("the key must not be returned: %v", prov)
	}

	// Saving with a blank key keeps the stored one; clearKey removes it.
	out = put(200, map[string]any{"mode": "external", "autonomy": "query",
		"provider": map[string]any{"name": "Acme", "endpoint": "https://api.example.com/v1"}})
	if out["provider"].(map[string]any)["hasKey"] != true || out["localConfigured"] != false {
		t.Fatalf("key should be kept: %v", out)
	}
	out = put(200, map[string]any{"mode": "external", "autonomy": "query", "clearKey": true,
		"provider": map[string]any{"name": "Acme", "endpoint": "https://api.example.com/v1"}})
	if out["provider"].(map[string]any)["hasKey"] != false {
		t.Fatalf("key should be cleared: %v", out)
	}

	put(200, map[string]any{"mode": "disabled"})
	if got := e.expect(200, "GET", "/api/v1/ai/config", admin, nil); got["mode"] != "disabled" {
		t.Fatalf("not persisted: %v", got)
	}
}

func TestAIChatDisabled(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	e.expect(400, "POST", "/api/v1/ai/chat", admin, map[string]string{"message": "  "})
	e.expect(400, "POST", "/api/v1/ai/chat", admin, map[string]string{"message": strings.Repeat("x", 4001)})
	e.expect(422, "POST", "/api/v1/ai/chat", admin, map[string]string{"message": "hi"})
}

func TestAIChatDenyConfirmation(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}

	defer st.Close()
	hub := &fakeHub{devs: map[string]devices.Device{
		"d/lamp": {Key: "d/lamp", Online: true, IOs: []devices.IO{{ID: "power", Writable: true}}},
	}}
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": `{"reply":"Proposed turning on the lamp.","actions":[{"device":"d/lamp","io":"power","value":"on"}]}`}})
	}))
	defer model.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	defer s.Stop()
	e := testEnv(t, s)
	admin := e.adminToken()
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{
		"mode": ai.ModeLocal, "autonomy": ai.AutonomyActuate,
		"local": map[string]string{"endpoint": model.URL, "model": "test"},
	})
	otherSession := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "root", "password": "password1"})["token"].(string)
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "other", "password": "password1", "role": "user"})
	otherUser := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "other", "password": "password1"})["token"].(string)

	propose := func() string {
		t.Helper()
		out := e.expect(200, "POST", "/api/v1/ai/chat", admin, map[string]string{"message": "turn on lamp"})
		confirmation, ok := out["confirmation"].(string)
		if !ok || confirmation == "" {
			t.Fatalf("missing confirmation: %v", out)
		}
		return confirmation
	}
	code := propose()
	e.expect(400, "POST", "/api/v1/ai/chat", admin, map[string]string{"confirmation": code, "denyConfirmation": code})
	e.expect(400, "POST", "/api/v1/ai/chat", admin, map[string]string{"message": "hello", "denyConfirmation": code})
	e.expect(422, "POST", "/api/v1/ai/chat", otherSession, map[string]string{"denyConfirmation": code})
	e.expect(422, "POST", "/api/v1/ai/chat", otherUser, map[string]string{"denyConfirmation": code})
	e.expect(200, "POST", "/api/v1/ai/chat", admin, map[string]string{"denyConfirmation": code})
	e.expect(422, "POST", "/api/v1/ai/chat", admin, map[string]string{"denyConfirmation": code})
	e.expect(422, "POST", "/api/v1/ai/chat", admin, map[string]string{"confirmation": code})
	if len(hub.sent) != 0 {
		t.Fatalf("denied action sent commands: %v", hub.sent)
	}

	code = propose()
	s.workflow.mu.Lock()
	pending := s.workflow.pending[auth.HashSecret(code)]
	pending.Until = time.Now().Add(-time.Second)
	s.workflow.pending[auth.HashSecret(code)] = pending
	s.workflow.mu.Unlock()
	e.expect(422, "POST", "/api/v1/ai/chat", admin, map[string]string{"denyConfirmation": code})
	e.expect(422, "POST", "/api/v1/ai/chat", admin, map[string]string{"confirmation": code})
	if len(hub.sent) != 0 {
		t.Fatalf("expired action sent commands: %v", hub.sent)
	}
}
