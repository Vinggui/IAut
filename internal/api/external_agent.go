package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"time"

	"github.com/Vinggui/iaut/internal/agent"
	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
)

// The external agent is signed in with the main account holder's own plan, for their own use. Every
// request checks the signed-in account; other administrators are refused as well.

const (
	agentSettingKey  = "ai.agent"
	agentChatTime    = 10 * time.Minute
	minAgentMinutes  = 5
	maxAgentMinutes  = 60
	primaryAccountID = "user.primary"
)

var (
	errAgentAccount = errors.New("only the main account can use the External Agent")
	errAgentOff     = errors.New("the External Agent is turned off")
)

type externalAgentKey struct{}

type agentSettings struct {
	Enabled bool   `json:"enabled"`
	Agent   string `json:"agent"`
	Model   string `json:"model"`
	Minutes int    `json:"minutes"` // limit for one scan
}

type externalAgent struct {
	client   agent.Client
	settings agentSettings
	kind     agent.Kind
}

func (s *Server) isMainAccount(ctx context.Context, p *auth.Principal) (bool, error) {
	primary, err := s.st.Setting(ctx, primaryAccountID)
	return err == nil && primary != "" && p.User.ID == primary && p.IsAdmin(), err
}

func (s *Server) mainAccount(h principalHandler) http.HandlerFunc {
	return s.authed(func(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
		w.Header().Set("Cache-Control", "no-store")
		main, err := s.isMainAccount(r.Context(), p)
		if err != nil {
			fail(w, 500, "internal error")
			return
		}
		if !main {
			fail(w, 403, errAgentAccount.Error())
			return
		}
		h(w, r, p)
	})
}

func agentClient() agent.Client {
	return agent.Client{URL: os.Getenv("IAUT_AGENT_URL"), Key: os.Getenv("IAUT_AGENT_KEY")}
}

func (s *Server) loadAgentSettings(ctx context.Context) (agentSettings, error) {
	settings := agentSettings{Agent: agent.Kinds[0].ID, Model: agent.Kinds[0].Models[0].ID, Minutes: maxAgentMinutes}
	raw, err := s.st.Setting(ctx, agentSettingKey)
	if err != nil || raw == "" {
		return settings, err
	}
	return settings, json.Unmarshal([]byte(raw), &settings)
}

// externalAgent returns the agent for its owner, or an HTTP status and the reason for refusing.
func (s *Server) externalAgent(ctx context.Context, p *auth.Principal) (*externalAgent, int, error) {
	main, err := s.isMainAccount(ctx, p)
	if err != nil {
		return nil, 500, errors.New("internal error")
	}
	if !main {
		return nil, 403, errAgentAccount
	}
	settings, err := s.loadAgentSettings(ctx)
	if err != nil {
		return nil, 500, errors.New("could not load the External Agent's settings")
	}
	kind, known := agent.Find(settings.Agent)
	client := agentClient()
	if !settings.Enabled || !known || !client.Configured() {
		return nil, 409, errAgentOff
	}
	return &externalAgent{client: client, settings: settings, kind: kind}, 0, nil
}

func (a *externalAgent) limit() time.Duration {
	return time.Duration(a.settings.Minutes) * time.Minute
}

func (a *externalAgent) model() ai.ModelInfo {
	label := a.kind.Name
	if model, ok := a.kind.Model(a.settings.Model); ok {
		label += " (" + model.Label + ")"
	}
	return ai.ModelInfo{ID: ai.ExternalAgentModel, Label: label, External: true, ExternalAgent: a.kind.ID}
}

// chat answers one chat prompt. The agent only proposes: devices stay behind IAUT's own checks.
func (a *externalAgent) chat(ctx context.Context, prompt string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, min(agentChatTime, a.limit()))
	defer cancel()
	text, err := a.client.Run(ctx, agent.Task{Prompt: prompt, Model: a.settings.Model}, func(int) {})
	if errors.Is(err, context.DeadlineExceeded) {
		return "", errors.New("the External Agent did not answer in time")
	}
	return findAnswer(text, "reply"), err
}

// Run gives the agent a complete scan.
func (a *externalAgent) Run(ctx context.Context, task ai.RelayTask, progress func(string, int)) (ai.RelayResult, error) {
	progress("working", 0)
	text, err := a.client.Run(ctx, agent.Task{Prompt: task.Prompt, Images: task.Images, Model: a.settings.Model, File: task.File},
		func(runs int) { progress("working", runs) })
	return ai.RelayResult{Text: text}, err
}

type agentView struct {
	agentSettings
	Installed bool          `json:"installed"` // the deployment includes an agent container
	Agents    []agent.Kind  `json:"agents"`
	Status    *agent.Status `json:"status,omitempty"`
	Error     string        `json:"error,omitempty"`
}

func (s *Server) agentView(ctx context.Context, settings agentSettings) agentView {
	client := agentClient()
	out := agentView{agentSettings: settings, Installed: client.Configured(), Agents: agent.Kinds}
	if !out.Installed {
		return out
	}
	status, err := client.Status(ctx)
	if err == nil && status.Agent != settings.Agent {
		err = errors.New("the running container belongs to another agent")
	}
	if err != nil {
		out.Error = err.Error()
	} else {
		out.Status = &status
	}
	return out
}

func (s *Server) getAgent(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	settings, err := s.loadAgentSettings(r.Context())
	if err != nil {
		fail(w, 500, "could not load the External Agent's settings")
		return
	}
	write(w, 200, s.agentView(r.Context(), settings))
}

func (s *Server) putAgent(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in agentSettings
	if !decode(w, r, &in) {
		return
	}
	kind, ok := agent.Find(in.Agent)
	if ok {
		_, ok = kind.Model(in.Model)
	}
	if !ok || in.Minutes < minAgentMinutes || in.Minutes > maxAgentMinutes {
		fail(w, 400, "choose a listed agent and model, and a time limit from 5 to 60 minutes")
		return
	}
	raw, _ := json.Marshal(in)
	if err := s.st.SetSetting(r.Context(), agentSettingKey, string(raw)); err != nil {
		fail(w, 500, "internal error")
		return
	}
	if !in.Enabled {
		s.houseRelays.mu.Lock()
		if job := s.houseRelays.current; job != nil && job.in.Model == ai.ExternalAgentModel {
			job.cancel()
		}
		s.houseRelays.mu.Unlock()
	}
	state := "off"
	if in.Enabled {
		state = in.Agent + "/" + in.Model
	}
	s.st.Audit(r.Context(), p.User.ID, "ai.agent", "", state)
	write(w, 200, s.agentView(r.Context(), in))
}
