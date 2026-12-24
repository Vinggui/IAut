package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"math"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

const houseSetting = "house3d.layout"
const houseEnabledSetting = "house3d.enabled"

type houseObject struct {
	ID         string  `json:"id"`
	Kind       string  `json:"kind"`
	AssetQuery string  `json:"assetQuery,omitempty"`
	DeviceKey  string  `json:"deviceKey,omitempty"`
	X          float64 `json:"x"`
	Z          float64 `json:"z"`
	Rotation   float64 `json:"rotation"`
}

type houseRoom struct {
	ID      string        `json:"id"`
	ZoneID  string        `json:"zoneId"`
	Name    string        `json:"name"`
	X       float64       `json:"x"`
	Z       float64       `json:"z"`
	Width   float64       `json:"width"`
	Depth   float64       `json:"depth"`
	Objects []houseObject `json:"objects"`
}

type houseLayout struct {
	Rooms []houseRoom `json:"rooms"`
}

type houseRecord struct {
	Revision uint64      `json:"revision"`
	Layout   houseLayout `json:"layout"`
}

func (s *Server) registerHouse3D() {
	s.mux.HandleFunc("GET /api/v1/house3d", s.authed(s.getHouse3D))
	s.mux.HandleFunc("PUT /api/v1/house3d/settings", s.admin(s.setHouse3DEnabled))
	s.mux.HandleFunc("PUT /api/v1/house3d", s.admin(s.putHouse3D))
	s.mux.HandleFunc("POST /api/v1/house3d/proposal", s.admin(s.proposeHouse3D))
	s.mux.HandleFunc("GET /api/v1/house3d/assets", s.authed(s.houseAssetCatalog))
	s.mux.HandleFunc("GET /api/v1/house3d/assets/{id}", s.authed(s.houseAssetFiles))
}

func (s *Server) houseEnabled(r *http.Request) (bool, error) {
	value, err := s.st.Setting(r.Context(), houseEnabledSetting)
	return value != "false", err
}

func (s *Server) getHouse3D(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	enabled, err := s.houseEnabled(r)
	if err != nil {
		fail(w, 500, "could not load house settings")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if !enabled {
		write(w, 200, map[string]any{"enabled": false})
		return
	}
	raw, err := s.st.Setting(r.Context(), houseSetting)
	if err != nil {
		fail(w, 500, "could not load house")
		return
	}
	record := houseRecord{Layout: houseLayout{Rooms: []houseRoom{}}}
	if raw != "" && json.Unmarshal([]byte(raw), &record) != nil {
		fail(w, 500, "saved house is invalid")
		return
	}
	if !p.IsAdmin() {
		deviceZones, err := s.st.DeviceZones(r.Context())
		if err != nil {
			fail(w, 500, "could not load device permissions")
			return
		}
		rooms := make([]houseRoom, 0, len(record.Layout.Rooms))
		for _, room := range record.Layout.Rooms {
			visible := p.Can("", room.ZoneID, store.LevelRead)
			objects := make([]houseObject, 0, len(room.Objects))
			for _, object := range room.Objects {
				if object.DeviceKey == "" {
					objects = append(objects, object)
				} else if p.Can(object.DeviceKey, deviceZones[object.DeviceKey], store.LevelRead) {
					visible = true
					objects = append(objects, object)
				}
			}
			if visible {
				room.Objects = objects
				rooms = append(rooms, room)
			}
		}
		record.Layout.Rooms = rooms
	}
	write(w, 200, map[string]any{"enabled": true, "revision": record.Revision, "layout": record.Layout})
}

func (s *Server) setHouse3DEnabled(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in struct {
		Enabled *bool `json:"enabled"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Enabled == nil {
		fail(w, 400, "enabled is required")
		return
	}
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	if err := s.st.SetSetting(r.Context(), houseEnabledSetting, fmt.Sprint(*in.Enabled)); err != nil {
		fail(w, 500, "could not save house settings")
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "house3d.settings", "", fmt.Sprint(*in.Enabled))
	write(w, 200, map[string]any{"enabled": *in.Enabled})
}

func (s *Server) validateHouse(r *http.Request, layout houseLayout, allowNewZones bool) error {
	if layout.Rooms == nil || len(layout.Rooms) > 50 {
		return errors.New("house must contain at most 50 rooms")
	}
	zones, err := s.st.ListZones(r.Context())
	if err != nil {
		return err
	}
	validZones := make(map[string]bool, len(zones))
	for _, zone := range zones {
		validZones[zone.ID] = true
	}
	ids := map[string]bool{}
	newNames := []string{}
	totalObjects := 0
	for _, room := range layout.Rooms {
		if !validHouseID(room.ID) || ids[room.ID] || (!validZones[room.ZoneID] && !(allowNewZones && room.ZoneID == "")) ||
			strings.TrimSpace(room.Name) == "" || utf8.RuneCountInString(room.Name) > 60 ||
			!inRange(room.X, -100, 100) || !inRange(room.Z, -100, 100) ||
			!inRange(room.Width, 1, 30) || !inRange(room.Depth, 1, 30) || room.Objects == nil {
			return errors.New("invalid room or zone in house layout")
		}
		if room.ZoneID == "" {
			name := strings.TrimSpace(room.Name)
			for _, zone := range zones {
				if strings.EqualFold(name, zone.Name) {
					return errors.New("new zone name already exists; select the existing zone")
				}
			}
			for _, other := range newNames {
				if strings.EqualFold(name, other) {
					return errors.New("new zone names must be distinct")
				}
			}
			newNames = append(newNames, name)
		}
		ids[room.ID] = true
		totalObjects += len(room.Objects)
		if totalObjects > 400 {
			return errors.New("house contains too many objects")
		}
		for _, object := range room.Objects {
			if !validHouseID(object.ID) || ids[object.ID] || utf8.RuneCountInString(object.AssetQuery) > 60 || !inRange(object.X, -room.Width/2, room.Width/2) ||
				!inRange(object.Z, -room.Depth/2, room.Depth/2) || !inRange(object.Rotation, -360, 360) {
				return errors.New("invalid house object")
			}
			ids[object.ID] = true
			switch object.Kind {
			case "lamp", "outlet", "sofa", "bed", "table", "chair", "cabinet", "plant", "other":
			default:
				return errors.New("unknown house object type")
			}
			if object.DeviceKey != "" {
				if s.hub == nil {
					return errors.New("device catalogue is unavailable")
				}
				if _, ok := s.hub.Get(object.DeviceKey); !ok {
					return errors.New("house object refers to an unknown device")
				}
			}
		}
	}
	return nil
}

func validHouseID(id string) bool {
	if len(id) == 0 || len(id) > 80 {
		return false
	}
	for _, r := range id {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_') {
			return false
		}
	}
	return true
}

func inRange(value, min, max float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && value >= min && value <= max
}

func (s *Server) putHouse3D(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in houseRecord
	if !decode(w, r, &in) {
		return
	}
	if err := s.validateHouse(r, in.Layout, true); err != nil {
		fail(w, 400, err.Error())
		return
	}
	s.aiPolicyMu.Lock()
	defer s.aiPolicyMu.Unlock()
	enabled, err := s.houseEnabled(r)
	if err != nil {
		fail(w, 500, "could not load house settings")
		return
	}
	if !enabled {
		fail(w, 409, "3D house is disabled")
		return
	}
	raw, err := s.st.Setting(r.Context(), houseSetting)
	if err != nil {
		fail(w, 500, "could not load house")
		return
	}
	var old houseRecord
	if raw != "" && json.Unmarshal([]byte(raw), &old) != nil {
		fail(w, 500, "saved house is invalid")
		return
	}
	if in.Revision != old.Revision {
		fail(w, 409, "house was changed by another user; reload before saving")
		return
	}
	var names, existingIDs []string
	for _, room := range in.Layout.Rooms {
		if room.ZoneID == "" {
			names = append(names, strings.TrimSpace(room.Name))
		} else {
			existingIDs = append(existingIDs, room.ZoneID)
		}
	}
	in.Revision++
	created, err := s.st.SaveSettingWithZones(r.Context(), houseSetting, raw, names, existingIDs, func(zones []store.Zone) (string, error) {
		index := 0
		for i := range in.Layout.Rooms {
			if in.Layout.Rooms[i].ZoneID == "" {
				in.Layout.Rooms[i].ZoneID = zones[index].ID
				index++
			}
		}
		b, err := json.Marshal(in)
		return string(b), err
	})
	if errors.Is(err, store.ErrConflict) {
		fail(w, 409, "house or zones changed; reload and review before saving")
		return
	}
	if err != nil {
		fail(w, 500, "could not save house and zones")
		return
	}
	for _, zone := range created {
		s.st.Audit(r.Context(), p.User.ID, "zone.create", zone.ID, zone.Name)
	}
	s.st.Audit(r.Context(), p.User.ID, "house3d.save", "", "")
	write(w, 200, map[string]any{"revision": in.Revision, "layout": in.Layout, "createdZones": created})
}

func (s *Server) proposeHouse3D(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	var in struct {
		Message            string      `json:"message"`
		Layout             houseLayout `json:"layout"`
		Images             []string    `json:"images"`
		ExternalConsent    bool        `json:"externalConsent"`
		AllowLightFallback bool        `json:"allowLightFallback"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8<<20)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		fail(w, 400, "invalid or oversized request")
		return
	}
	if (strings.TrimSpace(in.Message) == "" && len(in.Images) == 0) || len(in.Message) > 4000 || len(in.Images) > 6 {
		fail(w, 400, "provide a description or images, with at most 4000 characters and six images")
		return
	}
	if strings.TrimSpace(in.Message) == "" {
		in.Message = "Create an approximate house layout from the supplied images."
	}
	if err := s.validateHouse(r, in.Layout, true); err != nil {
		fail(w, 400, err.Error())
		return
	}
	for _, image := range in.Images {
		data, err := base64.StdEncoding.DecodeString(image)
		if err != nil || len(data) > 1<<20 {
			fail(w, 400, "images must be JPEG frames under 1 MiB")
			return
		}
		config, err := jpeg.DecodeConfig(bytes.NewReader(data))
		if err != nil || config.Width < 1 || config.Height < 1 || config.Width > 2048 || config.Height > 2048 {
			fail(w, 400, "images must be valid JPEG frames no larger than 2048 pixels per side")
			return
		}
	}
	enabled, err := s.houseEnabled(r)
	if err != nil {
		fail(w, 500, "could not load house settings")
		return
	}
	if !enabled {
		fail(w, 409, "3D house is disabled")
		return
	}
	cfg, err := s.loadAI(r.Context())
	if err != nil {
		fail(w, 500, "could not load AI settings")
		return
	}
	if cfg.Mode == ai.ModeExternal && !in.ExternalConsent {
		fail(w, 403, "explicit consent is required before sending house information to an external provider")
		return
	}
	zones, err := s.st.ListZones(r.Context())
	if err != nil {
		fail(w, 500, "could not load zones")
		return
	}
	var devices []map[string]string
	if s.hub != nil {
		for _, d := range s.hub.List() {
			devices = append(devices, map[string]string{"key": d.Key, "name": d.Name})
		}
	}
	promptData, err := json.Marshal(map[string]any{"instruction": in.Message, "current": in.Layout, "zones": zones, "devices": devices})
	if err != nil {
		fail(w, 500, "could not prepare house request")
		return
	}
	prompt := `Create an approximate editable house layout and propose zones for the rooms. Return only JSON with {"rooms":[{"id":"room1","zoneId":"","name":"Kitchen","x":0,"z":0,"width":4,"depth":4,"objects":[{"id":"item1","kind":"lamp","assetQuery":"floor lamp","deviceKey":"","x":0,"z":0,"rotation":0}]}]}. ` +
		`Coordinates are meters; room x,z are world centers, object x,z are relative to room centers, rotation is degrees. ` +
		`For each room use the matching existing zone ID if one exists, otherwise use an empty zoneId to propose a new zone named after the room. New zone names must be distinct. Preserve existing rooms unless instructed to change them. ` +
		`Use only given device keys; use empty deviceKey if uncertain. Object kind must be lamp, outlet, sofa, bed, table, chair, cabinet, plant, or other. Use assetQuery for a short generic English object type, not a name or private detail, to find a visual model. ` +
		`IDs must be unique alphanumeric, hyphen or underscore. Only include rooms and objects supported by the input; ask for clarification through the user interface if insufficient. ` +
		`Do not invent precision; the result is an approximate proposal to review. Data: ` + string(promptData)
	select {
	case s.aiSlots <- struct{}{}:
		defer func() { <-s.aiSlots }()
	default:
		fail(w, 429, "AI is busy; try again")
		return
	}
	ctx := ai.WithReasoning(withGPUTrigger(r.Context(), "house_proposal"), ai.Reasoning{Tier: "heavy", AllowLightFallback: in.AllowLightFallback, ExternalConsent: in.ExternalConsent})
	reply, err := s.aiModel().GenerateVision(ctx, cfg, prompt, in.Images)
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	var layout houseLayout
	modelDecoder := json.NewDecoder(strings.NewReader(reply))
	modelDecoder.DisallowUnknownFields()
	if err := modelDecoder.Decode(&layout); err != nil {
		fail(w, 502, "model returned an invalid house proposal")
		return
	}
	if err := modelDecoder.Decode(new(any)); err != io.EOF {
		fail(w, 502, "model returned an invalid house proposal")
		return
	}
	for i := range layout.Rooms {
		if layout.Rooms[i].ZoneID == "" {
			for _, zone := range zones {
				if strings.EqualFold(strings.TrimSpace(layout.Rooms[i].Name), zone.Name) {
					layout.Rooms[i].ZoneID = zone.ID
					break
				}
			}
		}
	}
	if err := s.validateHouse(r, layout, true); err != nil {
		fail(w, 502, "model returned an invalid house proposal: "+err.Error())
		return
	}
	write(w, 200, layout)
}
