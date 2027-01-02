package api

import (
	"reflect"
	"testing"
)

func TestHouseLookValidation(t *testing.T) {
	for name, c := range map[string]struct {
		object houseObject
		valid  bool
	}{
		"plain":         {houseObject{}, true},
		"chosen look":   {houseObject{Drawing: "ac-split", OriginalKind: "chair", Scale: &[3]float64{1, 0.1, 10}}, true},
		"bad drawing":   {houseObject{Drawing: "../x"}, false},
		"bad kind":      {houseObject{OriginalKind: "spaceship"}, false},
		"scale is zero": {houseObject{Scale: &[3]float64{1, 0, 1}}, false},
		"too large":     {houseObject{Scale: &[3]float64{1, 1, 11}}, false},
	} {
		if validHouseLook(c.object) != c.valid {
			t.Errorf("%s: valid = %v", name, !c.valid)
		}
	}
}

func TestHouseAgentSeesRealSizesAndKeepsTheLook(t *testing.T) {
	base := houseLayout{Rooms: []houseRoom{{ID: "r", ZoneID: "z", Name: "Room", Width: 6, Depth: 6, Objects: []houseObject{
		{ID: "a", Kind: "table", Width: 1, Height: 0.5, Depth: 1, Scale: &[3]float64{2, 1, 0.5}, Drawing: "desk",
			Parts: []housePart{{X: 0.5, Y: 0.2, Z: 1, Width: 1, Height: 0.5, Depth: 1}}},
		{ID: "b", Kind: "lamp", OriginalKind: "chair", Scale: &[3]float64{2, 2, 2}},
	}}}}
	rooms := toAgentRooms(base)
	if got := rooms[0].Objects[0]; got.Width != 2 || got.Depth != 0.5 || got.Parts[0].X != 1 || got.Parts[0].Depth != 0.5 {
		t.Fatalf("the model sees %+v", got)
	}
	if base.Rooms[0].Objects[0].Parts[0].X != 0.5 {
		t.Fatal("the saved parts changed")
	}
	objects := fromAgentRooms(rooms, base, nil).Rooms[0].Objects
	if objects[0].Scale != nil || objects[0].Width != 2 || objects[0].Drawing != "desk" {
		t.Errorf("object with a size: %+v", objects[0])
	}
	if !reflect.DeepEqual(objects[1].Scale, &[3]float64{2, 2, 2}) || objects[1].OriginalKind != "chair" {
		t.Errorf("object without a size: %+v", objects[1])
	}
}
