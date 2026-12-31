package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
)

// updaterClient reaches the updater, a separate container that shares only a Unix socket with IAUT.
// See deploy/updater/updater.py for its protocol.
type updaterClient struct{ http *http.Client }

type updateRelease struct {
	Version     string `json:"version"`
	Revision    string `json:"revision"`
	Notes       string `json:"notes,omitempty"`
	PublishedAt string `json:"publishedAt,omitempty"`
}

type updateStatus struct {
	Configured bool           `json:"configured"`
	Installed  updateRelease  `json:"installed"`
	Latest     *updateRelease `json:"latest"`
	Available  bool           `json:"available"`
	State      string         `json:"state"` // idle, checking, building or installing
	Auto       bool           `json:"auto"`
	CheckedAt  *string        `json:"checkedAt"`
	CheckError string         `json:"checkError"`
	Last       *updateResult  `json:"last"`
}

type updateResult struct {
	Version string `json:"version"`
	OK      bool   `json:"ok"`
	Message string `json:"message"`
	At      string `json:"at"`
}

// SetUpdater connects the updater's socket; without one the interface does not offer updates.
func (s *Server) SetUpdater(socket string) *Server {
	if socket != "" {
		s.updater = &updaterClient{&http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", socket)
		}, DisableKeepAlives: true}}}
	}
	return s
}

func (s *Server) registerUpdates() {
	s.mux.HandleFunc("GET /api/v1/updates", s.admin(s.getUpdates))
	s.mux.HandleFunc("POST /api/v1/updates/check", s.admin(s.checkUpdates))
	s.mux.HandleFunc("POST /api/v1/updates/install", s.admin(s.installUpdate))
	s.mux.HandleFunc("PUT /api/v1/updates/settings", s.admin(s.putUpdateSettings))
}

var errUpdaterAway = errors.New("the updater is not running")

type updaterRefusal string

func (e updaterRefusal) Error() string { return string(e) }

func (c *updaterClient) call(ctx context.Context, method, path string, in any) (*updateStatus, error) {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Minute) // a check may have to fetch the repository
	defer cancel()
	body, err := json.Marshal(in)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://updater"+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, errUpdaterAway
	}
	defer res.Body.Close()
	dec := json.NewDecoder(io.LimitReader(res.Body, 64<<10))
	if res.StatusCode != http.StatusOK {
		var refusal problem
		if dec.Decode(&refusal) != nil || refusal.Error == "" {
			return nil, errUpdaterAway
		}
		return nil, updaterRefusal(refusal.Error)
	}
	out := &updateStatus{}
	if err := dec.Decode(out); err != nil {
		return nil, errUpdaterAway
	}
	out.Configured = true
	return out, nil
}

func (s *Server) updates(w http.ResponseWriter, r *http.Request, method, path string, in any) bool {
	if s.updater == nil {
		if method == http.MethodGet {
			write(w, 200, updateStatus{State: "idle"})
			return true
		}
		fail(w, 404, "updates are not set up on this system")
		return false
	}
	out, err := s.updater.call(r.Context(), method, path, in)
	var refusal updaterRefusal
	switch {
	case errors.As(err, &refusal):
		fail(w, 409, refusal.Error())
	case err != nil:
		fail(w, 502, err.Error())
	default:
		w.Header().Set("Cache-Control", "no-store")
		write(w, 200, out)
	}
	return err == nil
}

func (s *Server) getUpdates(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	s.updates(w, r, http.MethodGet, "/status", nil)
}

func (s *Server) checkUpdates(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	s.updates(w, r, http.MethodPost, "/check", struct{}{})
}

func (s *Server) installUpdate(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in struct {
		Version string `json:"version"`
	}
	if decode(w, r, &in) && s.updates(w, r, http.MethodPost, "/install", in) {
		s.st.Audit(r.Context(), p.User.ID, "update.install", "", in.Version)
	}
}

func (s *Server) putUpdateSettings(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in struct {
		Auto *bool `json:"auto"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Auto == nil {
		fail(w, 400, "auto is required")
		return
	}
	if s.updates(w, r, http.MethodPost, "/settings", in) {
		detail := "ask first"
		if *in.Auto {
			detail = "automatic"
		}
		s.st.Audit(r.Context(), p.User.ID, "update.settings", "", detail)
	}
}
