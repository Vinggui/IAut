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

// DeviceHeader carries a paired device's key. Requests arriving through the remote tunnel are
// refused without a valid one, so strangers who find the public address never reach the login.
const DeviceHeader = "X-Iaut-Device"

type pairedCtxKey struct{}

// pairedDevice returns the device a tunnel request was made from, or nil on the local network.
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

// HomeNetwork recognises tunnel requests sent from inside the house (see remote.HomeIP).
type HomeNetwork interface {
	AtHome(ctx context.Context, ip string) bool
}

// SetHomeNetwork enables pairing through the tunnel for devices on the home network, which is how
// an app served over HTTPS (that cannot call the kernel's http LAN address) pairs.
func (s *Server) SetHomeNetwork(h HomeNetwork) *Server {
	s.home = h
	return s
}

// atHome is true on the LAN, or through the tunnel from the house's own public address.
func (s *Server) atHome(r *http.Request) bool {
	if !viaTunnel(r) {
		return true
	}
	return s.home != nil && s.home.AtHome(r.Context(), clientIP(r))
}

// gateTunnel lets tunnel requests through only with a valid paired-device key. Redeeming a pairing
// code is the one exception: that is how a device gets its key (and it must come from the house).
func (s *Server) gateTunnel(w http.ResponseWriter, r *http.Request) (*http.Request, bool) {
	if !viaTunnel(r) {
		return r, true
	}
	if r.Method == http.MethodPost && r.URL.Path == "/api/v1/pair" {
		return r, true
	}
	d, err := s.au.VerifyDevice(r.Context(), r.Header.Get(DeviceHeader), clientIP(r))
	if errors.Is(err, auth.ErrUnauthenticated) {
		write(w, 401, problem{Error: "this device is not paired for remote access: pair it from your account page while at home", Code: "device_required"})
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
	m.HandleFunc("POST /api/v1/me/pairing", s.authed(s.createPairing))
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
	if !s.atHome(r) {
		fail(w, 403, "create pairing codes on your home network")
		return
	}
	code, until, err := s.au.NewPairingCode(p.User.ID)
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "device.pairing", "", "")
	write(w, 201, map[string]any{"code": code, "expiresAt": until.UTC(), "system": s.info, "publicUrl": s.publicURL()})
}

func (s *Server) redeemPairing(w http.ResponseWriter, r *http.Request) {
	// The first connection of a device must come from the house: the LAN, or the home's own public
	// address when the app can only use the tunnel (e.g. it is served over HTTPS).
	if !s.atHome(r) {
		fail(w, 403, "pair while connected to your home network (Wi-Fi), not mobile data or another network")
		return
	}
	var in struct {
		Code string `json:"code"`
		Name string `json:"name"`
	}
	if !decode(w, r, &in) {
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
	write(w, 201, map[string]any{"key": key, "device": d, "system": s.info, "publicUrl": s.publicURL()})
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
