package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

func TestHouse3DRealVideoNarration(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("FFmpeg required for real audio extraction")
	}
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	dir := t.TempDir()
	srv := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetHouseMediaDir(dir)
	defer srv.Stop()
	e := testEnv(t, srv)
	admin := e.adminToken()
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})
	kid := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "kid", "password": "password1"})["token"].(string)
	id := "1234567890abcdef1234567890abcdef"
	videoDir := filepath.Join(dir, id)
	if err := os.Mkdir(videoDir, 0700); err != nil {
		t.Fatal(err)
	}
	metadata, _ := json.Marshal(houseMedia{ID: id, Name: "walk.mp4", Kind: "video"})
	if err := os.WriteFile(filepath.Join(videoDir, "metadata.json"), metadata, 0600); err != nil {
		t.Fatal(err)
	}
	content := filepath.Join(videoDir, "content")
	output, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=16x16:d=31",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=31", "-c:v", "mpeg4", "-c:a", "aac", "-f", "mp4", content).CombinedOutput()
	if err != nil {
		t.Fatalf("fixture generation: %v %s", err, output)
	}
	path := "/api/v1/house3d/media/" + id + "/narration"
	e.expect(401, "POST", path, "", map[string]int{"start": 0})
	e.expect(403, "POST", path, kid, map[string]int{"start": 0})
	e.expect(400, "POST", path, admin, map[string]int{"start": 1})
	e.expect(409, "POST", path, admin, map[string]int{"start": 0})
	var calls atomic.Int32
	badTimestamps := false
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if err := r.ParseMultipartForm(2 << 20); err != nil {
			t.Error(err)
		}
		if r.FormValue("response_format") != "verbose_json" {
			t.Error("timestamp format missing")
		}
		file, _, err := r.FormFile("file")
		if err != nil {
			t.Error(err)
		} else {
			file.Close()
		}
		end := 0.5
		if badTimestamps {
			end = 100
		}
		json.NewEncoder(w).Encode(map[string]any{"text": "lamp by door", "segments": []map[string]any{{"start": 0.1, "end": end, "text": "lamp by door"}}})
	}))
	defer service.Close()
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{"mode": "disabled", "autonomy": "query", "messaging": map[string]string{
		"transcriptionUrl": service.URL + "/audio/transcriptions", "transcriptionModel": "small",
	}})
	first := e.expect(200, "POST", path, admin, map[string]int{"start": 0})
	if first["done"] != false || first["next"] != float64(30) {
		t.Fatal(first)
	}
	e.expect(200, "POST", path, admin, map[string]int{"start": 0})
	if calls.Load() != 1 {
		t.Fatal("cached narration was transcribed again")
	}
	badTimestamps = true
	e.expect(502, "POST", path, admin, map[string]int{"start": 30})
	badTimestamps = false
	last := e.expect(200, "POST", path, admin, map[string]int{"start": 30})
	segments := last["segments"].([]any)
	if last["done"] != true || segments[0].(map[string]any)["start"] != 30.1 {
		t.Fatal(last)
	}
	if err := os.Remove(content); err != nil {
		t.Fatal(err)
	}
	output, err = exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=16x16:d=1", "-c:v", "libvpx", "-f", "webm", "pipe:1").Output()
	if err != nil {
		t.Fatalf("silent fixture: %v %s", err, output)
	}
	if err := os.WriteFile(content, output, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(videoDir, "narration-0.json")); err != nil {
		t.Fatal(err)
	}
	silent := e.expect(200, "POST", path, admin, map[string]int{"start": 0})
	if silent["done"] != true || len(silent["segments"].([]any)) != 0 || calls.Load() != 3 {
		t.Fatal(silent)
	}
	e.expect(204, "DELETE", "/api/v1/house3d/media/"+id, admin, nil)
	e.expect(404, "POST", path, admin, map[string]int{"start": 0})
}
