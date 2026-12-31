package driver

import (
	"fmt"
	"log/slog"
	"net/netip"
	"regexp"
	"slices"
	"strings"
)

// Current Tasmota firmware does not announce itself in Home Assistant's format but in its own.
// tasmotaComponents translates that, so the rest of the driver sees ordinary components.
const tasmotaPrefix = "tasmota/discovery/"

var tasmotaID = regexp.MustCompile(`^([0-9A-Fa-f]{12})/(config|sensors)$`)

func (e *engine) tasmota(m message, rest string) {
	match := tasmotaID.FindStringSubmatch(rest)
	if match == nil {
		return
	}
	configTopic := tasmotaPrefix + match[1] + "/config"
	sensorTopic := tasmotaPrefix + match[1] + "/sensors"
	e.last[m.topic] = m // the two messages arrive separately
	config := parseObject(e.last[configTopic].payload)
	if config == nil {
		e.announce(configTopic, nil)
		e.announce(sensorTopic, nil)
		return
	}
	t, err := readTasmota(match[1], config)
	if err != nil {
		slog.Warn("ignored a Tasmota device", "topic", m.topic, "err", err)
		return
	}
	known := len(e.bySource[configTopic])+len(e.bySource[sensorTopic]) > 0
	e.announce(configTopic, t.controls())
	e.announce(sensorTopic, t.sensors(parseObject(e.last[sensorTopic].payload).object("sn")))
	if !known || match[2] == "sensors" { // reports otherwise come every five minutes
		e.request(outgoing{topic: t.command + "STATE"})
		e.request(outgoing{topic: t.command + "STATUS", payload: "10"})
	}
}

func parseObject(payload string) options {
	v, _ := parseJSON([]byte(payload))
	m, _ := v.(map[string]any)
	return m
}

type tasmotaDevice struct {
	config                       options
	key                          string
	command, status, telemetry   string
	device, availability, shared map[string]any
}

func readTasmota(id string, config options) (*tasmotaDevice, error) {
	prefixes := config.list("tp")
	topic, format := config.text("t", ""), config.text("ft", "")
	if len(prefixes) != 3 || topic == "" || !strings.Contains(format, "%topic%") || !strings.Contains(format, "%prefix%") {
		return nil, fmt.Errorf("incomplete device description")
	}
	path := func(prefix string) string {
		p := strings.NewReplacer("%prefix%", prefix, "%topic%", topic, "%hostname%", config.text("hn", ""), "%id%", id[6:]).Replace(format)
		return strings.TrimSuffix(p, "/") + "/"
	}
	t := &tasmotaDevice{config: config, key: tasmotaPrefix + id, command: path(prefixes[0]), status: path(prefixes[1]), telemetry: path(prefixes[2])}
	if !validTopic(t.command+"x", false) || !validTopic(t.status+"x", false) || !validTopic(t.telemetry+"x", false) {
		return nil, fmt.Errorf("invalid topic")
	}
	mac := ""
	for i := 0; i < 12; i += 2 {
		mac += ":" + strings.ToLower(id[i:i+2])
	}
	t.device = map[string]any{"name": config.text("dn", "Tasmota"), "connections": []any{[]any{"mac", mac[1:]}}}
	if ip, err := netip.ParseAddr(config.text("ip", "")); err == nil {
		t.device["configuration_url"] = "http://" + netip.AddrPortFrom(ip, 80).String() + "/"
	}
	t.shared = map[string]any{"availability_topic": t.telemetry + "LWT", "device": t.device,
		"payload_available": config.text("onln", "Online"), "payload_not_available": config.text("ofln", "Offline")}
	return t, nil
}

func (t *tasmotaDevice) component(source, platform, id string, o map[string]any) component {
	for k, v := range t.shared {
		o[k] = cloneJSON(v)
	}
	return component{key: source + "#" + id, platform: platform, objectID: id, options: o}
}

// states are the topics that report relays and lights.
func (t *tasmotaDevice) states() []any { return []any{t.telemetry + "STATE", t.status + "RESULT"} }

func (t *tasmotaDevice) controls() []component {
	source := t.key + "/config"
	var out []component
	relays := []int{}
	for _, v := range asList(t.config["rl"]) {
		n, _ := v.(int)
		relays = append(relays, n)
	}
	count, lights := 0, 0
	for _, kind := range relays {
		if kind != 0 {
			count++
		}
		if kind == 2 {
			lights++
		}
	}
	names := asList(t.config["fn"])
	words := t.config.list("state")
	on, off := "ON", "OFF"
	if len(words) >= 2 {
		off, on = words[0], words[1]
	}
	isFan := t.config.number("if", 0) == 1
	shutter := 0
	for i := 0; i < len(relays); i++ {
		n := i + 1
		name := ""
		if i < len(names) {
			name, _ = names[i].(string)
		}
		if name == t.config.text("dn", "") {
			name = "" // the device already has this name
		}
		if name == "" && count > 1 {
			name = fmt.Sprintf("Power %d", n)
		}
		power := fmt.Sprintf("POWER%d", n)
		value := "{{ value_json." + power + " }}"
		if n == 1 { // a device with a single relay leaves out the number
			value = "{{ value_json.POWER1 | default(value_json.POWER) }}"
		}
		o := map[string]any{"name": name, "command_topic": t.command + power, "payload_on": on, "payload_off": off}
		topics := append(t.states(), t.status+power)
		if n == 1 {
			topics = append(topics, t.status+"POWER")
		}
		// With SetOption4, results come on stat/.../POWER1 instead of stat/.../RESULT.
		o["state_topic"] = topics
		switch relays[i] {
		case 1:
			if isFan && n > 1 { // these relays drive the fan motor
				continue
			}
			o["value_template"] = value
			out = append(out, t.component(source, "switch", fmt.Sprintf("relay%d", n), o))
		case 2:
			o["state_value_template"] = value
			if lights == 1 {
				t.lightOptions(o)
			}
			out = append(out, t.component(source, "light", fmt.Sprintf("relay%d", n), o))
		case 3: // each shutter uses two relays
			shutter++
			i++
			field := fmt.Sprintf("Shutter%d", shutter)
			position := "{{ value_json." + field + ".Position }}"
			out = append(out, t.component(source, "cover", strings.ToLower(field), map[string]any{
				"name": name, "device_class": "shutter", "command_topic": t.command + "Backlog",
				"payload_open": fmt.Sprintf("ShutterOpen%d", shutter), "payload_close": fmt.Sprintf("ShutterClose%d", shutter),
				"payload_stop":   fmt.Sprintf("ShutterStop%d", shutter),
				"position_topic": []any{t.status + "RESULT", t.telemetry + "SENSOR", t.status + "STATUS10"},
				"position_template": "{% if value_json.StatusSNS is defined %}{{ value_json.StatusSNS." + field + ".Position }}" +
					"{% else %}" + position + "{% endif %}",
				"set_position_topic": t.command + fmt.Sprintf("ShutterPosition%d", shutter)}))
		}
	}
	if isFan {
		out = append(out, t.component(source, "fan", "fan", map[string]any{
			"name": "Fan", "command_topic": t.command + "FanSpeed", "payload_on": "2", "payload_off": "0",
			"state_on": "on", "state_off": "off", "state_topic": t.states(),
			"state_value_template":     "{% if value_json.FanSpeed is defined %}{{ 'off' if value_json.FanSpeed == 0 else 'on' }}{% endif %}",
			"percentage_command_topic": t.command + "FanSpeed", "percentage_state_topic": t.states(),
			"percentage_value_template": "{{ value_json.FanSpeed }}", "speed_range_min": 1, "speed_range_max": 3}))
	}
	return out
}

// lightOptions adds what the light can do: lt_st is 1 for a dimmer, 2 for color temperature,
// 3 for color, and 4 and 5 for color with white channels.
func (t *tasmotaDevice) lightOptions(o map[string]any) {
	kind := int(t.config.number("lt_st", 0))
	if kind < 1 || kind > 5 {
		return
	}
	states := t.states()
	o["brightness_command_topic"], o["brightness_state_topic"] = t.command+"Dimmer", states
	o["brightness_value_template"], o["brightness_scale"] = "{{ value_json.Dimmer }}", 100
	o["on_command_type"] = "brightness"
	if kind == 2 || kind == 5 {
		o["color_temp_command_topic"], o["color_temp_state_topic"] = t.command+"CT", states
		o["color_temp_value_template"], o["min_mireds"], o["max_mireds"] = "{{ value_json.CT }}", 153, 500
	}
	if kind >= 3 {
		o["rgb_command_topic"] = t.command + "Color2" // keeps the brightness
		o["hs_state_topic"] = states
		o["hs_value_template"] = "{% if value_json.HSBColor is defined %}{{ value_json.HSBColor.split(',')[0] }},{{ value_json.HSBColor.split(',')[1] }}{% endif %}"
	}
}

var tasmotaUnits = map[string]string{
	"Humidity": "%", "Illuminance": "lx", "Power": "W", "ApparentPower": "VA", "ReactivePower": "var", "Voltage": "V",
	"Current": "A", "Frequency": "Hz", "Total": "kWh", "Today": "kWh", "Yesterday": "kWh", "CarbonDioxide": "ppm", "eCO2": "ppm",
	"CO2": "ppm", "TVOC": "ppb", "PM1": "µg/m³", "PM2.5": "µg/m³", "PM10": "µg/m³", "Distance": "cm", "Weight": "kg",
}

func (t *tasmotaDevice) sensors(description options) []component {
	source := t.key + "/sensors"
	var out []component
	var walk func(path []string, m map[string]any)
	walk = func(path []string, m map[string]any) {
		for name, v := range m {
			p := append(slices.Clone(path), name)
			if child, ok := v.(map[string]any); ok && len(p) < 3 {
				walk(p, child)
				continue
			}
			switch v.(type) {
			case []any, map[string]any:
				continue
			}
			if len(path) == 0 && (name == "Time" || strings.HasSuffix(name, "Unit")) || name == "Id" || name == "TotalStartTime" ||
				strings.HasPrefix(path0(path), "Shutter") || !plainKeys(p) {
				continue
			}
			unit := tasmotaUnits[name]
			switch name {
			case "Temperature", "DewPoint":
				unit = "°" + description.text("TempUnit", "C")
			case "Pressure", "SeaPressure":
				unit = description.text("PressureUnit", "hPa")
			}
			label := strings.Join(p, " ")
			if path0(path) == "ENERGY" {
				label = "Energy " + strings.ToLower(name)
			}
			o := map[string]any{"name": label, "state_topic": []any{t.telemetry + "SENSOR", t.status + "STATUS10"},
				"value_template": "{% set s = value_json.StatusSNS | default(value_json) %}{{ s['" + strings.Join(p, "']['") + "'] }}"}
			if unit != "" {
				o["unit_of_measurement"] = unit
			}
			out = append(out, t.component(source, "sensor", strings.ToLower(strings.Join(p, "_")), o))
		}
	}
	walk(nil, description)
	slices.SortFunc(out, func(a, b component) int { return strings.Compare(a.key, b.key) })
	if len(out) > maxComponents {
		out = out[:maxComponents]
	}
	return out
}

func path0(path []string) string {
	if len(path) == 0 {
		return ""
	}
	return path[0]
}

var plainKey = regexp.MustCompile(`^[A-Za-z0-9 ._-]{1,64}$`)

// plainKeys guards the names placed in templates.
func plainKeys(path []string) bool {
	return !slices.ContainsFunc(path, func(k string) bool { return !plainKey.MatchString(k) })
}
