package api

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Vinggui/iaut/internal/auth"
)

type houseMedia struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Kind        string    `json:"kind"`
	ContentType string    `json:"contentType"`
	Size        int64     `json:"size"`
	CreatedAt   time.Time `json:"createdAt"`
}

func validHouseMedia(name, kind, contentType string) bool {
	validType := (kind == "image" || kind == "video") && strings.HasPrefix(contentType, kind+"/") ||
		kind == "pdf" && contentType == "application/pdf" ||
		kind == "scan" && (contentType == "model/gltf-binary" || contentType == "model/gltf+json" || contentType == "" || contentType == "application/octet-stream") &&
			(strings.HasSuffix(strings.ToLower(name), ".glb") || strings.HasSuffix(strings.ToLower(name), ".gltf")) ||
		(kind == "image" || kind == "video" || kind == "pdf") && (contentType == "" || contentType == "application/octet-stream")
	return name != "" && utf8.RuneCountInString(name) <= 255 && !strings.ContainsAny(name, "\x00\r\n") &&
		validType
}

func houseMediaLimit(kind string) int64 {
	if kind == "video" || kind == "scan" {
		return 512 << 20
	}
	return 60 << 20
}

func (s *Server) validHouseScan(id string) bool {
	if !validMediaID(id) || s.houseMediaDir == "" {
		return false
	}
	data, err := os.ReadFile(filepath.Join(s.houseMediaDir, id, "metadata.json"))
	var item houseMedia
	if err != nil || json.Unmarshal(data, &item) != nil || item.ID != id || item.Kind != "scan" {
		return false
	}
	info, err := os.Stat(filepath.Join(s.houseMediaDir, id, "content"))
	return err == nil && info.Mode().IsRegular()
}

func validMediaID(id string) bool {
	if len(id) != 32 {
		return false
	}
	for _, c := range id {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

func (s *Server) mediaDir(w http.ResponseWriter) bool {
	if s.houseMediaDir == "" {
		fail(w, http.StatusServiceUnavailable, "house media storage is unavailable")
		return false
	}
	if err := os.MkdirAll(s.houseMediaDir, 0700); err != nil {
		fail(w, http.StatusInternalServerError, "could not access house media storage")
		return false
	}
	return true
}

func (s *Server) listHouseMedia(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	s.houseMediaMu.Lock()
	defer s.houseMediaMu.Unlock()
	if !s.mediaDir(w) {
		return
	}
	entries, err := os.ReadDir(s.houseMediaDir)
	if err != nil {
		fail(w, 500, "could not list house media")
		return
	}
	items := make([]houseMedia, 0)
	for _, entry := range entries {
		if !entry.IsDir() || !validMediaID(entry.Name()) {
			continue
		}
		data, err := os.ReadFile(filepath.Join(s.houseMediaDir, entry.Name(), "metadata.json"))
		var item houseMedia
		if err != nil || json.Unmarshal(data, &item) != nil || item.ID != entry.Name() {
			fail(w, 500, "could not read house media metadata")
			return
		}
		items = append(items, item)
	}
	sort.Slice(items, func(i, j int) bool { return items[i].CreatedAt.Before(items[j].CreatedAt) })
	w.Header().Set("Cache-Control", "no-store")
	write(w, 200, items)
}

func (s *Server) uploadHouseMedia(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	name, kind := strings.TrimSpace(r.URL.Query().Get("name")), r.URL.Query().Get("kind")
	contentType := r.Header.Get("Content-Type")
	if !validHouseMedia(name, kind, contentType) {
		fail(w, 400, "invalid house media")
		return
	}
	if !s.mediaDir(w) {
		return
	}
	limit := houseMediaLimit(kind)
	if r.ContentLength > limit {
		fail(w, 413, "house media is too large")
		return
	}
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		fail(w, 500, "could not create house media")
		return
	}
	id := hex.EncodeToString(random[:])
	temp, err := os.MkdirTemp(s.houseMediaDir, ".upload-")
	if err != nil {
		fail(w, 500, "could not create house media")
		return
	}
	defer os.RemoveAll(temp)
	file, err := os.OpenFile(filepath.Join(temp, "content"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		fail(w, 500, "could not create house media")
		return
	}
	size, copyErr := io.Copy(file, io.LimitReader(r.Body, limit+1))
	closeErr := file.Close()
	if copyErr != nil || closeErr != nil {
		fail(w, 500, "could not save house media")
		return
	}
	if size == 0 || size > limit {
		fail(w, 413, "house media is empty or too large")
		return
	}
	item := houseMedia{ID: id, Name: name, Kind: kind, ContentType: contentType, Size: size, CreatedAt: time.Now().UTC()}
	data, err := json.Marshal(item)
	if err != nil || os.WriteFile(filepath.Join(temp, "metadata.json"), data, 0600) != nil {
		fail(w, 500, "could not save house media metadata")
		return
	}
	s.houseMediaMu.Lock()
	err = os.Rename(temp, filepath.Join(s.houseMediaDir, id))
	s.houseMediaMu.Unlock()
	if err != nil {
		fail(w, 500, "could not save house media")
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "house3d.media.upload", id, "")
	write(w, 201, item)
}

func (s *Server) getHouseMedia(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	id := r.PathValue("id")
	if !validMediaID(id) {
		fail(w, 404, "house media not found")
		return
	}
	if !s.mediaDir(w) {
		return
	}
	file, err := os.Open(filepath.Join(s.houseMediaDir, id, "content"))
	if errors.Is(err, os.ErrNotExist) {
		fail(w, 404, "house media not found")
		return
	}
	if err != nil {
		fail(w, 500, "could not read house media")
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		fail(w, 500, "could not read house media")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", "attachment")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "media", info.ModTime(), file)
}

func (s *Server) deleteHouseMedia(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	id := r.PathValue("id")
	if !validMediaID(id) {
		fail(w, 404, "house media not found")
		return
	}
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	raw, err := s.st.Setting(r.Context(), houseSetting)
	var record houseRecord
	if err != nil || raw != "" && json.Unmarshal([]byte(raw), &record) != nil {
		fail(w, 500, "could not load house")
		return
	}
	for _, scan := range record.Layout.Scans {
		if scan.ID == id {
			fail(w, 409, "remove the scan from the saved house before deleting it")
			return
		}
	}
	s.houseMediaMu.Lock()
	defer s.houseMediaMu.Unlock()
	if !s.mediaDir(w) {
		return
	}
	path := filepath.Join(s.houseMediaDir, id)
	if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
		fail(w, 404, "house media not found")
		return
	} else if err != nil {
		fail(w, 500, "could not delete house media")
		return
	}
	if err := os.RemoveAll(path); err != nil {
		fail(w, 500, "could not delete house media")
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "house3d.media.delete", id, "")
	w.WriteHeader(http.StatusNoContent)
}
