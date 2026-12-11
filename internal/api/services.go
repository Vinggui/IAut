package api

import (
	"context"
	"errors"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
	"github.com/Vinggui/iaut/internal/supervisor"
)

type serviceView struct {
	store.Service
	DriverID   string `json:"driverId"`
	Online     bool   `json:"online"`
	CanControl bool   `json:"canControl"`
}

func validServiceID(id string) bool {
	return id != "" && len(id) <= 128 && id != "." && id != ".." &&
		!strings.ContainsAny(id, "/\\\x00") && utf8.ValidString(id)
}

func (s *Server) offeredServices(ctx context.Context) (map[string]store.Service, error) {
	out := map[string]store.Service{}
	clients, ok := s.drivers.(driverClients)
	if !ok {
		return out, nil
	}
	for _, status := range s.drivers.Statuses() {
		if status.State != supervisor.StateReady || status.Manifest == nil {
			continue
		}
		hasServices := false
		for _, capability := range status.Manifest.GetCapabilities() {
			hasServices = hasServices || capability == driverv1.Capability_CAPABILITY_SERVICES
		}
		if !hasServices {
			continue
		}
		client, ok := clients.Client(status.ID)
		if !ok {
			return nil, errors.New("service driver unavailable")
		}
		callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		response, err := client.DiscoverServices(callCtx, &driverv1.DiscoverServicesRequest{})
		cancel()
		if err != nil {
			return nil, errors.New("service discovery failed")
		}
		if len(response.GetServices()) > 100 {
			return nil, errors.New("too many services")
		}
		for _, service := range response.GetServices() {
			if !validServiceID(service.GetId()) || service.GetName() == "" || len(service.GetName()) > 256 ||
				len(service.GetIcon()) > 128 || service.GetKind() != "chat" {
				return nil, errors.New("invalid service description")
			}
			key := status.ID + "/" + service.GetId()
			if _, exists := out[key]; exists {
				return nil, errors.New("duplicate service")
			}
			out[key] = store.Service{Key: key, Name: service.GetName(), Icon: service.GetIcon(), Kind: service.GetKind()}
		}
	}
	return out, nil
}

func (s *Server) listServices(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	w.Header().Set("Cache-Control", "no-store")
	accepted, err := s.st.AcceptedServices(r.Context())
	if err != nil {
		fail(w, 500, "could not load services")
		return
	}
	offered, err := s.offeredServices(r.Context())
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	out := []serviceView{}
	for _, service := range accepted {
		if !p.CanService(service.Key, store.LevelRead) {
			continue
		}
		current, online := offered[service.Key]
		if online && current.Kind == service.Kind {
			service = current
		} else {
			online = false
		}
		driver, _, _ := strings.Cut(service.Key, "/")
		out = append(out, serviceView{Service: service, DriverID: driver, Online: online, CanControl: p.CanService(service.Key, store.LevelControl)})
	}
	write(w, 200, out)
}

func (s *Server) serviceDiscoveries(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	accepted, err := s.st.AcceptedServices(r.Context())
	if err != nil {
		fail(w, 500, "could not load services")
		return
	}
	offered, err := s.offeredServices(r.Context())
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	for _, service := range accepted {
		delete(offered, service.Key)
	}
	out := []store.Service{}
	for _, service := range offered {
		out = append(out, service)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	write(w, 200, out)
}

func (s *Server) acceptService(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	key := r.PathValue("driver") + "/" + r.PathValue("service")
	offered, err := s.offeredServices(r.Context())
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	service, ok := offered[key]
	if !ok {
		fail(w, 404, "service not found")
		return
	}
	if err := s.st.AcceptService(r.Context(), service); err != nil {
		if errors.Is(err, store.ErrConflict) {
			fail(w, 409, "service already added")
		} else {
			fail(w, 500, "could not add service")
		}
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "service.add", key, "")
	write(w, 204, nil)
}

func (s *Server) serviceChat(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	w.Header().Set("Cache-Control", "no-store")
	key := r.PathValue("driver") + "/" + r.PathValue("service")
	accepted, err := s.st.AcceptedServices(r.Context())
	if err != nil {
		fail(w, 500, "could not load services")
		return
	}
	found := false
	for _, service := range accepted {
		found = found || service.Key == key && service.Kind == "chat"
	}
	if !found || !p.CanService(key, store.LevelRead) {
		fail(w, 404, "service not found")
		return
	}
	if !p.CanService(key, store.LevelControl) {
		fail(w, 403, "no control permission for this service")
		return
	}
	offered, err := s.offeredServices(r.Context())
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	if service, ok := offered[key]; !ok || service.Kind != "chat" {
		fail(w, 503, "service unavailable")
		return
	}
	var in struct {
		Message string `json:"message"`
	}
	if !decode(w, r, &in) {
		return
	}
	if strings.TrimSpace(in.Message) == "" || len(in.Message) > 4000 || !utf8.ValidString(in.Message) {
		fail(w, 400, "message must contain at most 4000 bytes")
		return
	}
	clients, ok := s.drivers.(driverClients)
	if !ok {
		fail(w, 503, "driver unavailable")
		return
	}
	client, ok := clients.Client(r.PathValue("driver"))
	if !ok {
		fail(w, 503, "driver unavailable")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 120*time.Second)
	defer cancel()
	response, err := client.Chat(ctx, &driverv1.ChatRequest{ServiceId: r.PathValue("service"), User: p.User.ID, Message: in.Message})
	if err != nil {
		fail(w, 502, "driver chat failed")
		return
	}
	if len(response.GetReply()) > 16000 || !utf8.ValidString(response.GetReply()) {
		fail(w, 502, "invalid driver response")
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "service.chat", key, "")
	write(w, 200, map[string]string{"reply": response.GetReply()})
}
