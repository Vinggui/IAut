package api

import (
	"context"
	"testing"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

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
