// Package agent talks to the main account's own agent: a program such as Claude Code that its owner
// signed in to, running in a separate container.
//
// The container offers a small protocol that any agent can implement, authorized by a shared key:
//
//	GET  /status  {"agent":"claude-code","version":"...","signedIn":true}
//	POST /run     a JSON task, of X-Task-Length bytes, followed by an optional ZIP file. The answer
//	              is one JSON object per line: {"event":"progress","runs":2}, {"event":"ping"}, and
//	              at the end {"event":"result","text":"..."} or {"event":"error","message":"..."}.
//	              Closing the connection stops the task. Nothing is kept afterwards.
//
// To add an agent, describe it in Kinds and build a container that speaks this protocol.
package agent

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

type Model struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// Kind describes a supported agent program. IAUT never handles its login.
type Kind struct {
	ID       string  `json:"id"` // also selects the agent's own notice in the interface
	Name     string  `json:"name"`
	Provider string  `json:"provider"` // who receives what the agent reads
	Models   []Model `json:"models"`
	SignIn   string  `json:"signIn"` // the command its owner runs on the server
	TermsURL string  `json:"termsUrl"`
}

var Kinds = []Kind{{
	ID: "claude-code", Name: "Claude Code", Provider: "Anthropic",
	Models: []Model{{"claude-opus-5-6", "Opus 5.6"}, {"claude-sonnet-5-6", "Sonnet 5.6"}, {"claude-haiku-5-5", "Haiku 5.5"}, {"claude-fable-5-2", "Fable 5.2"}},
	SignIn: "deploy/generated/compose.sh exec claude-agent claude auth login", TermsURL: "https://code.claude.com/docs/en/legal-and-compliance",
}}

func (k Kind) Model(id string) (Model, bool) {
	for _, model := range k.Models {
		if model.ID == id {
			return model, true
		}
	}
	return Model{}, false
}

func Find(id string) (Kind, bool) {
	for _, kind := range Kinds {
		if kind.ID == id {
			return kind, true
		}
	}
	return Kind{}, false
}

type Task struct {
	Prompt string   `json:"prompt"`
	Images []string `json:"images,omitempty"` // base64 JPEG
	Model  string   `json:"model"`
	File   *os.File `json:"-"` // a ZIP archive, saved as scan.zip in the task's folder
}

type Status struct {
	Agent    string `json:"agent"`
	Version  string `json:"version"`
	SignedIn bool   `json:"signedIn"`
}

// Client reaches one agent container.
type Client struct {
	URL, Key string
}

func (c Client) Configured() bool { return c.URL != "" && c.Key != "" }

var httpClient = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func (c Client) send(ctx context.Context, method, path string, body io.Reader, size int64, header map[string]string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.URL, "/")+path, body)
	if err != nil {
		return nil, errors.New("the agent's address is invalid")
	}
	req.ContentLength = size
	req.Header.Set("Authorization", "Bearer "+c.Key)
	for name, value := range header {
		req.Header.Set(name, value)
	}
	res, err := httpClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("the agent is not running or cannot be reached")
	}
	if res.StatusCode == http.StatusOK {
		return res, nil
	}
	defer res.Body.Close()
	var failure struct {
		Error string `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&failure)
	if failure.Error == "" {
		failure.Error = "HTTP " + strconv.Itoa(res.StatusCode)
	}
	return nil, errors.New("the agent refused the request: " + failure.Error)
}

func (c Client) Status(ctx context.Context) (Status, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var out Status
	res, err := c.send(ctx, http.MethodGet, "/status", nil, 0, nil)
	if err != nil {
		return out, err
	}
	defer res.Body.Close()
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&out); err != nil {
		return out, errors.New("the agent returned an invalid response")
	}
	return out, nil
}

// Run gives the agent one task. progress reports how often it used a tool.
func (c Client) Run(ctx context.Context, task Task, progress func(runs int)) (string, error) {
	raw, err := json.Marshal(task)
	if err != nil {
		return "", err
	}
	var body io.Reader = bytes.NewReader(raw)
	size := int64(len(raw))
	if task.File != nil {
		info, err := task.File.Stat()
		if err != nil {
			return "", err
		}
		if _, err := task.File.Seek(0, io.SeekStart); err != nil {
			return "", err
		}
		// The transport closes request bodies; the file belongs to the caller.
		body, size = io.MultiReader(body, io.LimitReader(task.File, info.Size())), size+info.Size()
	}
	res, err := c.send(ctx, http.MethodPost, "/run", body, size, map[string]string{"X-Task-Length": strconv.Itoa(len(raw))})
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	lines := bufio.NewReader(io.LimitReader(res.Body, 64<<20))
	for {
		line, err := lines.ReadBytes('\n')
		if err != nil {
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			return "", errors.New("the connection to the agent was interrupted")
		}
		var event struct {
			Event   string `json:"event"`
			Runs    int    `json:"runs"`
			Text    string `json:"text"`
			Message string `json:"message"`
		}
		if json.Unmarshal(line, &event) != nil {
			return "", errors.New("the agent returned an invalid response")
		}
		switch event.Event {
		case "progress":
			progress(event.Runs)
		case "result":
			return event.Text, nil
		case "error":
			return "", errors.New(event.Message)
		}
	}
}
