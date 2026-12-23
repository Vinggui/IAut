package api

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

// Opt-in: only synthetic text and audio, with no device catalogue or control workflow.
func TestGPUHistoryLiveInference(t *testing.T) {
	if os.Getenv("IAUT_GPU_LIVE_TEST") != "1" {
		t.Skip("set IAUT_GPU_LIVE_TEST=1 and local inference endpoints to exercise real GPU recording")
	}
	required := func(key string) string {
		t.Helper()
		value := os.Getenv(key)
		if value == "" {
			t.Fatalf("%s is required", key)
		}
		return value
	}
	path := filepath.Join(t.TempDir(), "history.db")
	st, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	defer s.Stop()
	if err := s.SetGPUHistory(required("IAUT_GPU_METRICS_URL"), slog.New(slog.NewTextHandler(io.Discard, nil))); err != nil {
		t.Fatal(err)
	}
	cfg := ai.Config{Mode: ai.ModeLocal, Local: ai.Endpoint{Endpoint: required("IAUT_OLLAMA_ENDPOINT"), Model: required("IAUT_OLLAMA_MODEL")}}
	if _, err := s.aiModel().Generate(context.Background(), cfg, `Return only JSON {"reply":"GPU history test","actions":[]}. Do not describe or request device actions.`); err != nil {
		t.Fatal(err)
	}
	audio, err := os.ReadFile(required("IAUT_VOICE_TEST_FILE"))
	if err != nil {
		t.Fatal(err)
	}
	text, err := s.aiModel().Transcribe(context.Background(), required("IAUT_WHISPER_ENDPOINT"), required("IAUT_WHISPER_MODEL"), audio)
	if err != nil || text == "" {
		t.Fatalf("transcription: %v", err)
	}
	s.Stop()
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	rows, err := reopened.ListGPURequests(context.Background(), "")
	if err != nil || len(rows) != 2 {
		t.Fatalf("persisted requests: %v %v", rows, err)
	}
	seen := map[string]bool{}
	for _, row := range rows {
		detail, err := reopened.GetGPURequest(context.Background(), row.ID)
		if err != nil || detail.Status != "succeeded" || detail.SamplingError != "" || detail.SampleCount < 1 {
			t.Fatalf("invalid persisted trace: %+v %v", detail, err)
		}
		seen[detail.Source] = true
		peaks := map[string]int64{}
		for _, sample := range detail.Samples {
			if sample.UsedMiB > peaks[sample.Name] {
				peaks[sample.Name] = sample.UsedMiB
			}
		}
		t.Logf("%s: %d samples persisted; device-wide sampled peaks (MiB): %v", detail.Source, detail.SampleCount, peaks)
	}
	if !seen["ollama"] || !seen["whisper"] {
		t.Fatalf("missing source: %v", seen)
	}
}
