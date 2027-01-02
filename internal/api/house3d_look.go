package api

import "regexp"

var houseDrawingID = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)

// validHouseLook checks the choices made in the editor: a catalog drawing, the original look and the scale.
func validHouseLook(object houseObject) bool {
	if object.Drawing != "" && !houseDrawingID.MatchString(object.Drawing) ||
		!validHouseColor(object.Accent) || object.Count < 0 || object.Count > 24 ||
		object.OriginalKind != "" && !validHouseKind(object.OriginalKind) {
		return false
	}
	return object.Scale == nil || inRange(object.Scale[0], 0.1, 10) && inRange(object.Scale[1], 0.1, 10) && inRange(object.Scale[2], 0.1, 10)
}

// scaledHouseObject gives an object its real size, for a model that compares it with the scan.
// An object of unknown size keeps its scale.
func scaledHouseObject(object houseObject) houseObject {
	if object.Scale == nil || object.Width == 0 && object.Height == 0 && object.Depth == 0 && len(object.Parts) == 0 {
		return object
	}
	x, y, z := object.Scale[0], object.Scale[1], object.Scale[2]
	object.Width, object.Height, object.Depth = round3(object.Width*x), round3(object.Height*y), round3(object.Depth*z)
	parts := make([]housePart, len(object.Parts))
	for i, part := range object.Parts {
		part.X, part.Y, part.Z = round3(part.X*x), round3(part.Y*y), round3(part.Z*z)
		part.Width, part.Height, part.Depth = round3(part.Width*x), round3(part.Height*y), round3(part.Depth*z)
		parts[i] = part
	}
	if len(parts) == 0 {
		parts = nil
	}
	object.Parts, object.Scale = parts, nil
	return object
}

// keepHouseLook restores what a model does not see of an object that it left in place.
func keepHouseLook(object *houseObject, before houseObject) {
	if object.Kind != before.Kind {
		return
	}
	object.Drawing, object.OriginalKind = before.Drawing, before.OriginalKind
	object.Accent, object.Count = before.Accent, before.Count
	if object.Width == 0 && object.Height == 0 && object.Depth == 0 {
		object.Scale = scaledHouseObject(before).Scale
	}
}

// applyHouseDrawing sets the drawing that a model chose. Objects that were there before keep the look
// that the user gave them, unless the model asks for another one.
func applyHouseDrawing(room houseRoom, object *houseObject, item agentObject, before *houseObject) {
	same := before != nil && before.Kind == object.Kind
	_, known := houseDrawings[item.Drawing]
	if same && item.Drawing == "none" {
		object.Drawing = ""
		return
	}
	if same && !known {
		return
	}
	if item.Count != 0 {
		object.Count = item.Count
	}
	if item.Accent != "" && validHouseColor(item.Accent) {
		object.Accent = item.Accent
	}
	if same && item.Drawing == object.Drawing {
		object.Count = clampHouseCount(houseDrawings[item.Drawing], object.Count)
		return
	}
	object.Drawing = item.Drawing
	chooseHouseDrawing(room, object)
}

// drawNewHouseObjects chooses drawings for objects that the current layout does not have.
func drawNewHouseObjects(current houseLayout, proposed *houseLayout) {
	known := map[string]bool{}
	for _, room := range current.Rooms {
		for _, object := range room.Objects {
			known[object.ID] = true
		}
	}
	for i := range proposed.Rooms {
		for j := range proposed.Rooms[i].Objects {
			if object := &proposed.Rooms[i].Objects[j]; !known[object.ID] {
				chooseHouseDrawing(proposed.Rooms[i], object)
			}
		}
	}
}
