package api

import (
	"strings"
	"testing"
)

func TestAIConfigDefaultsValidationAndSecrets(t *testing.T) {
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
	if out["localConfigured"] != true || out["connected"] != false {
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

func TestAIChatIsNoop(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	e.expect(400, "POST", "/api/v1/ai/chat", admin, map[string]string{"message": "  "})
	e.expect(400, "POST", "/api/v1/ai/chat", admin, map[string]string{"message": strings.Repeat("x", 4001)})
	if r := e.expect(200, "POST", "/api/v1/ai/chat", admin, map[string]string{"message": "hi"}); r["noop"] != true {
		t.Fatalf("chat must be a no-op for now: %v", r)
	}
}
