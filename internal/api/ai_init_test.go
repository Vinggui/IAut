package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

func TestSpeechRoutingAuthenticationAndEndpointIsolation(t *testing.T) {
	t.Setenv("IAUT_LITELLM_KEY", "private-proxy-key")
	t.Setenv("IAUT_TRANSCRIPTION_MODEL", "speech")
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer private-proxy-key" {
			t.Error("speech request did not authenticate to LiteLLM")
		}
		switch r.URL.Path {
		case "/v1/models":
			json.NewEncoder(w).Encode(map[string]any{"data": []map[string]string{{"id": "speech"}}})
		case "/v1/audio/transcriptions":
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Error(err)
			}
			if r.FormValue("model") != "speech" || r.FormValue("response_format") != "verbose_json" {
				t.Error("speech alias or timestamp format missing")
			}
			json.NewEncoder(w).Encode(map[string]any{"text": "lamp by door", "segments": []ai.TranscriptSegment{{Start: 0, End: 1, Text: "lamp by door"}}})
		default:
			t.Error("unexpected proxy request", r.URL.Path)
		}
	}))
	defer proxy.Close()
	t.Setenv("IAUT_LITELLM_URL", proxy.URL+"/v1")
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	defer s.Stop()
	original := `{"mode":"local","autonomy":"query","messaging":{"transcriptionUrl":"http://whisper:8000/v1/audio/transcriptions","transcriptionModel":"small"}}`
	if err := st.SetSetting(context.Background(), aiSettingKey, original); err != nil {
		t.Fatal(err)
	}
	cfg, err := s.loadAI(context.Background())
	if err != nil || cfg.Messaging.TranscriptionModel != "speech" || cfg.Messaging.TranscriptionURL != proxy.URL+"/v1/audio/transcriptions" {
		t.Fatalf("speech routing: %+v %v", aiView(cfg), err)
	}
	model := s.speechModel(cfg)
	if err := model.CheckTranscription(context.Background(), cfg.Messaging.TranscriptionURL, cfg.Messaging.TranscriptionModel); err != nil {
		t.Fatal(err)
	}
	segments, err := model.TranscribeSegments(context.Background(), cfg.Messaging.TranscriptionURL, cfg.Messaging.TranscriptionModel, []byte("audio"))
	if err != nil || len(segments) != 1 || segments[0].End != 1 {
		t.Fatalf("segments: %v %v", segments, err)
	}
	view, _ := json.Marshal(aiView(cfg))
	if strings.Contains(string(view), "private-proxy-key") {
		t.Fatal("proxy key leaked to the browser")
	}
	raw, err := st.Setting(context.Background(), aiSettingKey)
	if err != nil || raw != original {
		t.Fatal("speech routing overwrote stored choices")
	}
	cfg.Messaging.TranscriptionURL = "http://other-service:8000/v1/audio/transcriptions"
	if s.speechModel(cfg).TranscriptionKey != "" {
		t.Fatal("proxy key would be sent to another service")
	}
	t.Setenv("IAUT_LITELLM_URL", "")
	if _, err := s.loadAI(context.Background()); err == nil {
		t.Fatal("speech routing accepted a missing proxy")
	}
}

func TestInitialAISettingsPreserveSavedChoices(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyQuery,
		Local:     ai.Endpoint{Endpoint: "http://ollama:11434", Model: "test"},
		Messaging: ai.Messaging{TranscriptionURL: "http://whisper:8000/v1/audio/transcriptions", TranscriptionModel: "small"},
	}
	invalid := cfg
	invalid.Local.Endpoint = "invalid"
	if err := InitAI(ctx, st, invalid); err == nil {
		t.Fatal("invalid seed accepted")
	}
	if raw, err := st.Setting(ctx, aiSettingKey); err != nil || raw != "" {
		t.Fatalf("invalid seed persisted: %q %v", raw, err)
	}
	if err := InitAI(ctx, st, cfg); err != nil {
		t.Fatal(err)
	}
	saved, err := s.loadAI(ctx)
	if err != nil || saved.Local != cfg.Local || saved.Messaging != cfg.Messaging || saved.Autonomy != ai.AutonomyQuery {
		t.Fatalf("first-install settings: %+v %v", saved, err)
	}
	if err := st.SetSetting(ctx, aiSettingKey, `{"mode":"disabled","autonomy":"query"}`); err != nil {
		t.Fatal(err)
	}
	if err := InitAI(ctx, st, cfg); err != nil {
		t.Fatal(err)
	}
	saved, err = s.loadAI(ctx)
	if err != nil || saved.Mode != ai.ModeDisabled {
		t.Fatalf("saved choice overwritten: %+v %v", saved, err)
	}
}
