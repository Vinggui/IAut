package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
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
		return m.Check(ctx, Config{Mode: ModeExternal, Provider: Provider{Endpoint: c.Routing.Endpoint, Model: "light", APIKey: c.Routing.APIKey}})
	}
	endpoint, model, key := c.Provider.Endpoint, c.Provider.Model, c.Provider.APIKey
	suffix := "/models"
	if c.UsesLocal() {
		endpoint, model, key, suffix = c.Local.Endpoint, c.Local.Model, "", "/api/tags"
	}
	if model == "" {
		return errors.New("select a model first")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(endpoint, "/")+suffix, nil)
	if err != nil {
		return errors.New("invalid model endpoint")
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := m.client().Do(req)
	if err != nil {
		return errors.New("model endpoint is unreachable or timed out")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("model availability check returned HTTP %d", res.StatusCode)
	}
	var out struct {
		Models []struct {
			Name  string `json:"name"`
			Model string `json:"model"`
		} `json:"models"`
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&out); err != nil {
		return errors.New("invalid model availability response")
	}
	if c.UsesLocal() {
		for _, v := range out.Models {
			if v.Name == model || v.Model == model || !strings.Contains(model, ":") && (v.Name == model+":latest" || v.Model == model+":latest") {
				return nil
			}
		}
	} else {
		for _, v := range out.Data {
			if v.ID == model {
				return nil
			}
		}
	}
	return errors.New("selected model is not available")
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
		return fmt.Errorf("model endpoint returned HTTP %d", resp.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(out); err != nil {
		return errors.New("model returned an invalid response")
	}
	return nil
}

func (m Model) Generate(ctx context.Context, c Config, prompt string) (text string, err error) {
	if c.Mode == ModeDisabled {
		return "", ErrDisabled
	}
	if c.Routing != nil && c.UsesLocal() {
		return m.generateRouted(ctx, c, prompt, nil)
	}

	messages := []map[string]string{{"role": "user", "content": prompt}}
	if c.UsesLocal() {
		if c.Local.Model == "" {
			return "", errors.New("select an installed Ollama model first")
		}
		finish := m.observe(ctx, "ollama", c.Local.Model)
		defer func() { finish(err) }()
		var out struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		}
		err := m.request(ctx, strings.TrimRight(c.Local.Endpoint, "/")+"/api/chat", "", map[string]any{
			"model": c.Local.Model, "messages": messages, "stream": false, "think": false,
			"format": "json", "options": map[string]any{"num_ctx": 8192, "temperature": 0.1},
		}, &out)
		// Local+proxy never silently sends a private conversation to an external provider.
		if err != nil {
			return "", err
		}
		if strings.TrimSpace(out.Message.Content) == "" {
			return "", errors.New("model returned an empty reply")
		}
		return out.Message.Content, nil
	}
	if c.Provider.Model == "" {
		return "", errors.New("select a provider model first")
	}
	var out struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := m.request(ctx, strings.TrimRight(c.Provider.Endpoint, "/")+"/chat/completions", c.Provider.APIKey, map[string]any{
		"model": c.Provider.Model, "messages": messages, "temperature": 0.1,
		"response_format": map[string]string{"type": "json_object"},
	}, &out); err != nil {
		return "", err
	}
	if len(out.Choices) == 0 || strings.TrimSpace(out.Choices[0].Message.Content) == "" {
		return "", errors.New("model returned an empty reply")
	}
	return out.Choices[0].Message.Content, nil
}

// GenerateVision sends transient image frames with a prompt to the selected model.
// The caller must enforce media limits and obtain consent before using a provider.
func (m Model) GenerateVision(ctx context.Context, c Config, prompt string, images []string) (text string, err error) {
	if len(images) == 0 {
		return m.Generate(ctx, c, prompt)
	}
	if c.Mode == ModeDisabled {
		return "", ErrDisabled
	}
	if c.Routing != nil && c.UsesLocal() {
		return m.generateRouted(ctx, c, prompt, images)
	}
	if c.UsesLocal() {
		if c.Local.Model == "" {
			return "", errors.New("select an installed Ollama vision model first")
		}
		finish := m.observe(ctx, "ollama", c.Local.Model)
		defer func() { finish(err) }()
		var out struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		}
		err := m.request(ctx, strings.TrimRight(c.Local.Endpoint, "/")+"/api/chat", "", map[string]any{
			"model": c.Local.Model, "messages": []any{map[string]any{"role": "user", "content": prompt, "images": images}},
			"stream": false, "think": false, "format": "json", "options": map[string]any{"num_ctx": 8192, "temperature": 0.1},
		}, &out)
		if err != nil {
			return "", err
		}
		if strings.TrimSpace(out.Message.Content) == "" {
			return "", errors.New("model returned an empty reply")
		}
		return out.Message.Content, nil
	}
	if c.Provider.Model == "" {
		return "", errors.New("select a provider vision model first")
	}
	content := []any{map[string]any{"type": "text", "text": prompt}}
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
	if err := m.request(ctx, strings.TrimRight(c.Provider.Endpoint, "/")+"/chat/completions", c.Provider.APIKey, map[string]any{
		"model": c.Provider.Model, "messages": []any{map[string]any{"role": "user", "content": content}},
		"temperature": 0.1, "response_format": map[string]string{"type": "json_object"},
	}, &out); err != nil {
		return "", err
	}
	if len(out.Choices) == 0 || strings.TrimSpace(out.Choices[0].Message.Content) == "" {
		return "", errors.New("model returned an empty reply")
	}
	return out.Choices[0].Message.Content, nil
}
