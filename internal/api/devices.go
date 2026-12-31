package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"net/http"
	"slices"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

// DeviceHub is the device catalogue, state cache and command path the API exposes.
type DeviceHub interface {
	List() []devices.Device
	Get(key string) (devices.Device, bool)
	Command(ctx context.Context, key, ioID, value, user string) (string, error)
	Rename(ctx context.Context, key, name string) error
	Subscribe() (<-chan devices.Event, func())
}

// SetDevices enables the /devices and /events endpoints.
func (s *Server) SetDevices(h DeviceHub) *Server {
	s.hub = h
	m := s.mux
	m.HandleFunc("GET /api/v1/devices", s.authed(s.listDevices))
	m.HandleFunc("GET /api/v1/discoveries", s.admin(s.listDiscoveries))
	m.HandleFunc("POST /api/v1/discoveries/{driver}/{device}", s.admin(s.acceptDiscovery))
	m.HandleFunc("POST /api/v1/devices/{driver}/{device}/page", s.admin(s.openDevicePage))
	m.HandleFunc("PATCH /api/v1/devices/{driver}/{device}/card", s.authed(s.setDeviceCard))
	m.HandleFunc("PUT /api/v1/devices/{driver}/{device}/name", s.authed(s.setDeviceName))
	m.HandleFunc("PUT /api/v1/devices/{driver}/{device}/zone", s.admin(s.setDeviceZone))
	m.HandleFunc("POST /api/v1/devices/{driver}/{device}/commands", s.authed(s.sendCommand))
	m.HandleFunc("GET /api/v1/services", s.authed(s.listServices))
	m.HandleFunc("GET /api/v1/service-discoveries", s.admin(s.serviceDiscoveries))
	m.HandleFunc("POST /api/v1/service-discoveries/{driver}/{service}", s.admin(s.acceptService))
	m.HandleFunc("POST /api/v1/services/{driver}/{service}/chat", s.authed(s.serviceChat))
	m.HandleFunc("PUT /api/v1/devices/{driver}/{device}/ai-security", s.admin(s.setInputAISecurity))
	m.HandleFunc("GET /api/v1/events", s.authed(s.events))
	return s
}

type discoveryHub interface {
	Discoveries() []devices.Discovery
	Accept(context.Context, string) error
}

func (s *Server) listDiscoveries(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	h, ok := s.hub.(discoveryHub)
	if !ok {
		fail(w, 503, "device discovery is unavailable")
		return
	}
	write(w, 200, h.Discoveries())
}

func (s *Server) acceptDiscovery(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	h, ok := s.hub.(discoveryHub)
	if !ok {
		fail(w, 503, "device discovery is unavailable")
		return
	}
	key := r.PathValue("driver") + "/" + r.PathValue("device")
	switch err := h.Accept(r.Context(), key); {
	case errors.Is(err, devices.ErrNotFound):
		fail(w, 404, "discovered device not found")
	case errors.Is(err, devices.ErrOffline):
		fail(w, 503, "driver is not ready")
	case errors.Is(err, devices.ErrConflict):
		fail(w, 409, "device already added")
	case err != nil:
		log.Printf("accept discovered device: %v", err)
		fail(w, 500, "could not add device")
	default:
		s.st.Audit(r.Context(), p.User.ID, "device.add", key, "")
		write(w, 204, nil)
	}
}

type deviceView struct {
	devices.Device
	ZoneID string `json:"zoneId,omitempty"`
	// CanControl tells the UI whether to render controls or a read-only card.
	CanControl bool `json:"canControl"`
	AIEnabled  bool `json:"aiEnabled"`
	// SettingsPage tells administrators that the device has its own page to open.
	SettingsPage bool `json:"settingsPage,omitempty"`
	// HiddenIOs are the inputs and outputs this user keeps off the main card; only the device list sets it.
	HiddenIOs []string `json:"hiddenIos,omitempty"`
}

func (s *Server) visibleDevices(ctx context.Context, p *auth.Principal) ([]deviceView, error) {
	zones, err := s.st.DeviceZones(ctx)
	if err != nil {
		return nil, err
	}
	out := []deviceView{}
	cfg, err := s.loadAI(ctx)
	if err != nil {
		return nil, err
	}
	for _, d := range s.hub.List() {
		z := zones[d.Key]
		if !p.Can(d.Key, z, store.LevelRead) {
			continue
		}
		levels, err := s.st.InputAISecurity(ctx, d.Key)
		if err != nil {
			return nil, err
		}
		d.IOs = append([]devices.IO{}, d.IOs...)
		for i := range d.IOs {
			d.IOs[i].AISuggestedLevel = devices.NormalizeAISecurity(d.IOs[i].AISecurityLevel)
			if level, ok := levels[d.IOs[i].ID]; ok {
				d.IOs[i].AISecurityLevel = level
				d.IOs[i].AIOverrideLevel = &level
			} else {
				d.IOs[i].AISecurityLevel = d.IOs[i].AISuggestedLevel
			}
		}
		out = append(out, deviceView{Device: d, ZoneID: z, CanControl: p.Can(d.Key, z, store.LevelControl), AIEnabled: cfg.Mode != "disabled",
			SettingsPage: p.IsAdmin() && settingsPageURL(d) != nil})
	}
	return out, nil
}

func (s *Server) setInputAISecurity(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in struct {
		Levels map[string]int `json:"levels"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Levels == nil {
		fail(w, 400, "levels must be an object; use an empty object to reset to driver suggestions")
		return
	}
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	cfg, err := s.loadAI(r.Context())
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	if cfg.Mode == "disabled" {
		fail(w, 409, "enable AI before configuring input security")
		return
	}
	key := r.PathValue("driver") + "/" + r.PathValue("device")
	d, ok := s.hub.Get(key)
	if !ok {
		fail(w, 404, "device not found")
		return
	}
	for id, level := range in.Levels {
		found := false
		for _, io := range d.IOs {
			if io.ID == id && io.Writable {
				found = true
				break
			}
		}
		if !found || level < 1 || level > 3 {
			fail(w, 400, "each override must name a writable input and use level 1, 2 or 3")
			return
		}
	}
	if err := s.st.SetInputAISecurity(r.Context(), key, in.Levels); err != nil {
		fail(w, 500, "could not save input AI security")
		return
	}
	b, _ := json.Marshal(in.Levels)
	s.st.Audit(r.Context(), p.User.ID, "device.ai-security", key, string(b))
	write(w, 204, nil)
}

func (s *Server) listDevices(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	v, err := s.visibleDevices(r.Context(), p)
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	hidden, err := s.st.HiddenIOs(r.Context(), p.User.ID)
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	for i := range v {
		v[i].HiddenIOs = hidden[v[i].Key]
	}
	write(w, 200, v)
}

func (s *Server) setDeviceZone(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	key := r.PathValue("driver") + "/" + r.PathValue("device")
	if _, ok := s.hub.Get(key); !ok {
		fail(w, 404, "not found")
		return
	}
	var in struct {
		ZoneID string `json:"zoneId"`
	}
	if !decode(w, r, &in) {
		return
	}
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	if err := s.st.SetDeviceZone(r.Context(), key, in.ZoneID); err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "device.zone", key, in.ZoneID)
	w.WriteHeader(204)
}

func (s *Server) sendCommand(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	key := r.PathValue("driver") + "/" + r.PathValue("device")
	if _, ok := s.hub.Get(key); !ok {
		fail(w, 404, "not found")
		return
	}
	zones, err := s.st.DeviceZones(r.Context())
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	// Devices the user cannot even see look like they do not exist.
	if !p.Can(key, zones[key], store.LevelRead) {
		fail(w, 404, "not found")
		return
	}
	if !p.Can(key, zones[key], store.LevelControl) {
		fail(w, 403, "no control permission for this device")
		return
	}
	var in struct {
		IO    string `json:"io"`
		Value string `json:"value"`
	}
	if !decode(w, r, &in) {
		return
	}
	res, err := s.hub.Command(r.Context(), key, in.IO, in.Value, p.User.Name)
	switch {
	case errors.Is(err, devices.ErrNotFound):
		fail(w, 404, "unknown io")
	case errors.Is(err, devices.ErrNotWritable):
		fail(w, 400, err.Error())
	case errors.Is(err, devices.ErrOffline):
		fail(w, 503, err.Error())
	case err != nil:
		fail(w, 502, err.Error())
	default:
		s.st.Audit(r.Context(), p.User.ID, "device.command", key, fmt.Sprintf("%s=%s", in.IO, in.Value))
		write(w, 200, map[string]string{"status": res})
	}
}

// events streams device events as Server-Sent Events. State events are filtered to what the
// user may read; the stream ends when the token stops being valid.
func (s *Server) events(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	fl, ok := w.(http.Flusher)
	if !ok {
		fail(w, 500, "streaming unsupported")
		return
	}
	zones, err := s.st.DeviceZones(r.Context())
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(200)
	fmt.Fprint(w, ": connected\n\n")
	fl.Flush()

	ch, cancel := s.hub.Subscribe()
	defer cancel()
	tok := bearer(r)
	keepalive := time.NewTicker(25 * time.Second)
	defer keepalive.Stop()
	refresh := func(np *auth.Principal) (bool, error) {
		nextZones, err := s.st.DeviceZones(r.Context())
		if err != nil {
			return false, err
		}
		changed := p.User.Role != np.User.Role || !slices.Equal(p.Grants, np.Grants) || !maps.Equal(zones, nextZones)
		p, zones = np, nextZones
		return changed, nil
	}
	catalog := func() {
		fmt.Fprint(w, "event: catalog\ndata: {\"kind\":\"catalog\"}\n\n")
		fl.Flush()
	}
	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.done:
			return
		case <-keepalive.C:
			np, err := s.au.Authenticate(r.Context(), tok)
			if err != nil {
				return
			}
			changed, err := refresh(np)
			if err != nil {
				log.Printf("device event permission refresh: %v", err)
				return
			}
			if changed {
				catalog()
			}
			fmt.Fprint(w, ": ping\n\n")
			fl.Flush()
		case e := <-ch:
			np, err := s.principalFor(r.Context(), p.User.ID)
			if err != nil {
				if !errors.Is(err, auth.ErrUnauthenticated) && r.Context().Err() == nil {
					log.Printf("device event permission refresh: %v", err)
				}
				return
			}
			changed, err := refresh(np)
			if err != nil {
				log.Printf("device event permission refresh: %v", err)
				return
			}
			if changed && e.Kind != "catalog" {
				catalog()
			}
			if e.Kind == "state" && !p.Can(e.Device, zones[e.Device], store.LevelRead) {
				continue
			}
			b, _ := json.Marshal(e)
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", e.Kind, b)
			fl.Flush()
		}
	}
}
