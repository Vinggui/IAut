package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/automation"
	"github.com/Vinggui/iaut/internal/store"
)

// RuleEngine is the automation engine as the API sees it.
type RuleEngine interface {
	Reload(ctx context.Context) error
	DryRun(g automation.Graph, trigger string) ([]automation.Step, error)
	History() []automation.Run
	SetAIGuard(func(context.Context, store.Rule, automation.Graph, func() error) error)
}

// SetRules enables the /rules endpoints (admin only: rules act with the kernel's authority).
func (s *Server) SetRules(e RuleEngine) *Server {
	s.engine = e
	e.SetAIGuard(s.guardAIRule)
	m := s.mux
	m.HandleFunc("GET /api/v1/rules", s.admin(s.listRules))
	m.HandleFunc("GET /api/v1/rule-folders", s.admin(s.listRuleFolders))
	m.HandleFunc("POST /api/v1/rule-folders", s.admin(s.createRuleFolder))
	m.HandleFunc("PATCH /api/v1/rule-folders/{id}", s.admin(s.renameRuleFolder))
	m.HandleFunc("DELETE /api/v1/rule-folders/{id}", s.admin(s.deleteRuleFolder))
	m.HandleFunc("PUT /api/v1/rules/{id}/folder", s.admin(s.setRuleFolder))
	m.HandleFunc("POST /api/v1/rules", s.admin(s.createRule))
	m.HandleFunc("PUT /api/v1/rules/{id}", s.admin(s.updateRule))
	m.HandleFunc("DELETE /api/v1/rules/{id}", s.admin(s.deleteRule))
	m.HandleFunc("POST /api/v1/rules/dry-run", s.admin(s.dryRun))
	m.HandleFunc("GET /api/v1/rules/runs", s.admin(s.ruleRuns))
	m.HandleFunc("POST /api/v1/rules/draft", s.admin(s.draftRule))
	return s
}

type ruleIn struct {
	Name    string          `json:"name"`
	Enabled bool            `json:"enabled"`
	Graph   json.RawMessage `json:"graph"`
}

// parseRule validates the request and returns a Rule ready to store.
func parseRule(w http.ResponseWriter, r *http.Request) (store.Rule, bool) {
	var in ruleIn
	if !decode(w, r, &in) {
		return store.Rule{}, false
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || len(name) > 80 {
		fail(w, 400, "name is required (max 80 characters)")
		return store.Rule{}, false
	}
	if _, err := automation.ParseGraph(in.Graph); err != nil {
		fail(w, 400, err.Error())
		return store.Rule{}, false
	}
	return store.Rule{Name: name, Enabled: in.Enabled, Graph: in.Graph}, true
}

func (s *Server) reloadRules(r *http.Request) {
	_ = s.engine.Reload(r.Context())
}

func (s *Server) listRules(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	l, err := s.st.ListRules(r.Context())
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	write(w, 200, l)
}

func (s *Server) createRule(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	rule, ok := parseRule(w, r)
	if !ok {
		return
	}
	rule.CreatedBy = p.User.ID
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	rule, err := s.st.CreateRule(r.Context(), rule)
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "rule.create", rule.ID, rule.Name)
	s.reloadRules(r)
	write(w, 201, rule)
}

func (s *Server) updateRule(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	rule, ok := parseRule(w, r)
	if !ok {
		return
	}
	rule.ID = r.PathValue("id")
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	if err := s.st.UpdateRule(r.Context(), rule); err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "rule.update", rule.ID, rule.Name)
	s.reloadRules(r)
	got, _ := s.st.GetRule(r.Context(), rule.ID)
	write(w, 200, got)
}

func (s *Server) deleteRule(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	id := r.PathValue("id")
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	if err := s.st.DeleteRule(r.Context(), id); err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "rule.delete", id, "")
	s.reloadRules(r)
	w.WriteHeader(204)
}

func (s *Server) dryRun(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	var in struct {
		Graph   automation.Graph `json:"graph"`
		Trigger string           `json:"trigger"`
	}
	if !decode(w, r, &in) {
		return
	}
	steps, err := s.engine.DryRun(in.Graph, in.Trigger)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	write(w, 200, steps)
}

func (s *Server) ruleRuns(w http.ResponseWriter, _ *http.Request, _ *auth.Principal) {
	h := s.engine.History()
	if h == nil {
		h = []automation.Run{}
	}
	write(w, 200, h)
}
