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
		got := check(call("GET", path, "", "", nil), 401)
		if path == "/api/v1/system" && got["bootstrapAvailable"] != true {
			t.Fatalf("initial setup should be advertised locally: %v", got)
		}
	}
	creds := map[string]string{"name": "root", "password": "password1"}
	check(call("POST", "/api/v1/auth/login", "", "", creds), 401)
	check(call("GET", "/api/v1/users", "host-secret", "", nil), 401)
	setup := check(call("POST", "/api/v1/setup", "host-secret", "", creds), 201)
	key := setup["key"].(string)
	check(call("POST", "/api/v1/auth/login", key, "", map[string]string{"name": "root", "password": "wrong"}), 401)
	login := check(call("POST", "/api/v1/auth/login", key, "", creds), 200)
	token := login["token"].(string)
	check(call("POST", "/api/v1/auth/login", "host-secret", "", creds), 401)
	if got := check(call("GET", "/api/v1/system", "", "", nil), 401); got["bootstrapAvailable"] != nil {
		t.Fatalf("claimed system advertised bootstrap: %v", got)
	}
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
	check(call("GET", "/api/v1/system", "single-use", "", nil), 401)
	check(call("POST", "/api/v1/auth/login", "single-use", "", creds), 401)
}

func TestFirstSetupConsumesBootstrapAndEnrollsOneDevice(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}

	defer st.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetBootstrap("setup-secret")
	call := func(remote bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/api/v1/setup", bytes.NewBufferString(`{"name":"root","password":"password1"}`))
		r.Header.Set(DeviceHeader, "setup-secret")
		if remote {
			r.Header.Set("Cf-Connecting-Ip", "203.0.113.1")
		}
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		return w
	}
	if w := call(true); w.Code != 401 {
		t.Fatalf("remote setup with bootstrap: %d", w.Code)
	}
	results := make(chan *httptest.ResponseRecorder, 2)
	for i := 0; i < 2; i++ {
		go func() { results <- call(false) }()
	}
	a, b := <-results, <-results
	if !((a.Code == 201 && (b.Code == 401 || b.Code == 409)) || (b.Code == 201 && (a.Code == 401 || a.Code == 409))) {
		t.Fatalf("concurrent setup: %d %d", a.Code, b.Code)
	}
	if b.Code == 201 {
		a = b
	}
	var response struct {
		User store.User `json:"user"`
		Key  string     `json:"key"`
	}
	if err := json.Unmarshal(a.Body.Bytes(), &response); err != nil || response.Key == "" {
		t.Fatalf("setup response: %s (%v)", a.Body, err)
	}
	devices, err := st.ListPairedDevices(t.Context(), response.User.ID)
	if err != nil || len(devices) != 1 {
		t.Fatalf("initial devices: %v, %v", devices, err)
	}
}

func TestDeviceRecoveryUsesExistingAccountOnce(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	hash, err := auth.HashPassword("password1")
	if err != nil {
		t.Fatal(err)
	}
	admin, err := st.CreateFirstAdmin(t.Context(), "root", "Root", hash)
	if err != nil {
		t.Fatal(err)
	}
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetRecovery("recovery-secret")
	call := func(method, path, key, ip string, body any) *httptest.ResponseRecorder {
		b, _ := json.Marshal(body)
		r := httptest.NewRequest(method, path, bytes.NewReader(b))
		r.Header.Set(DeviceHeader, key)
		if ip != "" {
			r.Header.Set("Cf-Connecting-Ip", ip)
		}
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		return w
	}
	s.bootstrapUntil = time.Now().Add(-time.Second)
	if got := call("POST", "/api/v1/auth/login", "recovery-secret", "", map[string]string{"name": "root", "password": "password1"}).Code; got != 401 {
		t.Fatalf("expired recovery token accepted: %d", got)
	}
	s.SetRecovery("recovery-secret")
	status := call("GET", "/api/v1/system", "", "", nil)
	var advertised map[string]any
	if err := json.Unmarshal(status.Body.Bytes(), &advertised); err != nil || advertised["recoveryAvailable"] != true {
		t.Fatalf("local recovery not advertised: %d %v (%v)", status.Code, advertised, err)
	}
	remote := call("GET", "/api/v1/system", "", "203.0.113.1", nil)
	if bytes.Contains(remote.Body.Bytes(), []byte("recoveryAvailable")) {
		t.Fatal("remote request advertised recovery")
	}
	creds := map[string]string{"name": "root", "password": "password1"}
	for _, w := range []*httptest.ResponseRecorder{
		call("POST", "/api/v1/auth/login", "recovery-secret", "203.0.113.1", creds),
		call("POST", "/api/v1/setup", "recovery-secret", "", creds),
		call("GET", "/api/v1/users", "recovery-secret", "", nil),
		call("POST", "/api/v1/auth/login", "recovery-secret", "", map[string]string{"name": "root", "password": "wrong"}),
	} {
		if w.Code != 401 {
			t.Fatalf("unexpected recovery authorization: %d", w.Code)
		}
	}
	results := make(chan *httptest.ResponseRecorder, 2)
	for i := 0; i < 2; i++ {
		go func() { results <- call("POST", "/api/v1/auth/login", "recovery-secret", "", creds) }()
	}
	a, b := <-results, <-results
	if !((a.Code == 200 && b.Code == 401) || (a.Code == 401 && b.Code == 200)) {
		t.Fatalf("concurrent recovery: %d %d", a.Code, b.Code)
	}
	if b.Code == 200 {
		a = b
	}
	var result struct {
		User store.User `json:"user"`
		Key  string     `json:"key"`
	}
	if err := json.Unmarshal(a.Body.Bytes(), &result); err != nil || result.Key == "" || result.User.ID != admin.ID {
		t.Fatalf("wrong recovery response: %s (%v)", a.Body, err)
	}
	if a.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("recovery response must not be cached")
	}
	if got := call("GET", "/api/v1/system", result.Key, "", nil).Code; got != 200 {
		t.Fatalf("recovered device rejected: %d", got)
	}
	if got := call("POST", "/api/v1/auth/login", "recovery-secret", "", creds).Code; got != 401 {
		t.Fatalf("recovery token was reused: %d", got)
	}
	if users, err := st.ListUsers(t.Context()); err != nil || len(users) != 1 || users[0].ID != admin.ID {
		t.Fatalf("existing accounts changed: %v %v", users, err)
	}
	devices, err := st.ListPairedDevices(t.Context(), admin.ID)
	if err != nil || len(devices) != 1 {
		t.Fatalf("recovered devices: %v %v", devices, err)
	}
}
