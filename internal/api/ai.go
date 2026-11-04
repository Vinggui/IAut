package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
)

const aiSettingKey = "ai.config"

func (s *Server) registerAI() {
	s.mux.HandleFunc("GET /api/v1/ai/config", s.admin(s.getAI))
	s.mux.HandleFunc("PUT /api/v1/ai/config", s.admin(s.putAI))
	s.mux.HandleFunc("POST /api/v1/ai/chat", s.admin(s.aiChat))
}

func (s *Server) loadAI(ctx context.Context) (ai.Config, error) {
	cfg := ai.Default()
	raw, err := s.st.Setting(ctx, aiSettingKey)
	if err != nil || raw == "" {
		return cfg, err
	}
	err = json.Unmarshal([]byte(raw), &cfg)
	return cfg, err
}

type aiProviderOut struct {
	Name     string `json:"name"`
	Endpoint string `json:"endpoint"`
	Model    string `json:"model"`
	HasKey   bool   `json:"hasKey"`
}

type aiOut struct {
	Mode     string        `json:"mode"`
	Autonomy string        `json:"autonomy"`
	Local    ai.Endpoint   `json:"local"`
	Provider aiProviderOut `json:"provider"`
	// LocalConfigured gates the "AI prompt" rule block. Connected stays false until the gateway
	// that talks to the model exists.
	LocalConfigured bool `json:"localConfigured"`
	Connected       bool `json:"connected"`
}

func aiView(c ai.Config) aiOut {
	return aiOut{
		Mode: c.Mode, Autonomy: c.Autonomy, Local: c.Local,
		Provider:        aiProviderOut{Name: c.Provider.Name, Endpoint: c.Provider.Endpoint, Model: c.Provider.Model, HasKey: c.Provider.APIKey != ""},
		LocalConfigured: c.LocalConfigured(),
	}
}

func (s *Server) getAI(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	cfg, err := s.loadAI(r.Context())
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	write(w, 200, aiView(cfg))
}

type aiIn struct {
	ai.Config
	ClearKey bool `json:"clearKey"`
}

func (s *Server) putAI(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in aiIn
	if !decode(w, r, &in) {
		return
	}
	old, err := s.loadAI(r.Context())
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	cfg := in.Config
	cfg.Normalize()
	// A blank key means "keep the stored one"; the key is never sent back to the browser.
	switch {
	case in.ClearKey:
		cfg.Provider.APIKey = ""
	case cfg.Provider.APIKey == "":
		cfg.Provider.APIKey = old.Provider.APIKey
	}
	if err := cfg.Validate(); err != nil {
		fail(w, 400, err.Error())
		return
	}
	raw, _ := json.Marshal(cfg)
	if err := s.st.SetSetting(r.Context(), aiSettingKey, string(raw)); err != nil {
		fail(w, 500, "internal error")
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "ai.config", "", cfg.Mode+"/"+cfg.Autonomy)
	write(w, 200, aiView(cfg))
}

type chatIn struct {
	Message string `json:"message"`
}

// aiChat is a placeholder: it validates the message and answers that no AI is connected yet.
func (s *Server) aiChat(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	var in chatIn
	if !decode(w, r, &in) {
		return
	}
	if m := strings.TrimSpace(in.Message); m == "" || len(m) > 4000 {
		fail(w, 400, "message is required (max 4000 characters)")
		return
	}
	write(w, 200, map[string]any{"noop": true, "reply": ""})
}
