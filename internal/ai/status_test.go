package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestModelAvailability(t *testing.T) {
	for _, tc := range []struct {
		name, mode, model, body string
		status                  int
		wantErr                 bool
	}{
		{"local installed", ModeLocal, "test", `{"models":[{"name":"test:latest"}]}`, 200, false},
		{"local model field", ModeLocal, "test:9b", `{"models":[{"model":"test:9b"}]}`, 200, false},
		{"local missing", ModeLocal, "missing", `{"models":[{"name":"test:latest"}]}`, 200, true},
		{"no model", ModeLocal, "", `{"models":[]}`, 200, true},
		{"external installed", ModeExternal, "test", `{"data":[{"id":"test"}]}`, 200, false},
		{"external missing", ModeExternal, "missing", `{"data":[{"id":"test"}]}`, 200, true},
		{"local proxy does not escalate", ModeLocalProxy, "test", `{"models":[{"name":"test"}]}`, 200, false},
		{"malformed", ModeLocal, "test", `invalid`, 200, true},
		{"upstream failure", ModeLocal, "test", `secret`, 503, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet {
					t.Error("availability invoked inference")
				}
				if tc.mode == ModeExternal {
					if r.URL.Path != "/v1/models" || r.Header.Get("Authorization") != "Bearer test-secret" {
						t.Error("provider request shape")
					}
				} else if r.URL.Path != "/api/tags" || r.Header.Get("Authorization") != "" {
					t.Error("local request shape or leaked provider key")
				}
				w.WriteHeader(tc.status)
				w.Write([]byte(tc.body))
			}))
			defer ts.Close()
			cfg := Config{Mode: tc.mode, Local: Endpoint{Endpoint: ts.URL, Model: tc.model}, Provider: Provider{Endpoint: ts.URL + "/v1", Model: tc.model, APIKey: "test-secret"}}
			err := (Model{}).Check(context.Background(), cfg)
			if (err != nil) != tc.wantErr {
				t.Fatal(err)
			}
			if err != nil && strings.Contains(err.Error(), "secret") {
				t.Fatal("upstream error leaked")
			}
		})
	}
	if err := (Model{}).Check(context.Background(), Default()); err != ErrDisabled {
		t.Fatal(err)
	}
}

func TestAvailabilityErrorDoesNotExposeURLOrToken(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { json.NewEncoder(w).Encode(map[string]any{}) }))
	ts.Close()
	err := (Model{}).Check(context.Background(), Config{Mode: ModeExternal, Provider: Provider{Endpoint: ts.URL, Model: "test", APIKey: "test-secret"}})
	if err == nil || strings.Contains(err.Error(), ts.URL) || strings.Contains(err.Error(), "test-secret") {
		t.Fatal(err)
	}
}
