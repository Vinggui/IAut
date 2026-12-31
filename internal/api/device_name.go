package api

import (
	"errors"
	"log"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

const maxDeviceName = 60

// setDeviceName renames a device for everyone. Whoever may control the device may rename it.
func (s *Server) setDeviceName(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	key := r.PathValue("driver") + "/" + r.PathValue("device")
	zones, err := s.st.DeviceZones(r.Context())
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	// Devices the user cannot even see look like they do not exist.
	if _, ok := s.hub.Get(key); !ok || !p.Can(key, zones[key], store.LevelRead) {
		fail(w, 404, "not found")
		return
	}
	if !p.Can(key, zones[key], store.LevelControl) {
		fail(w, 403, "no control permission for this device")
		return
	}
	var in struct {
		Name *string `json:"name"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Name == nil {
		fail(w, 400, "name is required; use an empty one to go back to the driver's name")
		return
	}
	name := strings.TrimSpace(*in.Name)
	if utf8.RuneCountInString(name) > maxDeviceName || strings.ContainsFunc(name, unicode.IsControl) {
		fail(w, 400, "name must have at most 60 characters on one line")
		return
	}
	switch err := s.hub.Rename(r.Context(), key, name); {
	case errors.Is(err, devices.ErrNotFound):
		fail(w, 404, "not found")
	case err != nil:
		log.Printf("rename device: %v", err)
		fail(w, 500, "could not rename device")
	default:
		s.st.Audit(r.Context(), p.User.ID, "device.name", key, name)
		w.WriteHeader(204)
	}
}
