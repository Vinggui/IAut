package api

import (
	"bufio"
	"compress/gzip"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

func newDevicePage(t *testing.T, configURL func(device string) string) (*env, *Server, chan *http.Request) {
	seen := make(chan *http.Request, 16)
	device := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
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
		seen <- r.Clone(context.Background())
		switch r.URL.Path {
		case "/", "/setup":
			w.Header().Set("Content-Type", "text/html")
			w.Header().Set("Content-Encoding", "gzip")
			z := gzip.NewWriter(w)
			io.WriteString(z, `<html><head></head><a href="/a">a</a><a href='//other/x'>b</a><form action=/save></form><img src="pic.png"></html>`)
			z.Close()
		case "/go":
			http.Redirect(w, r, "http://"+r.Host+"/there", http.StatusFound)
		default:
			io.WriteString(w, r.Host+r.URL.RequestURI())
		}
	}))
	t.Cleanup(device.Close)
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	hub := &fakeHub{devs: map[string]devices.Device{
		"mqtt/d":     {Key: "mqtt/d", DriverID: "mqtt", ID: "d", Name: "D", ConfigurationURL: configURL(device.Listener.Addr().String())},
		"mqtt/plain": {Key: "mqtt/plain", DriverID: "mqtt", ID: "plain", Name: "P"},
	}}
	s := New(st, auth.New(st, auth.Config{}), nil).SetDevices(hub)
	s.pageAddress = func(context.Context, string) (netip.Addr, error) { return netip.MustParseAddr("127.0.0.1"), nil }
	return testEnv(t, s), s, seen
}

func TestDevicePageRelay(t *testing.T) {
	var port string
	e, s, seen := newDevicePage(t, func(a string) string {
		_, port, _ = net.SplitHostPort(a)
		return "http://Garden.lan:" + port + "/x/../setup?tab=1#zones"
	})
	host := "garden.lan:" + port
	admin := e.adminToken()
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "user", "password": "password1", "role": "user"})
	user := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "user", "password": "password1"})["token"].(string)
	e.expect(http.StatusForbidden, "POST", "/api/v1/devices/mqtt/d/page", user, nil)
	e.expect(http.StatusNotFound, "POST", "/api/v1/devices/mqtt/plain/page", admin, nil)
	e.expect(http.StatusNotFound, "POST", "/api/v1/devices/mqtt/none/page", admin, nil)

	path := e.expect(201, "POST", "/api/v1/devices/mqtt/d/page", admin, nil)["path"].(string)
	if !strings.HasSuffix(path, "/setup?tab=1#zones") {
		t.Fatalf("path %q", path)
	}
	base := strings.TrimSuffix(path, "/setup?tab=1#zones")
	get := func(path string, headers map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, req)
		return rec
	}
	rec := get(base+"/setup?tab=1", map[string]string{"Accept": "text/html", "Authorization": "Bearer x", "Cookie": "a=b"})
	for _, want := range []string{`<a href="` + base + `/a">`, `href='//other/x'`, `action=` + base + `/save>`, `src="pic.png"`, `<head><script>`, `"host":"` + host + `"`, `"base":"` + base + `"`} {
		if !strings.Contains(rec.Body.String(), want) {
			t.Errorf("missing %s in %s", want, rec.Body)
		}
	}
	if rec.Header().Get("Content-Encoding") != "" || rec.Header().Get("Content-Security-Policy") != driverPageSandbox {
		t.Fatalf("headers %v", rec.Header())
	}
	got := <-seen
	if got.Host != host || got.Header.Get("Authorization")+got.Header.Get("Cookie")+got.Header.Get("X-Forwarded-Prefix") != "" {
		t.Fatalf("device saw %s %v", got.Host, got.Header)
	}
	if rec = get(base+"/api?x=1", map[string]string{"Origin": "null"}); rec.Body.String() != host+"/api?x=1" {
		t.Fatalf("%q", rec.Body)
	}
	if rec = get(base+"/go", nil); rec.Header().Get("Location") != base+"/there" {
		t.Fatalf("location %q", rec.Header().Get("Location"))
	}

	srv := httptest.NewServer(s.Handler())
	defer srv.Close()
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	io.WriteString(conn, "GET "+base+"/ws HTTP/1.1\r\nHost: iaut\r\nOrigin: null\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
	r := bufio.NewReader(conn)
	if resp, err := http.ReadResponse(r, nil); err != nil || resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatal(resp, err)
	}
	io.WriteString(conn, "ping")
	buf := make([]byte, 4)
	if _, err := io.ReadFull(r, buf); err != nil || string(buf) != "ping" {
		t.Fatalf("%q %v", buf, err)
	}

	e.do("POST", "/api/v1/auth/logout", admin, nil)
	if rec = get(base+"/setup", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("page outlived the sign-in: %d", rec.Code)
	}
}

func TestDevicePageRefusesOtherAddresses(t *testing.T) {
	e, s, _ := newDevicePage(t, func(string) string { return "http://127.0.0.1/" })
	e.expect(http.StatusNotFound, "POST", "/api/v1/devices/mqtt/d/page", e.adminToken(), nil)
	for _, u := range []string{"", "ftp://192.168.1.2/", "http://user:pw@192.168.1.2/", "http://8.8.8.8/", "http://169.254.169.254/", "http://[::1]/", "javascript:alert(1)", "http:///x"} {
		if settingsPageURL(devices.Device{ConfigurationURL: u}) != nil {
			t.Errorf("%q offered", u)
		}
	}
	s.pageAddress = homeAddress
	for _, host := range []string{"localhost", "127.0.0.1", "0.0.0.0", "::ffff:127.0.0.1", "no-such-host.invalid"} {
		if ip, err := homeAddress(t.Context(), host); err == nil {
			t.Errorf("%s gave %s", host, ip)
		}
	}
	refused := []netip.Prefix{netip.MustParsePrefix("172.18.0.0/16"), netip.MustParsePrefix("192.168.1.5/32")}
	for in, want := range map[string]string{"192.168.1.9": "192.168.1.9", "192.168.1.5": "", "172.18.0.4": "", "::ffff:172.18.0.4": "", "::ffff:10.0.0.4": "10.0.0.4",
		"1.1.1.1": "", "169.254.1.1": "", "224.0.0.1": "", "fd00::1": "fd00::1", "fe80::1": ""} {
		ip, err := pickHomeAddress([]netip.Addr{netip.MustParseAddr(in)}, refused)
		if (err == nil) != (want != "") || err == nil && ip.String() != want {
			t.Errorf("%s gave %s, %v", in, ip, err)
		}
	}
	for in, want := range map[string]string{"http://h": "/", "http://h/a/../../../b": "/b", "http://h/%2e%2e/x": "/", "http://h//evil/x": "/evil/x", "http://h/#/a": "/#/a"} {
		u, _ := url.Parse(in)
		if got := startPath(u); got != want {
			t.Errorf("%s starts at %q", in, got)
		}
	}
}
