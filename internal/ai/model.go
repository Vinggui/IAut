package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
)

var ErrDisabled = errors.New("AI is disabled")

// Check verifies the selected model is advertised without sending home data or running inference.
func (m Model) Check(ctx context.Context, c Config) error {
	if c.Mode == ModeDisabled {
		return ErrDisabled
	}
	if c.Routing != nil && c.UsesLocal() {
		ids, err := m.modelIDs(ctx, c.Routing.Endpoint, c.Routing.APIKey)
		if err != nil {
			return err
		}
		tiers := false
		for _, id := range ids {
			if id == "light" || c.RouteModel != "" && id == c.RouteModel {
				return nil
			}
			tiers = tiers || id == "heavy"
		}
		// An endpoint without IAUT's aliases can use any listed model.
		if len(ids) > 0 && !tiers && c.RouteModel == "" {
			return nil
		}
		return errors.New("selected model is not available")
	}
	model := c.Provider.Model
	if c.UsesLocal() {
		model = c.Local.Model
	}
	if model == "" {
		return errors.New("select a model first")
	}
	if !c.UsesLocal() {
		// Also used for speech models, so this must not apply the chat catalogue's filter.
		if err := c.checkProviderKey(); err != nil {
			return err
		}
		ids, err := m.modelIDs(ctx, c.Provider.Endpoint, c.Provider.APIKey)
		if err != nil {
			return err
		}
		if !slices.Contains(ids, model) {
			return errors.New("selected model is not available")
		}
		return nil
	}
	models, err := m.Models(ctx, c)
	if err != nil {
		return err
	}
	if findModel(models, model) == nil {
		return errors.New("selected model is not available")
	}
	return nil
}

// Model only produces proposals. It never directly accesses devices or executes code.
type Model struct {
	Client           *http.Client
	Observe          func(context.Context, string, string) func(error)
	TranscriptionKey string
}

func (m Model) observe(ctx context.Context, source, model string) func(error) {
	if m.Observe != nil {
		return m.Observe(ctx, source, model)
	}
	return func(error) {}
}

func (m Model) client() *http.Client {
	if m.Client != nil {
		return m.Client
	}
	return &http.Client{Timeout: 120 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
}

type statusError int

func (e statusError) Error() string { return fmt.Sprintf("model endpoint returned HTTP %d", int(e)) }

func (m Model) request(ctx context.Context, endpoint, key string, body any, out any) error {
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := m.client().Do(req)
	if err != nil {
		return errors.New("model endpoint is unreachable or timed out")
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return statusError(resp.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(out); err != nil {
		return errors.New("model returned an invalid response")
	}
	return nil
}

// complete calls an OpenAI-compatible chat endpoint and returns its JSON reply.
func (m Model) complete(ctx context.Context, endpoint, key, model, prompt string, images []string) (string, error) {
	var content any = prompt
	if len(images) > 0 {
		parts := []any{map[string]any{"type": "text", "text": prompt}}
		for _, image := range images {
			parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]string{"url": "data:image/jpeg;base64," + image}})
		}
		content = parts
	}
	body := map[string]any{
		"model": model, "messages": []any{map[string]any{"role": "user", "content": content}}, "stream": false,
		"temperature": 0.1, "response_format": map[string]string{"type": "json_object"},
	}
	var out struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	url := strings.TrimRight(endpoint, "/") + "/chat/completions"
	err := m.request(ctx, url, key, body, &out)
	if err == statusError(http.StatusBadRequest) {
		// Several reasoning models accept only their default temperature.
		delete(body, "temperature")
		err = m.request(ctx, url, key, body, &out)
	}
	if err != nil {
		return "", err
	}
	if len(out.Choices) == 0 || strings.TrimSpace(out.Choices[0].Message.Content) == "" {
		return "", errors.New("model returned an empty reply")
	}
	return out.Choices[0].Message.Content, nil
}

func (m Model) Generate(ctx context.Context, c Config, prompt string) (string, error) {
	return m.GenerateVision(ctx, c, prompt, nil)
}

// GenerateVision sends a prompt, optionally with transient images, to the selected model.
// The caller must enforce media limits and obtain consent before using a provider.
func (m Model) GenerateVision(ctx context.Context, c Config, prompt string, images []string) (text string, err error) {
	if c.Mode == ModeDisabled {
		return "", ErrDisabled
	}
	if ReasoningFor(ctx).Model == ExternalAgentModel {
		return "", ErrModelUnavailable
	}
	if c.Routing != nil && c.UsesLocal() {
		return m.generateRouted(ctx, c, prompt, images)
	}
	r := ReasoningFor(ctx)
	if !c.UsesLocal() {
		model := c.Provider.Model
		if r.Model != "" {
			model = r.Model
		}
		if model == "" {
			return "", errors.New("select a provider model first")
		}
		if err := c.checkProviderKey(); err != nil {
			return "", err
		}
		return m.complete(ctx, c.Provider.Endpoint, c.Provider.APIKey, model, prompt, images)
	}
	model := c.Local.Model
	if r.Model != "" && !SameModel(r.Model, model) {
		models, err := m.Models(ctx, c)
		if err != nil {
			return "", err
		}
		selected := findModel(models, r.Model)
		switch {
		case selected == nil:
			return "", ErrModelUnavailable
		case !selected.External:
			model = selected.ID
		case r.LocalOnly: // keep the configured model
		case !r.ExternalConsent:
			return "", ErrReasoningConsent
		default:
			model = selected.ID
		}
	}
	if model == "" {
		return "", errors.New("select an installed Ollama model first")
	}
	finish := m.observe(ctx, "ollama", model)
	defer func() { finish(err) }()
	message := map[string]any{"role": "user", "content": prompt}
	window := 8192
	if len(images) > 0 {
		message["images"] = images
		window = 32768
	}
	var out struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	}
	if err := m.request(ctx, strings.TrimRight(c.Local.Endpoint, "/")+"/api/chat", "", map[string]any{
		"model": model, "messages": []any{message}, "stream": false, "think": false,
		"format": "json", "options": map[string]any{"num_ctx": window, "temperature": 0.1},
	}, &out); err != nil {
		return "", err
	}
	if strings.TrimSpace(out.Message.Content) == "" {
		return "", errors.New("model returned an empty reply")
	}
	return out.Message.Content, nil
}
