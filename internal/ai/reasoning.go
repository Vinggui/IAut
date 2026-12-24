package ai

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/Vinggui/iaut/internal/gpuhistory"
)

var ErrHeavyUnavailable = errors.New("Heavy reasoning is unavailable. Confirm using the light model for this task")
var ErrReasoningConsent = errors.New("Heavy reasoning uses an external provider. Confirm sending this task and its context")

type reasoningKey struct{}
type Reasoning struct {
	Tier               string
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

func (m Model) generateRouted(ctx context.Context, c Config, prompt string, images []string) (string, error) {
	r := ReasoningFor(ctx)
	tier := r.Tier
	if tier == "heavy" {
		// Checking aliases sends no prompt or images and cannot execute device commands.
		check := Config{Mode: ModeExternal, Provider: Provider{Endpoint: c.Routing.Endpoint, Model: "heavy", APIKey: c.Routing.APIKey}}
		if err := m.Check(ctx, check); err != nil {
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			if !r.AllowLightFallback {
				return "", ErrHeavyUnavailable
			}
			tier = "light"
		}
	}
	if tier == "heavy" && c.Routing.HeavyExternal {
		if r.LocalOnly {
			if !r.AllowLightFallback {
				return "", ErrHeavyUnavailable
			}
			tier = "light"
		} else if !r.ExternalConsent {
			return "", ErrReasoningConsent
		}
	}
	content := []any{map[string]string{"type": "text", "text": prompt}}
	for _, image := range images {
		content = append(content, map[string]any{"type": "image_url", "image_url": map[string]string{"url": "data:image/jpeg;base64," + image}})
	}
	var out struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	var finish func(error)
	if tier == "light" || !c.Routing.HeavyExternal {
		finish = m.observe(ctx, "ollama", tier)
	}
	err := m.request(ctx, strings.TrimRight(c.Routing.Endpoint, "/")+"/chat/completions", c.Routing.APIKey, map[string]any{
		"model": tier, "messages": []any{map[string]any{"role": "user", "content": content}}, "stream": false,
		"temperature": 0.1, "response_format": map[string]string{"type": "json_object"},
	}, &out)
	if err == nil && (len(out.Choices) == 0 || strings.TrimSpace(out.Choices[0].Message.Content) == "") {
		err = errors.New("model returned an empty reply")
	}
	if finish != nil {
		finish(err)
	}
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		// Retry on light only after explicit per-task approval, never via LiteLLM fallbacks.
		if tier == "heavy" && r.AllowLightFallback {
			return m.generateLight(ctx, c, prompt, images)
		}
		if tier == "heavy" {
			return "", fmt.Errorf("%w: %s", ErrHeavyUnavailable, err)
		}
		return "", err
	}
	return out.Choices[0].Message.Content, nil
}

func (m Model) generateLight(ctx context.Context, c Config, prompt string, images []string) (string, error) {
	return m.generateRouted(WithLightFallback(ctx), c, prompt, images)
}
