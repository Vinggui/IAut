package api

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/Vinggui/iaut/internal/automation"
	graphviz "github.com/goccy/go-graphviz"
)

func diagramText(value string) string {
	value = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return ' '
		}
		return r
	}, value)
	runes := []rune(value)
	if len(runes) > 48 {
		value = string(runes[:45]) + "..."
	}
	return strings.ReplaceAll(value, `\`, `\\`)
}

func (s *Server) telegramRuleNodeLabel(language string, node automation.Node) string {
	titles := map[string][2]string{
		automation.TriggerState: {"State trigger", "Gatilho de estado"},
		automation.TriggerTime:  {"Time trigger", "Gatilho de horário"},
		automation.CondState:    {"Condition", "Condição"},
		automation.CondIf:       {"If / else", "Se / senão"},
		automation.ActCommand:   {"Device command", "Comando de dispositivo"},
		automation.ActDelay:     {"Delay", "Espera"},
		automation.ActAI:        {"AI prompt", "Instrução para IA"},
	}
	title := titles[node.Type][0]
	if language == "pt" || strings.HasPrefix(language, "pt-") {
		title = titles[node.Type][1]
	}
	if title == "" {
		title = node.Type
	}
	lines := []string{diagramText(title) + " (" + diagramText(node.ID) + ")"}
	labels := map[string][2]string{
		"device": {"Device", "Dispositivo"}, "io": {"Signal", "Sinal"},
		"op": {"Condition", "Condição"}, "value": {"Value", "Valor"},
		"time": {"Time", "Horário"}, "days": {"Days", "Dias"},
		"latitude": {"Latitude", "Latitude"}, "longitude": {"Longitude", "Longitude"},
		"timezone": {"Time zone", "Fuso horário"}, "seconds": {"Seconds", "Segundos"},
		"prompt": {"Prompt", "Instrução"},
	}
	keys := make([]string, 0, len(node.Data))
	for key := range node.Data {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	device, found := s.hub.Get(node.Data["device"])
	for _, key := range keys {
		value := node.Data[key]
		label := labels[key][0]
		if language == "pt" || strings.HasPrefix(language, "pt-") {
			label = labels[key][1]
		}
		if label == "" {
			label = key
		}
		if key == "op" {
			switch value {
			case "eq":
				value = "="
			case "ne":
				value = "!="
			case "gt":
				value = ">"
			case "lt":
				value = "<"
			case "any", "":
				value = "Any change"
				if language == "pt" || strings.HasPrefix(language, "pt-") {
					value = "Qualquer alteração"
				}
			}
		}
		if key == "device" && found && device.Name != "" && device.Name != value {
			value = device.Name + " (" + value + ")"
		}
		if key == "io" && found {
			for _, input := range device.IOs {
				if input.ID == value && input.Name != "" && input.Name != value {
					value = input.Name + " (" + value + ")"
					break
				}
			}
		}
		lines = append(lines, diagramText(label)+": "+diagramText(value))
	}
	return strings.Join(lines, `\n`)
}

func (s *Server) telegramRuleDiagram(ctx context.Context, language string, draft ruleDraftResponse) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if draft.Graph == nil || len(draft.Graph.Nodes) == 0 || len(draft.Graph.Nodes) > maxRuleDraftNodes || len(draft.Graph.Edges) > maxRuleDraftNodes*2 {
		return nil, errors.New("rule diagram exceeds limits")
	}
	if err := draft.Graph.Validate(); err != nil {
		return nil, err
	}
	renderer, err := graphviz.New(ctx)
	if err != nil {
		return nil, err
	}
	defer renderer.Close()
	graph, err := renderer.Graph()
	if err != nil {
		return nil, err
	}
	defer graph.Close()
	title := diagramText(draft.Name) + `\n` + telegramText(language, "Draft preview - see text for full details")
	graph.SetRankDir(graphviz.RankDir("TB")).SetSize(18, 18).SetLabel(title).SetLabelLocation(graphviz.TopLocation).SetFontSize(18)
	nodes := make(map[string]*graphviz.Node, len(draft.Graph.Nodes))
	for _, node := range draft.Graph.Nodes {
		visual, err := graph.CreateNodeByName(node.ID)
		if err != nil {
			return nil, err
		}
		fill := "#e5f1ed"
		if strings.HasPrefix(node.Type, "condition.") {
			fill = "#fff1d2"
		} else if strings.HasPrefix(node.Type, "action.") {
			fill = "#e5edf8"
		}
		visual.SetShape(graphviz.BoxShape).SetStyle(graphviz.NodeStyle("rounded,filled")).SetFillColor(fill).SetColor("#52616b").SetFontSize(12).SetLabel(s.telegramRuleNodeLabel(language, node))
		nodes[node.ID] = visual
	}
	for index, edge := range draft.Graph.Edges {
		visual, err := graph.CreateEdgeByName(fmt.Sprintf("edge%d", index), nodes[edge.From], nodes[edge.To])
		if err != nil {
			return nil, err
		}
		if edge.Branch != "" {
			branch := edge.Branch
			if language == "pt" || strings.HasPrefix(language, "pt-") {
				if branch == "true" {
					branch = "sim"
				} else {
					branch = "não"
				}
			}
			visual.SetLabel(branch)
		}
	}
	var output bytes.Buffer
	if err := renderer.Render(ctx, graph, graphviz.PNG, &output); err != nil {
		return nil, err
	}
	config, err := png.DecodeConfig(bytes.NewReader(output.Bytes()))
	if err != nil {
		return nil, err
	}
	if config.Width+config.Height > 10000 || output.Len() > 10<<20 {
		return nil, errors.New("rule diagram exceeds Telegram image limits")
	}
	if config.Width <= config.Height*20 && config.Height <= config.Width*20 {
		return output.Bytes(), nil
	}
	decoded, err := png.Decode(bytes.NewReader(output.Bytes()))
	if err != nil {
		return nil, err
	}
	width, height := config.Width, config.Height
	if width > height*20 {
		height = (width + 19) / 20
	} else {
		width = (height + 19) / 20
	}
	padded := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.Draw(padded, padded.Bounds(), &image.Uniform{C: color.White}, image.Point{}, draw.Src)
	position := image.Pt((width-config.Width)/2, (height-config.Height)/2)
	draw.Draw(padded, image.Rectangle{Min: position, Max: position.Add(decoded.Bounds().Size())}, decoded, decoded.Bounds().Min, draw.Src)
	output.Reset()
	if err := png.Encode(&output, padded); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}
