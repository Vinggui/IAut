package api

import (
	"bytes"
	"context"
	"errors"
	"fmt"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/automation"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

// checkAIRulePolicy is called under aiPolicyMu before activation or guarded execution.
func (s *Server) checkAIRulePolicy(ctx context.Context, p *auth.Principal, g automation.Graph) error {
	if s.hub == nil {
		return errors.New("device hub is unavailable")
	}
	if err := g.Validate(); err != nil {
		return err
	}
	zones, err := s.st.DeviceZones(ctx)
	if err != nil {
		return err
	}
	catalogue := make(map[string]draftDevice)
	for _, n := range g.Nodes {
		switch n.Type {
		case automation.TriggerTime:
			if (n.Data["time"] == "sunrise" || n.Data["time"] == "sunset") &&
				(n.Data["latitude"] == "" || n.Data["longitude"] == "") {
				return errors.New("AI-activated sunrise and sunset rules require a location")
			}
			continue
		case automation.ActDelay:
			continue
		case automation.TriggerState, automation.CondState, automation.CondIf, automation.ActCommand:
		default:
			return fmt.Errorf("AI-activated rules cannot use block %q", n.Type)
		}
		key, ioID := n.Data["device"], n.Data["io"]
		writable := n.Type == automation.ActCommand
		level := store.LevelRead
		if writable {
			level = store.LevelControl
		}
		if !p.Can(key, zones[key], level) {
			return errors.New("rule owner no longer has required device permissions")
		}
		d, ok := s.hub.Get(key)
		if !ok || !d.Online {
			return fmt.Errorf("rule device %q is unavailable", key)
		}
		entry := draftDevice{Key: d.Key}
		for _, io := range d.IOs {
			entry.IOs = append(entry.IOs, draftIO{ID: io.ID, Type: io.Type, Ranges: io.Ranges, Writable: io.Writable})
		}
		catalogue[key] = entry
		found := false
		for _, io := range d.IOs {
			if io.ID != ioID {
				continue
			}
			found = true
			if writable && !io.Writable {
				return fmt.Errorf("rule input %s / %s is not writable", key, ioID)
			}
			security := devices.NormalizeAISecurity(io.AISecurityLevel)
			levels, err := s.st.InputAISecurity(ctx, key)
			if err != nil {
				return err
			}
			if override, ok := levels[ioID]; ok {
				security = override
			}
			if (security != 1 && security != 2) || writable && security != 1 {
				return fmt.Errorf("AI activation requires Low writes and Low or Medium reads: %s / %s", key, ioID)
			}
			if writable {
				v := draftIO{ID: io.ID, Type: io.Type, Ranges: io.Ranges, Writable: io.Writable}
				if err := validateDraftCommandValue(v, n.Data["value"]); err != nil {
					return fmt.Errorf("rule input %s / %s: %w", key, ioID, err)
				}
			}
			break
		}
		if !found {
			return fmt.Errorf("rule input %s / %s is unavailable", key, ioID)
		}
	}
	list := make([]draftDevice, 0, len(catalogue))
	for _, d := range catalogue {
		list = append(list, d)
	}
	checked := g
	checked.Nodes = append([]automation.Node(nil), g.Nodes...)
	for i := range checked.Nodes {
		if checked.Nodes[i].Type == automation.ActDelay {
			data := make(map[string]string, len(checked.Nodes[i].Data))
			for key, value := range checked.Nodes[i].Data {
				if key != "amount" && key != "unit" {
					data[key] = value
				}
			}
			checked.Nodes[i].Data = data
		}
	}
	return validateRuleDraftGraph(checked, list)
}

// guardAIRule holds the policy lock through a write so policy changes cannot race it.
func (s *Server) guardAIRule(ctx context.Context, rule store.Rule, g automation.Graph, command func() error) error {
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	current, err := s.st.GetRule(ctx, rule.ID)
	if err != nil || !current.Enabled || !current.AIGuarded || current.CreatedBy != rule.CreatedBy || !bytes.Equal(current.Graph, rule.Graph) {
		return errors.New("AI-activated rule was changed, disabled, or deleted")
	}
	p, err := s.principalFor(ctx, rule.CreatedBy)
	if err != nil || p.User.Role != store.RoleAdmin {
		return errors.New("AI-activated rule owner is unavailable")
	}
	cfg, err := s.loadAI(ctx)
	if err != nil || (cfg.Mode != ai.ModeLocal && cfg.Mode != ai.ModeLocalProxy && cfg.Mode != ai.ModeExternal) ||
		(cfg.Autonomy != ai.AutonomyActuate && cfg.Autonomy != ai.AutonomyFull) {
		return errors.New("AI control is not enabled")
	}
	if err := s.checkAIRulePolicy(ctx, p, g); err != nil {
		return err
	}
	if command != nil {
		return command()
	}
	return nil
}
