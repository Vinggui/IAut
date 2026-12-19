package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

// DeviceHeader carries a device credential. Both LAN and tunnel login require authorization.
const DeviceHeader = "X-Iaut-Device"

type pairedCtxKey struct{}
type bootstrapCtxKey struct{}

// pairedDevice returns the validated device, or nil for requests authorized by a bearer credential.
func pairedDevice(r *http.Request) *store.PairedDevice {
	d, _ := r.Context().Value(pairedCtxKey{}).(*store.PairedDevice)
	return d
}

func clientIP(r *http.Request) string {
	if ip := r.Header.Get("Cf-Connecting-Ip"); ip != "" {
		return ip
	}
	host := r.RemoteAddr
	if i := strings.LastIndexByte(host, ':'); i > 0 {
		host = host[:i]
	}
	return strings.Trim(host, "[]")
}

// SetBootstrap enables a local-only, ten-minute first-setup credential.
func (s *Server) SetBootstrap(secret string) *Server {
	return s.setBootstrap(secret, false)
}

// SetRecovery enables a local-only, one-use device recovery credential.
func (s *Server) SetRecovery(secret string) *Server {
	return s.setBootstrap(secret, true)
}

func (s *Server) setBootstrap(secret string, recovery bool) *Server {
	s.bootstrapMu.Lock()
	defer s.bootstrapMu.Unlock()
	s.bootstrapHash = auth.HashSecret(secret)
	s.bootstrapUntil = time.Now().Add(auth.PairingCodeTTL)
	s.bootstrapRecovery = recovery
	return s
}

func (s *Server) recoveryAvailable() bool {
	s.bootstrapMu.Lock()
	defer s.bootstrapMu.Unlock()
	return s.bootstrapRecovery && s.bootstrapHash != "" && time.Now().Before(s.bootstrapUntil)
}

func (s *Server) isBootstrap(r *http.Request) bool {
	s.bootstrapMu.Lock()
	defer s.bootstrapMu.Unlock()
	key := r.Header.Get(DeviceHeader)
	return !viaTunnel(r) && key != "" && s.bootstrapHash != "" &&
		time.Now().Before(s.bootstrapUntil) && auth.HashSecret(key) == s.bootstrapHash
}

// gateDevice protects login on every route. The shell can load, but no account or system API is
// exposed without a device key, a valid bearer credential, or a scoped host-issued bootstrap key.
func (s *Server) gateDevice(w http.ResponseWriter, r *http.Request) (*http.Request, bool) {
	if r.Method == http.MethodPost && (r.URL.Path == "/api/v1/pair" || r.URL.Path == "/api/v1/connections/probe") {
		return r, true
	}
	if s.isBootstrap(r) && (r.URL.Path == "/api/v1/system" || r.URL.Path == "/api/v1/setup" || r.URL.Path == "/api/v1/auth/login") {
		n, err := s.st.CountUsers(r.Context())
		if err != nil {
			fail(w, 500, "internal error")
			return r, false
		}
		recovery := s.recoveryAvailable()
		if n == 0 && !recovery && r.URL.Path != "/api/v1/auth/login" ||
			n > 0 && recovery && (r.URL.Path == "/api/v1/system" || r.Method == http.MethodGet && r.URL.Path == "/api/v1/setup" || r.Method == http.MethodPost && r.URL.Path == "/api/v1/auth/login") {
			return r.WithContext(context.WithValue(r.Context(), bootstrapCtxKey{}, true)), true
		}
	}
	if r.Header.Get(DeviceHeader) == "" && bearer(r) != "" {
		if _, err := s.au.Authenticate(r.Context(), bearer(r)); err == nil {
			return r, true
		} else if !errors.Is(err, auth.ErrUnauthenticated) {
			fail(w, 500, "internal error")
			return r, false
		}
	}
	d, err := s.au.VerifyDevice(r.Context(), r.Header.Get(DeviceHeader), clientIP(r))
	if errors.Is(err, auth.ErrUnauthenticated) {
		bootstrapAvailable := false
		recoveryAvailable := false
		if r.URL.Path == "/api/v1/system" && !viaTunnel(r) {
			n, err := s.st.CountUsers(r.Context())
			if err != nil {
				fail(w, 500, "internal error")
				return r, false
			}
			recoveryAvailable = n > 0 && s.recoveryAvailable()
			bootstrapAvailable = n == 0 || recoveryAvailable
		}
		w.Header().Set("Cache-Control", "no-store")
		write(w, 401, problem{Error: "a valid connection invitation or device credential is required before login", Code: "device_required", BootstrapAvailable: bootstrapAvailable, RecoveryAvailable: recoveryAvailable})
		return r, false
	} else if err != nil {
		fail(w, 500, "internal error")
		return r, false
	}
	return r.WithContext(context.WithValue(r.Context(), pairedCtxKey{}, d)), true
}

func (s *Server) registerPairing() {
	m := s.mux
	m.HandleFunc("POST /api/v1/pair", s.redeemPairing)
	m.HandleFunc("POST /api/v1/connections/probe", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Code string `json:"code"`
		}
		if !decode(w, r, &in) {
			return
		}
		if err := s.au.CheckPairingCode(r.Context(), in.Code); errors.Is(err, auth.ErrPairingCode) {
			fail(w, 401, "invalid or expired invitation")
		} else if err != nil {
			fail(w, 500, "internal error")
		} else {
			w.Header().Set("Cache-Control", "no-store")
			write(w, 200, s.systemInfo())
		}
	})
	m.HandleFunc("POST /api/v1/me/pairing", s.authed(s.createPairing))
	m.HandleFunc("POST /api/v1/connections/invitation", s.admin(s.createInvitation))
	m.HandleFunc("POST /api/v1/connections/handoff", func(w http.ResponseWriter, r *http.Request) {
		issue := func(userID string) {
			code, until, err := s.au.NewHandoffCode(userID)
			if err != nil {
				fail(w, 500, "internal error")
				return
			}
			s.st.Audit(r.Context(), userID, "device.handoff", "", "")
			w.Header().Set("Cache-Control", "no-store")
			write(w, 201, map[string]any{"code": code, "expiresAt": until.UTC(), "system": s.systemInfo()})
		}
		if bearer(r) != "" {
			s.authed(func(w http.ResponseWriter, r *http.Request, p *auth.Principal) { issue(p.User.ID) })(w, r)
		} else if d := pairedDevice(r); d != nil {
			issue(d.UserID)
		} else {
			s.authed(func(w http.ResponseWriter, r *http.Request, p *auth.Principal) { issue(p.User.ID) })(w, r)
		}
	})
	m.HandleFunc("GET /api/v1/me/devices", s.authed(func(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
		s.listPaired(w, r, p.User.ID)
	}))
	m.HandleFunc("DELETE /api/v1/me/devices/{id}", s.authed(func(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
		s.unpair(w, r, p, p.User.ID)
	}))
	m.HandleFunc("GET /api/v1/paired-devices", s.admin(func(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
		s.listPaired(w, r, "")
	}))
	m.HandleFunc("DELETE /api/v1/paired-devices/{id}", s.admin(func(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
		s.unpair(w, r, p, "")
	}))
}

func (s *Server) createPairing(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	s.issueInvitation(w, r, p, p.User.ID)
}

func (s *Server) createInvitation(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in struct {
		UserID string `json:"userId"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.UserID == "" {
		in.UserID = p.User.ID
	}
	u, err := s.st.GetUser(r.Context(), in.UserID)
	if err != nil {
		storeErr(w, err)
		return
	}
	if u.Disabled {
		fail(w, 400, "cannot invite a disabled account")
		return
	}
	s.issueInvitation(w, r, p, u.ID)
}

func (s *Server) issueInvitation(w http.ResponseWriter, r *http.Request, p *auth.Principal, userID string) {
	code, until, err := s.au.NewPairingCode(userID)
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "device.pairing", userID, "")
	w.Header().Set("Cache-Control", "no-store")
	write(w, 201, map[string]any{"code": code, "expiresAt": until.UTC(), "system": s.systemInfo(), "publicUrl": s.publicURL()})
}

func (s *Server) redeemPairing(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code     string `json:"code"`
		Name     string `json:"name"`
		SystemID string `json:"systemId"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.SystemID != "" && in.SystemID != s.info.ID {
		fail(w, 400, "invitation belongs to another system")
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = "Device"
	}
	if len([]rune(name)) > 64 {
		name = string([]rune(name)[:64])
	}
	key, d, err := s.au.RedeemPairingCode(r.Context(), strings.TrimSpace(in.Code), name, clientIP(r))
	if errors.Is(err, auth.ErrPairingCode) {
		fail(w, 400, err.Error())
		return
	} else if err != nil {
		fail(w, 500, "internal error")
		return
	}
	s.st.Audit(r.Context(), d.UserID, "device.paired", d.ID, d.Name)
	w.Header().Set("Cache-Control", "no-store")
	write(w, 201, map[string]any{"key": key, "device": d, "system": s.systemInfo(), "publicUrl": s.publicURL()})
}

func (s *Server) listPaired(w http.ResponseWriter, r *http.Request, userID string) {
	s.st.PurgePairedDevices(r.Context(), time.Now())
	ds, err := s.st.ListPairedDevices(r.Context(), userID)
	if err != nil {
		storeErr(w, err)
		return
	}
	cur := pairedDevice(r)
	type out struct {
		store.PairedDevice
		Current bool `json:"current"`
	}
	res := make([]out, len(ds))
	for i, d := range ds {
		res[i] = out{d, cur != nil && cur.ID == d.ID}
	}
	write(w, 200, res)
}

func (s *Server) unpair(w http.ResponseWriter, r *http.Request, p *auth.Principal, owner string) {
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	id := r.PathValue("id")
	if err := s.st.DeletePairedDevice(r.Context(), id, owner); err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "device.unpaired", id, "")
	write(w, 204, nil)
}

// publicURL is the tunnel's current public address, or "" when it is not online.
func (s *Server) publicURL() string {
	if s.remote == nil {
		return ""
	}
	if st := s.remote.Status(); st.State == "online" {
		return st.URL
	}
	return ""
}
