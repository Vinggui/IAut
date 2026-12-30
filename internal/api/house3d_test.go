package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Vinggui/iaut/internal/ai"
)

func TestHouse3DStageBoundariesAndObjectAppearance(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	current := houseLayout{Rooms: []houseRoom{{ID: "room1", Name: "Kitchen", Width: 4, Depth: 4,
		Objects: []houseObject{{ID: "lamp1", Kind: "lamp", X: 1, Color: "#abcdef"}}}}}
	proposed := houseLayout{Rooms: []houseRoom{{ID: "room1", Name: "Kitchen", Width: 6, Depth: 4, Objects: []houseObject{}}}}
	stage := "geometry"
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		if json.NewDecoder(r.Body).Decode(&request) != nil || len(request.Messages) != 1 {
			t.Error("invalid inference request")
		} else {
			prompt := request.Messages[0].Content
			if !strings.Contains(prompt, strings.ToUpper(strings.TrimSuffix(stage, "s"))+" PASS") || !strings.Contains(prompt, `"text":"The lamp is beside the door"`) {
				t.Error("missing specialized role or narration")
			}
		}
		reply, _ := json.Marshal(proposed)
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": string(reply)}})
	}))
	defer local.Close()
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{
		"mode": "local", "autonomy": "query", "local": map[string]string{"endpoint": local.URL, "model": "vision"},
	})
	input := map[string]any{"message": "a kitchen", "stage": stage, "layout": current,
		"narration": []ai.TranscriptSegment{{Start: 1, End: 2, Text: "The lamp is beside the door"}}}
	result := e.expect(200, "POST", "/api/v1/house3d/proposal", admin, input)
	data, _ := json.Marshal(result)
	var geometry houseLayout
	if json.Unmarshal(data, &geometry) != nil || geometry.Rooms[0].Objects[0].ID != "lamp1" || geometry.Rooms[0].Objects[0].X != 1.5 {
		t.Fatalf("geometry lost or misplaced existing objects: %s", data)
	}
	stage = "objects"
	input["stage"], input["layout"] = stage, geometry
	proposed = houseLayout{Rooms: []houseRoom{geometry.Rooms[0]}}
	proposed.Rooms[0].Objects = []houseObject{{ID: "bulb1", Kind: "bulb", Color: "#ABC123", Width: 0.15, Height: 0.2, Depth: 0.15}}
	e.expect(200, "POST", "/api/v1/house3d/proposal", admin, input)
	proposed.Rooms[0].Width = 7
	e.expect(502, "POST", "/api/v1/house3d/proposal", admin, input)
	proposed.Rooms[0].Width = 6
	proposed.Rooms[0].Objects[0].Color = "red"
	e.expect(502, "POST", "/api/v1/house3d/proposal", admin, input)
	proposed.Rooms[0].Objects[0].Color = "#ABC123"
	proposed.Rooms[0].Objects[0].Height = -1
	e.expect(502, "POST", "/api/v1/house3d/proposal", admin, input)
	stage = "geometry"
	input["stage"] = stage
	proposed.Rooms[0].Objects[0].Height = 0.2
	e.expect(502, "POST", "/api/v1/house3d/proposal", admin, input)
	input["frameTimes"] = []float64{1}
	e.expect(400, "POST", "/api/v1/house3d/proposal", admin, input)
	delete(input, "frameTimes")
	input["narration"] = []ai.TranscriptSegment{{Start: 2, End: 1, Text: "bad timestamp"}}
	e.expect(400, "POST", "/api/v1/house3d/proposal", admin, input)
}

func TestHouse3DProposalPreservesExistingDeviceLinks(t *testing.T) {
	current := houseLayout{Rooms: []houseRoom{{Objects: []houseObject{
		{ID: "lamp1", DeviceKey: "dummy/lamp"},
	}}}}
	proposed := houseLayout{Rooms: []houseRoom{{Objects: []houseObject{
		{ID: "lamp1", DeviceKey: "dummy/other"},
		{ID: "lamp2", DeviceKey: "dummy/new"},
	}}}}
	preserveHouseDeviceLinks(current, &proposed)
	objects := proposed.Rooms[0].Objects
	if objects[0].DeviceKey != "dummy/lamp" || objects[1].DeviceKey != "dummy/new" {
		t.Fatalf("unexpected device links: %+v", objects)
	}
}

func TestHouseAssetProvider(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.UserAgent(), "IAut/") {
			t.Errorf("missing application user agent: %q", r.UserAgent())
		}
		if r.URL.Path == "/invalid" {
			_, _ = w.Write([]byte("not json"))
			return
		}
		_, _ = w.Write([]byte(`{"model":{"type":2}}`))
	}))
	defer server.Close()
	if _, err := fetchPolyhaven(context.Background(), server.Client(), server.URL+"/assets?t=models"); err != nil {
		t.Fatal(err)
	}
	if _, err := fetchPolyhaven(context.Background(), server.Client(), server.URL+"/invalid"); err == nil {
		t.Fatal("invalid provider data accepted")
	}
	e := newRulesEnv(t)
	admin := e.adminToken()
	e.expect(401, "GET", "/api/v1/house3d/assets", "", nil)
	e.expect(400, "GET", "/api/v1/house3d/assets/bad%40id", admin, nil)
	e.expect(200, "PUT", "/api/v1/house3d/settings", admin, map[string]bool{"enabled": false})
	e.expect(409, "GET", "/api/v1/house3d/assets", admin, nil)
}

func TestHouse3DPermissionsValidationAndConflicts(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	zone := e.expect(201, "POST", "/api/v1/zones", admin, map[string]string{"name": "Kitchen"})["id"].(string)
	userID := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})["id"].(string)
	kid := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "kid", "password": "password1"})["token"].(string)
	layout := houseLayout{Rooms: []houseRoom{{ID: "room1", ZoneID: zone, Name: "Kitchen", Width: 4, Depth: 4, Objects: []houseObject{
		{ID: "lamp1", Kind: "lamp", AssetQuery: "desk lamp", DeviceKey: "d/lamp"}, {ID: "chair1", Kind: "chair"},
	}}}}
	e.expect(401, "GET", "/api/v1/house3d", "", nil)
	e.expect(403, "PUT", "/api/v1/house3d", kid, houseRecord{Layout: layout})
	saved := e.expect(200, "PUT", "/api/v1/house3d", admin, houseRecord{Layout: layout})
	if saved["revision"] != float64(1) {
		t.Fatal(saved)
	}
	savedRooms := saved["layout"].(map[string]any)["rooms"].([]any)
	savedObjects := savedRooms[0].(map[string]any)["objects"].([]any)
	if savedObjects[0].(map[string]any)["assetQuery"] != "desk lamp" {
		t.Fatal("model search was not preserved")
	}
	layout.Rooms[0].Objects[0].AssetQuery = strings.Repeat("x", 61)
	e.expect(400, "PUT", "/api/v1/house3d", admin, houseRecord{Revision: 1, Layout: layout})
	layout.Rooms[0].Objects[0].AssetQuery = "desk lamp"
	e.expect(409, "PUT", "/api/v1/house3d", admin, houseRecord{Layout: layout})
	visible := e.expect(200, "GET", "/api/v1/house3d", kid, nil)
	rooms := visible["layout"].(map[string]any)["rooms"].([]any)
	if len(rooms) != 0 {
		t.Fatalf("ungranted room leaked: %v", rooms)
	}
	e.expect(200, "PUT", "/api/v1/users/"+userID+"/grants", admin, []map[string]string{{"scope": "zone", "scopeId": zone, "level": "read"}})
	visible = e.expect(200, "GET", "/api/v1/house3d", kid, nil)
	rooms = visible["layout"].(map[string]any)["rooms"].([]any)
	if len(rooms) != 1 {
		t.Fatalf("granted room missing: %v", rooms)
	}
	objects := rooms[0].(map[string]any)["objects"].([]any)
	if len(objects) != 1 || objects[0].(map[string]any)["id"] != "chair1" {
		t.Fatalf("ungranted device leaked: %v", objects)
	}
	layout.Rooms[0].Width = 100
	e.expect(400, "PUT", "/api/v1/house3d", admin, houseRecord{Revision: 1, Layout: layout})
	e.expect(403, "PUT", "/api/v1/house3d/settings", kid, map[string]bool{"enabled": false})
	e.expect(200, "PUT", "/api/v1/house3d/settings", admin, map[string]bool{"enabled": false})
	if out := e.expect(200, "GET", "/api/v1/house3d", kid, nil); out["enabled"] != false || out["layout"] != nil {
		t.Fatalf("disabled layout exposed: %v", out)
	}
	layout.Rooms[0].Width = 4
	e.expect(409, "PUT", "/api/v1/house3d", admin, houseRecord{Revision: 1, Layout: layout})
	e.expect(200, "PUT", "/api/v1/house3d/settings", admin, map[string]bool{"enabled": true})
	if out := e.expect(200, "GET", "/api/v1/house3d", admin, nil); out["revision"] != float64(1) {
		t.Fatalf("disable must preserve house: %v", out)
	}
}

func TestHouse3DSavesSwitchesAndFans(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	layout := houseLayout{Rooms: []houseRoom{{
		ID: "room1", Name: "Kitchen", Width: 4, Depth: 4,
		Objects: []houseObject{{ID: "switch1", Kind: "switch"}, {ID: "fan1", Kind: "fan"},
			{ID: "garage1", Kind: "garage-door", Color: "#909090", Width: 2.5, Height: 2.2, Depth: 0.15},
			{ID: "ac1", Kind: "ac"}, {ID: "bulb1", Kind: "bulb"}},
	}}}
	saved := e.expect(200, "PUT", "/api/v1/house3d", admin, houseRecord{Layout: layout})
	rooms := saved["layout"].(map[string]any)["rooms"].([]any)
	objects := rooms[0].(map[string]any)["objects"].([]any)
	if objects[0].(map[string]any)["kind"] != "switch" || objects[1].(map[string]any)["kind"] != "fan" {
		t.Fatalf("device kinds not preserved: %v", objects)
	}
}

func TestHouse3DReviewsWalkthroughFrames(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	reply := `{"rooms":[],"revisit":[{"frame":1,"reason":"blurred"}]}`
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request map[string]any
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		message := request["messages"].([]any)[0].(map[string]any)
		if !strings.Contains(message["content"].(string), "1-based image positions") {
			t.Error("model was not asked to review frames")
		}
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": reply}})
	}))
	defer local.Close()
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{
		"mode": "local", "autonomy": "query", "local": map[string]string{"endpoint": local.URL, "model": "vision"},
	})
	var frame bytes.Buffer
	if err := jpeg.Encode(&frame, image.NewRGBA(image.Rect(0, 0, 1, 1)), nil); err != nil {
		t.Fatal(err)
	}
	input := map[string]any{
		"layout":       houseLayout{Rooms: []houseRoom{}},
		"images":       []string{base64.StdEncoding.EncodeToString(frame.Bytes())},
		"reviewFrames": true,
	}
	result := e.expect(200, "POST", "/api/v1/house3d/proposal", admin, input)
	if len(result["revisit"].([]any)) != 1 || result["revisit"].([]any)[0].(map[string]any)["frame"] != float64(1) {
		t.Fatalf("frame review was not returned: %v", result)
	}
	reply = `{"rooms":[],"revisit":[{"frame":2,"reason":"blurred"}]}`
	e.expect(502, "POST", "/api/v1/house3d/proposal", admin, input)
	reply = `{"rooms":[],"revisit":[{"frame":1,"reason":"blurred"},{"frame":1,"reason":"another view"}]}`
	e.expect(502, "POST", "/api/v1/house3d/proposal", admin, input)
	reply = `{"rooms":[],"revisit":[{"frame":1,"reason":"earlier view","lookbackSeconds":31}]}`
	e.expect(502, "POST", "/api/v1/house3d/proposal", admin, input)
	input["images"] = []string{}
	e.expect(400, "POST", "/api/v1/house3d/proposal", admin, input)
}

func TestHouse3DExternalConsentAndTransientImages(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	zone := e.expect(201, "POST", "/api/v1/zones", admin, map[string]string{"name": "Kitchen"})["id"].(string)
	layout := houseLayout{Rooms: []houseRoom{{ID: "room1", ZoneID: zone, Name: "Kitchen", Width: 4, Depth: 4, Objects: []houseObject{}}}}
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var request map[string]any
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		content := request["messages"].([]any)[0].(map[string]any)["content"].([]any)
		if len(content) != 2 {
			t.Errorf("missing image content: %v", content)
		}
		reply, _ := json.Marshal(layout)
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": string(reply)}}}})
	}))
	defer provider.Close()
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{
		"mode": "external", "autonomy": "query",
		"provider": map[string]string{"name": "test", "endpoint": provider.URL, "model": "vision"},
	})
	var imageData bytes.Buffer
	if err := jpeg.Encode(&imageData, image.NewRGBA(image.Rect(0, 0, 1, 1)), nil); err != nil {
		t.Fatal(err)
	}
	request := map[string]any{"message": "a kitchen", "layout": layout, "images": []string{base64.StdEncoding.EncodeToString(imageData.Bytes())}}
	e.expect(403, "POST", "/api/v1/house3d/proposal", admin, request)
	if calls.Load() != 0 {
		t.Fatal("provider contacted without consent")
	}
	request["externalConsent"] = true
	request["message"] = ""
	e.expect(200, "POST", "/api/v1/house3d/proposal", admin, request)
	if calls.Load() != 1 {
		t.Fatal("provider not called")
	}
	if got := e.expect(200, "GET", "/api/v1/house3d", admin, nil)["revision"]; got != float64(0) {
		t.Fatalf("proposal or media was saved without approval: %v", got)
	}
	request["images"] = []string{"not-an-image"}
	e.expect(400, "POST", "/api/v1/house3d/proposal", admin, request)
	request["images"] = []string{}
	e.expect(400, "POST", "/api/v1/house3d/proposal", admin, request)
}

func TestHouse3DProposesAndCreatesZones(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	proposal := houseLayout{Rooms: []houseRoom{
		{ID: "room1", Name: "Kitchen", Width: 4, Depth: 4, Objects: []houseObject{}},
		{ID: "room2", Name: "Bedroom", Width: 4, Depth: 4, Objects: []houseObject{}},
	}}
	var calls, imageCalls atomic.Int32
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var request map[string]any
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		message := request["messages"].([]any)[0].(map[string]any)
		if images, ok := message["images"].([]any); ok && len(images) == 1 {
			imageCalls.Add(1)
		}
		reply, _ := json.Marshal(proposal)
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": string(reply)}})
	}))
	defer local.Close()
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{
		"mode": "local", "autonomy": "query", "local": map[string]string{"endpoint": local.URL, "model": "vision"},
	})
	input := map[string]any{"message": "a kitchen and a bedroom", "layout": houseLayout{Rooms: []houseRoom{}}, "images": []string{}}
	result := e.expect(200, "POST", "/api/v1/house3d/proposal", admin, input)
	if calls.Load() != 1 {
		t.Fatal("model was not called")
	}
	if zones := e.expect(200, "GET", "/api/v1/house3d", admin, nil); zones["revision"] != float64(0) {
		t.Fatal("proposal persisted a house")
	}
	zones := e.expectList(admin, "/api/v1/zones")
	if len(zones) != 0 {
		t.Fatalf("proposal created zones: %v", zones)
	}
	b, _ := json.Marshal(result)
	var draft houseLayout
	if err := json.Unmarshal(b, &draft); err != nil {
		t.Fatal(err)
	}
	input["layout"] = draft
	var frame bytes.Buffer
	if err := jpeg.Encode(&frame, image.NewRGBA(image.Rect(0, 0, 1, 1)), nil); err != nil {
		t.Fatal(err)
	}
	input["message"] = ""
	input["images"] = []string{base64.StdEncoding.EncodeToString(frame.Bytes())}
	e.expect(200, "POST", "/api/v1/house3d/proposal", admin, input)
	if imageCalls.Load() != 1 {
		t.Fatal("model did not receive the video frame")
	}
	e.expect(200, "PUT", "/api/v1/house3d", admin, houseRecord{Layout: houseLayout{Rooms: []houseRoom{}}})
	e.expect(409, "PUT", "/api/v1/house3d", admin, houseRecord{Layout: draft})
	zones = e.expectList(admin, "/api/v1/zones")
	if len(zones) != 0 {
		t.Fatalf("conflicting save created zones: %v", zones)
	}
	saved := e.expect(200, "PUT", "/api/v1/house3d", admin, houseRecord{Revision: 1, Layout: draft})
	created := saved["createdZones"].([]any)
	rooms := saved["layout"].(map[string]any)["rooms"].([]any)
	if len(created) != 2 || rooms[0].(map[string]any)["zoneId"] == "" || rooms[1].(map[string]any)["zoneId"] == "" {
		t.Fatalf("zones were not linked to rooms: %v", saved)
	}
	zones = e.expectList(admin, "/api/v1/zones")
	if len(zones) != 2 {
		t.Fatalf("zones were not created: %v", zones)
	}
	// A repeated model suggestion for an existing zone reuses it.
	result = e.expect(200, "POST", "/api/v1/house3d/proposal", admin, map[string]any{
		"message": "review", "layout": houseLayout{Rooms: []houseRoom{}},
	})
	for _, entry := range result["rooms"].([]any) {
		if entry.(map[string]any)["zoneId"] == "" {
			t.Fatalf("existing zone was not reused: %v", result)
		}
	}
}

func TestHouse3DLegacyLocalProxyDoesNotSendImagesToProvider(t *testing.T) {
	e := newRulesEnv(t)
	admin := e.adminToken()
	zone := e.expect(201, "POST", "/api/v1/zones", admin, map[string]string{"name": "Kitchen"})["id"].(string)
	layout := houseLayout{Rooms: []houseRoom{{ID: "room1", ZoneID: zone, Name: "Kitchen", Width: 4, Depth: 4, Objects: []houseObject{}}}}
	var localCalls, externalCalls atomic.Int32
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		localCalls.Add(1)
		var request map[string]any
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		message := request["messages"].([]any)[0].(map[string]any)
		if len(message["images"].([]any)) != 1 {
			t.Error("local request did not contain the image")
		}
		reply, _ := json.Marshal(layout)
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": string(reply)}})
	}))
	defer local.Close()
	external := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { externalCalls.Add(1) }))
	defer external.Close()
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{
		"mode": "local_proxy", "autonomy": "query", "local": map[string]string{"endpoint": local.URL, "model": "vision"},
		"provider": map[string]string{"name": "external", "endpoint": external.URL, "model": "vision"},
	})
	var imageData bytes.Buffer
	if err := jpeg.Encode(&imageData, image.NewRGBA(image.Rect(0, 0, 1, 1)), nil); err != nil {
		t.Fatal(err)
	}
	e.expect(200, "POST", "/api/v1/house3d/proposal", admin, map[string]any{
		"message": "a kitchen", "layout": layout, "images": []string{base64.StdEncoding.EncodeToString(imageData.Bytes())},
	})
	if localCalls.Load() != 1 || externalCalls.Load() != 0 {
		t.Fatalf("local calls %d, external calls %d", localCalls.Load(), externalCalls.Load())
	}
}
