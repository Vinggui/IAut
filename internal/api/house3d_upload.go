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
	"strconv"
	"strings"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
)

const houseUploadChunkLimit = 8 << 20

type houseUpload struct {
	Media houseMedia `json:"media"`
	Owner string     `json:"owner"`
}

func (s *Server) startHouseMediaUpload(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var item houseMedia
	if !decode(w, r, &item) {
		return
	}
	item.Name = strings.TrimSpace(item.Name)
	if !validHouseMedia(item.Name, item.Kind, item.ContentType) || item.Size <= 0 || item.Size > houseMediaLimit(item.Kind) {
		fail(w, 400, "invalid house media or size")
		return
	}
	s.houseMediaMu.Lock()
	defer s.houseMediaMu.Unlock()
	if !s.mediaDir(w) {
		return
	}
	// Abandoned partial uploads expire; they are never exposed in the media library.
	entries, err := os.ReadDir(s.houseMediaDir)
	if err != nil {
		fail(w, 500, "could not access house uploads")
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), ".upload-") || !validMediaID(strings.TrimPrefix(entry.Name(), ".upload-")) {
			continue
		}
		info, err := os.Stat(filepath.Join(s.houseMediaDir, entry.Name(), "content"))
		if err != nil {
			fail(w, 500, "could not inspect house upload")
			return
		}
		if time.Since(info.ModTime()) > 24*time.Hour {
			if err := os.RemoveAll(filepath.Join(s.houseMediaDir, entry.Name())); err != nil {
				fail(w, 500, "could not remove expired house upload")
				return
			}
		}
	}
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		fail(w, 500, "could not create house upload")
		return
	}
	item.ID = hex.EncodeToString(random[:])
	item.CreatedAt = time.Now().UTC()
	path := filepath.Join(s.houseMediaDir, ".upload-"+item.ID)
	if err := os.Mkdir(path, 0700); err != nil {
		fail(w, 500, "could not create house upload")
		return
	}
	data, err := json.Marshal(houseUpload{Media: item, Owner: p.User.ID})
	if err != nil || os.WriteFile(filepath.Join(path, "upload.json"), data, 0600) != nil ||
		os.WriteFile(filepath.Join(path, "content"), nil, 0600) != nil {
		os.RemoveAll(path)
		fail(w, 500, "could not create house upload")
		return
	}
	write(w, 201, map[string]string{"id": item.ID})
}

func (s *Server) readHouseUpload(w http.ResponseWriter, r *http.Request, p *auth.Principal) (houseUpload, string, bool) {
	var upload houseUpload
	id := r.PathValue("id")
	if !validMediaID(id) {
		fail(w, 404, "house upload not found")
		return upload, "", false
	}
	if !s.mediaDir(w) {
		return upload, "", false
	}
	path := filepath.Join(s.houseMediaDir, ".upload-"+id)
	data, err := os.ReadFile(filepath.Join(path, "upload.json"))
	if errors.Is(err, os.ErrNotExist) {
		fail(w, 404, "house upload not found")
		return upload, "", false
	}
	if err != nil || json.Unmarshal(data, &upload) != nil || upload.Media.ID != id {
		fail(w, 500, "could not read house upload")
		return upload, "", false
	}
	if upload.Owner != p.User.ID {
		fail(w, 403, "house upload belongs to another administrator")
		return upload, "", false
	}
	return upload, path, true
}

func (s *Server) appendHouseMediaUpload(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || offset < 0 {
		fail(w, 400, "invalid upload offset")
		return
	}
	if r.ContentLength > houseUploadChunkLimit {
		fail(w, 413, "upload chunk is too large")
		return
	}
	// Bound memory and request size before taking the storage lock.
	data, err := io.ReadAll(io.LimitReader(r.Body, houseUploadChunkLimit+1))
	if err != nil {
		fail(w, 400, "could not read upload chunk")
		return
	}
	if len(data) == 0 || len(data) > houseUploadChunkLimit {
		fail(w, 413, "upload chunk is empty or too large")
		return
	}
	s.houseMediaMu.Lock()
	defer s.houseMediaMu.Unlock()
	upload, path, ok := s.readHouseUpload(w, r, p)
	if !ok {
		return
	}
	file, err := os.OpenFile(filepath.Join(path, "content"), os.O_WRONLY, 0600)
	if err != nil {
		fail(w, 500, "could not open house upload")
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		fail(w, 500, "could not inspect house upload")
		return
	}
	if offset != info.Size() || offset > upload.Media.Size || int64(len(data)) > upload.Media.Size-offset {
		fail(w, 409, "upload offset or size does not match")
		return
	}
	if _, err := file.WriteAt(data, offset); err != nil {
		fail(w, 500, "could not save upload chunk")
		return
	}
	if err := file.Close(); err != nil {
		fail(w, 500, "could not save upload chunk")
		return
	}
	received := offset + int64(len(data))
	if received < upload.Media.Size {
		write(w, 200, map[string]any{"received": received})
		return
	}
	metadata, err := json.Marshal(upload.Media)
	if err != nil || os.WriteFile(filepath.Join(path, "metadata.json"), metadata, 0600) != nil {
		fail(w, 500, "could not save house media metadata")
		return
	}
	if err := os.Rename(path, filepath.Join(s.houseMediaDir, upload.Media.ID)); err != nil {
		fail(w, 500, "could not finish house upload")
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "house3d.media.upload", upload.Media.ID, "")
	write(w, 201, map[string]any{"received": received, "media": upload.Media})
}

func (s *Server) abortHouseMediaUpload(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	s.houseMediaMu.Lock()
	defer s.houseMediaMu.Unlock()
	_, path, ok := s.readHouseUpload(w, r, p)
	if !ok {
		return
	}
	if err := os.RemoveAll(path); err != nil {
		fail(w, 500, "could not discard house upload")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
