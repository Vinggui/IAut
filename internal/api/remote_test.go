package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/remote"
	"github.com/Vinggui/iaut/internal/store"
)

type fakeRemote struct {
	mu      sync.Mutex
	applied []remote.Config
}

func (f *fakeRemote) Apply(c remote.Config) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.applied = append(f.applied, c)
}

func (f *fakeRemote) Status() remote.Status {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.applied) == 0 || f.applied[len(f.applied)-1].Provider == remote.ProviderNone {
		return remote.Status{Provider: remote.ProviderNone, State: remote.StateOff}
	}
	return remote.Status{Provider: remote.ProviderCloudflare, State: remote.StateOnline, URL: "https://home.example.com"}
}

func newRemoteEnv(t *testing.T) (*env, *fakeRemote) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	fr := &fakeRemote{}
	srv := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetRemote(fr)
	return &env{t, srv.Handler()}, fr
}

func TestRemoteConfigAdminOnlyValidationAndWriteOnlyToken(t *testing.T) {
	e, fr := newRemoteEnv(t)
	admin := e.adminToken()
	e.expect(401, "GET", "/api/v1/remote", "", nil)
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})
	kt := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "kid", "password": "password1"})["token"].(string)
	e.expect(403, "GET", "/api/v1/remote", kt, nil)
	e.expect(403, "PUT", "/api/v1/remote", kt, map[string]any{"provider": "none"})

	got := e.expect(200, "GET", "/api/v1/remote", admin, nil)
	if got["provider"] != "none" || got["status"].(map[string]any)["state"] != "off" || got["viaTunnel"] != false {
		t.Fatalf("remote access must start off: %v", got)
	}

	e.expect(400, "PUT", "/api/v1/remote", admin, map[string]any{"provider": "ngrok"})
	e.expect(400, "PUT", "/api/v1/remote", admin, map[string]any{"provider": "cloudflare", "mode": "named", "hostname": "home.example.com"})
	e.expect(400, "PUT", "/api/v1/remote", admin, map[string]any{"provider": "cloudflare", "mode": "named", "hostname": "nodot", "token": "t"})

	out := e.expect(200, "PUT", "/api/v1/remote", admin, map[string]any{"provider": "cloudflare", "mode": "named", "hostname": "https://Home.Example.com/", "token": "eyJsecret"})
	if out["hostname"] != "home.example.com" || out["hasToken"] != true || out["token"] != nil {
		t.Fatalf("unexpected: %v", out)
	}
	if out["status"].(map[string]any)["url"] != "https://home.example.com" {
		t.Fatalf("status missing: %v", out)
	}
	if n := len(fr.applied); n != 1 || fr.applied[0].Token != "eyJsecret" {
		t.Fatalf("manager not applied with the token: %+v", fr.applied)
	}

	// A blank token keeps the stored one; clearToken removes it (and a named tunnel then needs one).
	e.expect(200, "PUT", "/api/v1/remote", admin, map[string]any{"provider": "cloudflare", "mode": "named", "hostname": "home.example.com"})
	if fr.applied[1].Token != "eyJsecret" {
		t.Fatal("stored token was not kept")
	}
	e.expect(400, "PUT", "/api/v1/remote", admin, map[string]any{"provider": "cloudflare", "mode": "named", "hostname": "home.example.com", "clearToken": true})
	out = e.expect(200, "PUT", "/api/v1/remote", admin, map[string]any{"provider": "none", "clearToken": true})
	if out["hasToken"] != false || out["status"].(map[string]any)["state"] != "off" {
		t.Fatalf("unexpected: %v", out)
	}
}

func TestFirstSetupIsRefusedThroughTheTunnel(t *testing.T) {
	e, _ := newRemoteEnv(t)
	body := `{"name":"owner","password":"password1"}`
	req := httptest.NewRequest("POST", "/api/v1/setup", strings.NewReader(body))
	req.Header.Set("Cf-Connecting-Ip", "203.0.113.9")
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("setup through the tunnel must be refused, got %d", rec.Code)
	}
	// Still possible from the local network.
	e.expect(201, "POST", "/api/v1/setup", "", map[string]string{"name": "owner", "password": "password1"})
}

func TestRemoteViewFlagsTunnelRequests(t *testing.T) {
	e, _ := newRemoteEnv(t)
	admin := e.adminToken()
	req := httptest.NewRequest("GET", "/api/v1/remote", nil)
	req.Header.Set("Authorization", "Bearer "+admin)
	req.Header.Set("Cf-Connecting-Ip", "203.0.113.9")
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"viaTunnel":true`) {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
}
