package api

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Vinggui/iaut/internal/remote"
)

// tunnel sends a request as cloudflared would forward it from the internet.
func (e *env) tunnel(method, path, token, key string, body any) (int, map[string]any, []byte) {
	b, _ := json.Marshal(body)
	if body == nil {
		b = nil
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(b))
	req.Header.Set("Cf-Connecting-Ip", "203.0.113.9")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if key != "" {
		req.Header.Set(DeviceHeader, key)
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	var m map[string]any
	json.Unmarshal(rec.Body.Bytes(), &m)
	return rec.Code, m, rec.Body.Bytes()
}

// pairDevice pairs a phone for the token's user on the local network and returns its key.
func (e *env) pairDevice(token, name string) string {
	e.t.Helper()
	code := e.expect(201, "POST", "/api/v1/me/pairing", token, nil)["code"].(string)
	return e.expect(201, "POST", "/api/v1/pair", "", map[string]string{"code": code, "name": name + "'s phone"})["key"].(string)
}

func (e *env) login(name string) string {
	e.t.Helper()
	return e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": name, "password": "password1"})["token"].(string)
}

func TestTunnelNeedsAPairedDevice(t *testing.T) {
	e, _ := newRemoteEnv(t)
	admin := e.adminToken()
	for _, p := range []string{"/api/v1/system", "/api/v1/healthz", "/api/v1/setup", "/api/v1/me"} {
		if code, m, _ := e.tunnel("GET", p, admin, "", nil); code != 401 || m["code"] != "device_required" {
			t.Fatalf("%s without a device key: %d %v", p, code, m)
		}
		if code, m, _ := e.tunnel("GET", p, admin, "iautd_forged", nil); code != 401 || m["code"] != "device_required" {
			t.Fatalf("%s with a forged key: %d %v", p, code, m)
		}
	}
	if code, _, _ := e.tunnel("POST", "/api/v1/auth/login", "", "", map[string]string{"name": "root", "password": "password1"}); code != 401 {
		t.Fatal("login must not be reachable without a paired device")
	}
	// The local network is unaffected.
	e.expect(200, "GET", "/api/v1/me", admin, nil)
}

func TestPairingFlowBindsTheDeviceToOneAccount(t *testing.T) {
	e, _ := newRemoteEnv(t)
	admin := e.adminToken()
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})
	kid := e.login("kid")

	code := e.expect(201, "POST", "/api/v1/me/pairing", kid, nil)
	if !strings.HasPrefix(code["code"].(string), "iautp_") || code["expiresAt"] == nil || code["system"] == nil {
		t.Fatalf("unexpected pairing response: %v", code)
	}
	paired := e.expect(201, "POST", "/api/v1/pair", "", map[string]string{"code": code["code"].(string), "name": "Kid's phone"})
	key := paired["key"].(string)
	if !strings.HasPrefix(key, "iautd_") || paired["device"].(map[string]any)["userName"] != "kid" {
		t.Fatalf("unexpected pair response: %v", paired)
	}
	// One-time code.
	e.expect(400, "POST", "/api/v1/pair", "", map[string]string{"code": code["code"].(string)})

	// Through the tunnel the phone reaches the system, but only as kid.
	if c, m, _ := e.tunnel("GET", "/api/v1/system", "", key, nil); c != 200 || m["id"] == nil {
		t.Fatalf("system via tunnel: %d %v", c, m)
	}
	if c, _, _ := e.tunnel("POST", "/api/v1/auth/login", "", key, map[string]string{"name": "root", "password": "password1"}); c != 401 {
		t.Fatal("a phone paired by kid must not sign in as another account")
	}
	c, m, _ := e.tunnel("POST", "/api/v1/auth/login", "", key, map[string]string{"name": "KID", "password": "password1"})
	if c != 200 {
		t.Fatalf("owner login via tunnel: %d %v", c, m)
	}
	remoteKid := m["token"].(string)
	if c, _, _ := e.tunnel("GET", "/api/v1/me", remoteKid, key, nil); c != 200 {
		t.Fatal("owner session via tunnel")
	}
	if c, m, _ := e.tunnel("GET", "/api/v1/me", admin, key, nil); c != 403 || m["code"] != "device_account" {
		t.Fatalf("another account's session through kid's phone: %d %v", c, m)
	}

	// Pairing must start at home.
	if c, _, raw := e.tunnel("POST", "/api/v1/me/pairing", remoteKid, key, nil); c != 403 {
		t.Fatalf("pairing code via tunnel: %d %s", c, raw)
	}
	fresh := e.expect(201, "POST", "/api/v1/me/pairing", kid, nil)["code"].(string)
	if c, _, raw := e.tunnel("POST", "/api/v1/pair", "", key, map[string]string{"code": fresh}); c != 403 {
		t.Fatalf("redeem via tunnel: %d %s", c, raw)
	}

	// The device list marks the phone in use; revoking it closes the tunnel for it.
	c, _, raw := e.tunnel("GET", "/api/v1/me/devices", remoteKid, key, nil)
	var list []map[string]any
	json.Unmarshal(raw, &list)
	if c != 200 || len(list) != 1 || list[0]["current"] != true || list[0]["lastIp"] != "203.0.113.9" || list[0]["name"] != "Kid's phone" {
		t.Fatalf("own devices: %d %s", c, raw)
	}
	id := list[0]["id"].(string)
	e.expect(404, "DELETE", "/api/v1/me/devices/"+id, admin, nil) // not admin's own device
	e.expect(204, "DELETE", "/api/v1/me/devices/"+id, kid, nil)
	if c, _, _ := e.tunnel("GET", "/api/v1/system", "", key, nil); c != 401 {
		t.Fatal("revoked device still passes the tunnel")
	}
}

func TestAdminSeesAndRevokesAllPairedDevices(t *testing.T) {
	e, _ := newRemoteEnv(t)
	admin := e.adminToken()
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})
	kid := e.login("kid")
	e.pairDevice(kid, "kid")
	e.pairDevice(admin, "root")
	e.expect(403, "GET", "/api/v1/paired-devices", kid, nil)
	code, _, raw := e.do("GET", "/api/v1/paired-devices", admin, nil)
	var list []map[string]any
	json.Unmarshal(raw, &list)
	if code != 200 || len(list) != 2 {
		t.Fatalf("%d %s", code, raw)
	}
	for _, d := range list {
		if d["userName"] == "kid" {
			e.expect(403, "DELETE", "/api/v1/paired-devices/"+d["id"].(string), kid, nil)
			e.expect(204, "DELETE", "/api/v1/paired-devices/"+d["id"].(string), admin, nil)
		}
	}
	_, _, raw = e.do("GET", "/api/v1/me/devices", kid, nil)
	if string(bytes.TrimSpace(raw)) != "[]" {
		t.Fatalf("kid's device should be gone: %s", raw)
	}
}

func TestSystemInfoCarriesThePublicAddressAndCORSAllowsTheDeviceHeader(t *testing.T) {
	e, fr := newRemoteEnv(t)
	if m := e.expect(200, "GET", "/api/v1/system", "", nil); m["publicUrl"] != "" {
		t.Fatalf("no tunnel, no public url: %v", m)
	}
	fr.Apply(remote.Config{Provider: remote.ProviderCloudflare})
	if m := e.expect(200, "GET", "/api/v1/system", "", nil); m["publicUrl"] != "https://home.example.com" {
		t.Fatalf("public url missing: %v", m)
	}
	req := httptest.NewRequest("OPTIONS", "/api/v1/system", nil)
	req.Header.Set("Origin", "https://app.example")
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	if !strings.Contains(rec.Header().Get("Access-Control-Allow-Headers"), DeviceHeader) {
		t.Fatalf("CORS must allow %s: %v", DeviceHeader, rec.Header())
	}
}
