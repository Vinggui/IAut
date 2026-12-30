package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

type fakeAgent struct {
	reply   string
	tasks   []string // models and prompts
	files   int
	block   chan struct{}
	stopped chan struct{}
}

func (f *fakeAgent) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer made-up-key" {
		w.WriteHeader(403)
		return
	}
	if r.URL.Path == "/status" {
		io.WriteString(w, `{"agent":"claude-code","version":"1.2.3","signedIn":false}`)
		return
	}
	size, _ := strconv.Atoi(r.Header.Get("X-Task-Length"))
	raw, _ := io.ReadAll(r.Body)
	var task struct{ Prompt, Model string }
	_ = json.Unmarshal(raw[:size], &task)
	f.tasks = append(f.tasks, task.Model+" "+task.Prompt)
	if len(raw) > size {
		f.files++
	}
	io.WriteString(w, `{"event":"progress","runs":2}`+"\n")
	if f.block != nil {
		w.(http.Flusher).Flush()
		select {
		case <-f.block:
		case <-r.Context().Done():
			close(f.stopped)
			return
		}
	}
	text, _ := json.Marshal(f.reply)
	io.WriteString(w, `{"event":"ping"}`+"\n"+`{"event":"result","text":`+string(text)+"}\n")
}

type agentEnv struct {
	*env
	hub                  *fakeHub
	owner, other, member string
	scan                 string
	local                []string // chat requests that reached LiteLLM
}

func newAgentEnv(t *testing.T, fake *fakeAgent) *agentEnv {
	out := &agentEnv{}
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/v1/models"):
			io.WriteString(w, `{"data":[{"id":"light"},{"id":"heavy"},{"id":"openai/keyed"}]}`)
		case strings.HasSuffix(r.URL.Path, "/model/info"):
			io.WriteString(w, `{"data":[{"model_name":"light","litellm_params":{"model":"ollama_chat/q"}},{"model_name":"heavy","litellm_params":{"model":"ollama_chat/h"}},{"model_name":"openai/keyed","litellm_params":{"model":"openai/keyed"}}]}`)
		default:
			raw, _ := io.ReadAll(r.Body)
			out.local = append(out.local, string(raw))
			io.WriteString(w, `{"choices":[{"message":{"content":"{\"reply\":\"hi\",\"language\":\"en\"}"}}]}`)
		}
	}))
	t.Cleanup(proxy.Close)
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)
	t.Setenv("IAUT_LITELLM_URL", proxy.URL+"/v1")
	t.Setenv("IAUT_AGENT_URL", server.URL)
	t.Setenv("IAUT_AGENT_KEY", "made-up-key")
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	out.hub = &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp", Online: true, IOs: []devices.IO{
		{ID: "low", Type: "toggle", Value: "off", Writable: true, AISecurityLevel: 1},
		{ID: "medium", Type: "toggle", Value: "off", Writable: true, AISecurityLevel: 2},
		{ID: "high", Type: "toggle", Value: "off", Writable: true, AISecurityLevel: 3}}}}}
	srv := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(out.hub).SetHouseMediaDir(t.TempDir())
	t.Cleanup(srv.Stop)
	out.env = testEnv(t, srv)
	out.owner = out.adminToken()
	for name, role := range map[string]string{"other": "admin", "member": "user"} {
		out.expect(201, "POST", "/api/v1/users", out.owner, map[string]any{"name": name, "displayName": name, "password": "password1", "role": role})
	}
	out.other, out.member = out.login("other"), out.login("member")
	out.expect(200, "PUT", "/api/v1/ai/config", out.owner, map[string]any{"mode": "local", "autonomy": "actuate"})
	req := httptest.NewRequest("POST", "/api/v1/house3d/media?name=room.glb&kind=scan", bytes.NewBufferString("glTF-original"))
	req.Header.Set("Authorization", "Bearer "+out.owner)
	rec := httptest.NewRecorder()
	out.h.ServeHTTP(rec, req)
	var item houseMedia
	if err := json.Unmarshal(rec.Body.Bytes(), &item); err != nil || rec.Code != 201 {
		t.Fatal(rec.Code, err)
	}
	out.scan = item.ID
	return out
}

func (e *agentEnv) enable(on bool) map[string]any {
	e.t.Helper()
	return e.expect(200, "PUT", "/api/v1/ai/agent", e.owner, map[string]any{"enabled": on, "agent": "claude-code", "model": "claude-sonnet-5-6", "minutes": 30})
}

func (e *agentEnv) chat(code int, token string, change map[string]any) map[string]any {
	e.t.Helper()
	body := map[string]any{"message": "hello", "model": "external-agent", "externalConsent": true}
	for key, value := range change {
		body[key] = value
	}
	return e.expect(code, "POST", "/api/v1/ai/chat", token, body)
}

func (e *agentEnv) relay(code int, token string) string {
	e.t.Helper()
	out := e.expect(code, "POST", "/api/v1/house3d/passthrough", token, map[string]any{"model": "external-agent", "scan": "facts",
		"base": houseLayout{Rooms: []houseRoom{}}, "draft": houseLayout{Rooms: []houseRoom{}}, "scanId": e.scan,
		"transform": []float64{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1}, "uploadConsent": true})
	id, _ := out["id"].(string)
	return id
}

func (e *agentEnv) offered(token string) bool {
	e.t.Helper()
	out := e.expect(200, "GET", "/api/v1/ai/models", token, nil)
	if out["default"] != "light" || out["houseDefault"] != "heavy" {
		e.t.Fatalf("the external agent became a default: %v", out)
	}
	for _, model := range out["models"].([]any) {
		if model := model.(map[string]any); model["id"] == "external-agent" {
			if model["externalAgent"] != "claude-code" || model["external"] != true || model["label"] != "Claude Code (Sonnet 5.6)" {
				e.t.Fatalf("listed as %v", model)
			}
			return true
		}
	}
	return false
}

func TestExternalAgentServesOnlyTheMainAccount(t *testing.T) {
	fake := &fakeAgent{reply: `Sure: {"reply":"hello","language":"en"}`}
	e := newAgentEnv(t, fake)

	// Off until the main account turns it on.
	if out := e.expect(200, "GET", "/api/v1/ai/agent", e.owner, nil); out["enabled"] != false || out["installed"] != true {
		t.Fatalf("initial settings: %v", out)
	}
	e.chat(409, e.owner, nil)
	e.relay(409, e.owner)
	if e.offered(e.owner) {
		t.Fatal("offered while off")
	}

	for _, token := range []string{e.other, e.member} {
		e.expect(403, "GET", "/api/v1/ai/agent", token, nil)
		e.expect(403, "PUT", "/api/v1/ai/agent", token, map[string]any{"enabled": true, "agent": "claude-code", "model": "claude-opus-5-6", "minutes": 30})
	}
	e.expect(401, "GET", "/api/v1/ai/agent", "", nil)
	for _, change := range []map[string]any{{"agent": "other"}, {"model": "other"}, {"minutes": 4}, {"minutes": 61}} {
		body := map[string]any{"enabled": true, "agent": "claude-code", "model": "claude-opus-5-6", "minutes": 30}
		for key, value := range change {
			body[key] = value
		}
		e.expect(400, "PUT", "/api/v1/ai/agent", e.owner, body)
	}
	out := e.enable(true)
	if status := out["status"].(map[string]any); status["signedIn"] != false || status["version"] != "1.2.3" {
		t.Fatalf("status: %v", out)
	}
	if raw, _ := json.Marshal(out); strings.Contains(string(raw), "made-up-key") {
		t.Fatal("the agent key reached the browser")
	}

	for _, token := range []string{e.other, e.member} {
		e.chat(403, token, nil)
		e.relay(403, token)
		if e.offered(token) {
			t.Fatal("offered to another account")
		}
		e.chat(200, token, map[string]any{"model": "openai/keyed"}) // a model with an API key still works
	}
	if len(fake.tasks) != 0 || len(e.local) != 2 {
		t.Fatalf("another account reached the agent: %d, %d", len(fake.tasks), len(e.local))
	}

	if out := e.chat(422, e.owner, map[string]any{"externalConsent": false}); !strings.Contains(out["error"].(string), "external provider") || len(fake.tasks) != 0 {
		t.Fatalf("sent without approval: %v", out)
	}
	if out := e.chat(200, e.owner, nil); out["reply"] != "hello" || len(fake.tasks) != 1 || !strings.HasPrefix(fake.tasks[0], "claude-sonnet-5-6 ") || len(e.local) != 2 {
		t.Fatalf("chat: %v", out)
	}
	if !e.offered(e.owner) {
		t.Fatal("not offered to the main account")
	}

	e.enable(false)
	e.chat(409, e.owner, nil)
	e.relay(409, e.owner)
	t.Setenv("IAUT_AGENT_KEY", "")
	e.enable(true)
	e.chat(409, e.owner, nil)
	if len(fake.tasks) != 1 {
		t.Fatal("a refused request reached the agent")
	}
}

// The agent only proposes: IAUT applies security levels and asks for confirmation.
func TestExternalAgentCannotBypassDeviceSecurity(t *testing.T) {
	fake := &fakeAgent{}
	e := newAgentEnv(t, fake)
	e.enable(true)
	propose := func(io string) {
		fake.reply = `{"reply":"ok","language":"en","actions":[{"device":"d/lamp","io":"` + io + `","value":"on"}]}`
	}
	propose("high")
	e.chat(422, e.owner, nil)
	propose("medium")
	out := e.chat(200, e.owner, nil)
	if out["confirmation"] == nil || len(e.hub.sent) != 0 {
		t.Fatalf("a medium input changed without confirmation: %v %v", out, e.hub.sent)
	}
	e.expect(200, "POST", "/api/v1/ai/chat", e.owner, map[string]any{"confirmation": out["confirmation"]})
	if len(e.hub.sent) != 1 {
		t.Fatalf("confirmed action: %v", e.hub.sent)
	}
	e.expect(200, "PUT", "/api/v1/ai/config", e.owner, map[string]any{"mode": "local", "autonomy": "query"})
	propose("low")
	e.chat(422, e.owner, nil)
	if len(e.hub.sent) != 1 {
		t.Fatal("the agent controlled a device in read-only mode")
	}
}

func TestExternalAgentWorksOnScansAndStops(t *testing.T) {
	fake := &fakeAgent{reply: `Done. {"layout":{"rooms":[{"id":"r1","name":"Den","minX":0,"maxX":3,"minZ":0,"maxZ":3,"objects":[{"id":"bed1","kind":"bed","x":1,"z":1,"width":1,"height":0.5,"depth":2}]}]},"summary":"A den."}`}
	e := newAgentEnv(t, fake)
	e.enable(true)
	wait := func(id string) map[string]any {
		t.Helper()
		for range 500 {
			if out := e.expect(200, "GET", "/api/v1/house3d/passthrough/"+id, e.owner, nil); out["status"] != "running" {
				return out
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("the analysis did not end")
		return nil
	}
	if out := wait(e.relay(202, e.owner)); out["status"] != "done" || out["runs"] != float64(2) || fake.files != 1 {
		t.Fatalf("scan: %v", out)
	}
	fake.block, fake.stopped = make(chan struct{}), make(chan struct{})
	id := e.relay(202, e.owner)
	e.expect(404, "GET", "/api/v1/house3d/passthrough/"+id, e.other, nil)
	for range 200 {
		if e.expect(200, "GET", "/api/v1/house3d/passthrough/"+id, e.owner, nil)["runs"] == float64(2) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	e.enable(false) // turning it off also stops it
	select {
	case <-fake.stopped:
	case <-time.After(5 * time.Second):
		t.Fatal("the agent kept working")
	}
	if out := wait(id); out["status"] != "failed" {
		t.Fatalf("stopped scan: %v", out)
	}
}

// Without an API key nothing is sent to an external provider, for any account.
func TestExternalProviderNeedsAKey(t *testing.T) {
	e := newEnv(t)
	admin := e.adminToken()
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{"mode": "external", "autonomy": "query",
		"provider": map[string]any{"name": "p", "endpoint": "https://provider.invalid/v1", "model": "m"}})
	out := e.expect(422, "POST", "/api/v1/ai/chat", admin, map[string]any{"message": "hello", "externalConsent": true})
	if !strings.Contains(out["error"].(string), "needs an API key") {
		t.Fatal(out)
	}
}
