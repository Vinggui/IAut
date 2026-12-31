package api

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestDeviceCardSelectionIsPerUser(t *testing.T) {
	e, _, _ := newHubEnv(t)
	admin := e.adminToken()
	path := "/api/v1/devices/d/lamp/card"
	hidden := func(token string) []string {
		t.Helper()
		_, _, raw := e.do("GET", "/api/v1/devices", token, nil)
		var list []deviceView
		if err := json.Unmarshal(raw, &list); err != nil {
			t.Fatal(err)
		}
		for _, d := range list {
			if d.Key == "d/lamp" {
				if len(d.IOs) < 2 {
					t.Fatal("hidden inputs and outputs must still be listed")
				}
				return d.HiddenIOs
			}
		}
		t.Fatal("lamp not listed")
		return nil
	}

	e.expect(401, "PATCH", path, "", map[string]any{"show": map[string]bool{"lux": false}})
	e.expect(400, "PATCH", path, admin, map[string]any{})
	e.expect(400, "PATCH", path, admin, map[string]any{"show": map[string]bool{"lux": false, "nope": false}})
	e.expect(404, "PATCH", "/api/v1/devices/d/missing/card", admin, map[string]any{"show": map[string]bool{"lux": false}})
	if got := hidden(admin); len(got) != 0 {
		t.Fatalf("a refused change was saved: %v", got)
	}
	e.expect(204, "PATCH", path, admin, map[string]any{"show": map[string]bool{"lux": false}})
	e.expect(204, "PATCH", path, admin, map[string]any{"show": map[string]bool{"lux": false, "power": false}})
	if got := hidden(admin); !slices.Equal(got, []string{"lux", "power"}) {
		t.Fatalf("hidden: %v", got)
	}
	e.expect(204, "PATCH", path, admin, map[string]any{"show": map[string]bool{"power": true}})
	if got := hidden(admin); !slices.Equal(got, []string{"lux"}) {
		t.Fatalf("hidden: %v", got)
	}

	id := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "user", "password": "password1", "role": "user"})["id"].(string)
	user := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "user", "password": "password1"})["token"].(string)
	e.expect(404, "PATCH", path, user, map[string]any{"show": map[string]bool{"lux": false}})
	// Seeing a device is enough to arrange one's own card.
	e.expect(200, "PUT", "/api/v1/users/"+id+"/grants", admin, []map[string]string{{"scope": "device", "scopeId": "d/lamp", "level": "read"}})
	if got := hidden(user); len(got) != 0 {
		t.Fatalf("another user's choice applied: %v", got)
	}
	e.expect(204, "PATCH", path, user, map[string]any{"show": map[string]bool{"power": false}})
	if got := hidden(user); !slices.Equal(got, []string{"power"}) {
		t.Fatalf("hidden: %v", got)
	}
	if got := hidden(admin); !slices.Equal(got, []string{"lux"}) {
		t.Fatalf("hidden: %v", got)
	}
}
