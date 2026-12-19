package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
	"github.com/Vinggui/iaut/internal/supervisor"
)

type fakeDrivers struct{}

func (fakeDrivers) Statuses() []supervisor.Status {
	return []supervisor.Status{{ID: "dummy", State: "running"}}
}

type env struct {
	t      *testing.T
	h      http.Handler
	access string
}

func testEnv(t *testing.T, s *Server) *env {
	return &env{t: t, h: s.SetBootstrap("test-bootstrap").Handler(), access: "test-bootstrap"}
}

func newEnv(t *testing.T) *env {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return testEnv(t, New(st, auth.New(st, auth.Config{}), fakeDrivers{}))
}

func (e *env) do(method, path, token string, body any) (int, map[string]any, []byte) {
	var rd *bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	} else {
		rd = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, rd)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	} else if path == "/api/v1/setup" || path == "/api/v1/auth/login" || path == "/api/v1/system" {
		if e.access == "test-bootstrap" || strings.HasPrefix(e.access, "iautd_") {
			req.Header.Set(DeviceHeader, e.access)
		} else {
			req.Header.Set("Authorization", "Bearer "+e.access)
		}
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	var m map[string]any
	json.Unmarshal(rec.Body.Bytes(), &m)
	if path == "/api/v1/setup" && method == "POST" && rec.Code == 201 {
		if key, ok := m["key"].(string); ok {
			e.access = key
		}
	}
	if path == "/api/v1/auth/login" && rec.Code == 200 {
		e.access = m["token"].(string)
	}
	return rec.Code, m, rec.Body.Bytes()
}

func (e *env) expect(want int, method, path, token string, body any) map[string]any {
	e.t.Helper()
	code, m, raw := e.do(method, path, token, body)
	if code != want {
		e.t.Fatalf("%s %s: got %d want %d: %s", method, path, code, want, raw)
	}
	return m
}

func (e *env) adminToken() string {
	e.expect(201, "POST", "/api/v1/setup", "", map[string]string{"name": "root", "password": "password1"})
	m := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "root", "password": "password1"})
	return m["token"].(string)
}

func TestSetupOnlyOnceAndLogin(t *testing.T) {
	e := newEnv(t)
	if m := e.expect(200, "GET", "/api/v1/setup", "", nil); m["needsSetup"] != true {
		t.Fatal("fresh system needs setup")
	}
	tok := e.adminToken()
	if m := e.expect(200, "GET", "/api/v1/setup", "", nil); m["needsSetup"] != false {
		t.Fatal("setup must be closed")
	}
	e.expect(409, "POST", "/api/v1/setup", "", map[string]string{"name": "evil", "password": "password1"})
	e.expect(401, "POST", "/api/v1/auth/login", "", map[string]string{"name": "root", "password": "wrongwrong"})
	m := e.expect(200, "GET", "/api/v1/me", tok, nil)
	if m["user"].(map[string]any)["role"] != "admin" {
		t.Fatalf("me: %v", m)
	}
	if _, ok := m["user"].(map[string]any)["PassHash"]; ok {
		t.Fatal("hash leaked")
	}
}

func TestAuthRequired(t *testing.T) {
	e := newEnv(t)
	for _, p := range []string{"/api/v1/me", "/api/v1/users", "/api/v1/zones", "/api/v1/drivers", "/api/v1/audit"} {
		e.expect(401, "GET", p, "", nil)
		e.expect(401, "GET", p, "iaut_forged", nil)
	}
	e.expect(401, "GET", "/api/v1/healthz", "", nil)
	tok := e.adminToken()
	if code, _, raw := e.do("GET", "/api/v1/openapi.yaml", tok, nil); code != 200 || len(raw) == 0 {
		t.Fatal("openapi not served")
	}
}

func TestZoneRenameCORSPreflight(t *testing.T) {
	e := newEnv(t)
	req := httptest.NewRequest(http.MethodOptions, "/api/v1/zones/z", nil)
	req.Header.Set("Origin", "https://app.example")
	req.Header.Set("Access-Control-Request-Method", http.MethodPatch)
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent || !strings.Contains(rec.Header().Get("Access-Control-Allow-Methods"), "PATCH") {
		t.Fatalf("preflight: %d %v", rec.Code, rec.Header())
	}
}

func TestAdminManagesUsersAndGrants(t *testing.T) {
	e := newEnv(t)
	admin := e.adminToken()
	u := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})
	id := u["id"].(string)
	e.expect(409, "POST", "/api/v1/users", admin, map[string]string{"name": "KID", "password": "password1", "role": "user"})
	e.expect(400, "POST", "/api/v1/users", admin, map[string]string{"name": "x", "password": "password1", "role": "wizard"})
	z := e.expect(201, "POST", "/api/v1/zones", admin, map[string]string{"name": "Living room"})
	e.expect(200, "PUT", "/api/v1/users/"+id+"/grants", admin, []map[string]string{{"scope": "zone", "scopeId": z["id"].(string), "level": "control"}})
	e.expect(400, "PUT", "/api/v1/users/"+id+"/grants", admin, []map[string]string{{"scope": "zone", "scopeId": "z", "level": "root"}})

	kid := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "kid", "password": "password1"})["token"].(string)
	e.expect(200, "GET", "/api/v1/zones", kid, nil)
	e.expect(200, "GET", "/api/v1/drivers", kid, nil)
	e.expect(403, "GET", "/api/v1/users", kid, nil)
	e.expect(403, "POST", "/api/v1/zones", kid, map[string]string{"name": "x"})
	e.expect(403, "PUT", "/api/v1/users/"+id+"/grants", kid, []map[string]string{})
	e.expect(403, "GET", "/api/v1/audit", kid, nil)

	e.expect(200, "PATCH", "/api/v1/users/"+id, admin, map[string]any{"disabled": true})
	e.expect(401, "GET", "/api/v1/me", kid, nil)
	e.expect(204, "DELETE", "/api/v1/users/"+id, admin, nil)
	e.expect(404, "DELETE", "/api/v1/users/"+id, admin, nil)
}

func TestLastAdminProtected(t *testing.T) {
	e := newEnv(t)
	admin := e.adminToken()
	id := e.expect(200, "GET", "/api/v1/me", admin, nil)["user"].(map[string]any)["id"].(string)
	e.expect(409, "DELETE", "/api/v1/users/"+id, admin, nil)
	e.expect(409, "PATCH", "/api/v1/users/"+id, admin, map[string]any{"role": "user"})
	e.expect(409, "PATCH", "/api/v1/users/"+id, admin, map[string]any{"disabled": true})
}

func TestUserDeletionFailsClosedWhenPrimaryUnknown(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	e := testEnv(t, New(st, auth.New(st, auth.Config{}), fakeDrivers{}))
	admin := e.adminToken()
	id := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "other", "password": "password1", "role": "user"})["id"].(string)
	if err := st.SetSetting(t.Context(), "user.primary", ""); err != nil {
		t.Fatal(err)
	}
	result := e.expect(409, "DELETE", "/api/v1/users/"+id, admin, nil)
	if result["code"] != "primary_account_unknown" {
		t.Fatalf("unknown primary: %v", result)
	}
	if _, err := st.GetUser(t.Context(), id); err != nil {
		t.Fatalf("user deleted despite unknown primary: %v", err)
	}
}

func TestDeviceTokensAndLogout(t *testing.T) {
	e := newEnv(t)
	admin := e.adminToken()
	dev := e.expect(201, "POST", "/api/v1/tokens", admin, map[string]string{"name": "phone"})
	secret := dev["token"].(string)
	e.expect(200, "GET", "/api/v1/me", secret, nil)
	id := dev["info"].(map[string]any)["id"].(string)
	e.expect(204, "DELETE", "/api/v1/tokens/"+id, admin, nil)
	e.expect(401, "GET", "/api/v1/me", secret, nil)
	e.expect(204, "POST", "/api/v1/auth/logout", admin, nil)
	e.expect(401, "GET", "/api/v1/me", admin, nil)
}

func TestLoginLockoutReturns429(t *testing.T) {
	e := newEnv(t)
	e.adminToken()
	for i := 0; i < 5; i++ {
		e.expect(401, "POST", "/api/v1/auth/login", "", map[string]string{"name": "root", "password": "badbadbad"})
	}
	e.expect(429, "POST", "/api/v1/auth/login", "", map[string]string{"name": "root", "password": "password1"})
}

func TestBadBodyAndDriversAndAudit(t *testing.T) {
	e := newEnv(t)
	admin := e.adminToken()
	e.expect(400, "POST", "/api/v1/zones", admin, map[string]string{"nope": "x"})
	_, _, raw := e.do("GET", "/api/v1/drivers", admin, nil)
	var ds []driverInfo
	if err := json.Unmarshal(raw, &ds); err != nil || len(ds) != 1 || ds[0].ID != "dummy" {
		t.Fatalf("drivers: %s", raw)
	}
	_, _, raw = e.do("GET", "/api/v1/audit", admin, nil)
	if !bytes.Contains(raw, []byte("setup")) {
		t.Fatalf("audit missing setup: %s", raw)
	}
}

func TestSystemInfoAndCORS(t *testing.T) {
	st, _ := store.OpenMemory()
	t.Cleanup(func() { st.Close() })
	h := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetInfo(Info{ID: "abc", Name: "Home"}).SetBootstrap("test").Handler()

	rec := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "/api/v1/system", nil)
	req.Header.Set(DeviceHeader, "test")
	h.ServeHTTP(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"name":"Home"`) {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}

	req = httptest.NewRequest("OPTIONS", "/api/v1/me", nil)
	req.Header.Set("Origin", "http://x")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 204 || rec.Header().Get("Access-Control-Allow-Headers") == "" {
		t.Fatalf("preflight: %d %v", rec.Code, rec.Header())
	}
}

func TestServesWebAppWithSPAFallback(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>app</html>"), 0o600)
	os.WriteFile(filepath.Join(dir, "main.js"), []byte("console.log(1)"), 0o600)
	st, _ := store.OpenMemory()
	t.Cleanup(func() { st.Close() })
	h := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetWebDir(dir).Handler()
	get := func(p string) (int, string) {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", p, nil))
		return rec.Code, rec.Body.String()
	}
	if c, b := get("/main.js"); c != 200 || !strings.Contains(b, "console") {
		t.Fatalf("asset: %d %s", c, b)
	}
	if c, b := get("/drivers"); c != 200 || !strings.Contains(b, "app") {
		t.Fatalf("spa fallback: %d %s", c, b)
	}
	for _, p := range []string{"/missing.js", "/assets/missing.css", "/ngsw.json"} {
		if c, b := get(p); c != 404 || strings.Contains(b, "<html>") {
			t.Fatalf("missing asset %s: %d %s", p, c, b)
		}
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/main.js", nil))
	if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("asset must revalidate: %q", got)
	}
	if c, b := get("/api/v1/nope"); c != 401 || strings.Contains(b, "<html>") {
		t.Fatalf("api must not fall back to the app: %d %s", c, b)
	}
	if c, _ := get("/api/v1/healthz"); c != 401 {
		t.Fatal("health API must also be gated")
	}
}
