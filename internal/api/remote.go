package api

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/remote"
)

// RemoteAccess is the remote-access manager as the API sees it.
type RemoteAccess interface {
	Apply(c remote.Config)
	Status() remote.Status
}

// SetRemote enables the /remote endpoints (admin only).
func (s *Server) SetRemote(r RemoteAccess) *Server {
	s.remote = r
	s.mux.HandleFunc("GET /api/v1/remote", s.admin(s.getRemote))
	s.mux.HandleFunc("PUT /api/v1/remote", s.admin(s.putRemote))
	return s
}

// LoadRemoteConfig returns the saved remote-access settings, or the default (off).
func LoadRemoteConfig(ctx context.Context, st interface {
	Setting(context.Context, string) (string, error)
}) (remote.Config, error) {
	cfg := remote.Default()
	raw, err := st.Setting(ctx, remote.SettingKey)
	if err != nil || raw == "" {
		return cfg, err
	}
	err = json.Unmarshal([]byte(raw), &cfg)
	return cfg, err
}

// viaTunnel reports whether the request reached the kernel through a tunnel provider rather than
// the local network. cloudflared adds Cf-Connecting-Ip with the real client address.
func viaTunnel(r *http.Request) bool {
	return r.Header.Get("Cf-Connecting-Ip") != ""
}

type remoteOut struct {
	Provider string        `json:"provider"`
	Mode     string        `json:"mode"`
	Hostname string        `json:"hostname"`
	HasToken bool          `json:"hasToken"`
	Status   remote.Status `json:"status"`
	// ViaTunnel tells the UI that this very page came through the tunnel, so turning it off
	// would cut the current connection.
	ViaTunnel bool `json:"viaTunnel"`
}

func (s *Server) remoteView(c remote.Config, r *http.Request) remoteOut {
	return remoteOut{Provider: c.Provider, Mode: c.Mode, Hostname: c.Hostname, HasToken: c.Token != "",
		Status: s.remote.Status(), ViaTunnel: viaTunnel(r)}
}

func (s *Server) getRemote(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	cfg, err := LoadRemoteConfig(r.Context(), s.st)
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	write(w, 200, s.remoteView(cfg, r))
}

type remoteIn struct {
	remote.Config
	ClearToken bool `json:"clearToken"`
}

func (s *Server) putRemote(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in remoteIn
	if !decode(w, r, &in) {
		return
	}
	old, err := LoadRemoteConfig(r.Context(), s.st)
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	cfg := in.Config
	cfg.Normalize()
	// A blank token keeps the stored one; it is never sent back to the browser.
	switch {
	case in.ClearToken:
		cfg.Token = ""
	case cfg.Token == "":
		cfg.Token = old.Token
	}
	if err := cfg.Validate(); err != nil {
		fail(w, 400, err.Error())
		return
	}
	raw, _ := json.Marshal(cfg)
	if err := s.st.SetSetting(r.Context(), remote.SettingKey, string(raw)); err != nil {
		fail(w, 500, "internal error")
		return
	}
	s.remote.Apply(cfg)
	s.st.Audit(r.Context(), p.User.ID, "remote.config", "", cfg.Provider+"/"+cfg.Mode)
	write(w, 200, s.remoteView(cfg, r))
}
