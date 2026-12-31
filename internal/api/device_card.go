package api

import (
	"net/http"
	"slices"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

// setDeviceCard changes which inputs and outputs the signed-in user sees on a device's main card.
func (s *Server) setDeviceCard(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	key := r.PathValue("driver") + "/" + r.PathValue("device")
	d, ok := s.hub.Get(key)
	if !ok {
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
	var in struct {
		Show map[string]bool `json:"show"`
	}
	if !decode(w, r, &in) {
		return
	}
	if len(in.Show) == 0 {
		fail(w, 400, "show must name at least one input or output")
		return
	}
	for id := range in.Show {
		if !slices.ContainsFunc(d.IOs, func(io devices.IO) bool { return io.ID == id }) {
			fail(w, 400, "unknown io")
			return
		}
	}
	if err := s.st.ShowIOs(r.Context(), p.User.ID, key, in.Show); err != nil {
		storeErr(w, err)
		return
	}
	w.WriteHeader(204)
}
