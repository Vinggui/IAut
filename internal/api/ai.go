package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

const aiSettingKey = "ai.config"

// InitAI seeds first-install defaults; subsequent changes belong to the settings API.
func InitAI(ctx context.Context, st *store.Store, cfg ai.Config) error {
	cfg.Normalize()
	if err := cfg.Validate(); err != nil {
		return err
	}
	raw, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	return st.InitSetting(ctx, aiSettingKey, string(raw))
}

func (s *Server) registerAI() {
	s.mux.HandleFunc("GET /api/v1/ai/config", s.admin(s.getAI))
	s.mux.HandleFunc("PUT /api/v1/ai/config", s.admin(s.putAI))
	s.mux.HandleFunc("GET /api/v1/ai/models", s.aiMember(s.aiModels))
	s.mux.HandleFunc("GET /api/v1/ai/agent", s.mainAccount(s.getAgent))
	s.mux.HandleFunc("PUT /api/v1/ai/agent", s.mainAccount(s.putAgent))
	s.mux.HandleFunc("POST /api/v1/ai/chat", s.aiMember(s.aiChat))
	s.mux.HandleFunc("GET /api/v1/me/ai-memory", s.aiMember(s.getAIMemory))
	s.mux.HandleFunc("PUT /api/v1/me/ai-memory", s.aiMember(s.putAIMemory))
	s.mux.HandleFunc("DELETE /api/v1/me/ai-memory", s.aiMember(s.deleteAIMemory))
	s.mux.HandleFunc("POST /api/v1/ai/test", s.admin(s.testAI))
	s.mux.HandleFunc("POST /api/v1/ai/voice/test", s.admin(s.testVoice))
	s.mux.HandleFunc("GET /api/v1/ai/status", s.aiMember(s.aiStatus))
	s.mux.HandleFunc("GET /api/v1/ai/sequences/{id}", s.aiMember(s.sequenceStatus))
	s.mux.HandleFunc("DELETE /api/v1/ai/sequences/{id}", s.aiMember(s.sequenceStatus))
	s.registerMessaging()
}

func (s *Server) aiMember(h principalHandler) http.HandlerFunc {
	return s.authed(func(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
		if p.User.Role != store.RoleAdmin && p.User.Role != store.RoleUser {
			fail(w, 403, "AI chat is not available to guests")
			return
		}
		h(w, r, p)
	})
}

func (s *Server) aiStatus(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	cfg, err := s.loadAI(r.Context())
	if err != nil {
		fail(w, 500, "could not load AI settings")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if cfg.Mode == ai.ModeDisabled {
		write(w, 200, map[string]any{"enabled": false, "connected": false})
		return
	}
	err = (ai.Model{}).Check(r.Context(), cfg)
	out := map[string]any{"enabled": true, "connected": err == nil}
	if err != nil {
		out["error"] = err.Error()
	}
	write(w, 200, out)
}

// aiModels lists selectable models by name and location, never endpoints or keys.
func (s *Server) aiModels(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	cfg, err := s.loadAI(r.Context())
	if err != nil {
		fail(w, 500, "could not load AI settings")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if cfg.Mode == ai.ModeDisabled {
		write(w, 200, map[string]any{"models": []ai.ModelInfo{}, "default": "", "houseDefault": "", "automatic": false})
		return
	}
	models, err := (ai.Model{}).Models(r.Context(), cfg)
	configured := cfg.Provider.Model
	routed := cfg.Routing != nil && cfg.UsesLocal()
	if routed {
		configured = cfg.RouteModel
	} else if cfg.UsesLocal() {
		configured = cfg.Local.Model
	}
	// Some providers do not publish a catalogue; their configured model still works.
	if err != nil && (cfg.UsesLocal() || configured == "") {
		fail(w, 502, err.Error())
		return
	}
	has := func(id string) string {
		for _, model := range models {
			if id != "" && ai.SameModel(model.ID, id) {
				return model.ID
			}
		}
		return ""
	}
	if configured != "" && has(configured) == "" && !cfg.UsesLocal() {
		models = append([]ai.ModelInfo{cfg.ProviderModel(configured)}, models...)
	}
	chosen, house := has(configured), has(configured)
	automatic := routed && has("light") != "" && has("heavy") != ""
	if routed && chosen == "" {
		chosen = has("light")
		if house = has("heavy"); house == "" {
			house = chosen
		}
	}
	if chosen == "" {
		for _, model := range models {
			if !model.External || chosen == "" {
				chosen = model.ID
				if !model.External {
					break
				}
			}
		}
	}
	if house == "" {
		house = chosen
	}
	// Listed after choosing the defaults, which every account and Telegram share.
	if external, _, err := s.externalAgent(r.Context(), p); err == nil {
		models = append(models, external.model())
	}
	write(w, 200, map[string]any{"models": models, "default": chosen, "houseDefault": house, "automatic": automatic})
}

func managedRouting() *ai.Routing {
	endpoint := os.Getenv("IAUT_LITELLM_URL")
	if endpoint == "" {
		return nil
	}
	return &ai.Routing{Endpoint: endpoint, APIKey: os.Getenv("IAUT_LITELLM_KEY"), HeavyExternal: os.Getenv("IAUT_HEAVY_EXTERNAL") == "true", Managed: true}
}

func (s *Server) loadAI(ctx context.Context) (ai.Config, error) {
	cfg := ai.Default()
	raw, err := s.st.Setting(ctx, aiSettingKey)
	if err != nil {
		return cfg, err
	}
	if raw != "" {
		if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
			return cfg, err
		}
		cfg.Normalize()
	}
	cfg.ApplyRouting(managedRouting())
	if model := strings.TrimSpace(os.Getenv("IAUT_TRANSCRIPTION_MODEL")); model != "" {
		if cfg.Routing == nil || cfg.Routing.Endpoint == "" {
			return cfg, errors.New("LiteLLM speech routing requires IAUT_LITELLM_URL")
		}
		cfg.Messaging.TranscriptionURL = strings.TrimRight(cfg.Routing.Endpoint, "/") + "/audio/transcriptions"
		cfg.Messaging.TranscriptionModel = model
	}
	return cfg, nil
}

func (s *Server) speechModel(cfg ai.Config) ai.Model {
	model := s.aiModel()
	if cfg.Routing != nil && cfg.Messaging.TranscriptionURL == strings.TrimRight(cfg.Routing.Endpoint, "/")+"/audio/transcriptions" {
		model.TranscriptionKey = cfg.Routing.APIKey
	}
	return model
}

type aiLocalOut struct {
	Endpoint string `json:"endpoint"`
	Model    string `json:"model"`
	Kind     string `json:"kind"`
	HasKey   bool   `json:"hasKey"`
}

type aiProviderOut struct {
	Name     string `json:"name"`
	Endpoint string `json:"endpoint"`
	Model    string `json:"model"`
	HasKey   bool   `json:"hasKey"`
}

type aiOut struct {
	Reasoning  *ai.Routing   `json:"reasoning,omitempty"`
	RouteModel string        `json:"routeModel"`
	Mode       string        `json:"mode"`
	Autonomy   string        `json:"autonomy"`
	Local      aiLocalOut    `json:"local"`
	Provider   aiProviderOut `json:"provider"`
	// Connection health is tested explicitly, never inferred from saved settings.
	LocalConfigured bool         `json:"localConfigured"`
	Connected       bool         `json:"connected"`
	Messaging       messagingOut `json:"messaging"`
}

type messagingOut struct {
	TelegramEnabled          bool   `json:"telegramEnabled"`
	HasTelegramToken         bool   `json:"hasTelegramToken"`
	TelegramHistoryExchanges int    `json:"telegramHistoryExchanges"`
	TelegramHistoryHours     int    `json:"telegramHistoryHours"`
	TranscriptionURL         string `json:"transcriptionUrl"`
	TranscriptionModel       string `json:"transcriptionModel"`
}

func aiView(c ai.Config) aiOut {
	kind := c.Local.Kind
	if kind == "" {
		kind = ai.KindOllama
	}
	return aiOut{
		Mode: c.Mode, Autonomy: c.Autonomy, RouteModel: c.RouteModel,
		Local:           aiLocalOut{Endpoint: c.Local.Endpoint, Model: c.Local.Model, Kind: kind, HasKey: c.Local.APIKey != ""},
		Reasoning:       c.Routing,
		Provider:        aiProviderOut{Name: c.Provider.Name, Endpoint: c.Provider.Endpoint, Model: c.Provider.Model, HasKey: c.Provider.APIKey != ""},
		LocalConfigured: c.LocalConfigured(),
		Messaging: messagingOut{TelegramEnabled: c.Messaging.TelegramEnabled, HasTelegramToken: c.Messaging.TelegramToken != "",
			TelegramHistoryExchanges: c.Messaging.HistoryExchanges(), TelegramHistoryHours: c.Messaging.HistoryHours(),
			TranscriptionURL: c.Messaging.TranscriptionURL, TranscriptionModel: c.Messaging.TranscriptionModel},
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
	ClearKey           bool `json:"clearKey"`
	ClearLocalKey      bool `json:"clearLocalKey"`
	ClearTelegramToken bool `json:"clearTelegramToken"`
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
	if cfg.Messaging.TelegramHistoryExchanges == nil {
		cfg.Messaging.TelegramHistoryExchanges = old.Messaging.TelegramHistoryExchanges
	}
	if cfg.Messaging.TelegramHistoryHours == nil {
		cfg.Messaging.TelegramHistoryHours = old.Messaging.TelegramHistoryHours
	}
	cfg.Normalize()
	// A blank key means "keep the stored one"; the key is never sent back to the browser.
	switch {
	case in.ClearKey:
		cfg.Provider.APIKey = ""
	case cfg.Provider.APIKey == "":
		cfg.Provider.APIKey = old.Provider.APIKey
	}
	if in.ClearLocalKey {
		cfg.Local.APIKey = ""
	} else if cfg.Local.APIKey == "" {
		cfg.Local.APIKey = old.Local.APIKey
	}
	cfg.ApplyRouting(managedRouting())
	if in.ClearTelegramToken {
		cfg.Messaging.TelegramToken = ""
	} else if cfg.Messaging.TelegramToken == "" {
		cfg.Messaging.TelegramToken = old.Messaging.TelegramToken
	}
	if err := cfg.Validate(); err != nil {
		fail(w, 400, err.Error())
		return
	}
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	raw, _ := json.Marshal(cfg)
	if err := s.st.SetSetting(r.Context(), aiSettingKey, string(raw)); err != nil {
		fail(w, 500, "internal error")
		return
	}
	s.workflow.mu.Lock()
	s.workflow.pending = nil
	if cfg.Messaging.TelegramToken != old.Messaging.TelegramToken || !cfg.Messaging.TelegramEnabled {
		s.botLinks = nil
	}
	s.workflow.mu.Unlock()
	s.workflow.clearTelegramHistory(func(string, *telegramConversation) bool { return true })
	s.st.Audit(r.Context(), p.User.ID, "ai.config", "", cfg.Mode+"/"+cfg.Autonomy)
	write(w, 200, aiView(cfg))
}

type chatIn struct {
	Model              string             `json:"model,omitempty"`
	Reasoning          string             `json:"reasoning,omitempty"`
	AllowLightFallback bool               `json:"allowLightFallback,omitempty"`
	ExternalConsent    bool               `json:"externalConsent,omitempty"`
	Message            string             `json:"message"`
	History            []ruleEditorTurn   `json:"history,omitempty"`
	Confirmation       string             `json:"confirmation,omitempty"`
	SaveConfirmation   string             `json:"saveConfirmation,omitempty"`
	DenyConfirmation   string             `json:"denyConfirmation,omitempty"`
	RuleEditor         *ruleEditorContext `json:"ruleEditor,omitempty"`
	Language           *string            `json:"language,omitempty"`
}

func (s *Server) aiChat(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in chatIn
	if !decode(w, r, &in) {
		return
	}
	if in.Reasoning != "" && in.Reasoning != "light" && in.Reasoning != "heavy" {
		fail(w, 400, "reasoning must be light or heavy")
		return
	}
	if len(in.Model) > 400 || in.Model != "" && in.Reasoning != "" {
		fail(w, 400, "choose a valid model or a reasoning tier, not both")
		return
	}
	if in.Model == ai.ExternalAgentModel {
		external, status, err := s.externalAgent(r.Context(), p)
		if err == nil && !in.ExternalConsent {
			status, err = 422, ai.ErrReasoningConsent
		}
		if err != nil {
			fail(w, status, err.Error())
			return
		}
		// Anything that must stay on a local model, such as rule drafts, falls back to the usual ones.
		in.Model = ""
		r = r.WithContext(context.WithValue(r.Context(), externalAgentKey{}, external))
	}
	r = r.WithContext(ai.WithReasoning(r.Context(), ai.Reasoning{Model: in.Model, Tier: in.Reasoning, TierRequested: in.Reasoning != "", AllowLightFallback: in.AllowLightFallback, ExternalConsent: in.ExternalConsent}))
	if in.Language != nil {
		if *in.Language != "" && !validChatLanguage(*in.Language) {
			fail(w, 400, "invalid chat language")
			return
		}
		r = r.WithContext(context.WithValue(r.Context(), chatLanguageKey{}, *in.Language))
	}
	if (in.Confirmation != "" && in.SaveConfirmation != "") ||
		(in.DenyConfirmation != "" && (in.Confirmation != "" || in.SaveConfirmation != "")) ||
		((in.Confirmation != "" || in.SaveConfirmation != "" || in.DenyConfirmation != "") && (strings.TrimSpace(in.Message) != "" || len(in.History) != 0)) {
		fail(w, 400, "choose one chat action")
		return
	}
	if len(in.History) > 8 || (in.RuleEditor != nil && len(in.History) != 0) {
		fail(w, 400, "invalid chat history")
		return
	}
	for _, turn := range in.History {
		if (turn.Role != "user" && turn.Role != "assistant") || strings.TrimSpace(turn.Text) == "" || len(turn.Text) > 2000 {
			fail(w, 400, "invalid chat history")
			return
		}
	}
	if m := strings.TrimSpace(in.Message); in.Confirmation == "" && in.SaveConfirmation == "" && in.DenyConfirmation == "" && (m == "" || len(m) > 4000) {
		fail(w, 400, "message is required (max 4000 characters)")
		return
	}
	if in.RuleEditor != nil {
		w.Header().Set("Cache-Control", "no-store")
		if p.User.Role != store.RoleAdmin {
			fail(w, 403, "rule editing requires an administrator")
			return
		}
		if in.Confirmation != "" || in.SaveConfirmation != "" || in.DenyConfirmation != "" {
			fail(w, 400, "rule editing cannot include a confirmation")
			return
		}
		draft, status, err := s.generateRuleDraftWithContext(r.Context(), p, in.Message, in.RuleEditor)
		if err != nil {
			fail(w, status, err.Error())
			return
		}
		reply := draft.Reply
		if draft.Clarification != "" {
			reply = draft.Clarification
		} else if reply == "" {
			reply = "Rule draft updated. Review the unsaved changes in the editor."
		}
		write(w, 200, aiReply{Reply: reply, RuleDraft: &draft, Language: draft.Language})
		return
	}
	if in.DenyConfirmation != "" {
		if err := s.denyAI(p.User.ID, "web:"+p.TokenID, in.DenyConfirmation); err != nil {
			fail(w, 422, err.Error())
			return
		}
		s.st.Audit(r.Context(), p.User.ID, "ai.denied", "", "web:"+p.TokenID)
		write(w, 200, aiReply{Reply: "Request denied."})
		return
	}
	token, key, ip := bearer(r), r.Header.Get(DeviceHeader), clientIP(r)
	check := sequenceAuth(func(ctx context.Context) (*auth.Principal, error) {
		if key != "" {
			if _, err := s.au.VerifyDevice(ctx, key, ip); err != nil {
				return nil, err
			}
		}
		current, err := s.au.Authenticate(ctx, token)
		if err != nil {
			return nil, err
		}
		if current.User.Role != store.RoleAdmin && current.User.Role != store.RoleUser {
			return nil, auth.ErrUnauthenticated
		}
		return current, nil
	})
	ctx := context.WithValue(r.Context(), sequenceAuthKey{}, check)
	if len(in.History) != 0 {
		ctx = context.WithValue(ctx, webChatHistoryKey{}, in.History)
	}
	if in.SaveConfirmation != "" {
		ctx = context.WithValue(ctx, saveRuleKey{}, true)
		in.Confirmation = in.SaveConfirmation
	}
	result, err := s.runAI(ctx, p.User.ID, "web:"+p.TokenID, in.Message, in.Confirmation)
	if err != nil {
		fail(w, 422, err.Error())
		return
	}
	write(w, 200, result)
}

func (s *Server) testVoice(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	w.Header().Set("Cache-Control", "no-store")
	cfg, err := s.loadAI(r.Context())
	if err != nil {
		fail(w, 500, "could not load AI settings")
		return
	}
	if cfg.Mode == ai.ModeDisabled || !cfg.Messaging.TelegramEnabled {
		fail(w, 409, "save enabled AI and a messaging bot first")
		return
	}
	if err := s.speechModel(cfg).CheckTranscription(r.Context(), cfg.Messaging.TranscriptionURL, cfg.Messaging.TranscriptionModel); err != nil {
		fail(w, 502, err.Error())
		return
	}
	write(w, 200, map[string]bool{"connected": true})
}

func (s *Server) testAI(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	cfg, err := s.loadAI(r.Context())
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	_, err = s.generateAI(withGPUTrigger(r.Context(), "connection_test"), cfg, `Return only JSON {"reply":"Connected","actions":[]}`)
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	write(w, 200, map[string]bool{"connected": true})
}
