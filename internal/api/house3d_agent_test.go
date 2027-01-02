package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type houseAgentEnv struct {
	reply  string
	prompt string
	model  string
	images int
}

func newHouseAgentEnv(t *testing.T) (*houseAgentEnv, func(int, map[string]any) map[string]any) {
	state := &houseAgentEnv{}
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			if strings.HasSuffix(r.URL.Path, "/model/info") {
				w.Write([]byte(`{"data":[{"model_name":"vision","litellm_params":{"model":"ollama_chat/vision"}},{"model_name":"cloud","litellm_params":{"model":"openai/cloud"}}]}`))
				return
			}
			w.Write([]byte(`{"data":[{"id":"light"},{"id":"vision"},{"id":"cloud"}]}`))
			return
		}
		var body struct {
			Model    string `json:"model"`
			Messages []struct {
				Content any `json:"content"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			return
		}
		state.model, state.images = body.Model, 0
		if content, ok := body.Messages[0].Content.([]any); ok {
			state.images = len(content) - 1
			state.prompt = content[0].(map[string]any)["text"].(string)
		} else {
			state.prompt = body.Messages[0].Content.(string)
		}
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": state.reply}}}})
	}))
	t.Cleanup(proxy.Close)
	t.Setenv("IAUT_LITELLM_URL", proxy.URL)
	e := newRulesEnv(t)
	admin := e.adminToken()
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{"mode": "local", "autonomy": "query"})
	return state, func(code int, body map[string]any) map[string]any {
		t.Helper()
		request := map[string]any{"task": "scan", "model": "vision", "scan": "bounds", "step": 1, "maxSteps": 4, "inventory": []string{"bed"},
			"base": houseLayout{Rooms: []houseRoom{}}, "draft": houseLayout{Rooms: []houseRoom{}}}
		for key, value := range body {
			request[key] = value
		}
		return e.expect(code, "POST", "/api/v1/house3d/agent", admin, request)
	}
}

func agentLayout(t *testing.T, out map[string]any) houseLayout {
	t.Helper()
	raw, _ := json.Marshal(out["layout"])
	var layout houseLayout
	if err := json.Unmarshal(raw, &layout); err != nil || layout.Rooms == nil {
		t.Fatalf("missing layout: %v", out)
	}
	return layout
}

func TestHouseAgentInspectsScanAndUsesWorldCoordinates(t *testing.T) {
	state, step := newHouseAgentEnv(t)
	state.reply = `{"thought":"walls near x=1.5","actions":[{"tool":"plan","height":1.2},{"tool":"elevation","look":"-z","clip":0.5},{"tool":"shell","from":[0,0,0]},{"tool":"measure","min":[0,0,0],"max":[1,1,1]}]}`
	out := step(200, nil)
	if state.model != "vision" || len(out["actions"].([]any)) != 3 || out["layout"] != nil || out["problem"] == nil {
		t.Fatalf("unexpected inspection step: model=%s %v", state.model, out)
	}

	// Bounds are swapped, the bed is off center in world space and the kind and color are unknown.
	state.reply = "```json\n" + `{"done":true,"summary":"ok","layout":{"rooms":[{"id":"room1","name":"Bedroom","minX":1.5,"maxX":-2.5,"minZ":-2,"maxZ":1,"height":2.4,"wallColor":"#d0e0f0",
		"objects":[{"id":"bed1","kind":"bed","x":-1.5,"z":-0.5,"bottom":0,"width":1.8,"height":0.6,"depth":2,"color":"beige","parts":[{"y":0.1,"width":1,"height":0.1,"depth":1},{"y":0.2,"width":1,"height":0.1,"depth":1},{"y":0.3,"width":1,"height":0.1,"depth":1},{"y":0.4,"width":1,"height":0.1,"depth":1},{"shape":"box","y":0.3,"width":1.8,"height":0.2,"depth":2,"color":"#ffffff"},{"width":0}]},
		{"id":"bed1","kind":"heater","x":9,"z":0}]}]}}` + "\n```"
	layout := agentLayout(t, step(200, map[string]any{"step": 4, "notes": []houseAgentNote{{Step: 1, Thought: "walls near x=1.5"}}}))
	room := layout.Rooms[0]
	if room.X != -0.5 || room.Width != 4 || room.Z != -0.5 || room.Depth != 3 || room.Height != 2.4 {
		t.Fatalf("room bounds: %+v", room)
	}
	bed, heater := room.Objects[0], room.Objects[1]
	if bed.X != -1 || bed.Z != 0 || bed.Color != "" || len(bed.Parts) != 5 || bed.Parts[4].Y != 0.3 {
		t.Fatalf("bed: %+v", bed)
	}
	if heater.ID == "bed1" || heater.Kind != "other" || heater.Label != "heater" || heater.Drawing != "radiator" || heater.X != 1.94 || heater.Rotation != 270 {
		t.Fatalf("heater: %+v", heater)
	}
	if !strings.Contains(state.prompt, "walls near x=1.5") || !strings.Contains(state.prompt, "LAST step") {
		t.Fatal("notes or the final instruction were not sent")
	}

	// The next prompt shows the draft in the same world coordinates.
	state.reply = "not json"
	out = step(200, map[string]any{"step": 2, "draft": layout})
	if out["problem"] == nil || !strings.Contains(state.prompt, `"minX":-2.5`) || !strings.Contains(state.prompt, `"x":-1.5`) {
		t.Fatalf("feedback or world coordinates missing: %v", out)
	}
	state.reply = `{"done":true,"layout":{"rooms":[{"id":"room1","name":"Bedroom","minX":0,"maxX":3,"minZ":0,"maxZ":3,"objects":[]}]}}`
	out = step(200, map[string]any{"inventory": []string{}})
	if out["layout"] != nil || out["done"] != false || out["problem"] == nil {
		t.Fatalf("a draft was accepted before the inventory: %v", out)
	}
	step(400, map[string]any{"scan": ""})
	step(400, map[string]any{"step": 5})
}

func TestHouseAgentKeepsUserWorkAndDeviceLinks(t *testing.T) {
	state, step := newHouseAgentEnv(t)
	base := houseLayout{Rooms: []houseRoom{{ID: "room1", Name: "Bedroom", X: 1, Width: 4, Depth: 4, Objects: []houseObject{
		{ID: "lamp1", Kind: "lamp", X: 1, DeviceKey: "d/lamp"}, {ID: "chair1", Kind: "chair", X: -1}}}}}
	state.reply = `{"layout":{"rooms":[{"id":"room1","name":"Bedroom","minX":-1,"maxX":5,"minZ":-2,"maxZ":2,"objects":[{"id":"lamp1","kind":"lamp","x":3,"z":0}]}]}}`
	room := agentLayout(t, step(200, map[string]any{"base": base, "draft": base})).Rooms[0]
	if len(room.Objects) != 2 || room.Objects[0].DeviceKey != "d/lamp" || room.Objects[0].X != 1 || room.Objects[1].ID != "chair1" || room.Objects[1].X != -2 {
		t.Fatalf("scan analysis lost user objects or links: %+v", room)
	}
	// A written request may remove objects.
	room = agentLayout(t, step(200, map[string]any{"task": "refine", "message": "remove the chair", "base": base, "draft": base})).Rooms[0]
	if len(room.Objects) != 1 || room.Objects[0].DeviceKey != "d/lamp" {
		t.Fatalf("refinement: %+v", room)
	}
}

func TestHouseAgentPhotoOnlyAddsObjects(t *testing.T) {
	state, step := newHouseAgentEnv(t)
	var frame bytes.Buffer
	if err := jpeg.Encode(&frame, image.NewRGBA(image.Rect(0, 0, 1, 1)), nil); err != nil {
		t.Fatal(err)
	}
	photo := []houseAgentImage{{Label: "New photo 1", Data: base64.StdEncoding.EncodeToString(frame.Bytes())}}
	base := houseLayout{Rooms: []houseRoom{
		{ID: "room1", Name: "Bedroom", Width: 4, Depth: 4, Objects: []houseObject{{ID: "bed1", Kind: "bed", X: 0.5}, {ID: "item1", Kind: "chair"}}},
		{ID: "room2", Name: "Hall", X: 5, Width: 2, Depth: 2, Objects: []houseObject{}}}}
	state.reply = `{"done":true,"summary":"Added a plant and a desk.","layout":{"rooms":[{"id":"room1","name":"Renamed","minX":-3,"maxX":3,"minZ":-2,"maxZ":2,"objects":[
		{"id":"bed1","kind":"bed","x":-1.5,"z":1},{"id":"item1","kind":"table","label":"Desk","x":1,"z":1},{"id":"plant1","kind":"plant","label":"Fern","x":-1,"z":-1}]}]}}`
	body := map[string]any{"task": "photo", "roomId": "room1", "scan": "", "base": base, "draft": base, "images": photo}
	layout := agentLayout(t, step(200, body))
	room := layout.Rooms[0]
	if len(layout.Rooms) != 2 || room.Name != "Bedroom" || room.Width != 4 || len(room.Objects) != 4 || room.Objects[0].X != 0.5 || room.Objects[1].Kind != "chair" {
		t.Fatalf("existing content changed: %+v", layout)
	}
	if desk := room.Objects[2]; desk.ID == "item1" || desk.Kind != "table" || desk.X != 1 || room.Objects[3].ID != "plant1" {
		t.Fatalf("new objects: %+v", room.Objects)
	}
	if state.images != 1 {
		t.Fatal("the photo was not sent")
	}
	body["images"] = []houseAgentImage{}
	step(400, body)
	body["images"], body["roomId"] = photo, "missing"
	step(400, body)
}

func TestHouseAgentExternalModelNeedsConsent(t *testing.T) {
	state, step := newHouseAgentEnv(t)
	state.reply = `{"thought":"ok"}`
	step(502, map[string]any{"model": "cloud"})
	if state.model != "" {
		t.Fatal("scan evidence was sent without consent")
	}
	step(200, map[string]any{"model": "cloud", "externalConsent": true})
	if state.model != "cloud" {
		t.Fatal("selected model was not used")
	}
}

func TestHouseLayoutReadsSingleScanHouses(t *testing.T) {
	var layout houseLayout
	if err := json.Unmarshal([]byte(`{"scanId":"abc","rooms":[{"id":"room1","objects":[]}]}`), &layout); err != nil {
		t.Fatal(err)
	}
	if len(layout.Scans) != 1 || layout.Scans[0].ID != "abc" || layout.Rooms[0].ScanID != "abc" {
		t.Fatalf("legacy scan was lost: %+v", layout)
	}
	if err := json.Unmarshal([]byte(`{"rooms":[],"unknown":1}`), &houseLayout{}); err == nil {
		t.Fatal("unknown layout field accepted")
	}
}

func TestHouseConnectionsAreValidated(t *testing.T) {
	house := houseLayout{Rooms: []houseRoom{{ID: "hall", X: 1, Width: 4, Depth: 2}}}
	added := houseLayout{Rooms: []houseRoom{{ID: "bed", Width: 3, Depth: 3}}}
	options, question := parseHouseConnections(`{"options":[
		{"roomId":"hall","wall":"North","at":9,"newRoomId":"room1","newWall":"east","newAt":0.5,"confidence":3,"reason":"same door"},
		{"roomId":"garage","wall":"north","newRoomId":"bed","newWall":"south"},
		{"roomId":"hall","wall":"up","newRoomId":"bed","newWall":"south"}],"question":"Is it the white door?"}`, house, added)
	if len(options) != 1 || question != "Is it the white door?" {
		t.Fatalf("options=%+v question=%q", options, question)
	}
	if got := options[0]; got.Wall != "north" || got.At != 3 || got.NewRoomID != "bed" || got.NewAt != 0.5 || got.Confidence != 1 {
		t.Fatalf("option=%+v", got)
	}
}

func TestHouseObjectsFitTheirRoom(t *testing.T) {
	room := houseRoom{Width: 4, Depth: 3}
	for _, tc := range []struct {
		name string
		in   houseObject
		x, z float64
		turn float64
	}{
		{"window turns flat onto the west wall", houseObject{Kind: "window", X: -1.9, Width: 1.2, Depth: 0.1}, -1.95, 0, 90},
		{"window already along the north wall", houseObject{Kind: "window", X: 0.5, Z: -1.4, Width: 1.2, Depth: 0.1}, 0.5, -1.45, 0},
		{"thin door already along the east wall", houseObject{Kind: "door", X: 2, Z: 0.5, Width: 0.1, Depth: 0.9}, 1.95, 0.5, 0},
		{"door inside the room is left alone", houseObject{Kind: "door", Width: 0.9, Depth: 0.1}, 0, 0, 0},
		{"wardrobe stays inside", houseObject{Kind: "cabinet", X: 2, Z: -1.5, Width: 0.6, Depth: 1}, 1.7, -1, 0},
		{"turned wardrobe stays inside", houseObject{Kind: "cabinet", X: 2, Z: -1.5, Width: 0.6, Depth: 1, Rotation: 90}, 1.5, -1.2, 90},
		{"angled chair keeps its place", houseObject{Kind: "chair", X: 1.9, Width: 0.5, Depth: 0.5, Rotation: 30}, 1.9, 0, 30},
	} {
		fitHouseObject(room, &tc.in)
		if tc.in.X != tc.x || tc.in.Z != tc.z || tc.in.Rotation != tc.turn {
			t.Errorf("%s: x=%v z=%v rotation=%v", tc.name, tc.in.X, tc.in.Z, tc.in.Rotation)
		}
	}
}
