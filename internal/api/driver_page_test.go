package api

import (
	"bufio"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

type pageDrivers struct {
	configurableDrivers
	socket string
}

func (d pageDrivers) PageSocket(id string) (string, bool) { return d.socket, id == "test" }

type pageEnv struct {
	*env
	s      *Server
	seen   chan *http.Request
	socket string
}

func newPageEnv(t *testing.T) *pageEnv {
	dir, err := os.MkdirTemp("", "page") // t.TempDir can exceed the socket path limit
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	p := &pageEnv{seen: make(chan *http.Request, 16), socket: filepath.Join(dir, "page.sock")}
	l, err := net.Listen("unix", p.socket)
	if err != nil {
		t.Fatal(err)
	}
	driver := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ws" {
			conn, rw, err := w.(http.Hijacker).Hijack()
			if err != nil {
				return
			}
			defer conn.Close()
			io.WriteString(conn, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
			io.Copy(conn, rw)
			return
		}
		p.seen <- r.Clone(context.Background())
		h := w.Header()
		h.Set("Set-Cookie", "driver=1")
		h.Set("Content-Security-Policy", "default-src *")
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("Service-Worker-Allowed", "/")
		switch r.URL.Path {
		case "/":
			h.Set("Content-Type", "text/html; charset=utf-8")
			io.WriteString(w, "<!doctype html><html><head><title>x</title></head></html>")
		case "/go":
			http.Redirect(w, r, "/there", http.StatusFound)
		default:
			io.WriteString(w, r.URL.RequestURI())
		}
	})}
	go driver.Serve(l)
	t.Cleanup(func() { driver.Close() })
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	client := &configClient{config: &driverv1.Configuration{Mode: driverv1.Configuration_MODE_FORM, RelayedPage: true}}
	p.s = New(st, auth.New(st, auth.Config{}), pageDrivers{configurableDrivers{client}, p.socket})
	p.env = testEnv(t, p.s)
	return p
}

func (p *pageEnv) get(path string, headers map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	p.s.Handler().ServeHTTP(rec, req)
	return rec
}

func TestDriverPageRequiresAdministrator(t *testing.T) {
	p := newPageEnv(t)
	admin := p.adminToken()
	p.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "user", "password": "password1", "role": "user"})
	user := p.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "user", "password": "password1"})["token"].(string)
	p.expect(http.StatusForbidden, "POST", "/api/v1/drivers/test/page", user, nil)
	p.expect(http.StatusUnauthorized, "POST", "/api/v1/drivers/test/page", "", nil)
	for _, path := range []string{"/api/driver-page/", "/api/driver-page/guess/", "/api/driver-page/guess"} {
		if rec := p.get(path, map[string]string{"Authorization": "Bearer " + admin}); rec.Code != http.StatusNotFound {
			t.Fatalf("%s: %d", path, rec.Code)
		}
	}
	if len(p.seen) != 0 {
		t.Fatal("driver was reached without a page session")
	}
}

func TestDriverPageRelay(t *testing.T) {
	p := newPageEnv(t)
	admin := p.adminToken()
	base := p.expect(201, "POST", "/api/v1/drivers/test/page", admin, nil)["path"].(string)
	rec := p.get(base, map[string]string{"Accept": "text/html", "Accept-Encoding": "gzip", "Authorization": "Bearer x",
		"Cookie": "a=b", DeviceHeader: "device", "Referer": "http://iaut/x", "Cf-Connecting-Ip": "203.0.113.1", "X-Forwarded-For": "203.0.113.1"})
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "<head><script>(()=>") {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if got := rec.Header().Values("Content-Security-Policy"); len(got) != 1 || got[0] != driverPageSandbox || strings.Contains(got[0], "same-origin") {
		t.Fatalf("policy %q", got)
	}
	for _, name := range []string{"Set-Cookie", "Service-Worker-Allowed", "Access-Control-Allow-Origin"} {
		if rec.Header().Get(name) != "" {
			t.Fatalf("driver header %s leaked", name)
		}
	}
	got := <-p.seen
	for _, name := range []string{"Authorization", "Cookie", DeviceHeader, "Referer", "Cf-Connecting-Ip", "X-Forwarded-For", "Accept-Encoding"} {
		if got.Header.Get(name) != "" {
			t.Fatalf("%s reached the driver", name)
		}
	}
	if got.Header.Get("X-Forwarded-Prefix")+"/" != base {
		t.Fatalf("prefix %q", got.Header.Get("X-Forwarded-Prefix"))
	}

	rec = p.get(base+"a%2Fb/c?d=1", map[string]string{"Origin": "null"})
	if rec.Body.String() != "/a%2Fb/c?d=1" || rec.Header().Get("Access-Control-Allow-Origin") != "null" {
		t.Fatalf("%q %v", rec.Body, rec.Header())
	}
	if rec = p.get(base+"go", nil); rec.Header().Get("Location") != base+"there" {
		t.Fatalf("location %q", rec.Header().Get("Location"))
	}
	if rec = p.get(base, map[string]string{"Origin": "https://evil.example"}); rec.Code != http.StatusForbidden {
		t.Fatalf("foreign origin: %d", rec.Code)
	}
	req := httptest.NewRequest(http.MethodOptions, base+"api", nil)
	req.Header.Set("Origin", "null")
	req.Header.Set("Access-Control-Request-Method", "POST")
	req.Header.Set("Access-Control-Request-Headers", "content-type")
	pre := httptest.NewRecorder()
	p.s.Handler().ServeHTTP(pre, req)
	if pre.Code != http.StatusNoContent || pre.Header().Get("Access-Control-Allow-Headers") != "content-type" {
		t.Fatalf("preflight %d %v", pre.Code, pre.Header())
	}

	p.do("POST", "/api/v1/auth/logout", admin, nil)
	if rec = p.get(base, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("page outlived the sign-in: %d", rec.Code)
	}
}

func TestDriverPageSocketMustNotBeALink(t *testing.T) {
	p := newPageEnv(t)
	base := p.expect(201, "POST", "/api/v1/drivers/test/page", p.adminToken(), nil)["path"].(string)
	if err := os.Rename(p.socket, p.socket+"2"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(p.socket+"2", p.socket); err != nil {
		t.Fatal(err)
	}
	if rec := p.get(base, nil); rec.Code != http.StatusBadGateway || len(p.seen) != 0 {
		t.Fatalf("followed a link: %d", rec.Code)
	}
}

func TestDriverPageWebSocket(t *testing.T) {
	p := newPageEnv(t)
	srv := httptest.NewServer(p.s.Handler())
	defer srv.Close()
	base := p.expect(201, "POST", "/api/v1/drivers/test/page", p.adminToken(), nil)["path"].(string)
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	io.WriteString(conn, "GET "+base+"ws HTTP/1.1\r\nHost: iaut\r\nOrigin: null\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
	r := bufio.NewReader(conn)
	resp, err := http.ReadResponse(r, nil)
	if err != nil || resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("%v %v", resp, err)
	}
	io.WriteString(conn, "ping")
	buf := make([]byte, 4)
	if _, err := io.ReadFull(r, buf); err != nil || string(buf) != "ping" {
		t.Fatalf("%q %v", buf, err)
	}
	p.s.Stop()
	if _, err := r.ReadByte(); err != io.EOF {
		t.Fatalf("stream survived Stop: %v", err)
	}
}

func TestDriverPagesExpire(t *testing.T) {
	var d driverPages
	secret, err := d.add("test", "token", nil)
	if err != nil {
		t.Fatal(err)
	}
	page := d.pages[auth.HashSecret(secret)]
	page.used = time.Now().Add(-driverPageIdle - time.Minute)
	page.open = 1
	if _, ok := d.get(secret); !ok {
		t.Fatal("page with a live connection expired")
	}
	page.open = 0
	page.created = time.Now().Add(-driverPageMaxAge - time.Minute)
	if _, ok := d.get(secret); ok {
		t.Fatal("page outlived its maximum age")
	}
	for range maxDriverPages {
		if _, err := d.add("test", "token", nil); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := d.add("test", "token", nil); err == nil {
		t.Fatal("unlimited pages")
	}
}
