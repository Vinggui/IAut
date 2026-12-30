package ai

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Vinggui/iaut/internal/gpuhistory"
)

func TestReasoningRoutingAndExplicitFallback(t *testing.T) {
	for _, tc := range []struct {
		name        string
		tier        string
		heavyListed bool
		heavyFails  bool
		fallback    bool
		external    bool
		consent     bool
		localOnly   bool
		want        []string
		wantError   error
	}{
		{name: "device status", tier: "light", want: []string{"light"}},
		{name: "house heavy", tier: "heavy", heavyListed: true, want: []string{"heavy"}},
		{name: "missing heavy blocked", tier: "heavy", wantError: ErrHeavyUnavailable},
		{name: "missing heavy approved", tier: "heavy", fallback: true, want: []string{"light"}},
		{name: "failed heavy blocked", tier: "heavy", heavyListed: true, heavyFails: true, want: []string{"heavy"}, wantError: ErrHeavyUnavailable},
		{name: "failed heavy approved", tier: "heavy", heavyListed: true, heavyFails: true, fallback: true, want: []string{"heavy", "light"}},
		{name: "external withheld", tier: "heavy", heavyListed: true, external: true, wantError: ErrReasoningConsent},
		{name: "external approved", tier: "heavy", heavyListed: true, external: true, consent: true, want: []string{"heavy"}},
		{name: "rule stays local", tier: "heavy", heavyListed: true, external: true, consent: true, localOnly: true, wantError: ErrHeavyUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			seen := []string{}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "GET" {
					models := []map[string]string{{"id": "light"}}
					if tc.heavyListed {
						models = append(models, map[string]string{"id": "heavy"})
					}
					json.NewEncoder(w).Encode(map[string]any{"data": models})
					return
				}
				var body struct {
					Model string `json:"model"`
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				seen = append(seen, body.Model)
				if body.Model == "heavy" && tc.heavyFails {
					w.WriteHeader(503)
					return
				}
				json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": `{"reply":"test","actions":[]}`}}}})
			}))
			defer server.Close()
			cfg := Config{Mode: ModeLocal, Routing: &Routing{Endpoint: server.URL, HeavyExternal: tc.external, Managed: true}}
			ctx := WithReasoning(context.Background(), Reasoning{Tier: tc.tier, AllowLightFallback: tc.fallback, ExternalConsent: tc.consent, LocalOnly: tc.localOnly})
			observed := 0
			model := Model{Observe: func(_ context.Context, source, tier string) func(error) {
				if tier == "heavy" && tc.external {
					t.Error("external inference recorded as GPU usage")
				}
				return func(err error) {
					observed++
					if tier == "heavy" && tc.heavyFails && err == nil {
						t.Error("failed heavy inference recorded as success")
					}
				}
			}}
			_, err := model.Generate(ctx, cfg, "test")
			if !errors.Is(err, tc.wantError) {
				t.Fatalf("error=%v want=%v", err, tc.wantError)
			}
			if len(seen) != len(tc.want) {
				t.Fatalf("models=%v want=%v", seen, tc.want)
			}
			for i := range seen {
				if seen[i] != tc.want[i] {
					t.Fatalf("models=%v want=%v", seen, tc.want)
				}
				if tc.external && !tc.localOnly && !tc.fallback && observed != 0 {
					t.Fatal("external inference sampled GPU")
				}
			}
		})
	}
}

func TestTaskReasoning(t *testing.T) {
	for _, text := range []string{"what is the office light status", "turn off my office light"} {
		if ReasoningFor(ForTask(context.Background(), text)).Tier != "light" {
			t.Fatal("routine task routed heavy")
		}

	}
	if ReasoningFor(ForTask(context.Background(), "build a driver for my sensor")).Tier != "heavy" {
		t.Fatal("complex task not heavy")
	}
	ctx := gpuhistory.WithTrigger(context.Background(), "house_proposal")
	if ReasoningFor(ctx).Tier != "heavy" {
		t.Fatal("house request not heavy")
	}
}

func TestRoutingNeedsOnlyProxyEndpoint(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || (r.URL.Path != "/models" && r.URL.Path != "/model/info") || r.Header.Get("Authorization") != "Bearer test-key" {
			t.Error("unexpected proxy availability request", r.Method, r.URL.Path)
			w.WriteHeader(400)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"data": []any{map[string]string{"id": "light"}}})
	}))
	defer server.Close()
	cfg := Default()
	cfg.Mode = ModeLocal
	cfg.Local = Endpoint{}
	cfg.Routing = &Routing{Endpoint: server.URL, APIKey: "test-key"}
	if !cfg.LocalConfigured() {
		t.Fatal("proxy endpoint should configure local AI")
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	if err := (Model{}).Check(context.Background(), cfg); err != nil {
		t.Fatal(err)
	}
}
