package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

func TestHouseScanPersistenceAndPermissions(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	srv := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetHouseMediaDir(t.TempDir())
	defer srv.Stop()
	e := testEnv(t, srv)
	admin := e.adminToken()
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "scanuser", "password": "password1", "role": "user"})
	user := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "scanuser", "password": "password1"})["token"].(string)

	req := httptest.NewRequest("POST", "/api/v1/house3d/media?name=room.glb&kind=scan", bytes.NewBufferString("scan"))
	req.Header.Set("Authorization", "Bearer "+admin)
	req.Header.Set("Content-Type", "model/gltf-binary")
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	if rec.Code != 201 {
		t.Fatalf("scan upload: %d %s", rec.Code, rec.Body.String())
	}
	var item houseMedia
	if err := json.Unmarshal(rec.Body.Bytes(), &item); err != nil {
		t.Fatal(err)
	}
	e.expect(403, "GET", "/api/v1/house3d/media/"+item.ID, user, nil)
	e.expect(400, "PUT", "/api/v1/house3d", admin, houseRecord{Layout: houseLayout{Rooms: []houseRoom{}, Scans: []houseScan{{ID: "missing"}}}})
	e.expect(200, "PUT", "/api/v1/house3d", admin, houseRecord{Layout: houseLayout{Rooms: []houseRoom{}, Scans: []houseScan{{ID: item.ID}}}})
	adminView := e.expect(200, "GET", "/api/v1/house3d", admin, nil)
	if adminView["layout"].(map[string]any)["scans"].([]any)[0].(map[string]any)["id"] != item.ID {
		t.Fatal("administrator did not receive the saved scan reference")
	}
	userView := e.expect(200, "GET", "/api/v1/house3d", user, nil)
	if _, ok := userView["layout"].(map[string]any)["scans"]; ok {
		t.Fatal("scan reference disclosed to a non-administrator")
	}
	e.expect(409, "DELETE", "/api/v1/house3d/media/"+item.ID, admin, nil)
	e.expect(200, "PUT", "/api/v1/house3d", admin, houseRecord{Revision: 1, Layout: houseLayout{Rooms: []houseRoom{}}})
	e.expect(204, "DELETE", "/api/v1/house3d/media/"+item.ID, admin, nil)
	if validHouseMedia("photo.png", "scan", "model/gltf-binary") || validHouseMedia("scan.glb", "scan", "text/html") {
		t.Fatal("invalid scan filename or content type accepted")
	}
}

func TestHouse3DPDFUploads(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	srv := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetHouseMediaDir(t.TempDir())
	defer srv.Stop()
	e := testEnv(t, srv)
	admin := e.adminToken()
	path := "/api/v1/house3d/media?name=plan.pdf&kind=pdf"
	upload := func(contentType string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", path, bytes.NewBufferString("%PDF-1.4 test"))
		req.Header.Set("Authorization", "Bearer "+admin)
		req.Header.Set("Content-Type", contentType)
		rec := httptest.NewRecorder()
		e.h.ServeHTTP(rec, req)
		return rec
	}
	if rec := upload("text/html"); rec.Code != 400 {
		t.Fatalf("unexpected PDF content type accepted: %d", rec.Code)
	}
	rec := upload("application/pdf")
	if rec.Code != 201 {
		t.Fatalf("PDF upload failed: %d %s", rec.Code, rec.Body.String())
	}
	var item houseMedia
	if err := json.Unmarshal(rec.Body.Bytes(), &item); err != nil || item.Kind != "pdf" || item.ContentType != "application/pdf" {
		t.Fatalf("invalid PDF metadata: %+v %v", item, err)
	}
	code, _, content := e.do("GET", "/api/v1/house3d/media/"+item.ID, admin, nil)
	if code != 200 || string(content) != "%PDF-1.4 test" {
		t.Fatalf("PDF download: %d %s", code, content)
	}
	e.expect(400, "POST", "/api/v1/house3d/media/uploads", admin,
		map[string]any{"name": "plan.pdf", "kind": "pdf", "contentType": "application/pdf", "size": 60<<20 + 1})
	id := e.expect(201, "POST", "/api/v1/house3d/media/uploads", admin,
		map[string]any{"name": "plan.pdf", "kind": "pdf", "contentType": "application/pdf", "size": 6})["id"].(string)
	req := httptest.NewRequest("PUT", "/api/v1/house3d/media/uploads/"+id+"?offset=0", bytes.NewBufferString("%PDF-x"))
	req.Header.Set("Authorization", "Bearer "+admin)
	chunk := httptest.NewRecorder()
	e.h.ServeHTTP(chunk, req)
	if chunk.Code != 201 {
		t.Fatalf("chunked PDF upload failed: %d %s", chunk.Code, chunk.Body.String())
	}
	code, _, content = e.do("GET", "/api/v1/house3d/media/"+id, admin, nil)
	if code != 200 || string(content) != "%PDF-x" {
		t.Fatalf("chunked PDF download: %d %s", code, content)
	}
}

func TestHouse3DChunkUploadAssemblyAndOwnership(t *testing.T) {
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
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "other", "password": "password1", "role": "admin"})
	other := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "other", "password": "password1"})["token"].(string)
	input := map[string]any{"name": "walk.mp4", "kind": "video", "contentType": "video/mp4", "size": 6}
	e.expect(400, "POST", "/api/v1/house3d/media/uploads", admin, map[string]any{"name": "walk.mp4", "kind": "video", "size": 513 << 20})
	id := e.expect(201, "POST", "/api/v1/house3d/media/uploads", admin, input)["id"].(string)
	path := "/api/v1/house3d/media/uploads/" + id
	e.expect(403, "DELETE", path, other, nil)
	if out := e.expect(200, "GET", "/api/v1/house3d/media", admin, nil); out != nil {
		t.Fatal(out)
	}
	appendChunk := func(status int, token, offset, data string) {
		req := httptest.NewRequest("PUT", path+"?offset="+offset, bytes.NewBufferString(data))
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		e.h.ServeHTTP(rec, req)
		if rec.Code != status {
			t.Fatalf("append %s: %d %s", offset, rec.Code, rec.Body.String())
		}
	}
	appendChunk(403, other, "0", "abc")
	appendChunk(409, admin, "1", "abc")
	appendChunk(200, admin, "0", "abc")
	appendChunk(409, admin, "0", "abc")
	appendChunk(409, admin, "3", "defg")
	large := httptest.NewRequest("PUT", path+"?offset=3", bytes.NewReader(nil))
	large.Header.Set("Authorization", "Bearer "+admin)
	large.ContentLength = houseUploadChunkLimit + 1
	largeResult := httptest.NewRecorder()
	e.h.ServeHTTP(largeResult, large)
	if largeResult.Code != 413 {
		t.Fatalf("oversized chunk: %d", largeResult.Code)
	}
	restarted := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetHouseMediaDir(dir)
	defer restarted.Stop()
	e.h = restarted.Handler()
	appendChunk(201, admin, "3", "def")
	code, _, content := e.do("GET", "/api/v1/house3d/media/"+id, admin, nil)
	if code != 200 || string(content) != "abcdef" {
		t.Fatalf("assembled content: %d %s", code, content)
	}
	if _, err := os.Stat(filepath.Join(dir, ".upload-"+id)); !os.IsNotExist(err) {
		t.Fatalf("completed upload still staged: %v", err)
	}
	appendChunk(404, admin, "6", "ghi")
	e.expect(404, "DELETE", path, admin, nil)
	discard := e.expect(201, "POST", "/api/v1/house3d/media/uploads", admin, input)["id"].(string)
	e.expect(204, "DELETE", "/api/v1/house3d/media/uploads/"+discard, admin, nil)
	if _, err := os.Stat(filepath.Join(dir, ".upload-"+discard)); !os.IsNotExist(err) {
		t.Fatalf("discarded upload still staged: %v", err)
	}
	expired := e.expect(201, "POST", "/api/v1/house3d/media/uploads", admin, input)["id"].(string)
	expiredContent := filepath.Join(dir, ".upload-"+expired, "content")
	old := time.Now().Add(-25 * time.Hour)
	if err := os.Chtimes(expiredContent, old, old); err != nil {
		t.Fatal(err)
	}
	e.expect(201, "POST", "/api/v1/house3d/media/uploads", admin, input)
	if _, err := os.Stat(expiredContent); !os.IsNotExist(err) {
		t.Fatalf("expired upload not discarded: %v", err)
	}
}

func TestHouse3DMediaPersistenceAndPermissions(t *testing.T) {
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
	e.expect(401, "GET", "/api/v1/house3d/media", "", nil)
	e.expect(403, "GET", "/api/v1/house3d/media", kid, nil)

	request := func(method, path, token string, body []byte, contentType string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		rec := httptest.NewRecorder()
		e.h.ServeHTTP(rec, req)
		return rec
	}
	path := "/api/v1/house3d/media?name=room.png&kind=image"
	if got := request("POST", path, kid, []byte("image"), "image/png"); got.Code != 403 {
		t.Fatalf("non-admin upload: %d", got.Code)
	}
	if got := request("POST", path, admin, []byte("image"), "text/html"); got.Code != 400 {
		t.Fatalf("invalid type: %d", got.Code)
	}
	if got := request("POST", path, admin, nil, "image/png"); got.Code != 413 {
		t.Fatalf("empty upload: %d", got.Code)
	}
	large := httptest.NewRequest("POST", path, bytes.NewReader(nil))
	large.Header.Set("Authorization", "Bearer "+admin)
	large.Header.Set("Content-Type", "image/png")
	large.ContentLength = 60<<20 + 1
	largeResult := httptest.NewRecorder()
	e.h.ServeHTTP(largeResult, large)
	if largeResult.Code != 413 {
		t.Fatalf("oversized upload: %d", largeResult.Code)
	}
	uploaded := request("POST", path, admin, []byte("image"), "image/png")
	if uploaded.Code != 201 {
		t.Fatalf("upload: %d %s", uploaded.Code, uploaded.Body.String())
	}
	var item houseMedia
	if err := json.Unmarshal(uploaded.Body.Bytes(), &item); err != nil || item.Name != "room.png" || item.Size != 5 {
		t.Fatalf("metadata: %+v %v", item, err)
	}
	mediaPath := "/api/v1/house3d/media/" + item.ID
	if got := request("GET", mediaPath, kid, nil, ""); got.Code != 403 {
		t.Fatalf("non-admin download: %d", got.Code)
	}
	if got := request("DELETE", mediaPath, kid, nil, ""); got.Code != 403 {
		t.Fatalf("non-admin delete: %d", got.Code)
	}

	restarted := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetHouseMediaDir(dir)
	defer restarted.Stop()
	e.h = restarted.Handler()
	listed := request("GET", "/api/v1/house3d/media", admin, nil, "")
	var items []houseMedia
	if listed.Code != 200 || json.Unmarshal(listed.Body.Bytes(), &items) != nil || len(items) != 1 || items[0].ID != item.ID {
		t.Fatalf("media did not persist: %d %s", listed.Code, listed.Body.String())
	}
	got := request("GET", mediaPath, admin, nil, "")
	if got.Code != 200 || got.Body.String() != "image" || got.Header().Get("Content-Type") != "application/octet-stream" || got.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("download: %d %s %v", got.Code, got.Body.String(), got.Header())
	}
	if got := request("GET", "/api/v1/house3d/media/invalid", admin, nil, ""); got.Code != 404 {
		t.Fatalf("invalid id: %d", got.Code)
	}
	if got := request("DELETE", mediaPath, admin, nil, ""); got.Code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", got.Code, got.Body.String())
	}
	if got := request("GET", mediaPath, admin, nil, ""); got.Code != 404 {
		t.Fatalf("deleted media accessible: %d", got.Code)
	}
}
