package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSavedVoiceServiceCheck(t *testing.T) {
	requests := 0
	response := `{"data":[{"id":"local-whisper"}]}`
	status := http.StatusOK
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Method != "GET" || r.URL.Path != "/v1/models" || r.ContentLength > 0 || r.Header.Get("Authorization") != "" {
			t.Errorf("unexpected health request: %s %s", r.Method, r.URL.Path)
		}
		w.WriteHeader(status)
		w.Write([]byte(response))
	}))
	defer service.Close()
	e := newRulesEnv(t)
	admin := e.adminToken()
	path := "/api/v1/ai/voice/test"
	e.expect(401, "POST", path, "", nil)
	e.expect(409, "POST", path, admin, nil)
	save := func(endpoint, model string) {
		t.Helper()
		e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{
			"mode": "local", "autonomy": "query",
			"local": map[string]string{"endpoint": service.URL, "model": "test"},
			"messaging": map[string]any{"telegramEnabled": true, "telegramToken": "fake",
				"transcriptionUrl": endpoint, "transcriptionModel": model},
		})
	}
	save("", "local-whisper")
	e.expect(502, "POST", path, admin, nil)
	if requests != 0 {
		t.Fatal("contacted unconfigured endpoint")
	}
	save(service.URL+"/v1/audio/transcriptions", "local-whisper")
	if out := e.expect(200, "POST", path, admin, nil); out["connected"] != true {
		t.Fatal(out)
	}
	response = `{"data":[{"id":"other-model"}]}`
	e.expect(502, "POST", path, admin, nil)
	response = `invalid-secret-response`
	out := e.expect(502, "POST", path, admin, nil)
	if strings.Contains(out["error"].(string), "secret") {
		t.Fatal("upstream content exposed")
	}
	status = 503
	e.expect(502, "POST", path, admin, nil)
	for _, role := range []string{"user", "guest"} {
		e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": role, "password": "password1", "role": role})
		e.expect(403, "POST", path, e.login(role), nil)
	}
	service.Close()
	e.expect(502, "POST", path, admin, nil)
}
