package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Hosted agents run code in the provider's own sandbox, so they can open files such as 3D scans
// that a chat request cannot carry.
const (
	AgentOpenAI    = "openai"
	AgentAnthropic = "anthropic"

	anthropicVersion = "2026-10-21"
	maxRelayTurns    = 20
)

var ErrNoHostedAgent = errors.New("The selected model cannot receive files. Choose an OpenAI or Anthropic model, directly or through LiteLLM")

var openAIName = regexp.MustCompile(`^(gpt-|chatgpt-|o\d)`)

// Pauses between status checks; a variable so tests need not wait.
var relayPoll = 3 * time.Second

// RelayTask is one self-contained job for a hosted agent.
type RelayTask struct {
	Prompt string
	Images []string // base64 JPEG
	File   *os.File // a ZIP archive
	Name   string
}

type RelayResult struct {
	Text string
	// Leftover reports that the provider did not confirm deleting the uploaded file.
	Leftover bool
}

// RelayTarget is a hosted agent reachable with the current configuration.
type RelayTarget struct {
	Agent   string
	base    string
	key     string
	model   string
	proxied bool
	client  *http.Client
}

// providerAgent recognizes the official endpoints; look-alike servers do not offer the file and
// sandbox routes.
func providerAgent(endpoint string) string {
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" {
		return ""
	}
	switch host := strings.ToLower(u.Hostname()); {
	case host == "api.openai.com" || strings.HasSuffix(host, ".api.openai.com"):
		return AgentOpenAI
	case host == "api.anthropic.com":
		return AgentAnthropic
	}
	return ""
}

// ProviderModel describes a model of the configured external provider.
func (c Config) ProviderModel(id string) ModelInfo {
	return ModelInfo{ID: id, Label: id, External: true, Agent: providerAgent(c.Provider.Endpoint), upstream: id}
}

// routedAgent returns the hosted agent behind a LiteLLM deployment and its name there.
func routedAgent(model, base string) (agent, upstream string) {
	provider, name, prefixed := strings.Cut(model, "/")
	switch {
	case prefixed && (provider == AgentOpenAI || provider == AgentAnthropic):
		agent = provider
	case prefixed:
		return "", ""
	case strings.HasPrefix(model, "claude"):
		agent, name = AgentAnthropic, model
	case openAIName.MatchString(model):
		agent, name = AgentOpenAI, model
	}
	if base != "" && providerAgent(base) != agent {
		return "", ""
	}
	return agent, name
}

// RelayTarget resolves a model without sending anything about the task.
func (m Model) RelayTarget(ctx context.Context, c Config, id string) (RelayTarget, error) {
	if c.Mode == ModeDisabled {
		return RelayTarget{}, ErrDisabled
	}
	if c.UsesProvider() {
		// The provider itself rejects unknown models, so an unpublished catalogue is no obstacle.
		model := c.ProviderModel(id)
		if model.Agent == "" {
			return RelayTarget{}, ErrNoHostedAgent
		}
		if err := c.checkProviderKey(); err != nil {
			return RelayTarget{}, err
		}
		return RelayTarget{Agent: model.Agent, base: strings.TrimRight(c.Provider.Endpoint, "/"), key: c.Provider.APIKey, model: id, client: m.client()}, nil
	}
	if c.Routing == nil {
		return RelayTarget{}, ErrNoHostedAgent
	}
	models, err := m.routedModels(ctx, *c.Routing)
	if err != nil {
		return RelayTarget{}, err
	}
	model := findModel(models, id)
	if model == nil {
		return RelayTarget{}, ErrModelUnavailable
	}
	if model.Agent == "" {
		return RelayTarget{}, ErrNoHostedAgent
	}
	// LiteLLM forwards these routes unchanged and adds the provider key it holds.
	base := strings.TrimSuffix(strings.TrimRight(c.Routing.Endpoint, "/"), "/v1")
	if model.Agent == AgentOpenAI {
		base += "/openai_passthrough/v1"
	} else {
		// LiteLLM's own /{provider}/v1/files route would catch uploads before this one; the empty
		// segment matches only the forwarding route, which drops it.
		base += "/anthropic//v1"
	}
	return RelayTarget{Agent: model.Agent, base: base, key: c.Routing.APIKey, model: model.upstream, proxied: true, client: m.client()}, nil
}

// Run uploads the file, lets the agent work and deletes the upload again. The caller must have
// obtained consent for the complete file. progress reports a stage and how often code was run.
func (t RelayTarget) Run(ctx context.Context, task RelayTask, progress func(stage string, runs int)) (RelayResult, error) {
	if t.Agent == AgentOpenAI {
		return t.runOpenAI(ctx, task, progress)
	}
	return t.runAnthropic(ctx, task, progress)
}

func (t RelayTarget) send(ctx context.Context, method, path, contentType string, body io.Reader, size int64) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, t.base+path, body)
	if err != nil {
		return nil, err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
		req.ContentLength = size
	}
	if t.Agent == AgentAnthropic {
		req.Header.Set("anthropic-version", anthropicVersion)
	}
	if t.key != "" {
		if t.Agent == AgentAnthropic && !t.proxied {
			req.Header.Set("x-api-key", t.key)
		} else {
			req.Header.Set("Authorization", "Bearer "+t.key)
		}
	}
	res, err := t.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("the external provider is unreachable or timed out")
	}
	if res.StatusCode >= 200 && res.StatusCode < 300 {
		return res, nil
	}
	defer res.Body.Close()
	return nil, t.failure(res)
}

type relayError struct {
	status  int
	message string
}

func (e relayError) Error() string { return e.message }

func (t RelayTarget) failure(res *http.Response) error {
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	var body struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
		Detail string `json:"detail"`
	}
	_ = json.Unmarshal(raw, &body)
	message := body.Error.Message
	if message == "" {
		message = body.Detail
	}
	if runes := []rune(message); len(runes) > 400 {
		message = string(runes[:400])
	}
	text := fmt.Sprintf("the external provider returned HTTP %d", res.StatusCode)
	if message != "" {
		text += ": " + message
	}
	if t.proxied && (res.StatusCode == 401 || strings.Contains(message, "_API_KEY")) {
		text += ". LiteLLM needs this provider's key for passthrough: set use_in_pass_through on the model, or the provider's API key variable"
	}
	return relayError{status: res.StatusCode, message: text}
}

func (t RelayTarget) call(ctx context.Context, method, path string, body, out any) error {
	var reader io.Reader
	contentType, size := "", int64(0)
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader, contentType, size = bytes.NewReader(raw), "application/json", int64(len(raw))
	}
	res, err := t.send(ctx, method, path, contentType, reader, size)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if out == nil {
		return nil
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<20)).Decode(out); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("the external provider returned an invalid response")
	}
	return nil
}

func (t RelayTarget) upload(ctx context.Context, path string, task RelayTask) (string, error) {
	info, err := task.File.Stat()
	if err != nil {
		return "", err
	}
	if _, err := task.File.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	var frame bytes.Buffer
	form := multipart.NewWriter(&frame)
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename=%q`, task.Name))
	header.Set("Content-Type", "application/zip")
	if _, err := form.CreatePart(header); err != nil {
		return "", err
	}
	head := bytes.Clone(frame.Bytes())
	frame.Reset()
	if err := form.Close(); err != nil {
		return "", err
	}
	size := int64(len(head)) + info.Size() + int64(frame.Len())
	// The transport closes request bodies; the file belongs to the caller.
	body := io.MultiReader(bytes.NewReader(head), io.LimitReader(task.File, info.Size()), &frame)
	res, err := t.send(ctx, http.MethodPost, path, form.FormDataContentType(), body, size)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	var out struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out); err != nil || out.ID == "" {
		return "", errors.New("the external provider did not accept the file")
	}
	return out.ID, nil
}

// remove also runs after cancellation, so uploads do not stay behind.
func (t RelayTarget) remove(path string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	err := t.call(ctx, http.MethodDelete, path, nil, nil)
	var failure relayError
	return err == nil || errors.As(err, &failure) && failure.status == http.StatusNotFound
}

func (t RelayTarget) runOpenAI(ctx context.Context, task RelayTask, progress func(string, int)) (result RelayResult, err error) {
	progress("uploading", 0)
	var container struct {
		ID string `json:"id"`
	}
	if err := t.call(ctx, http.MethodPost, "/containers", map[string]any{"name": "iaut-scan", "memory_limit": "4g"}, &container); err != nil {
		return result, err
	}
	if container.ID == "" {
		return result, errors.New("the external provider did not create a workspace")
	}
	// The file exists only inside this container and disappears with it.
	defer func() { result.Leftover = !t.remove("/containers/" + url.PathEscape(container.ID)) }()
	if _, err := t.upload(ctx, "/containers/"+url.PathEscape(container.ID)+"/files", task); err != nil {
		return result, err
	}
	content := []any{map[string]string{"type": "input_text", "text": task.Prompt}}
	for _, image := range task.Images {
		content = append(content, map[string]string{"type": "input_image", "image_url": "data:image/jpeg;base64," + image})
	}
	type response struct {
		ID     string `json:"id"`
		Status string `json:"status"`
		Error  *struct {
			Message string `json:"message"`
		} `json:"error"`
		Incomplete *struct {
			Reason string `json:"reason"`
		} `json:"incomplete_details"`
		Output []struct {
			Type    string `json:"type"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"output"`
	}
	var current response
	if ctx.Err() != nil {
		return result, ctx.Err()
	}
	// Background mode, because one request may not stay open for as long as the agent works.
	// Starting is not interrupted: without the ID, a paid job could not be cancelled.
	begin, release := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer release()
	if err := t.call(begin, http.MethodPost, "/responses", map[string]any{
		"model": t.model, "background": true, "store": false,
		"input": []any{map[string]any{"role": "user", "content": content}},
		"tools": []any{map[string]string{"type": "code_interpreter", "container": container.ID}},
	}, &current); err != nil {
		return result, err
	}
	if current.ID == "" {
		return result, errors.New("the external provider did not start the task")
	}
	path := "/responses/" + url.PathEscape(current.ID)
	defer func() {
		if ctx.Err() != nil {
			stop, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			_ = t.call(stop, http.MethodPost, path+"/cancel", map[string]any{}, nil)
		}
		t.remove(path)
	}()
	for failures := 0; current.Status == "queued" || current.Status == "in_progress"; {
		runs := 0
		for _, item := range current.Output {
			if item.Type == "code_interpreter_call" {
				runs++
			}
		}
		progress("working", runs)
		select {
		case <-ctx.Done():
			return result, ctx.Err()
		case <-time.After(relayPoll):
		}
		var next response
		if err := t.call(ctx, http.MethodGet, path, nil, &next); err != nil {
			var failure relayError
			if failures++; ctx.Err() != nil || failures > 5 || errors.As(err, &failure) && failure.status < 500 && failure.status != 429 {
				return result, err
			}
			continue
		}
		failures, current = 0, next
	}
	if current.Status != "completed" {
		reason := current.Status
		if current.Error != nil && current.Error.Message != "" {
			reason = current.Error.Message
		} else if current.Incomplete != nil && current.Incomplete.Reason != "" {
			reason = current.Incomplete.Reason
		}
		return result, errors.New("the external agent stopped before finishing: " + reason)
	}
	for _, item := range current.Output {
		if item.Type != "message" {
			continue
		}
		// Earlier messages are commentary; the last one is the answer.
		result.Text = ""
		for _, part := range item.Content {
			result.Text += part.Text
		}
	}
	return result, nil
}

func (t RelayTarget) runAnthropic(ctx context.Context, task RelayTask, progress func(string, int)) (result RelayResult, err error) {
	progress("uploading", 0)
	file, err := t.upload(ctx, "/files", task)
	if err != nil {
		return result, err
	}
	defer func() { result.Leftover = !t.remove("/files/" + url.PathEscape(file)) }()
	content := []any{map[string]string{"type": "container_upload", "file_id": file}}
	for _, image := range task.Images {
		content = append(content, map[string]any{"type": "image", "source": map[string]string{"type": "base64", "media_type": "image/jpeg", "data": image}})
	}
	content = append(content, map[string]string{"type": "text", "text": task.Prompt})
	messages := []any{map[string]any{"role": "user", "content": content}}
	container, runs := "", 0
	progress("working", 0)
	for range maxRelayTurns {
		body := map[string]any{"model": t.model, "max_tokens": 32000, "stream": true, "messages": messages,
			"tools": []any{map[string]string{"type": "code_execution_20250825", "name": "code_execution"}}}
		if container != "" {
			body["container"] = container
		}
		turn, err := t.streamTurn(ctx, body, func() { runs++; progress("working", runs) })
		if err != nil {
			return result, err
		}
		if turn.container != "" {
			container = turn.container
		}
		switch turn.stop {
		case "pause_turn":
			// A long turn continues when its content is sent back unchanged.
			messages = append(messages, map[string]any{"role": "assistant", "content": turn.content})
			continue
		case "end_turn", "stop_sequence":
			for _, block := range turn.content {
				if block["type"] != "text" {
					result.Text = "" // commentary between tool calls
				} else if text, ok := block["text"].(string); ok {
					result.Text += text
				}
			}
			return result, nil
		}
		return result, errors.New("the external agent stopped before finishing: " + turn.stop)
	}
	return result, errors.New("the external agent did not finish in time")
}

type relayTurn struct {
	content   []map[string]any
	container string
	stop      string
}

// streamTurn rebuilds one message from its events. Streaming keeps long turns from timing out.
func (t RelayTarget) streamTurn(ctx context.Context, body any, ran func()) (relayTurn, error) {
	var turn relayTurn
	raw, err := json.Marshal(body)
	if err != nil {
		return turn, err
	}
	res, err := t.send(ctx, http.MethodPost, "/messages", "application/json", bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return turn, err
	}
	defer res.Body.Close()
	type containerRef struct {
		ID string `json:"id"`
	}
	inputs := map[int]*strings.Builder{}
	reader := bufio.NewReader(io.LimitReader(res.Body, 128<<20))
	for {
		line, err := reader.ReadBytes('\n')
		if data, ok := bytes.CutPrefix(bytes.TrimSpace(line), []byte("data:")); ok {
			var event struct {
				Type    string `json:"type"`
				Index   int    `json:"index"`
				Message struct {
					Container *containerRef `json:"container"`
				} `json:"message"`
				Block map[string]any `json:"content_block"`
				Delta struct {
					Type      string        `json:"type"`
					Text      string        `json:"text"`
					Partial   string        `json:"partial_json"`
					Thinking  string        `json:"thinking"`
					Signature string        `json:"signature"`
					Citation  any           `json:"citation"`
					Stop      string        `json:"stop_reason"`
					Container *containerRef `json:"container"`
				} `json:"delta"`
				Error struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.Unmarshal(data, &event) != nil {
				return turn, errors.New("the external provider returned an invalid response")
			}
			var block map[string]any
			if event.Index >= 0 && event.Index < len(turn.content) {
				block = turn.content[event.Index]
			}
			extend := func(key, text string) {
				if block != nil {
					old, _ := block[key].(string)
					block[key] = old + text
				}
			}
			switch event.Type {
			case "error":
				return turn, errors.New("the external provider reported: " + event.Error.Message)
			case "message_start":
				if event.Message.Container != nil {
					turn.container = event.Message.Container.ID
				}
			case "content_block_start":
				if event.Index != len(turn.content) || event.Block == nil {
					return turn, errors.New("the external provider returned an invalid response")
				}
				turn.content = append(turn.content, event.Block)
				if event.Block["type"] == "server_tool_use" {
					ran()
				}
			case "content_block_delta":
				switch event.Delta.Type {
				case "text_delta":
					extend("text", event.Delta.Text)
				case "thinking_delta":
					extend("thinking", event.Delta.Thinking)
				case "signature_delta":
					extend("signature", event.Delta.Signature)
				case "citations_delta":
					if block != nil {
						list, _ := block["citations"].([]any)
						block["citations"] = append(list, event.Delta.Citation)
					}
				case "input_json_delta":
					if inputs[event.Index] == nil {
						inputs[event.Index] = &strings.Builder{}
					}
					inputs[event.Index].WriteString(event.Delta.Partial)
				}
			case "content_block_stop":
				if input := inputs[event.Index]; input != nil && block != nil && input.Len() > 0 {
					var value any
					if json.Unmarshal([]byte(input.String()), &value) != nil {
						return turn, errors.New("the external provider returned an invalid response")
					}
					block["input"] = value
				}
			case "message_delta":
				if event.Delta.Stop != "" {
					turn.stop = event.Delta.Stop
				}
				if event.Delta.Container != nil {
					turn.container = event.Delta.Container.ID
				}
			case "message_stop":
				// Empty text blocks occur in replies but are rejected when sent back.
				turn.content = slices.DeleteFunc(turn.content, func(block map[string]any) bool { return block["type"] == "text" && block["text"] == "" })
				return turn, nil
			}
		}
		if err != nil {
			if ctx.Err() != nil {
				return turn, ctx.Err()
			}
			return turn, errors.New("the connection to the external provider was interrupted")
		}
	}
}
