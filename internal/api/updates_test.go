package api

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"sync"
	"testing"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

func TestUpdatesAreAdminOnlyAndOptional(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	srv := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	e := testEnv(t, srv)
	admin := e.adminToken()
	if out := e.expect(200, "GET", "/api/v1/updates", admin, nil); out["configured"] != false {
		t.Fatalf("without an updater: %v", out)
	}
	e.expect(404, "POST", "/api/v1/updates/check", admin, nil)
	e.expect(404, "POST", "/api/v1/updates/install", admin, map[string]any{"version": "v1.0.0"})

	socket := filepath.Join(t.TempDir(), "u.sock")
	srv.SetUpdater(socket)
	e.expect(502, "GET", "/api/v1/updates", admin, nil)

	ln, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var calls []string
	updater := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		calls = append(calls, r.Method+" "+r.URL.Path+" "+string(body))
		mu.Unlock()
		if r.URL.Path == "/install" && string(body) != `{"version":"v1.1.0"}` {
			write(w, 409, map[string]string{"error": "That version is not on offer."})
			return
		}
		write(w, 200, json.RawMessage(`{"installed":{"version":"v1.0.0"},"latest":{"version":"v1.1.0","notes":"New"},"available":true,"state":"idle","auto":true}`))
	})}
	go updater.Serve(ln)
	t.Cleanup(func() { updater.Close() })

	out := e.expect(200, "GET", "/api/v1/updates", admin, nil)
	if out["configured"] != true || out["available"] != true || out["latest"].(map[string]any)["notes"] != "New" {
		t.Fatalf("status: %v", out)
	}
	e.expect(200, "POST", "/api/v1/updates/check", admin, nil)
	e.expect(200, "PUT", "/api/v1/updates/settings", admin, map[string]any{"auto": true})
	e.expect(400, "PUT", "/api/v1/updates/settings", admin, map[string]any{})
	if out := e.expect(409, "POST", "/api/v1/updates/install", admin, map[string]any{"version": "v9.0.0"}); out["error"] != "That version is not on offer." {
		t.Fatalf("refusal: %v", out)
	}
	e.expect(200, "POST", "/api/v1/updates/install", admin, map[string]any{"version": "v1.1.0"})
	mu.Lock()
	n := len(calls)
	if calls[2] != `POST /settings {"auto":true}` {
		t.Fatalf("calls: %q", calls)
	}
	mu.Unlock()

	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})
	kid := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "kid", "password": "password1"})["token"].(string)
	for _, c := range [][2]string{{"GET", "/api/v1/updates"}, {"POST", "/api/v1/updates/check"}, {"POST", "/api/v1/updates/install"}, {"PUT", "/api/v1/updates/settings"}} {
		e.expect(401, c[0], c[1], "", nil)
		e.expect(403, c[0], c[1], kid, nil)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != n {
		t.Fatalf("a regular user reached the updater: %q", calls[n:])
	}
}
