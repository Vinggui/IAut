package api

import (
	"embed"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strings"
)

// House skills make illustrations of common things predictable. The catalog lists the drawings that
// the app has (web/src/app/features/zones/house-catalog.ts draws them) and the skills tell a model how
// to recognise, measure and place each group of things.

// The web app is built without this folder, so it has a copy of the catalog; a test compares them.
//
//go:embed house_catalog.json
var houseCatalogFile []byte

//go:embed house_skills/*.md
var houseSkillFiles embed.FS

type houseDrawing struct {
	ID      string     `json:"id"`
	Skill   string     `json:"skill"`
	Kind    string     `json:"kind"`
	Size    [3]float64 `json:"size"` // usual width, height and depth
	Color   string     `json:"color"`
	Accent  string     `json:"accent"`
	Words   []string   `json:"words"` // names that mean this drawing
	Use     string     `json:"use"`
	Mount   string     `json:"mount"` // "wall" or "ceiling"
	Back    bool       `json:"back"`  // its back usually stands against a wall
	Sure    bool       `json:"sure"`  // always better than what a model composes from primitives
	Count   []int      `json:"count"` // usual number, least and most
	CountOf string     `json:"countOf"`
}

type houseSkill struct {
	name, guide string
	drawings    []houseDrawing
	words       *regexp.Regexp
}

var houseDrawings, houseSkills = loadHouseSkills()

func loadHouseSkills() (map[string]houseDrawing, []houseSkill) {
	var catalog []houseDrawing
	if err := json.Unmarshal(houseCatalogFile, &catalog); err != nil {
		panic("house catalog: " + err.Error())
	}
	drawings, skills := make(map[string]houseDrawing, len(catalog)), []houseSkill{}
	for _, drawing := range catalog {
		drawings[drawing.ID] = drawing
		if len(skills) == 0 || skills[len(skills)-1].name != drawing.Skill {
			guide, err := houseSkillFiles.ReadFile("house_skills/" + drawing.Skill + ".md")
			if err != nil {
				panic("house skills: " + err.Error())
			}
			skills = append(skills, houseSkill{name: drawing.Skill, guide: string(guide)})
		}
		skill := &skills[len(skills)-1]
		skill.drawings = append(skill.drawings, drawing)
	}
	for i := range skills {
		var words []string
		for _, drawing := range skills[i].drawings {
			for _, word := range drawing.Words {
				words = append(words, regexp.QuoteMeta(word))
			}
		}
		skills[i].words = regexp.MustCompile(`(?i)\b(` + strings.Join(words, "|") + `)(s|es)?\b`)
	}
	return drawings, skills
}

const houseDrawingFormat = `"drawing" picks a finished drawing from the catalog below. ALWAYS use one when it is the same kind of thing, even if details differ: it looks better than anything built from primitives and makes the same thing look the same in every room. Then give the measured width, height and depth, "color" and, where listed, "accent" (a second color) and "count", and omit "parts". Compose "parts" yourself only for things that no drawing fits.
A drawing has a front. Rotation 0 faces +Z (south), 90 faces +X (east), 180 faces -Z (north), 270 faces -X (west). Width always runs along the front and depth from back to front, so a cabinet on the east wall has rotation 270 and its width along Z. Things at a wall face away from it. This replaces the advice to prefer rotation 0.
`

func (skill houseSkill) write(b *strings.Builder) {
	fmt.Fprintf(b, "%s\n%s", strings.ToUpper(skill.name), skill.guide)
	for _, drawing := range skill.drawings {
		fmt.Fprintf(b, "- %s (kind %s, usually %gx%gx%g m): %s.", drawing.ID, drawing.Kind, drawing.Size[0], drawing.Size[1], drawing.Size[2], drawing.Use)
		if drawing.CountOf != "" {
			fmt.Fprintf(b, " count: %s, %d to %d.", drawing.CountOf, drawing.Count[1], drawing.Count[2])
		}
		b.WriteString("\n")
	}
}

// houseSkillPrompt explains the drawings for the things that are in the text, and names the others.
// Without a text it explains all of them.
func houseSkillPrompt(text string) string {
	var b strings.Builder
	b.WriteString(houseDrawingFormat)
	var others []string
	for _, skill := range houseSkills {
		// Every room has these, also when a survey overlooked them.
		if text == "" || skill.name == "openings" || skill.words.MatchString(text) {
			skill.write(&b)
			continue
		}
		for _, drawing := range skill.drawings {
			others = append(others, drawing.ID)
		}
	}
	if len(others) > 0 {
		b.WriteString("Further drawings: " + strings.Join(others, ", ") + ".\n")
	}
	return b.String()
}

// houseSkillText is what a request tells about the things in the room.
func houseSkillText(in houseAgentIn) string {
	if in.Task == houseTaskPhoto {
		return "" // anything can be new
	}
	text := append([]string{in.Message, " "}, in.Inventory...)
	for _, room := range in.Draft.Rooms {
		for _, object := range room.Objects {
			text = append(text, object.Label, strings.ReplaceAll(object.Kind, "-", " "))
		}
	}
	return strings.Join(text, "\n")
}

var (
	// "Desk with lamp" is a desk, and "Lamp (left) 2" is a lamp.
	houseNameRest = regexp.MustCompile(`(?i)[(,;:]|\b(with|on|under|and|near|by|beside|next|for|in|inside|behind|from|at|of|above|below|against|left|right|north|south|east|west)\b`)
	houseNameEnd  = regexp.MustCompile(`[^a-z]+$`)
)

// guessHouseDrawing finds the drawing that a label means. The last words of a name say what it is.
func guessHouseDrawing(kind, label string) (houseDrawing, bool) {
	full := strings.ToLower(strings.TrimSpace(label))
	name := full
	if cut := houseNameRest.FindStringIndex(name); cut != nil && cut[0] > 0 {
		name = name[:cut[0]]
	}
	name, full = " "+houseNameEnd.ReplaceAllString(name, ""), " "+houseNameEnd.ReplaceAllString(full, "")
	var best houseDrawing
	length, same := 0, false
	for _, skill := range houseSkills {
		for _, drawing := range skill.drawings {
			// A model that is unsure about the kind says "other", and there is none for many things,
			// which it then calls a cabinet or a table.
			fits := drawing.Kind == kind
			if !fits && kind != "other" && !(drawing.Kind == "other" && (kind == "cabinet" || kind == "table")) {
				continue
			}
			for _, word := range drawing.Words {
				name := name
				if houseNameRest.MatchString(word) { // such as "window with blinds"
					name = full
				}
				if !strings.HasSuffix(name, " "+word) && !strings.HasSuffix(name, " "+word+"s") && !strings.HasSuffix(name, " "+word+"es") {
					continue
				}
				if len(word) > length || len(word) == length && fits && !same {
					best, length, same = drawing, len(word), fits
				}
			}
		}
	}
	return best, length > 0
}

// usualHouseDrawing chooses by shape for kinds that the catalog always draws better than a model.
func usualHouseDrawing(object houseObject) (houseDrawing, bool) {
	bottom := 1.0
	if object.Elevation != nil {
		bottom = *object.Elevation
	}
	id := ""
	switch object.Kind {
	case "ac":
		if id = "ac-split"; object.Height > object.Width && bottom < 0.5 {
			id = "ac-portable"
		}
	case "fan":
		if id = "fan-ceiling"; bottom < 1.5 {
			id = "fan-pedestal"
		}
	case "lamp":
		if id = "lamp-floor"; object.Height > 0 && object.Height < 0.8 {
			id = "lamp-table"
		}
	case "bulb":
		if id = "light-ceiling"; object.Height > 0.25 && object.Height > object.Width {
			id = "light-pendant"
		}
	case "switch":
		id = "switch-rocker"
	case "outlet":
		id = "outlet-wall"
	case "door":
		id = "door-panel"
	case "garage-door":
		id = "garage-door"
	case "plant":
		id = "plant"
	}
	drawing, ok := houseDrawings[id]
	return drawing, ok
}

// chooseHouseDrawing gives an object that a model just found its drawing, so that the same thing
// looks the same whether or not the model followed the skill.
func chooseHouseDrawing(room houseRoom, object *houseObject) {
	drawing, known := houseDrawings[object.Drawing]
	if object.Drawing != "" && !known {
		object.Drawing = ""
	}
	if !known {
		if drawing, known = guessHouseDrawing(object.Kind, object.Label); !known {
			drawing, known = usualHouseDrawing(*object)
		}
		// Detailed furniture that the model composed itself stays as it is.
		if !known || len(object.Parts) >= 5 && !drawing.Sure {
			return
		}
		object.Drawing = drawing.ID
	}
	if object.Kind == "other" {
		object.Kind = drawing.Kind // so that a linked device shows what it does
	}
	object.Count = clampHouseCount(drawing, object.Count)
	measured := object.Width != 0 && object.Depth != 0
	for i, size := range []*float64{&object.Width, &object.Height, &object.Depth} {
		if *size == 0 {
			*size = drawing.Size[i]
		}
	}
	if drawing.Mount == "wall" || drawing.Back {
		faceHouseRoom(room, object, drawing.Mount == "wall", measured)
	}
}

// faceHouseRoom turns the back of an object to the wall that it stands at. Models get positions and
// sizes right much more often than rotations.
func faceHouseRoom(room houseRoom, object *houseObject, mounted, measured bool) {
	quarters := object.Rotation / 90
	if math.Abs(quarters-math.Round(quarters)) > 0.02 {
		return // deliberately placed at an angle
	}
	front := (int(math.Round(quarters))%4 + 4) % 4 // 0 is +Z, 1 is +X, 2 is -Z, 3 is -X
	width, depth := object.Width, object.Depth
	if front%2 == 1 {
		width, depth = depth, width
	}
	if mounted && !measured && (room.Width/2-math.Abs(object.X) < room.Depth/2-math.Abs(object.Z)) == (width > depth) {
		width, depth = depth, width // only its place tells on which wall it is
	}
	// Gaps between the object and the wall behind it, for each way it could face.
	gaps := [4]float64{
		object.Z - depth/2 + room.Depth/2, object.X - width/2 + room.Width/2,
		room.Depth/2 - object.Z - depth/2, room.Width/2 - object.X - width/2,
	}
	if mounted {
		// Flat things lie along their wall. Away from any wall, they stay as they are.
		along := 0
		if depth > width {
			along = 1
		}
		if min(gaps[along], gaps[along+2]) > 0.6 {
			return
		}
		object.Width, object.Depth = max(width, depth), min(width, depth)
		if front = along; gaps[along+2] < gaps[along] {
			front = along + 2
		}
	} else {
		const near = 0.3
		if gaps[front] <= near {
			return
		}
		if gaps[(front+2)%4] > near {
			return // its front is free, so the model may know better
		}
		front = (front + 2) % 4
	}
	object.Rotation = float64(front * 90)
}

// clampHouseCount keeps a number within what a drawing can show; 0 leaves it to the drawing.
func clampHouseCount(drawing houseDrawing, count int) int {
	if drawing.Count == nil || count == 0 {
		return 0
	}
	return min(max(count, drawing.Count[1]), drawing.Count[2])
}

// houseDrawingIDs lists the catalog in its order.
func houseDrawingIDs() []string {
	ids := []string{}
	for _, skill := range houseSkills {
		for _, drawing := range skill.drawings {
			ids = append(ids, drawing.ID)
		}
	}
	return ids
}
