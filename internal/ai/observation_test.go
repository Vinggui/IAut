package ai

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestInferenceObservationIncludesLocalVisionAndTranscription(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/audio/transcriptions" {
			w.Write([]byte(`{"text":"synthetic speech"}`))
		} else if r.URL.Path == "/api/chat" {
			w.Write([]byte(`{"message":{"content":"{}"}}`))
		} else {
			w.Write([]byte(`{"choices":[{"message":{"content":"{}"}}]}`))
		}
	}))
	defer server.Close()
	started, finished := []string{}, 0
	model := Model{Observe: func(_ context.Context, source, name string) func(error) {
		started = append(started, source+":"+name)
		return func(err error) {
			finished++
			if err != nil {
				t.Error(err)
			}
		}
	}}
	cfg := Config{Mode: ModeLocal, Local: Endpoint{Endpoint: server.URL, Model: "local"}}
	if _, err := model.Generate(context.Background(), cfg, "test"); err != nil {
		t.Fatal(err)
	}
	if _, err := model.GenerateVision(context.Background(), cfg, "test", []string{"frame"}); err != nil {
		t.Fatal(err)
	}
	if _, err := model.Transcribe(context.Background(), server.URL+"/audio/transcriptions", "small", []byte("audio")); err != nil {
		t.Fatal(err)
	}
	cfg.Mode = ModeExternal
	cfg.Provider = Provider{Endpoint: server.URL, Model: "external"}
	if _, err := model.Generate(context.Background(), cfg, "test"); err != nil {
		t.Fatal(err)
	}
	if strings.Join(started, ",") != "ollama:local,ollama:local,whisper:small" || finished != 3 {
		t.Fatalf("incorrect inference tracking: %v completed=%d", started, finished)
	}
}
