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
)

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

func TestHouse3DLocalProxyDoesNotSendImagesToProvider(t *testing.T) {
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
