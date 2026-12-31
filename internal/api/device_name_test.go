package api

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestDeviceNamesAreSharedAndNeedControl(t *testing.T) {
	e, _, _ := newHubEnv(t)
	admin := e.adminToken()
	path := "/api/v1/devices/d/lamp/name"
	name := func(token string) string {
		t.Helper()
		_, _, raw := e.do("GET", "/api/v1/devices", token, nil)
		var list []deviceView
		if err := json.Unmarshal(raw, &list); err != nil {
			t.Fatal(err)
		}
		for _, d := range list {
			if d.Key == "d/lamp" {
				return d.Name
			}
		}
		t.Fatal("lamp not listed")
		return ""
	}
	login := func(user, level string) string {
		t.Helper()
		id := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": user, "password": "password1", "role": "user"})["id"].(string)
		token := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": user, "password": "password1"})["token"].(string)
		e.expect(404, "PUT", path, token, map[string]string{"name": "Hidden"})
		e.expect(200, "PUT", "/api/v1/users/"+id+"/grants", admin, []map[string]string{{"scope": "device", "scopeId": "d/lamp", "level": level}})
		return token
	}
	viewer, operator := login("viewer", "read"), login("operator", "control")

	e.expect(401, "PUT", path, "", map[string]string{"name": "x"})
	e.expect(403, "PUT", path, viewer, map[string]string{"name": "x"})
	e.expect(400, "PUT", path, operator, map[string]string{})
	e.expect(400, "PUT", path, operator, map[string]string{"name": "a\nb"})
	e.expect(400, "PUT", path, operator, map[string]string{"name": strings.Repeat("é", 61)})
	e.expect(404, "PUT", "/api/v1/devices/d/missing/name", admin, map[string]string{"name": "x"})
	e.expect(204, "PUT", path, operator, map[string]string{"name": "  " + strings.Repeat("é", 60) + " "})
	e.expect(204, "PUT", path, operator, map[string]string{"name": "Reading lamp"})
	for _, token := range []string{admin, viewer, operator} {
		if got := name(token); got != "Reading lamp" {
			t.Fatalf("name: %q", got)
		}
	}
}
