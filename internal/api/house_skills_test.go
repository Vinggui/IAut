package api

import (
	"bytes"
	"encoding/json"
	"os"
	"regexp"
	"strings"
	"testing"
)

const webZones = "../../web/src/app/features/zones/"

func TestHouseCatalogMatchesTheWebApp(t *testing.T) {
	copied, err := os.ReadFile(webZones + "house-catalog.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(copied, houseCatalogFile) {
		t.Error("copy internal/api/house_catalog.json to " + webZones + "house-catalog.json")
	}
	source, err := os.ReadFile(webZones + "house-catalog.ts")
	if err != nil {
		t.Fatal(err)
	}
	english, err := os.ReadFile("../../web/src/assets/i18n/en.json")
	if err != nil {
		t.Fatal(err)
	}
	ids := houseDrawingIDs()
	if len(ids) != len(houseDrawings) {
		t.Error("a drawing is listed twice")
	}
	for _, id := range ids {
		drawing := houseDrawings[id]
		if !regexp.MustCompile(`(?m)^  '?` + id + `'?(\(|:|,)`).Match(source) {
			t.Errorf("%s has no drawing in house-catalog.ts", id)
		}
		if !bytes.Contains(english, []byte(`"drawing_`+id+`"`)) {
			t.Errorf("%s has no name in en.json", id)
		}
		if !validHouseKind(drawing.Kind) || !houseDrawingID.MatchString(id) || !validHouseColor(drawing.Color) || drawing.Color == "" ||
			!validHouseColor(drawing.Accent) || drawing.Use == "" || len(drawing.Words) == 0 {
			t.Errorf("%s is incomplete: %+v", id, drawing)
		}
		for _, size := range drawing.Size {
			if !inRange(size, 0.01, 10) {
				t.Errorf("%s has size %v", id, drawing.Size)
			}
		}
		if drawing.Count != nil && (len(drawing.Count) != 3 || drawing.Count[0] < drawing.Count[1] || drawing.Count[0] > drawing.Count[2] || drawing.Count[2] > 24) {
			t.Errorf("%s has count %v", id, drawing.Count)
		}
		for _, word := range drawing.Words {
			if got, _ := guessHouseDrawing(drawing.Kind, word); got.ID != id {
				t.Errorf("%q should mean %s, not %s", word, id, got.ID)
			}
		}
	}
}

func TestGuessHouseDrawing(t *testing.T) {
	for _, c := range []struct{ kind, label, want string }{
		{"ac", "Air conditioner", "ac-split"},
		{"other", "Red pickup truck", "car-pickup"},
		{"other", "Car (left) 2", "car-sedan"},
		{"table", "Desk with lamp", "desk"},
		{"table", "Wooden tables", "table-dining"},
		{"cabinet", "Fridge", "fridge"},
		{"cabinet", "TV", "tv"},
		{"cabinet", "TV stand", ""},
		{"other", "Car seat", ""},
		{"chair", "Desk chair", "chair-office"},
		{"other", "Boxes under the table", "box"},
		{"other", "", ""},
		{"sofa", "Lamp", ""},
	} {
		got, _ := guessHouseDrawing(c.kind, c.label)
		if got.ID != c.want {
			t.Errorf("%s %q: %q, want %q", c.kind, c.label, got.ID, c.want)
		}
	}
}

func TestHouseSkillPrompt(t *testing.T) {
	all := houseSkillPrompt("")
	for _, id := range houseDrawingIDs() {
		if !strings.Contains(all, "- "+id+" (") {
			t.Errorf("%s is not explained", id)
		}
	}
	if len(all) > 32000 {
		t.Errorf("the skills take %d bytes", len(all))
	}
	some := houseSkillPrompt("#1 desks, X 1 to 2, brown")
	if !strings.Contains(some, "- desk-drawers (") || strings.Contains(some, "- car-sedan (") || !strings.Contains(some, "car-sedan") {
		t.Errorf("wrong selection of skills: %s", some)
	}
	in := houseAgentIn{Task: houseTaskScan, Scan: "facts", Step: 1, MaxSteps: 8}
	if strings.Contains(houseAgentPrompt(in, nil), "car-sedan") {
		t.Error("the drawings are not needed before the inventory")
	}
	in.Inventory = []string{"silver car, X 1 to 6"}
	if !strings.Contains(houseAgentPrompt(in, nil), "- car-sedan (") || !strings.Contains(houseRelayPrompt(in), "- car-sedan (") {
		t.Error("the drawings are missing")
	}
}

func TestHouseAgentDrawsFromTheCatalog(t *testing.T) {
	parts := `[{"width":1,"height":1,"depth":1},{"width":1,"height":1,"depth":1},{"width":1,"height":1,"depth":1},{"width":1,"height":1,"depth":1},{"width":1,"height":1,"depth":1}]`
	draw := func(base []houseObject, objects string) []houseObject {
		t.Helper()
		in := houseAgentIn{Task: houseTaskRefine, Step: 1, MaxSteps: 2,
			Base: houseLayout{Rooms: []houseRoom{{ID: "r", ZoneID: "z", Name: "Room", Width: 6, Depth: 6, Objects: base}}}}
		reply := `{"thought":"","layout":{"rooms":[{"id":"r","name":"Room","minX":-3,"maxX":3,"minZ":-3,"maxZ":3,"objects":[` + objects + `]}]}}`
		out := parseHouseAgent(reply, in, nil)
		if out.Layout == nil {
			t.Fatalf("no layout: %s", out.Problem)
		}
		return out.Layout.Rooms[0].Objects
	}
	got := draw(nil, `
		{"id":"ac","kind":"ac","x":2.9,"z":0,"bottom":2,"rotation":0,"width":0.2,"height":0.3,"depth":0.9,"parts":`+parts+`},
		{"id":"bed","kind":"bed","drawing":"bed","x":0,"z":2,"rotation":0,"width":1.6,"height":1,"depth":2},
		{"id":"desk","kind":"table","label":"Desk","x":0,"z":-2.7,"rotation":0,"width":1.4,"height":0.7,"depth":0.6,"parts":`+parts+`},
		{"id":"car","kind":"other","drawing":"spaceship","label":"Blue SUV","x":0,"z":0,"rotation":30},
		{"id":"dresser","kind":"cabinet","drawing":"dresser","count":99,"accent":"red","x":-2,"z":0,"rotation":90,"width":1,"height":1,"depth":0.5}`)
	if ac := got[0]; ac.Drawing != "ac-split" || ac.Rotation != 270 || ac.Width != 0.9 || ac.Depth != 0.2 || len(ac.Parts) != 5 || ac.X != 2.9 {
		t.Errorf("air conditioner on the east wall: %+v", ac)
	}
	if bed := got[1]; bed.Rotation != 180 || bed.Width != 1.6 {
		t.Errorf("bed with its head at the south wall: %+v", bed)
	}
	if desk := got[2]; desk.Drawing != "" || desk.Rotation != 0 {
		t.Errorf("desk that the model composed: %+v", desk)
	}
	if car := got[3]; car.Drawing != "car-suv" || car.Depth != 4.7 || car.Rotation != 30 {
		t.Errorf("car: %+v", car)
	}
	if dresser := got[4]; dresser.Count != 8 || dresser.Accent != "" {
		t.Errorf("dresser: %+v", dresser)
	}

	// What the user has chosen stays, unless the model is told to change it.
	base := []houseObject{{ID: "a", Kind: "ac", Width: 0.9, Height: 0.3, Depth: 0.2, Parts: []housePart{{Width: 1, Height: 1, Depth: 1}}},
		{ID: "b", Kind: "cabinet", Drawing: "dresser", Count: 5, Accent: "#112233"}, {ID: "c", Kind: "other", Drawing: "car-sedan"}}
	got = draw(base, `{"id":"a","kind":"ac","width":0.9,"height":0.3,"depth":0.2},{"id":"b","kind":"cabinet"},{"id":"c","kind":"other","drawing":"car-pickup"}`)
	if got[0].Drawing != "" || got[1].Drawing != "dresser" || got[1].Count != 5 || got[1].Accent != "#112233" || got[2].Drawing != "car-pickup" {
		t.Errorf("existing objects: %+v", got)
	}
	if got = draw(base[1:2], `{"id":"b","kind":"cabinet","drawing":"none"}`); got[0].Drawing != "" {
		t.Errorf("original look: %+v", got[0])
	}
	var sent map[string]any
	b, _ := json.Marshal(toAgentRooms(houseLayout{Rooms: []houseRoom{{Objects: base[1:2]}}})[0].Objects[0])
	if _ = json.Unmarshal(b, &sent); sent["drawing"] != "dresser" || sent["count"] != 5.0 {
		t.Errorf("the model sees %s", b)
	}
}
