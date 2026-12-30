package ai

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

type fakeAgents struct {
	calls   []string
	bodies  []map[string]any
	file    string
	hang    bool
	refuse  bool
	started chan struct{}
}

// server imitates LiteLLM's forwarding routes in front of both providers.
func (f *fakeAgents) server(t *testing.T) Config {
	polls, turns := 0, 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"light"},{"id":"gpt"},{"id":"claude"},{"id":"mixed"},{"id":"other"}]}`)
			return
		case "/v1/model/info":
			io.WriteString(w, `{"data":[
				{"model_name":"light","litellm_params":{"model":"ollama_chat/q"}},
				{"model_name":"gpt","litellm_params":{"model":"openai/gpt-x"}},
				{"model_name":"claude","litellm_params":{"model":"anthropic/claude-x","api_base":"https://api.anthropic.com"}},
				{"model_name":"mixed","litellm_params":{"model":"openai/gpt-x"}},{"model_name":"mixed","litellm_params":{"model":"anthropic/claude-x"}},
				{"model_name":"other","litellm_params":{"model":"openai/llama","api_base":"https://llm.example/v1"}}]}`)
			return
		}
		f.calls = append(f.calls, r.Method+" "+r.URL.Path)
		if r.Header.Get("Authorization") != "Bearer proxy-key" || r.Header.Get("x-api-key") != "" {
			t.Error("the proxy key was not used")
		}
		if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
			if r.ContentLength <= 0 {
				t.Error("upload without a length")
			}
			file, header, err := r.FormFile("file")
			if err != nil {
				t.Error(err)
				return
			}
			raw, _ := io.ReadAll(file)
			f.file = header.Filename + ":" + string(raw)
			io.WriteString(w, `{"id":"file1"}`)
			return
		}
		var body map[string]any
		if raw, _ := io.ReadAll(r.Body); len(raw) > 0 {
			if err := json.Unmarshal(raw, &body); err != nil {
				t.Error(err)
			}
		}
		f.bodies = append(f.bodies, body)
		switch {
		case r.Method == "DELETE":
			io.WriteString(w, `{}`)
		case strings.HasSuffix(r.URL.Path, "/containers"):
			io.WriteString(w, `{"id":"box1"}`)
		case strings.HasSuffix(r.URL.Path, "/responses") && f.refuse:
			w.WriteHeader(400)
			io.WriteString(w, `{"error":{"message":"this model has no sandbox"}}`)
		case strings.HasSuffix(r.URL.Path, "/responses"):
			if f.started != nil {
				close(f.started)
			}
			io.WriteString(w, `{"id":"resp1","status":"queued"}`)
		case strings.HasSuffix(r.URL.Path, "/responses/resp1"):
			if polls++; f.hang || polls == 1 {
				io.WriteString(w, `{"id":"resp1","status":"in_progress","output":[{"type":"code_interpreter_call"}]}`)
				return
			}
			io.WriteString(w, `{"id":"resp1","status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"working"}]},{"type":"code_interpreter_call"},{"type":"message","content":[{"type":"output_text","text":"answer"}]}]}`)
		case strings.HasSuffix(r.URL.Path, "/messages"):
			w.Header().Set("Content-Type", "text/event-stream")
			events := []string{
				`{"type":"message_start","message":{"container":{"id":"box2"}}}`,
				`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
				`{"type":"content_block_start","index":1,"content_block":{"type":"server_tool_use","id":"t1","name":"bash_code_execution","input":{}}}`,
				`{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"command\":"}}`,
				`{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\"ls\"}"}}`,
				`{"type":"content_block_stop","index":1}`,
				`{"type":"message_delta","delta":{"stop_reason":"pause_turn"}}`, `{"type":"message_stop"}`}
			if turns++; turns == 2 {
				events = []string{
					`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":"comment"}}`,
					`{"type":"content_block_start","index":1,"content_block":{"type":"bash_code_execution_tool_result","tool_use_id":"t1"}}`,
					`{"type":"content_block_start","index":2,"content_block":{"type":"text","text":""}}`,
					`{"type":"content_block_delta","index":2,"delta":{"type":"text_delta","text":"ans"}}`, `{"type":"ping"}`,
					`{"type":"content_block_delta","index":2,"delta":{"type":"text_delta","text":"wer"}}`,
					`{"type":"message_delta","delta":{"stop_reason":"end_turn"}}`, `{"type":"message_stop"}`}
			}
			for _, event := range events {
				io.WriteString(w, "event: x\ndata: "+event+"\n\n")
			}
		default:
			io.WriteString(w, `{}`)
		}
	}))
	t.Cleanup(server.Close)
	old := relayPoll
	relayPoll = time.Millisecond
	t.Cleanup(func() { relayPoll = old })
	return Config{Mode: ModeLocal, Routing: &Routing{Endpoint: server.URL + "/v1", APIKey: "proxy-key"}}
}

func relayTask(t *testing.T) RelayTask {
	file, err := os.CreateTemp(t.TempDir(), "scan")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { file.Close() })
	file.WriteString("mesh")
	return RelayTask{Prompt: "draw", Images: []string{"AAAA"}, File: file, Name: "scan.zip"}
}

func TestRelayThroughLiteLLM(t *testing.T) {
	for model, want := range map[string][]string{
		"gpt": {"POST /openai_passthrough/v1/containers", "POST /openai_passthrough/v1/containers/box1/files", "POST /openai_passthrough/v1/responses",
			"GET /openai_passthrough/v1/responses/resp1", "GET /openai_passthrough/v1/responses/resp1",
			"DELETE /openai_passthrough/v1/responses/resp1", "DELETE /openai_passthrough/v1/containers/box1"},
		"claude": {"POST /anthropic//v1/files", "POST /anthropic//v1/messages", "POST /anthropic//v1/messages", "DELETE /anthropic//v1/files/file1"},
	} {
		t.Run(model, func(t *testing.T) {
			fake := &fakeAgents{}
			target, err := (Model{}).RelayTarget(context.Background(), fake.server(t), model)
			if err != nil {
				t.Fatal(err)
			}
			runs := 0
			result, err := target.Run(context.Background(), relayTask(t), func(_ string, n int) { runs = n })
			if err != nil || result.Text != "answer" || result.Leftover || runs != 1 {
				t.Fatalf("result=%+v runs=%d err=%v", result, runs, err)
			}
			if !slices.Equal(fake.calls, want) || fake.file != "scan.zip:mesh" {
				t.Fatalf("calls=%v file=%q", fake.calls, fake.file)
			}
			if model == "claude" {
				resumed := fake.bodies[1]
				turn := resumed["messages"].([]any)[1].(map[string]any)["content"].([]any)
				if resumed["model"] != "claude-x" || resumed["container"] != "box2" || len(turn) != 1 ||
					turn[0].(map[string]any)["input"].(map[string]any)["command"] != "ls" {
					t.Fatalf("the paused turn was not continued unchanged: %v", resumed)
				}
			} else if fake.bodies[1]["model"] != "gpt-x" || fake.bodies[1]["store"] != false {
				t.Fatalf("request: %v", fake.bodies[1])
			}
		})
	}
}

func TestRelayOnlyReachesHostedAgents(t *testing.T) {
	fake := &fakeAgents{}
	c := fake.server(t)
	for model, want := range map[string]error{"light": ErrNoHostedAgent, "mixed": ErrNoHostedAgent, "other": ErrNoHostedAgent, "missing": ErrModelUnavailable} {
		if _, err := (Model{}).RelayTarget(context.Background(), c, model); !errors.Is(err, want) {
			t.Errorf("%s: %v", model, err)
		}
	}
	for endpoint, agent := range map[string]string{"https://api.openai.com/v1": AgentOpenAI, "https://api.anthropic.com/v1/": AgentAnthropic,
		"http://api.openai.com/v1": "", "https://api.openai.com.example/v1": "", "https://llm.example/v1": ""} {
		target, err := (Model{}).RelayTarget(context.Background(), Config{Mode: ModeExternal, Provider: Provider{Endpoint: endpoint, APIKey: "k"}}, "m")
		if target.Agent != agent || (agent == "") != errors.Is(err, ErrNoHostedAgent) {
			t.Errorf("%s: %q %v", endpoint, target.Agent, err)
		}
	}
	if len(fake.calls) != 0 {
		t.Fatal("something was sent while resolving models")
	}
}

func TestRelayCleansUpAfterFailureAndCancellation(t *testing.T) {
	fake := &fakeAgents{refuse: true}
	target, err := (Model{}).RelayTarget(context.Background(), fake.server(t), "gpt")
	if err != nil {
		t.Fatal(err)
	}
	_, err = target.Run(context.Background(), relayTask(t), func(string, int) {})
	if err == nil || !strings.Contains(err.Error(), "this model has no sandbox") || fake.calls[len(fake.calls)-1] != "DELETE /openai_passthrough/v1/containers/box1" {
		t.Fatalf("err=%v calls=%v", err, fake.calls)
	}

	fake = &fakeAgents{hang: true, started: make(chan struct{})}
	target, err = (Model{}).RelayTarget(context.Background(), fake.server(t), "gpt")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-fake.started; cancel() }()
	_, err = target.Run(ctx, relayTask(t), func(string, int) {})
	tail := []string{"POST /openai_passthrough/v1/responses/resp1/cancel", "DELETE /openai_passthrough/v1/responses/resp1", "DELETE /openai_passthrough/v1/containers/box1"}
	if !errors.Is(err, context.Canceled) || len(fake.calls) < 3 || !slices.Equal(fake.calls[len(fake.calls)-3:], tail) {
		t.Fatalf("err=%v calls=%v", err, fake.calls)
	}
}
