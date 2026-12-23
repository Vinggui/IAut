package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
)

const polyhavenAPI = "https://api.polyhaven.com"

func fetchPolyhaven(ctx context.Context, client *http.Client, url string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "IAut/1.0 (https://github.com/Vinggui/IAut; 3D house)")
	req.Header.Set("Accept", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, errors.New("asset provider returned an error")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 3<<20+1))
	if err != nil || len(data) > 3<<20 || !json.Valid(data) {
		return nil, errors.New("asset provider returned invalid data")
	}
	return data, nil
}

func (s *Server) proxyHouseAssets(w http.ResponseWriter, r *http.Request, path string) {
	enabled, err := s.houseEnabled(r)
	if err != nil {
		fail(w, 500, "could not load house settings")
		return
	}
	if !enabled {
		fail(w, 409, "3D house is disabled")
		return
	}
	client := &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	data, err := fetchPolyhaven(r.Context(), client, polyhavenAPI+path)
	if err != nil {
		fail(w, 502, "could not load Poly Haven assets")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(data)
}

func (s *Server) houseAssetCatalog(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	s.proxyHouseAssets(w, r, "/assets?t=models")
}

func (s *Server) houseAssetFiles(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	id := r.PathValue("id")
	if !validHouseID(id) || strings.Contains(id, "..") {
		fail(w, 400, "invalid asset ID")
		return
	}
	s.proxyHouseAssets(w, r, "/files/"+id)
}
