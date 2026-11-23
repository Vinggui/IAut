package api

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

func TestLocalGateBootstrapAndInvitation(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	localURL := "http://192.168.1.5:8080"
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetInfo(Info{ID: "home", Name: "Home"}).SetLocalURL(func() string { return localURL }).SetBootstrap("host-secret")
	call := func(method, path, key, bearer string, body any) *httptest.ResponseRecorder {
		t.Helper()
		b, _ := json.Marshal(body)
		r := httptest.NewRequest(method, path, bytes.NewReader(b))
		r.Header.Set(DeviceHeader, key)
		if bearer != "" {
			r.Header.Set("Authorization", "Bearer "+bearer)
		}
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		return w
	}
	check := func(w *httptest.ResponseRecorder, want int) map[string]any {
		t.Helper()
		if w.Code != want {
			t.Fatalf("got %d want %d: %s", w.Code, want, w.Body)
		}
		var m map[string]any
		json.Unmarshal(w.Body.Bytes(), &m)
		return m
	}
	for _, path := range []string{"/api/v1/system", "/api/v1/setup", "/api/v1/healthz"} {
		check(call("GET", path, "", "", nil), 401)
	}
	creds := map[string]string{"name": "root", "password": "password1"}
	check(call("POST", "/api/v1/auth/login", "", "", creds), 401)
	check(call("GET", "/api/v1/users", "host-secret", "", nil), 401)
	check(call("POST", "/api/v1/setup", "host-secret", "", creds), 201)
	check(call("POST", "/api/v1/auth/login", "host-secret", "", map[string]string{"name": "root", "password": "wrong"}), 401)
	login := check(call("POST", "/api/v1/auth/login", "host-secret", "", creds), 200)
	key, token := login["key"].(string), login["token"].(string)
	check(call("POST", "/api/v1/auth/login", "host-secret", "", creds), 401)
	if got := check(call("GET", "/api/v1/system", key, "", nil), 200)["localUrl"]; got != localURL {
		t.Fatalf("system LAN URL: %v", got)
	}
	check(call("GET", "/api/v1/me", "", token, nil), 200)
	check(call("POST", "/api/v1/connections/probe", "", "", map[string]string{"code": "forged"}), 401)
	kid := check(call("POST", "/api/v1/users", key, token, map[string]string{"name": "kid", "password": "password1", "role": "user"}), 201)
	invite := check(call("POST", "/api/v1/connections/invitation", key, token, map[string]string{"userId": kid["id"].(string)}), 201)
	if got := invite["system"].(map[string]any)["localUrl"]; got != localURL {
		t.Fatalf("invitation LAN URL: %v", got)
	}
	code := invite["code"].(string)
	localURL = "http://192.168.1.6:8080"
	for i := 0; i < 2; i++ {
		if got := check(call("POST", "/api/v1/connections/probe", "", "", map[string]string{"code": code}), 200)["localUrl"]; got != localURL {
			t.Fatalf("probe LAN URL: %v", got)
		}
	}
	check(call("POST", "/api/v1/pair", "", "", map[string]string{"code": code, "systemId": "wrong"}), 400)
	device := check(call("POST", "/api/v1/pair", "", "", map[string]string{"code": code, "systemId": "home"}), 201)
	if got := device["system"].(map[string]any)["localUrl"]; got != localURL {
		t.Fatalf("pairing LAN URL: %v", got)
	}
	kidKey := device["key"].(string)
	handoff := check(call("POST", "/api/v1/connections/handoff", kidKey, "", nil), 201)
	if got := handoff["system"].(map[string]any)["localUrl"]; got != localURL {
		t.Fatalf("handoff LAN URL: %v", got)
	}
	check(call("POST", "/api/v1/connections/probe", "", "", map[string]string{"code": handoff["code"].(string)}), 200)
	check(call("POST", "/api/v1/pair", "", "", map[string]string{"code": code}), 400)
	check(call("POST", "/api/v1/connections/probe", "", "", map[string]string{"code": code}), 401)
	check(call("POST", "/api/v1/auth/login", kidKey, "", creds), 200)
	kidLogin := check(call("POST", "/api/v1/auth/login", kidKey, "", map[string]string{"name": "kid", "password": "password1"}), 200)
	check(call("POST", "/api/v1/connections/invitation", kidKey, kidLogin["token"].(string), map[string]string{}), 403)
	id := device["device"].(map[string]any)["id"].(string)
	check(call("DELETE", "/api/v1/paired-devices/"+id, key, token, nil), 204)
	check(call("POST", "/api/v1/auth/login", kidKey, "", map[string]string{"name": "kid", "password": "password1"}), 401)
	check(call("GET", "/api/v1/me", kidKey, kidLogin["token"].(string), nil), 401)
	s.SetBootstrap("expired")
	s.bootstrapUntil = time.Now().Add(-time.Second)
	check(call("GET", "/api/v1/system", "expired", "", nil), 401)
	s.SetBootstrap("single-use")
	remoteReq := httptest.NewRequest("GET", "/api/v1/system", nil)
	remoteReq.Header.Set(DeviceHeader, "single-use")
	remoteReq.Header.Set("Cf-Connecting-Ip", "203.0.113.1")
	remoteResp := httptest.NewRecorder()
	s.Handler().ServeHTTP(remoteResp, remoteReq)
	check(remoteResp, 401)
	statuses := make(chan int, 2)
	for i := 0; i < 2; i++ {
		go func() { statuses <- call("POST", "/api/v1/auth/login", "single-use", "", creds).Code }()
	}
	a, b := <-statuses, <-statuses
	if !((a == 200 && b == 401) || (a == 401 && b == 200)) {
		t.Fatalf("bootstrap reused concurrently: %d %d", a, b)
	}
}
