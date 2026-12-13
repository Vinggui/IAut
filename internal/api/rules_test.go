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
	return testEnv(t, srv)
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

func TestRuleFoldersOrganizeWithoutChangingRules(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})
	user := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "kid", "password": "password1"})["token"].(string)
	e.expect(403, "GET", "/api/v1/rule-folders", user, nil)
	e.expect(403, "POST", "/api/v1/rule-folders", user, map[string]string{"name": "Home"})
	e.expect(400, "POST", "/api/v1/rule-folders", admin, map[string]string{"name": "  "})
	folder := e.expect(201, "POST", "/api/v1/rule-folders", admin, map[string]string{"name": " Home "})
	id := folder["id"].(string)
	if folder["name"] != "Home" {
		t.Fatal(folder)
	}
	e.expect(409, "POST", "/api/v1/rule-folders", admin, map[string]string{"name": "home"})
	rule := e.expect(201, "POST", "/api/v1/rules", admin, map[string]any{"name": "Lamp", "enabled": true, "graph": jsonRaw(apiRule)})
	ruleID := rule["id"].(string)
	path := "/api/v1/rules/" + ruleID + "/folder"
	e.expect(403, "PUT", path, user, map[string]string{"folderId": id})
	e.expect(400, "PUT", path, admin, map[string]string{})
	e.expect(404, "PUT", path, admin, map[string]string{"folderId": "missing"})
	e.expect(404, "PUT", "/api/v1/rules/missing/folder", admin, map[string]string{"folderId": ""})
	e.expect(204, "PUT", path, admin, map[string]string{"folderId": id})
	listed := e.expectList(admin, "/api/v1/rules")[0].(map[string]any)
	if listed["folderId"] != id || listed["enabled"] != true || listed["updatedAt"] != rule["updatedAt"] {
		t.Fatalf("moving changed rule: %v", listed)
	}
	update := map[string]any{"name": "Lamp renamed", "enabled": true, "graph": jsonRaw(apiRule)}
	if got := e.expect(200, "PUT", "/api/v1/rules/"+ruleID, admin, update); got["folderId"] != id {
		t.Fatalf("editing lost folder: %v", got)
	}
	e.expect(200, "PATCH", "/api/v1/rule-folders/"+id, admin, map[string]string{"name": "Evening"})
	e.expect(204, "PUT", path, admin, map[string]string{"folderId": ""})
	if got := e.expectList(admin, "/api/v1/rules")[0].(map[string]any); got["folderId"] != nil {
		t.Fatalf("unfile: %v", got)
	}
	e.expect(204, "PUT", path, admin, map[string]string{"folderId": id})
	e.expect(204, "DELETE", "/api/v1/rule-folders/"+id, admin, nil)
	got := e.expectList(admin, "/api/v1/rules")[0].(map[string]any)
	if got["folderId"] != nil || got["enabled"] != true || got["name"] != "Lamp renamed" {
		t.Fatalf("folder deletion changed rule: %v", got)
	}
	e.expect(404, "DELETE", "/api/v1/rule-folders/"+id, admin, nil)
	if got := e.expectList(admin, "/api/v1/rule-folders"); len(got) != 0 {
		t.Fatal(got)
	}
}

func TestAdditionalAdminHasAutomationAccessAndCannotDeletePrimary(t *testing.T) {
	e := newRulesEnv(t)
	primary := e.adminToken()
	primaryID := e.expect(200, "GET", "/api/v1/me", primary, nil)["user"].(map[string]any)["id"].(string)
	secondaryID := e.expect(201, "POST", "/api/v1/users", primary, map[string]string{"name": "other", "password": "password1", "role": "user"})["id"].(string)
	secondary := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "other", "password": "password1"})["token"].(string)
	e.expect(403, "GET", "/api/v1/rules", secondary, nil)
	e.expect(200, "PATCH", "/api/v1/users/"+secondaryID, primary, map[string]string{"role": "admin"})
	if me := e.expect(200, "GET", "/api/v1/me", secondary, nil); me["user"].(map[string]any)["role"] != "admin" {
		t.Fatalf("promoted session: %v", me)
	}
	e.expect(200, "GET", "/api/v1/rules", secondary, nil)
	rule := e.expect(201, "POST", "/api/v1/rules", secondary, map[string]any{"name": "Lamp", "enabled": false, "graph": jsonRaw(apiRule)})
	e.expect(204, "DELETE", "/api/v1/rules/"+rule["id"].(string), secondary, nil)
	e.expect(200, "GET", "/api/v1/ai/config", secondary, nil)
	users := e.expectList(secondary, "/api/v1/users")
	for _, raw := range users {
		user := raw.(map[string]any)
		if user["primary"] != (user["id"] == primaryID) {
			t.Fatalf("incorrect primary flag: %v", user)
		}
	}
	result := e.expect(409, "DELETE", "/api/v1/users/"+primaryID, secondary, nil)
	if result["code"] != "primary_account" {
		t.Fatalf("primary deletion: %v", result)
	}
	e.expect(200, "PATCH", "/api/v1/users/"+primaryID, secondary, map[string]string{"role": "user"})
	result = e.expect(409, "DELETE", "/api/v1/users/"+primaryID, secondary, nil)
	if result["code"] != "primary_account" {
		t.Fatalf("demoted primary deletion: %v", result)
	}
	other := e.expect(201, "POST", "/api/v1/users", secondary, map[string]string{"name": "third", "password": "password1", "role": "user"})
	e.expect(204, "DELETE", "/api/v1/users/"+other["id"].(string), secondary, nil)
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
