package api

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

func TestHousePassthrough(t *testing.T) {
	answer, prompt, sent := "", "", 0
	var archive []byte
	release := make(chan struct{})
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/v1/models"):
			io.WriteString(w, `{"data":[{"id":"light"},{"id":"claude"}]}`)
		case strings.HasSuffix(r.URL.Path, "/model/info"):
			io.WriteString(w, `{"data":[{"model_name":"light","litellm_params":{"model":"ollama_chat/q"}},{"model_name":"claude","litellm_params":{"model":"anthropic/claude"}}]}`)
		case r.Method == "DELETE":
			w.WriteHeader(500)
		case strings.HasSuffix(r.URL.Path, "/files"):
			sent++
			file, _, err := r.FormFile("file")
			if err != nil {
				t.Error(err)
				return
			}
			archive, _ = io.ReadAll(file)
			io.WriteString(w, `{"id":"f"}`)
		default:
			raw, _ := io.ReadAll(r.Body)
			prompt = string(raw)
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
			text, _ := json.Marshal(answer)
			io.WriteString(w, `data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":`+string(text)+"}}\n\n"+
				`data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}`+"\n\n"+`data: {"type":"message_stop"}`+"\n\n")
		}
	}))
	defer proxy.Close()
	t.Setenv("IAUT_LITELLM_URL", proxy.URL+"/v1")
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	dir := t.TempDir()
	hub := &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp"}}}
	srv := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub).SetHouseMediaDir(dir)
	defer srv.Stop()
	e := testEnv(t, srv)
	admin := e.adminToken()
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{"mode": "local", "autonomy": "query"})
	req := httptest.NewRequest("POST", "/api/v1/house3d/media?name=room.glb&kind=scan", bytes.NewBufferString("glTF-original"))
	req.Header.Set("Authorization", "Bearer "+admin)
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	var item houseMedia
	if err := json.Unmarshal(rec.Body.Bytes(), &item); err != nil || rec.Code != 201 {
		t.Fatal(rec.Code, err)
	}

	base := houseLayout{Rooms: []houseRoom{{ID: "room1", Name: "Den", Width: 4, Depth: 4, Objects: []houseObject{{ID: "lamp1", Kind: "lamp", DeviceKey: "d/lamp"}}}}}
	start := func(code int, change map[string]any) string {
		t.Helper()
		body := map[string]any{"model": "claude", "scan": "facts", "base": base, "draft": houseLayout{Rooms: []houseRoom{}}, "scanId": item.ID,
			"transform": []float64{0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 3, 1, 2, 1}, "uploadConsent": true}
		for key, value := range change {
			body[key] = value
		}
		out := e.expect(code, "POST", "/api/v1/house3d/passthrough", admin, body)
		id, _ := out["id"].(string)
		return id
	}
	start(403, map[string]any{"uploadConsent": false})
	start(403, map[string]any{"uploadConsent": false, "externalConsent": true})
	start(409, map[string]any{"model": "light"})
	start(400, map[string]any{"transform": []float64{1}})
	start(404, map[string]any{"scanId": strings.Repeat("0", 32)})
	if sent != 0 {
		t.Fatal("the scan left before every condition was met")
	}

	wait := func(id string) map[string]any {
		t.Helper()
		for range 500 {
			if out := e.expect(200, "GET", "/api/v1/house3d/passthrough/"+id, admin, nil); out["status"] != "running" {
				return out
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("the analysis did not end")
		return nil
	}
	answer = `Checked {"size": 3}. Final: {"layout":{"rooms":[{"id":"room1","name":"Den","minX":-1,"maxX":3,"minZ":-2,"maxZ":2,"objects":[{"id":"bed1","kind":"bed","x":0,"z":0,"width":1,"height":0.5,"depth":2}]}]},"summary":"A den."}`
	id := start(202, nil)
	start(429, nil)
	close(release)
	out := wait(id)
	room := agentLayout(t, out).Rooms[0]
	if out["status"] != "done" || out["summary"] != "A den." || out["leftover"] != true || room.X != 1 || len(room.Objects) != 2 || room.Objects[1].DeviceKey != "d/lamp" {
		t.Fatalf("unexpected result: %v", out)
	}
	if !strings.Contains(prompt, "scan_tools.py") || strings.Contains(prompt, "d/lamp") {
		t.Fatal("the prompt lacks instructions or discloses device links")
	}
	files := map[string]string{}
	reader, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range reader.File {
		file, _ := entry.Open()
		raw, _ := io.ReadAll(file)
		files[entry.Name] = string(raw)
	}
	if files["scan.glb"] != "glTF-original" || files["transform.json"] != "[0,0,-1,0,0,1,0,0,1,0,0,0,3,1,2,1]" || !strings.Contains(files["scan_tools.py"], "def load") {
		t.Fatalf("archive: %v", files)
	}

	answer = "I could not do it."
	if out := wait(start(202, nil)); out["status"] != "failed" || out["layout"] != nil {
		t.Fatalf("unusable answer accepted: %v", out)
	}

	release = make(chan struct{})
	id = start(202, nil)
	e.expect(204, "DELETE", "/api/v1/house3d/passthrough/"+id, admin, nil)
	if out := wait(id); out["status"] != "failed" || !strings.Contains(out["error"].(string), "stopped") {
		t.Fatalf("stop: %v", out)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatal("temporary archives were left behind")
	}
}
