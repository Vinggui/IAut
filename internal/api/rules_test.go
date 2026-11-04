package api

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/automation"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

const apiRule = `{"nodes":[
 {"id":"t","type":"trigger.state","x":10,"y":20,"data":{"device":"d/lamp","io":"lux","op":"gt","value":"5"}},
 {"id":"a","type":"action.command","data":{"device":"d/lamp","io":"power","value":"on"}}],
 "edges":[{"from":"t","to":"a"}]}`

func newRulesEnv(t *testing.T) *env {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	hub := &fakeHub{devs: map[string]devices.Device{
		"d/lamp": {Key: "d/lamp", IOs: []devices.IO{{ID: "power", Value: "off", Writable: true}, {ID: "lux", Value: "9"}}},
	}}
	srv := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub).SetRules(automation.NewEngine(hub, st, nil))
	t.Cleanup(srv.Stop)
	return &env{t, srv.Handler()}
}

func TestRulesAdminCRUDValidationAndDryRun(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	kid := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})["id"]
	_ = kid
	kt := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "kid", "password": "password1"})["token"].(string)
	e.expect(403, "GET", "/api/v1/rules", kt, nil)
	e.expect(403, "POST", "/api/v1/rules", kt, nil)
	e.expect(401, "GET", "/api/v1/rules", "", nil)

	graph := func(raw string) map[string]any {
		return map[string]any{"name": "Lamp", "enabled": true, "graph": jsonRaw(raw)}
	}
	e.expect(400, "POST", "/api/v1/rules", admin, graph(`{"nodes":[],"edges":[]}`))
	e.expect(400, "POST", "/api/v1/rules", admin, map[string]any{"name": " ", "graph": jsonRaw(apiRule)})

	r := e.expect(201, "POST", "/api/v1/rules", admin, graph(apiRule))
	id := r["id"].(string)
	if l := e.expectList(admin, "/api/v1/rules"); len(l) != 1 {
		t.Fatalf("%v", l)
	}
	upd := graph(apiRule)
	upd["name"], upd["enabled"] = "Lamp 2", false
	if m := e.expect(200, "PUT", "/api/v1/rules/"+id, admin, upd); m["name"] != "Lamp 2" || m["enabled"] != false {
		t.Fatalf("%v", m)
	}
	e.expect(404, "PUT", "/api/v1/rules/nope", admin, upd)
	e.expect(400, "PUT", "/api/v1/rules/"+id, admin, graph(`{"nodes":[{"id":"x","type":"trigger.time","data":{"time":"bad"}}]}`))

	code, _, raw := e.do("POST", "/api/v1/rules/dry-run", admin, map[string]any{"graph": jsonRaw(apiRule)})
	if code != 200 || !strings.Contains(string(raw), "would set d/lamp.power=on") {
		t.Fatalf("%d %s", code, raw)
	}
	e.expect(400, "POST", "/api/v1/rules/dry-run", admin, map[string]any{"graph": jsonRaw(`{"nodes":[]}`)})
	if got := e.expectList(admin, "/api/v1/rules/runs"); len(got) != 0 {
		t.Fatalf("%v", got)
	}

	e.expect(204, "DELETE", "/api/v1/rules/"+id, admin, nil)
	e.expect(404, "DELETE", "/api/v1/rules/"+id, admin, nil)
	if _, _, raw := e.do("GET", "/api/v1/audit", admin, nil); !strings.Contains(string(raw), "rule.create") || !strings.Contains(string(raw), "rule.delete") {
		t.Fatalf("rule changes must be audited: %s", raw)
	}
}

func jsonRaw(s string) json.RawMessage { return json.RawMessage(s) }

func (e *env) expectList(tok, path string) []any {
	e.t.Helper()
	code, _, raw := e.do("GET", path, tok, nil)
	var out []any
	if code != 200 || json.Unmarshal(raw, &out) != nil {
		e.t.Fatalf("%s: %d %s", path, code, raw)
	}
	return out
}
