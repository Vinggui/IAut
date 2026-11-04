package api

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

type fakeHub struct {
	mu   sync.Mutex
	devs map[string]devices.Device
	subs []chan devices.Event
	sent []string
	err  error
}

func (f *fakeHub) List() []devices.Device {
	out := []devices.Device{}
	for _, d := range f.devs {
		out = append(out, d)
	}
	return out
}
func (f *fakeHub) Get(k string) (devices.Device, bool) { d, ok := f.devs[k]; return d, ok }
func (f *fakeHub) Command(_ context.Context, key, io, value, user string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return "", f.err
	}
	f.sent = append(f.sent, key+"|"+io+"="+value+"|"+user)
	return "done", nil
}
func (f *fakeHub) Subscribe() (<-chan devices.Event, func()) {
	ch := make(chan devices.Event, 8)
	f.mu.Lock()
	f.subs = append(f.subs, ch)
	f.mu.Unlock()
	return ch, func() {}
}
func (f *fakeHub) emit(e devices.Event) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range f.subs {
		c <- e
	}
}

func newHubEnv(t *testing.T) (*env, *fakeHub, *Server) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	hub := &fakeHub{devs: map[string]devices.Device{
		"d/lamp": {Key: "d/lamp", DriverID: "d", ID: "lamp", Name: "Lamp", Online: true, IOs: []devices.IO{{ID: "power", Type: "toggle", Value: "off", Writable: true}, {ID: "lux", Type: "int", Value: "3"}}},
		"d/fan":  {Key: "d/fan", DriverID: "d", ID: "fan", Name: "Fan", Online: true, IOs: []devices.IO{{ID: "speed", Type: "slider", Writable: true}}},
	}}
	srv := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	t.Cleanup(srv.Stop)
	return &env{t, srv.Handler()}, hub, srv
}

func TestDevicePermissionsAndCommands(t *testing.T) {
	e, hub, _ := newHubEnv(t)
	admin := e.adminToken()
	z := e.expect(201, "POST", "/api/v1/zones", admin, map[string]string{"name": "Living"})["id"].(string)
	e.expect(204, "PUT", "/api/v1/devices/d/lamp/zone", admin, map[string]string{"zoneId": z})
	e.expect(404, "PUT", "/api/v1/devices/d/ghost/zone", admin, map[string]string{"zoneId": z})
	e.expect(404, "PUT", "/api/v1/devices/d/lamp/zone", admin, map[string]string{"zoneId": "nope"})

	viewer := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "viewer", "password": "password1", "role": "user"})["id"].(string)
	op := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "op", "password": "password1", "role": "user"})["id"].(string)
	e.expect(200, "PUT", "/api/v1/users/"+viewer+"/grants", admin, []map[string]string{{"scope": "zone", "scopeId": z, "level": "read"}})
	e.expect(200, "PUT", "/api/v1/users/"+op+"/grants", admin, []map[string]string{{"scope": "zone", "scopeId": z, "level": "control"}})
	login := func(n string) string {
		return e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": n, "password": "password1"})["token"].(string)
	}
	vt, ot := login("viewer"), login("op")

	list := func(tok string) []any {
		code, _, raw := e.do("GET", "/api/v1/devices", tok, nil)
		if code != 200 {
			t.Fatalf("%d %s", code, raw)
		}
		var out []any
		_ = json.Unmarshal(raw, &out)
		return out
	}
	if n := len(list(admin)); n != 2 {
		t.Fatalf("admin sees all, got %d", n)
	}
	if n := len(list(vt)); n != 1 {
		t.Fatalf("zone grant shows only the zone's device, got %d", n)
	}
	if !strings.Contains(string(mustRaw(e, "/api/v1/devices", vt)), `"canControl":false`) {
		t.Fatal("viewer must not be able to control")
	}
	if !strings.Contains(string(mustRaw(e, "/api/v1/devices", ot)), `"canControl":true`) {
		t.Fatal("operator must be able to control")
	}

	cmd := map[string]string{"io": "power", "value": "on"}
	e.expect(403, "POST", "/api/v1/devices/d/lamp/commands", vt, cmd)
	e.expect(404, "POST", "/api/v1/devices/d/fan/commands", ot, map[string]string{"io": "speed", "value": "5"}) // not visible: hidden
	e.expect(401, "POST", "/api/v1/devices/d/lamp/commands", "", cmd)
	e.expect(200, "POST", "/api/v1/devices/d/lamp/commands", ot, cmd)
	if len(hub.sent) != 1 || hub.sent[0] != "d/lamp|power=on|op" {
		t.Fatalf("%v", hub.sent)
	}
	e.expect(200, "POST", "/api/v1/devices/d/fan/commands", admin, map[string]string{"io": "speed", "value": "5"})

	for err, want := range map[error]int{devices.ErrNotFound: 404, devices.ErrNotWritable: 400, devices.ErrOffline: 503, errors.New("bulb broken"): 502} {
		hub.err = err
		e.expect(want, "POST", "/api/v1/devices/d/lamp/commands", ot, cmd)
	}
	hub.err = nil
	e.expect(403, "PUT", "/api/v1/devices/d/lamp/zone", ot, map[string]string{"zoneId": ""})
	if code, _, raw := e.do("GET", "/api/v1/audit", admin, nil); code != 200 || !strings.Contains(string(raw), "device.command") {
		t.Fatalf("commands must be audited: %s", raw)
	}
}

func TestEventStreamFiltersAndStopsOnShutdown(t *testing.T) {
	e, hub, srv := newHubEnv(t)
	admin := e.adminToken()
	z := e.expect(201, "POST", "/api/v1/zones", admin, map[string]string{"name": "Living"})["id"].(string)
	e.expect(204, "PUT", "/api/v1/devices/d/lamp/zone", admin, map[string]string{"zoneId": z})
	uid := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "viewer", "password": "password1", "role": "user"})["id"].(string)
	e.expect(200, "PUT", "/api/v1/users/"+uid+"/grants", admin, []map[string]string{{"scope": "zone", "scopeId": z, "level": "read"}})
	vt := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "viewer", "password": "password1"})["token"].(string)

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	req, _ := http.NewRequest("GET", ts.URL+"/api/v1/events", nil)
	req.Header.Set("Authorization", "Bearer "+vt)
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != 200 || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("%v %v", err, resp)
	}
	lines := make(chan string, 16)
	go func() {
		sc := bufio.NewScanner(resp.Body)
		for sc.Scan() {
			lines <- sc.Text()
		}
		close(lines)
	}()
	wait := func(sub string) {
		t.Helper()
		for {
			select {
			case l, ok := <-lines:
				if !ok {
					t.Fatalf("stream closed before %q", sub)
				}
				if strings.Contains(l, sub) {
					return
				}
				if strings.Contains(l, "d/fan") {
					t.Fatal("event for a device the user cannot read leaked")
				}
			case <-time.After(3 * time.Second):
				t.Fatalf("timeout waiting for %q", sub)
			}
		}
	}
	wait("connected")
	for hub.subCount() == 0 {
		time.Sleep(5 * time.Millisecond)
	}
	hub.emit(devices.Event{Kind: "state", Device: "d/fan", IO: "speed", Value: "9"})
	hub.emit(devices.Event{Kind: "state", Device: "d/lamp", IO: "power", Value: "on"})
	wait(`"value":"on"`)
	srv.Stop()
	for range lines { // stream must end by itself
	}
}

func (f *fakeHub) subCount() int { f.mu.Lock(); defer f.mu.Unlock(); return len(f.subs) }

func mustRaw(e *env, path, tok string) []byte {
	_, _, raw := e.do("GET", path, tok, nil)
	return raw
}
