package ai

import (
	"context"
	"errors"
	"fmt"
	"regexp"

	"github.com/Vinggui/iaut/internal/gpuhistory"
)

var ErrHeavyUnavailable = errors.New("Heavy reasoning is unavailable. Confirm using the light model for this task")
var ErrReasoningConsent = errors.New("The selected model uses an external provider. Confirm sending this task and its context")

type reasoningKey struct{}
type Reasoning struct {
	Model              string // explicit model ID; empty uses the configured default
	Tier               string
	TierRequested      bool // the user asked for this tier, so it overrides the default model
	AllowLightFallback bool
	ExternalConsent    bool
	LocalOnly          bool
	forceLight         bool
}

var complexTask = regexp.MustCompile(`(?i)\b(build|create|design|generate|implement|develop|rebuild|criar|construir|gerar|implementar)\b.{0,120}\b(driver|3d|house|architecture|software|casa|arquitetura)\b`)

func ForTask(ctx context.Context, message string) context.Context {
	r, _ := ctx.Value(reasoningKey{}).(Reasoning)
	if r.Tier == "" && complexTask.MatchString(message) {
		r.Tier = "heavy"
	}
	return WithReasoning(ctx, r)
}

func WithReasoning(ctx context.Context, r Reasoning) context.Context {
	return context.WithValue(ctx, reasoningKey{}, r)
}

func WithLightFallback(ctx context.Context) context.Context {
	return WithReasoning(ctx, Reasoning{Tier: "light", forceLight: true})
}

func ReasoningFor(ctx context.Context) Reasoning {
	r, _ := ctx.Value(reasoningKey{}).(Reasoning)
	if r.forceLight {
		r.Tier = "light"
		return r
	}
	if r.Tier == "" {
		r.Tier = "light"
	}
	switch gpuhistory.Trigger(ctx) {
	case "house_proposal", "rule_editor":
		if !r.forceLight {
			r.Tier = "heavy"
		}
	}
	return r
}

// route selects a model without sending any prompt, applying consent and local-only policy.
func (m Model) route(ctx context.Context, c Config, r Reasoning) (ModelInfo, error) {
	models, err := m.routedModels(ctx, *c.Routing)
	if err != nil {
		if ctx.Err() != nil {
			return ModelInfo{}, ctx.Err()
		}
		if r.Tier == "heavy" && r.Model == "" {
			return ModelInfo{}, ErrHeavyUnavailable
		}
		return ModelInfo{}, err
	}
	allow := func(model ModelInfo) (ModelInfo, error) {
		if model.External && !r.ExternalConsent {
			return ModelInfo{}, ErrReasoningConsent
		}
		return model, nil
	}
	want := r.Model
	if want == "" && !r.TierRequested && !r.forceLight {
		want = c.RouteModel
	}
	if want != "" {
		selected := findModel(models, want)
		if selected == nil {
			return ModelInfo{}, ErrModelUnavailable
		}
		// Local-only tasks never use an external selection; they continue with a local alias.
		if !selected.External || !r.LocalOnly {
			return allow(*selected)
		}
	}
	light, heavy := findModel(models, "light"), findModel(models, "heavy")
	if light == nil && heavy == nil {
		for _, model := range models {
			if !model.External {
				return model, nil
			}
		}
		if r.LocalOnly || len(models) == 0 {
			return ModelInfo{}, errors.New("no local model is available from the configured AI endpoint")
		}
		return allow(models[0])
	}
	if r.Tier == "heavy" {
		if heavy != nil && (!heavy.External || !r.LocalOnly) {
			return allow(*heavy)
		}
		if !r.AllowLightFallback {
			return ModelInfo{}, ErrHeavyUnavailable
		}
	}
	if light == nil {
		return ModelInfo{}, ErrModelUnavailable
	}
	if light.External && r.LocalOnly {
		return ModelInfo{}, errors.New("this task requires a local model")
	}
	return allow(*light)
}

func (m Model) generateRouted(ctx context.Context, c Config, prompt string, images []string) (string, error) {
	r := ReasoningFor(ctx)
	model, err := m.route(ctx, c, r)
	if err != nil {
		return "", err
	}
	finish := func(error) {}
	if !model.External {
		finish = m.observe(ctx, "ollama", model.Label)
	}
	text, err := m.complete(ctx, c.Routing.Endpoint, c.Routing.APIKey, model.ID, prompt, images)
	finish(err)
	if err == nil {
		return text, nil
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if model.ID == "heavy" && r.Model == "" {
		// Retry on light only after explicit per-task approval, never via LiteLLM fallbacks.
		if r.AllowLightFallback {
			return m.generateRouted(WithLightFallback(ctx), c, prompt, images)
		}
		return "", fmt.Errorf("%w: %s", ErrHeavyUnavailable, err)
	}
	return "", err
}
