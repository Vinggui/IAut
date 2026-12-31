// Package api is the kernel's REST surface (/api/v1).
package api

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/gpuhistory"
	"github.com/Vinggui/iaut/internal/store"
	"github.com/Vinggui/iaut/internal/supervisor"
)

//go:embed iaut.v1.yaml
var openapiSpec []byte

// DriverLister is the part of the supervisor the API needs.
type DriverLister interface {
	Statuses() []supervisor.Status
}

// Info identifies this system to clients that can be paired with several of them.
type Info struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	LocalURL string `json:"localUrl"`
}

type Server struct {
	gpuHistory        *gpuhistory.Recorder
	workflow          aiWorkflow
	aiSequences       sequenceJobs
	aiPolicyMu        sync.Mutex
	houseMediaMu      sync.Mutex
	houseMediaDir     string
	houseRelays       houseRelays
	driverPages       driverPages
	pageAddress       func(context.Context, string) (netip.Addr, error)
	botLinks          map[string]botLink
	aiSlots           chan struct{}
	bootstrapSetupMu  sync.Mutex
	webDir            string
	hub               DeviceHub
	engine            RuleEngine
	remote            RemoteAccess
	updater           *updaterClient
	bootstrapMu       sync.Mutex
	bootstrapHash     string
	bootstrapUntil    time.Time
	bootstrapRecovery bool
	done              chan struct{}
	once              sync.Once
	info              Info
	localURL          func() string
	st                *store.Store
	au                *auth.Service
	drivers           DriverLister
	mux               *http.ServeMux
}

func New(st *store.Store, au *auth.Service, drivers DriverLister) *Server {
	s := &Server{st: st, au: au, drivers: drivers, mux: http.NewServeMux(), done: make(chan struct{}), pageAddress: homeAddress, aiSlots: make(chan struct{}, 2)}
	m := s.mux
	m.HandleFunc("GET /api/v1/healthz", func(w http.ResponseWriter, r *http.Request) { write(w, 200, map[string]string{"status": "ok"}) })
	m.HandleFunc("GET /api/v1/system", func(w http.ResponseWriter, r *http.Request) {
		info := s.systemInfo()
		w.Header().Set("Cache-Control", "no-store")
		write(w, 200, map[string]string{"id": info.ID, "name": info.Name, "localUrl": info.LocalURL, "publicUrl": s.publicURL()})
	})
	m.HandleFunc("GET /api/v1/openapi.yaml", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/yaml")
		w.Write(openapiSpec)
	})
	m.HandleFunc("GET /api/v1/setup", s.setupStatus)
	m.HandleFunc("POST /api/v1/setup", s.setup)
	m.HandleFunc("POST /api/v1/auth/login", s.login)
	m.HandleFunc("POST /api/v1/auth/logout", s.authed(s.logout))
	m.HandleFunc("GET /api/v1/me", s.authed(func(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
		write(w, 200, map[string]any{"user": p.User, "grants": p.Grants})
	}))
	m.HandleFunc("GET /api/v1/users", s.admin(s.listUsers))
	m.HandleFunc("POST /api/v1/users", s.admin(s.createUser))
	m.HandleFunc("PATCH /api/v1/users/{id}", s.admin(s.updateUser))
	m.HandleFunc("DELETE /api/v1/users/{id}", s.admin(s.deleteUser))
	m.HandleFunc("GET /api/v1/users/{id}/grants", s.admin(s.getGrants))
	m.HandleFunc("PUT /api/v1/users/{id}/grants", s.admin(s.putGrants))
	m.HandleFunc("GET /api/v1/tokens", s.authed(s.listTokens))
	m.HandleFunc("POST /api/v1/tokens", s.authed(s.createToken))
	m.HandleFunc("DELETE /api/v1/tokens/{id}", s.authed(s.revokeToken))
	m.HandleFunc("GET /api/v1/zones", s.authed(s.listZones))
	m.HandleFunc("POST /api/v1/zones", s.admin(s.createZone))
	m.HandleFunc("PATCH /api/v1/zones/{id}", s.admin(s.renameZone))
	m.HandleFunc("DELETE /api/v1/zones/{id}", s.admin(s.deleteZone))
	m.HandleFunc("GET /api/v1/drivers", s.authed(s.listDrivers))
	m.HandleFunc("GET /api/v1/drivers/{id}/configuration", s.admin(s.getDriverConfiguration))
	m.HandleFunc("PUT /api/v1/drivers/{id}/configuration", s.admin(s.putDriverConfiguration))
	m.HandleFunc("POST /api/v1/drivers/{id}/page", s.admin(s.openDriverPage))
	m.HandleFunc("GET /api/v1/audit", s.admin(s.listAudit))
	s.registerAI()
	s.registerGPUHistory()
	s.registerHouse3D()
	s.registerPairing()
	s.registerUpdates()
	return s
}

// Stop ends long-lived streams and cancels in-memory command sequences.
func (s *Server) Stop() {
	s.once.Do(func() {
		close(s.done)
		s.stopSequences()
		s.stopHouseRelay()
		if s.gpuHistory != nil {
			s.gpuHistory.Close()
		}
		s.workflow.clearTelegramHistory(func(string, *telegramConversation) bool { return true })
	})
}

// SetInfo sets the identity returned by GET /api/v1/system.
func (s *Server) SetInfo(i Info) *Server {
	s.info = i
	return s
}

// SetLocalURL supplies the current LAN address on each authorized request.
func (s *Server) SetLocalURL(f func() string) *Server {
	s.localURL = f
	return s
}

func (s *Server) systemInfo() Info {
	info := s.info
	if s.localURL != nil {
		info.LocalURL = s.localURL()
	}
	return info
}

// SetWebDir makes the server also serve the built web app from dir (SPA fallback to index.html),
// so opening the kernel's address in a browser gives the UI of that system directly.
func (s *Server) SetWebDir(dir string) *Server {
	s.webDir = dir
	return s
}

// SetHouseMediaDir configures persistent storage for administrator-uploaded house media.
func (s *Server) SetHouseMediaDir(dir string) *Server {
	s.houseMediaDir = dir
	return s
}

func (s *Server) serveWeb(w http.ResponseWriter, r *http.Request) {
	root := http.Dir(s.webDir)
	name := path.Clean("/" + r.URL.Path)
	if f, err := root.Open(name); err == nil {
		st, serr := f.Stat()
		f.Close()
		if serr == nil && !st.IsDir() {
			w.Header().Set("Cache-Control", "no-cache")
			http.FileServer(root).ServeHTTP(w, r)
			return
		}
	}
	if path.Ext(name) != "" {
		w.Header().Set("Cache-Control", "no-cache")
		http.NotFound(w, r)
		return
	}
	// The shell must never be served stale, or a rebuilt UI would not show up until a hard refresh.
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeFile(w, r, filepath.Join(s.webDir, "index.html"))
}

// Handler adds CORS so one web app can talk to several systems. Auth is a bearer header,
// not cookies, so allowing any origin does not expose ambient credentials.
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, driverPagePrefix) {
			s.serveDriverPage(w, r) // authorized by its private address, not by headers
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") && r.Header.Get("Origin") != "" {
			h := w.Header()
			h.Set("Access-Control-Allow-Origin", "*")
			h.Set("Access-Control-Allow-Headers", "Authorization, Content-Type, "+DeviceHeader)
			h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			if s.webDir != "" {
				s.serveWeb(w, r)
				return
			}
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusNotFound)
			io.WriteString(w, "IAUT kernel is running, but no web app is configured.\n"+
				"Build it (cd web && npm install && npx ng build --configuration production) and set \"web_dir\" in iaut.json\n"+
				"to web/dist/local-frontend/browser. The API is at /api/v1/.\n")
			return
		}
		r, ok := s.gateDevice(w, r)
		if !ok {
			return
		}
		s.mux.ServeHTTP(w, r)
	})
}

type problem struct {
	Error string `json:"error"`
	// Code is a stable machine-readable reason for the few errors clients act on.
	Code               string `json:"code,omitempty"`
	BootstrapAvailable bool   `json:"bootstrapAvailable,omitempty"`
	RecoveryAvailable  bool   `json:"recoveryAvailable,omitempty"`
}

func write(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	if v != nil {
		json.NewEncoder(w).Encode(v)
	}
}

func fail(w http.ResponseWriter, code int, msg string) { write(w, code, problem{Error: msg}) }

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		fail(w, 400, "invalid JSON body")
		return false
	}
	return true
}

func storeErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		fail(w, 404, "not found")
	case errors.Is(err, store.ErrConflict):
		fail(w, 409, "already exists")
	default:
		fail(w, 500, "internal error")
	}
}

type principalHandler func(http.ResponseWriter, *http.Request, *auth.Principal)

func bearer(r *http.Request) string {
	t, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	return t
}

func (s *Server) authed(h principalHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tok, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok {
			fail(w, 401, "authentication required")
			return
		}
		p, err := s.au.Authenticate(r.Context(), tok)
		if err != nil {
			if errors.Is(err, auth.ErrUnauthenticated) {
				fail(w, 401, "authentication required")
			} else {
				fail(w, 500, "internal error")
			}
			return
		}
		h(w, r, p)
	}
}

func (s *Server) admin(h principalHandler) http.HandlerFunc {
	return s.authed(func(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
		if !p.IsAdmin() {
			fail(w, 403, "admin only")
			return
		}
		h(w, r, p)
	})
}

type credentials struct {
	Name        string `json:"name"`
	Password    string `json:"password"`
	DisplayName string `json:"displayName"`
}

func (s *Server) setupStatus(w http.ResponseWriter, r *http.Request) {
	n, err := s.st.CountUsers(r.Context())
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	write(w, 200, map[string]bool{"needsSetup": n == 0})
}

func (s *Server) setup(w http.ResponseWriter, r *http.Request) {
	// Creating the first admin must happen at home: through a tunnel anyone could claim the system.
	if viaTunnel(r) {
		fail(w, 403, "finish the first setup on your local network")
		return
	}
	if r.Context().Value(bootstrapCtxKey{}) == true {
		s.bootstrapSetupMu.Lock()
		defer s.bootstrapSetupMu.Unlock()
		if !s.isBootstrap(r) {
			write(w, 401, problem{Error: "bootstrap credential has expired or was used", Code: "device_required"})
			return
		}
	}
	var c credentials
	if !decode(w, r, &c) {
		return
	}
	if strings.TrimSpace(c.Name) == "" {
		fail(w, 400, "name required")
		return
	}
	h, err := auth.HashPassword(c.Password)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	if c.DisplayName == "" {
		c.DisplayName = c.Name
	}
	var u store.User
	var key string
	if r.Context().Value(bootstrapCtxKey{}) == true {
		u, key, err = s.au.CreateInitialAdmin(r.Context(), c.Name, c.DisplayName, h, clientIP(r))
	} else {
		u, err = s.st.CreateFirstAdmin(r.Context(), c.Name, c.DisplayName, h)
	}
	if errors.Is(err, store.ErrConflict) {
		fail(w, 409, "setup already completed")
		return
	} else if err != nil {
		fail(w, 500, "internal error")
		return
	}
	s.st.Audit(r.Context(), u.ID, "setup", u.ID, "")
	if key != "" {
		s.bootstrapMu.Lock()
		s.bootstrapHash = ""
		s.bootstrapMu.Unlock()
		w.Header().Set("Cache-Control", "no-store")
		write(w, 201, map[string]any{"user": u, "key": key})
		return
	}
	write(w, 201, map[string]any{"user": u})
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	recovering := r.Context().Value(bootstrapCtxKey{}) == true
	if recovering {
		s.bootstrapSetupMu.Lock()
		defer s.bootstrapSetupMu.Unlock()
		if !s.isBootstrap(r) {
			write(w, 401, problem{Error: "recovery credential has expired or was used", Code: "device_required"})
			return
		}
	}
	var c credentials
	if !decode(w, r, &c) {
		return
	}
	secret, u, err := s.au.Login(r.Context(), c.Name, c.Password)
	switch {
	case errors.Is(err, auth.ErrLockedOut):
		w.Header().Set("Retry-After", "60")
		fail(w, 429, err.Error())
	case errors.Is(err, auth.ErrInvalidCredentials):
		fail(w, 401, "invalid credentials")
	case err != nil:
		fail(w, 500, "internal error")
	default:
		out := map[string]any{"token": secret, "user": u}
		if recovering {
			key, device, err := s.au.NewDevice(r.Context(), u.ID, "Recovered device", clientIP(r))
			if err != nil {
				fail(w, 500, "device enrollment failed")
				return
			}
			s.bootstrapMu.Lock()
			s.bootstrapHash = ""
			s.bootstrapMu.Unlock()
			s.st.Audit(r.Context(), u.ID, "device.recovered", device.ID, device.Name)
			w.Header().Set("Cache-Control", "no-store")
			out["key"], out["device"] = key, device
		}
		write(w, 200, out)
	}
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	s.au.Logout(r.Context(), p)
	write(w, 204, nil)
}

func (s *Server) listUsers(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	us, err := s.st.ListUsers(r.Context())
	if err != nil {
		storeErr(w, err)
		return
	}
	primary, err := s.st.Setting(r.Context(), "user.primary")
	if err != nil {
		storeErr(w, err)
		return
	}
	type userView struct {
		store.User
		Primary bool `json:"primary"`
	}
	out := make([]userView, 0, len(us))
	for _, u := range us {
		out = append(out, userView{User: u, Primary: primary != "" && u.ID == primary})
	}
	write(w, 200, out)
}

type newUser struct {
	credentials
	Role store.Role `json:"role"`
}

func (s *Server) createUser(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var n newUser
	if !decode(w, r, &n) {
		return
	}
	if strings.TrimSpace(n.Name) == "" || !n.Role.Valid() {
		fail(w, 400, "name and valid role required")
		return
	}
	h, err := auth.HashPassword(n.Password)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	if n.DisplayName == "" {
		n.DisplayName = n.Name
	}
	u, err := s.st.CreateUser(r.Context(), n.Name, n.DisplayName, h, n.Role)
	if err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "user.create", u.ID, "")
	write(w, 201, u)
}

type userPatch struct {
	DisplayName *string     `json:"displayName"`
	Password    *string     `json:"password"`
	Role        *store.Role `json:"role"`
	Disabled    *bool       `json:"disabled"`
}

// wouldLoseLastAdmin reports whether the change removes the only active admin.
func (s *Server) wouldLoseLastAdmin(ctx context.Context, id string) (bool, error) {
	u, err := s.st.GetUser(ctx, id)
	if err != nil {
		return false, err
	}
	if u.Role != store.RoleAdmin || u.Disabled {
		return false, nil
	}
	n, err := s.st.CountActiveAdmins(ctx)
	return n <= 1, err
}

func (s *Server) updateUser(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	id := r.PathValue("id")
	var in userPatch
	if !decode(w, r, &in) {
		return
	}
	up := store.UserUpdate{DisplayName: in.DisplayName, Role: in.Role, Disabled: in.Disabled}
	if in.Role != nil && !in.Role.Valid() {
		fail(w, 400, "invalid role")
		return
	}
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	if (in.Role != nil && *in.Role != store.RoleAdmin) || (in.Disabled != nil && *in.Disabled) {
		last, err := s.wouldLoseLastAdmin(r.Context(), id)
		if err != nil {
			storeErr(w, err)
			return
		}
		if last {
			fail(w, 409, "cannot remove the last active admin")
			return
		}
	}
	if in.Password != nil {
		h, err := auth.HashPassword(*in.Password)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		up.PassHash = &h
	}
	if err := s.st.UpdateUser(r.Context(), id, up); err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "user.update", id, "")
	u, _ := s.st.GetUser(r.Context(), id)
	write(w, 200, u)
}

func (s *Server) deleteUser(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	id := r.PathValue("id")
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	primary, err := s.st.Setting(r.Context(), "user.primary")
	if err != nil {
		storeErr(w, err)
		return
	}
	if primary != "" {
		if _, err := s.st.GetUser(r.Context(), primary); errors.Is(err, store.ErrNotFound) {
			primary = ""
		} else if err != nil {
			storeErr(w, err)
			return
		}
	}
	if primary == "" {
		write(w, 409, problem{Error: "the primary account could not be identified; user deletion is unavailable", Code: "primary_account_unknown"})
		return
	}
	if id == primary {
		write(w, 409, problem{Error: "the primary account cannot be deleted", Code: "primary_account"})
		return
	}
	last, err := s.wouldLoseLastAdmin(r.Context(), id)
	if err != nil {
		storeErr(w, err)
		return
	}
	if last {
		fail(w, 409, "cannot remove the last active admin")
		return
	}
	if err := s.st.DeleteUser(r.Context(), id); err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "user.delete", id, "")
	write(w, 204, nil)
}

func (s *Server) getGrants(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	gs, err := s.st.ListGrants(r.Context(), r.PathValue("id"))
	if err != nil {
		storeErr(w, err)
		return
	}
	if gs == nil {
		gs = []store.Grant{}
	}
	write(w, 200, gs)
}

func (s *Server) putGrants(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	id := r.PathValue("id")
	var gs []store.Grant
	if !decode(w, r, &gs) {
		return
	}
	for _, g := range gs {
		if g.ScopeID == "" || !((g.Scope == "zone" || g.Scope == "device" || g.Scope == "service") && g.Level.Valid() ||
			g.Scope == "device_override" && (g.Level.Valid() || g.Level == store.LevelDeny)) {
			fail(w, 400, "invalid grant")
			return
		}
	}
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	if _, err := s.st.GetUser(r.Context(), id); err != nil {
		storeErr(w, err)
		return
	}
	if err := s.st.SetGrants(r.Context(), id, gs); err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "grants.set", id, strconv.Itoa(len(gs)))
	write(w, 200, gs)
}

func (s *Server) listTokens(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	ts, err := s.st.ListTokens(r.Context(), p.User.ID, store.TokenDevice)
	if err != nil {
		storeErr(w, err)
		return
	}
	if ts == nil {
		ts = []store.Token{}
	}
	write(w, 200, ts)
}

func (s *Server) createToken(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in struct {
		Name string `json:"name"`
	}
	if !decode(w, r, &in) {
		return
	}
	if strings.TrimSpace(in.Name) == "" {
		fail(w, 400, "name required")
		return
	}
	secret, t, err := s.au.IssueDeviceToken(r.Context(), p.User.ID, in.Name)
	if err != nil {
		storeErr(w, err)
		return
	}
	write(w, 201, map[string]any{"token": secret, "info": t})
}

func (s *Server) revokeToken(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	if err := s.st.RevokeToken(r.Context(), r.PathValue("id"), p.User.ID, time.Now()); err != nil {
		storeErr(w, err)
		return
	}
	write(w, 204, nil)
}

func (s *Server) listZones(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	zs, err := s.st.ListZones(r.Context())
	if err != nil {
		storeErr(w, err)
		return
	}
	if zs == nil {
		zs = []store.Zone{}
	}
	write(w, 200, zs)
}

func (s *Server) createZone(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in struct {
		Name string `json:"name"`
	}
	if !decode(w, r, &in) {
		return
	}
	if strings.TrimSpace(in.Name) == "" {
		fail(w, 400, "name required")
		return
	}
	z, err := s.st.CreateZone(r.Context(), in.Name)
	if err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "zone.create", z.ID, in.Name)
	write(w, 201, z)
}

func (s *Server) deleteZone(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	id := r.PathValue("id")
	if err := s.st.DeleteZone(r.Context(), id); err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "zone.delete", id, "")
	write(w, 204, nil)
}

func (s *Server) renameZone(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in struct {
		Name string `json:"name"`
	}
	if !decode(w, r, &in) {
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || utf8.RuneCountInString(name) > 60 {
		fail(w, 400, "name is required (max 60 characters)")
		return
	}
	z, err := s.st.RenameZone(r.Context(), r.PathValue("id"), name)
	if err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "zone.rename", z.ID, z.Name)
	write(w, 200, z)
}

type driverInfo struct {
	ID                string `json:"id"`
	State             string `json:"state"`
	Restarts          int    `json:"restarts"`
	LastError         string `json:"lastError,omitempty"`
	Name              string `json:"name,omitempty"`
	Version           string `json:"version,omitempty"`
	Publisher         string `json:"publisher,omitempty"`
	ConfigurationMode string `json:"configurationMode,omitempty"`
}

func (s *Server) listDrivers(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	out := []driverInfo{}
	if s.drivers != nil {
		for _, st := range s.drivers.Statuses() {
			d := driverInfo{ID: st.ID, State: string(st.State), Restarts: st.Restarts, LastError: st.LastErr}
			if st.Manifest != nil {
				d.Name, d.Version, d.Publisher = st.Manifest.Name, st.Manifest.Version, st.Manifest.Publisher
				d.ConfigurationMode = configurationMode(st.Manifest.GetConfigurationMode())
			}
			out = append(out, d)
		}
	}
	write(w, 200, out)
}

func (s *Server) listAudit(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	limit := 100
	if v, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && v > 0 && v <= 1000 {
		limit = v
	}
	l, err := s.st.ListAudit(r.Context(), limit)
	if err != nil {
		storeErr(w, err)
		return
	}
	if l == nil {
		l = []store.AuditEntry{}
	}
	write(w, 200, l)
}
