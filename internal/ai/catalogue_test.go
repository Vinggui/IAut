package ai

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func litellm(t *testing.T, details int, used *[]string) *httptest.Server {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			w.Write([]byte(`{"data":[{"id":"light"},{"id":"heavy"},{"id":"cloud-gpt"},{"id":"nas"},{"id":"speech"}]}`))
		case "/v1/model/info":
			w.WriteHeader(details)
			w.Write([]byte(`{"data":[
				{"model_name":"light","litellm_params":{"model":"ollama_chat/qwen3.5:9b","api_base":"http://127.0.0.1:11434"}},
				{"model_name":"heavy","litellm_params":{"model":"ollama_chat/qwen4-35b","api_base":"http://ollama:11434"}},
				{"model_name":"cloud-gpt","litellm_params":{"model":"openai/gpt"}},
				{"model_name":"nas","litellm_params":{"model":"openai/local","api_base":"http://192.168.1.4:8000/v1"}},
				{"model_name":"speech","litellm_params":{"model":"openai/whisper","api_base":"http://127.0.0.1:8001"},"model_info":{"mode":"audio_transcription"}}]}`))
		case "/v1/chat/completions":
			var body struct {
				Model string `json:"model"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			*used = append(*used, body.Model)
			w.Write([]byte(`{"choices":[{"message":{"content":"{}"}}]}`))
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func TestRoutedCatalogueNamesAndLocations(t *testing.T) {
	var used []string
	server := litellm(t, 200, &used)
	c := Config{Mode: ModeLocal, Local: Endpoint{Endpoint: server.URL + "/v1", Kind: KindLiteLLM}}
	c.ApplyRouting(nil)
	models, err := (Model{}).Models(context.Background(), c)
	if err != nil {
		t.Fatal(err)
	}
	want := []ModelInfo{{ID: "light", Label: "qwen3.5:9b"}, {ID: "heavy", Label: "qwen4-35b"}, {ID: "cloud-gpt", Label: "cloud-gpt", External: true, Agent: AgentOpenAI, upstream: "gpt"}, {ID: "nas", Label: "nas"}}
	if len(models) != len(want) {
		t.Fatalf("models=%v", models)
	}
	for i := range want {
		if models[i] != want[i] {
			t.Errorf("model %d = %+v, want %+v", i, models[i], want[i])
		}
	}

	// Withheld details must not make an unknown model look local; a server without the
	// LiteLLM route is an ordinary local model server.
	for status, external := range map[int]bool{403: true, 404: false} {
		server := litellm(t, status, &used)
		c.Local.Endpoint = server.URL + "/v1"
		c.ApplyRouting(nil)
		models, err := (Model{}).Models(context.Background(), c)
		if err != nil || models[0].External != external {
			t.Errorf("details HTTP %d: %v %v", status, models, err)
		}
	}
}

func TestModelSelectionPolicy(t *testing.T) {
	for _, tc := range []struct {
		name, route string
		reasoning   Reasoning
		want        string
		err         error
	}{
		{name: "explicit local", reasoning: Reasoning{Model: "nas"}, want: "nas"},
		{name: "explicit overrides default", route: "heavy", reasoning: Reasoning{Model: "light"}, want: "light"},
		{name: "default applies", route: "nas", want: "nas"},
		{name: "requested tier overrides default", route: "nas", reasoning: Reasoning{Tier: "heavy", TierRequested: true}, want: "heavy"},
		{name: "external needs consent", reasoning: Reasoning{Model: "cloud-gpt"}, err: ErrReasoningConsent},
		{name: "external with consent", reasoning: Reasoning{Model: "cloud-gpt", ExternalConsent: true}, want: "cloud-gpt"},
		{name: "local-only ignores external selection", reasoning: Reasoning{Model: "cloud-gpt", ExternalConsent: true, LocalOnly: true}, want: "light"},
		{name: "local-only ignores external default", route: "cloud-gpt", reasoning: Reasoning{Tier: "heavy", LocalOnly: true}, want: "heavy"},
		{name: "unknown model", reasoning: Reasoning{Model: "missing"}, err: ErrModelUnavailable},
		{name: "speech is not a chat model", reasoning: Reasoning{Model: "speech"}, err: ErrModelUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var used []string
			server := litellm(t, 200, &used)
			c := Config{Mode: ModeLocal, RouteModel: tc.route, Routing: &Routing{Endpoint: server.URL + "/v1", Managed: true}}
			_, err := (Model{}).Generate(WithReasoning(context.Background(), tc.reasoning), c, "hello")
			if !errors.Is(err, tc.err) {
				t.Fatalf("err=%v want=%v", err, tc.err)
			}
			if tc.want == "" && len(used) != 0 || tc.want != "" && (len(used) != 1 || used[0] != tc.want) {
				t.Fatalf("used=%v want=%q", used, tc.want)
			}
		})
	}
}

func TestOllamaSelectionAndCloudModels(t *testing.T) {
	var used string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/tags" {
			w.Write([]byte(`{"models":[{"name":"small:latest"},{"name":"big:7b"},{"name":"hosted","remote_host":"https://ollama.com"}]}`))
			return
		}
		var body struct {
			Model string `json:"model"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		used = body.Model
		w.Write([]byte(`{"message":{"content":"{}"}}`))
	}))
	defer server.Close()
	c := Config{Mode: ModeLocal, Local: Endpoint{Endpoint: server.URL, Model: "small"}}
	run := func(r Reasoning) error {
		used = ""
		_, err := (Model{}).Generate(WithReasoning(context.Background(), r), c, "hello")
		return err
	}
	if err := run(Reasoning{Model: "big:7b"}); err != nil || used != "big:7b" {
		t.Fatal(used, err)
	}
	if err := run(Reasoning{Model: "hosted"}); !errors.Is(err, ErrReasoningConsent) || used != "" {
		t.Fatal("hosted Ollama model ran without consent", used, err)
	}
	if err := run(Reasoning{Model: "hosted", ExternalConsent: true, LocalOnly: true}); err != nil || used != "small" {
		t.Fatal("local-only task left the network", used, err)
	}
}

func TestProviderRetriesWithoutUnsupportedTemperature(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		if _, ok := body["temperature"]; ok {
			w.WriteHeader(400)
			return
		}
		w.Write([]byte(`{"choices":[{"message":{"content":"{}"}}]}`))
	}))
	defer server.Close()
	c := Config{Mode: ModeExternal, Provider: Provider{Endpoint: server.URL, Model: "reasoner"}}
	if _, err := (Model{}).Generate(context.Background(), c, "hello"); err != nil || calls != 2 {
		t.Fatal(calls, err)
	}
}
