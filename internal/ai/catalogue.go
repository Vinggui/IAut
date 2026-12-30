package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// ExternalAgentModel is the reserved model ID of the main account's own agent. Only requests that check
// the account may use it; everything here treats it as unavailable.
const ExternalAgentModel = "external-agent"

// ErrModelUnavailable reports an explicitly selected model the endpoint does not offer.
var ErrModelUnavailable = errors.New("The selected model is not available from the configured AI endpoint")

// ModelInfo describes a selectable model. External means inference may leave this network.
type ModelInfo struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	External bool   `json:"external"`
	// Agent names the provider when the model can also work on uploaded files in its sandbox.
	Agent string `json:"agent,omitempty"`
	// ExternalAgent names the main account's own agent, which this package never calls.
	ExternalAgent string `json:"externalAgent,omitempty"`
	upstream      string // the name used by that provider
}

// notChatModel hides provider models that cannot answer a chat request.
var notChatModel = regexp.MustCompile(`(?i)(embed|whisper|transcri|(^|[-/])tts|dall-e|moderation|realtime|(^|[-/])(image|audio|sora|rerank))`)

// Models lists the chat models of the active endpoint without running inference.
func (m Model) Models(ctx context.Context, c Config) ([]ModelInfo, error) {
	if c.Mode == ModeDisabled {
		return nil, ErrDisabled
	}
	switch {
	case c.UsesLocal() && c.Routing != nil:
		return m.routedModels(ctx, *c.Routing)
	case c.UsesLocal():
		var out struct {
			Models []struct {
				Name       string `json:"name"`
				Model      string `json:"model"`
				RemoteHost string `json:"remote_host"`
			} `json:"models"`
		}
		if err := m.get(ctx, strings.TrimRight(c.Local.Endpoint, "/")+"/api/tags", "", &out); err != nil {
			return nil, err
		}
		models := []ModelInfo{}
		for _, v := range out.Models {
			id := v.Name
			if id == "" {
				id = v.Model
			}
			if id != "" && !notChatModel.MatchString(id) {
				models = append(models, ModelInfo{ID: id, Label: strings.TrimSuffix(id, ":latest"), External: v.RemoteHost != "" || ollamaCloud(id)})
			}
		}
		return models, nil
	}
	if err := c.checkProviderKey(); err != nil {
		return nil, err
	}
	ids, err := m.modelIDs(ctx, c.Provider.Endpoint, c.Provider.APIKey)
	if err != nil {
		return nil, err
	}
	models := []ModelInfo{}
	for _, id := range ids {
		if !notChatModel.MatchString(id) {
			models = append(models, c.ProviderModel(id))
		}
	}
	return models, nil
}

func (m Model) routedModels(ctx context.Context, r Routing) ([]ModelInfo, error) {
	ids, err := m.modelIDs(ctx, r.Endpoint, r.APIKey)
	if err != nil {
		return nil, err
	}
	var info struct {
		Data []struct {
			Name   string `json:"model_name"`
			Params struct {
				Model   string `json:"model"`
				APIBase string `json:"api_base"`
			} `json:"litellm_params"`
			Info struct {
				Mode string `json:"mode"`
			} `json:"model_info"`
		} `json:"data"`
	}
	// Details are LiteLLM-specific. A server without that route is a plain model server, so its
	// own address says where it runs. If details are merely withheld, assume external so that
	// nothing leaves the network without consent.
	unknownExternal := true
	if err := m.get(ctx, strings.TrimRight(r.Endpoint, "/")+"/model/info", r.APIKey, &info); err == availabilityError(http.StatusNotFound) {
		if u, err := url.Parse(r.Endpoint); err == nil {
			unknownExternal = !localHost(u.Hostname())
		}
	}
	models := []ModelInfo{}
	labels := map[string]int{}
	for _, id := range ids {
		model := ModelInfo{ID: id, Label: id, External: unknownExternal}
		chat, known := true, false
		for _, detail := range info.Data {
			if detail.Name != id {
				continue
			}
			if detail.Info.Mode != "" && detail.Info.Mode != "chat" && detail.Info.Mode != "completion" && detail.Info.Mode != "responses" {
				chat = false
			}
			external := routedExternal(detail.Params.Model, detail.Params.APIBase)
			agent, upstream := routedAgent(detail.Params.Model, detail.Params.APIBase)
			if known && (agent != model.Agent || upstream != model.upstream) {
				agent, upstream = "", ""
			}
			model.Agent, model.upstream = agent, upstream
			if !known {
				model.External = external
				if id == "light" || id == "heavy" {
					model.Label = detail.Params.Model
					if _, name, ok := strings.Cut(detail.Params.Model, "/"); ok {
						model.Label = name
					}
				}
			}
			// One LiteLLM name can balance across several deployments.
			model.External = model.External || external
			known = true
		}
		if r.Managed && id == "light" {
			model.External = false
		} else if r.Managed && id == "heavy" {
			model.External = r.HeavyExternal
		}
		if !model.External {
			model.Agent, model.upstream = "", ""
		}
		if !chat || !known && (id == "speech" || notChatModel.MatchString(id)) {
			continue
		}
		labels[model.Label]++
		models = append(models, model)
	}
	for i := range models {
		if labels[models[i].Label] > 1 {
			models[i].Label += " (" + models[i].ID + ")"
		}
	}
	return models, nil
}

func (m Model) modelIDs(ctx context.Context, endpoint, key string) ([]string, error) {
	var out struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := m.get(ctx, strings.TrimRight(endpoint, "/")+"/models", key, &out); err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(out.Data))
	for _, v := range out.Data {
		if v.ID != "" {
			ids = append(ids, v.ID)
		}
	}
	return ids, nil
}

type availabilityError int

func (e availabilityError) Error() string {
	return fmt.Sprintf("model availability check returned HTTP %d", int(e))
}

func (m Model) get(ctx context.Context, endpoint, key string, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return errors.New("invalid model endpoint")
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
		if providerAgent(endpoint) == AgentAnthropic {
			// Unlike its chat route, this provider's model list needs its native headers.
			req.Header.Del("Authorization")
			req.Header.Set("x-api-key", key)
			req.Header.Set("anthropic-version", anthropicVersion)
		}
	}
	res, err := m.client().Do(req)
	if err != nil {
		return errors.New("model endpoint is unreachable or timed out")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return availabilityError(res.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(out); err != nil {
		return errors.New("invalid model availability response")
	}
	return nil
}

// SameModel compares names, treating an untagged Ollama name as its latest tag.
func SameModel(a, b string) bool {
	return a == b || strings.TrimSuffix(a, ":latest") == strings.TrimSuffix(b, ":latest")
}

func findModel(models []ModelInfo, id string) *ModelInfo {
	for i := range models {
		if SameModel(models[i].ID, id) {
			return &models[i]
		}
	}
	return nil
}

func ollamaCloud(model string) bool {
	return strings.HasSuffix(model, "-cloud") || strings.HasSuffix(model, ":cloud")
}

func routedExternal(model, base string) bool {
	if ollamaCloud(model) {
		return true
	}
	if base != "" {
		u, err := url.Parse(base)
		return err != nil || !localHost(u.Hostname())
	}
	switch provider, _, _ := strings.Cut(model, "/"); provider {
	case "ollama", "ollama_chat", "lm_studio", "llamafile":
		return false
	}
	return true
}

func localHost(host string) bool {
	if ip := net.ParseIP(host); ip != nil {
		return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	if host == "" {
		return false
	}
	// Single-label names resolve only through local or container DNS.
	if !strings.Contains(host, ".") {
		return true
	}
	for _, suffix := range []string{".local", ".lan", ".internal", ".home.arpa", ".localhost"} {
		if strings.HasSuffix(host, suffix) {
			return true
		}
	}
	return false
}
