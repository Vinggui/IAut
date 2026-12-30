package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestModelLocalAndExternal(t *testing.T) {
	var seen string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r.URL.Path
		var in map[string]any
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
			t.Error(err)
		}
		if in["model"] != "test" {
			t.Error("model missing")
		}
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/chat" {
			if in["think"] != false || in["stream"] != false {
				t.Error("bounded local options missing")
			}
			if r.Header.Get("Authorization") != "" {
				t.Error("provider secret sent locally")
			}
			json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": `{"reply":"hi"}`}})
		} else {
			if r.Header.Get("Authorization") != "Bearer secret" {
				t.Error("provider authorization missing")
			}
			json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": `{"reply":"hi"}`}}}})
		}
	}))
	defer ts.Close()
	c := Config{Mode: ModeLocalProxy, Local: Endpoint{Endpoint: ts.URL, Model: "test"}, Provider: Provider{Endpoint: ts.URL + "/v1", Model: "test", APIKey: "secret"}}
	m := Model{}
	if _, err := m.Generate(context.Background(), c, "hello"); err != nil || seen != "/api/chat" {
		t.Fatalf("%s %v", seen, err)
	}
	c.Mode = ModeExternal
	if _, err := m.Generate(context.Background(), c, "hello"); err != nil || seen != "/v1/chat/completions" {
		t.Fatalf("%s %v", seen, err)
	}
	c.Mode = ModeDisabled
	if _, err := m.Generate(context.Background(), c, "hello"); err != ErrDisabled {
		t.Fatal(err)
	}
}

func TestModelErrorsAndNoCloudFallback(t *testing.T) {
	cloudCalls := 0
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "private error", 503) }))
	defer local.Close()
	cloud := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { cloudCalls++ }))
	defer cloud.Close()
	c := Config{Mode: ModeLocalProxy, Local: Endpoint{Endpoint: local.URL, Model: "test"}, Provider: Provider{Endpoint: cloud.URL, Model: "test"}}
	_, err := (Model{}).Generate(context.Background(), c, "private conversation")
	if err == nil || strings.Contains(err.Error(), "private") || cloudCalls != 0 {
		t.Fatalf("unsafe fallback or error: %v %d", err, cloudCalls)
	}
}
