package driver

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
)

const (
	kindText   = driverv1.IO_TYPE_TEXT
	kindDouble = driverv1.IO_TYPE_DOUBLE
	kindButton = driverv1.IO_TYPE_BUTTON
	kindToggle = driverv1.IO_TYPE_TOGGLE
	kindSlider = driverv1.IO_TYPE_SLIDER
	kindColor  = driverv1.IO_TYPE_COLOR
)

// platforms are the supported Home Assistant component types.
var platforms map[string]func(*entity) error

func init() {
	platforms = map[string]func(*entity) error{
		"binary_sensor": buildBinarySensor, "button": buildButton, "climate": buildClimate, "cover": buildCover,
		"device_automation": buildTrigger, "device_tracker": buildTracker, "event": buildEvent, "fan": buildFan,
		"humidifier": buildHumidifier, "light": buildLight, "lock": buildLock, "number": buildNumber,
		"scene": buildButton, "select": buildSelect, "sensor": buildSensor, "siren": buildSiren,
		"switch": buildSwitch, "text": buildText, "valve": buildValve,
	}
}

// platformNames label the main control of an entity that has no name of its own.
var platformNames = map[string]string{
	"binary_sensor": "State", "button": "Press", "climate": "Climate", "cover": "Cover", "device_tracker": "Presence",
	"event": "Event", "fan": "Power", "humidifier": "Power", "light": "Power", "lock": "Lock", "number": "Value",
	"scene": "Activate", "select": "Option", "sensor": "Value", "siren": "Siren", "switch": "Power", "text": "Text", "valve": "Valve",
}

// domains lists device kinds from the most to the least telling: a thermostat with a
// child lock switch is a thermostat.
var domains = []struct{ platform, domain, icon string }{
	{"lock", "lock", "lock"}, {"climate", "climate", "thermostat"}, {"cover", "cover", "window"},
	{"light", "light", "lightbulb"}, {"fan", "fan", "air"}, {"humidifier", "humidifier", "opacity"},
	{"valve", "valve", "water_drop"}, {"siren", "siren", "campaign"}, {"switch", "switch", "toggle_on"},
	{"button", "button", "radio_button_checked"}, {"scene", "scene", "palette"},
	{"device_automation", "remote", "settings_remote"}, {"event", "event", "notifications"},
	{"binary_sensor", "sensor", "sensors"}, {"sensor", "sensor", "sensors"}, {"device_tracker", "sensor", "location_on"},
	{"select", "select", "tune"}, {"number", "number", "tune"}, {"text", "text", "notes"},
}

// Meaning of "on" for binary sensors where it is not obvious.
var onMeaning = map[string]string{
	"battery": "low", "door": "open", "garage_door": "open", "opening": "open", "window": "open", "lock": "unlocked",
	"connectivity": "connected", "moisture": "wet", "safety": "unsafe", "problem": "problem", "plug": "plugged in",
	"cold": "cold", "heat": "hot", "tamper": "tampering", "presence": "home",
}

// toggle adds the usual on/off control. The state topic is state_topic; stateTemplate differs
// between platforms.
func (e *entity) toggle(stateTemplate string, level driverv1.IO_AiSecurityLevel, send func(on bool) ([]outgoing, error)) (*control, error) {
	o := e.options
	c := e.add("", e.name, kindToggle)
	c.level, c.set = level, func(value string) ([]outgoing, error) {
		on, err := parseOnOff(value)
		if err != nil {
			return nil, err
		}
		return send(on)
	}
	on, off := o.text("state_on", o.text("payload_on", "ON")), o.text("state_off", o.text("payload_off", "OFF"))
	found, err := e.listenMessages("state_topic", stateTemplate, nil, true, func(p string, m message) {
		if v, err := parseJSON([]byte(p)); err == nil && e.platform == "siren" {
			if obj, ok := v.(map[string]any); ok && obj["state"] != nil { // such as {"state":"ON","tone":"bell"}
				p = pyString(obj["state"])
			}
		}
		switch p {
		case on:
			e.engine.update(c, "on", m)
		case off:
			e.engine.update(c, "off", m)
		case payloadNone:
			e.engine.update(c, "", m)
		}
	})
	c.readable, c.reports = true, found
	return c, err
}

func buildSwitch(e *entity) error { return buildSwitchWith(e, "value_template", levelMedium) }

func errMissingCommand(missing bool) error {
	if missing {
		return errors.New("missing command_topic")
	}
	return nil
}

func buildSiren(e *entity) error {
	send, err := e.sender("command_topic", "command_template")
	if err != nil || send == nil {
		return errors.Join(err, errMissingCommand(send == nil))
	}
	sendOff := send
	if e.options.has("command_off_template") {
		if sendOff, err = e.sender("command_topic", "command_off_template"); err != nil {
			return err
		}
	}
	templated := func(on bool) bool {
		return e.options.has("command_template") || !on && e.options.has("command_off_template")
	}
	o := e.options
	on, off := o.text("payload_on", "ON"), o.text("payload_off", "OFF")
	_, err = e.toggle("state_value_template", levelHigh, func(v bool) ([]outgoing, error) {
		state, s := off, sendOff
		if v {
			state, s = on, send
		}
		if templated(v) {
			return one(s(state, map[string]any{"state": state}))
		}
		b, _ := json.Marshal(map[string]string{"state": state})
		return one(send(string(b), nil))
	})
	return err
}

func buildButton(e *entity) error {
	send, err := e.sender("command_topic", "command_template")
	if err != nil || send == nil {
		return errors.Join(err, errMissingCommand(send == nil))
	}
	payload := e.options.text("payload_press", "PRESS")
	if e.platform == "scene" {
		payload = e.options.text("payload_on", "ON")
	}
	e.addButton("", e.name, levelMedium, func() ([]outgoing, error) { return one(send(payload, nil)) })
	return nil
}

func (e *entity) addButton(suffix, name string, level driverv1.IO_AiSecurityLevel, send func() ([]outgoing, error)) {
	c := e.add(suffix, name, kindButton)
	c.level = level
	c.set = func(value string) ([]outgoing, error) {
		if err := press(value); err != nil {
			return nil, err
		}
		return send()
	}
}

// watchExpiry marks the entity unavailable when no message arrives for expire_after seconds.
func (e *entity) watchExpiry() {
	if s := e.options.number("expire_after", 0); s > 0 && s < 1e8 {
		e.expireAfter, e.expired = time.Duration(s*float64(time.Second)), true
	}
}

func (e *entity) alive() {
	if e.expireAfter <= 0 {
		return
	}
	if e.expired {
		e.expired = false
		e.engine.structureChanged()
	}
	if e.expiry != nil {
		e.expiry.Stop()
	}
	e.expiry = e.engine.after(e, e.expireAfter, func() {
		e.expired = true
		e.engine.structureChanged()
	})
}

func buildSensor(e *entity) error {
	o := e.options
	unit := o.text("unit_of_measurement", "")
	numeric := unit != "" || o.has("state_class") || o.has("suggested_display_precision")
	name, kind := e.name, kindText
	if unit != "" {
		name += " (" + unit + ")"
	}
	if numeric {
		kind = kindDouble
	}
	c := e.add("", name, kind)
	c.readable, c.ranges = true, nil
	if !numeric {
		c.ranges = o.list("options")
	}
	precision := int(o.number("suggested_display_precision", -1))
	e.watchExpiry()
	found, err := e.listenMessages("state_topic", "value_template", nil, true, func(p string, m message) {
		e.alive()
		switch {
		case p == payloadNone || numeric && (strings.EqualFold(p, "unknown") || strings.EqualFold(p, "unavailable")):
			p = ""
		case numeric:
			f, ok := parseNumber(p)
			if !ok {
				e.warn("value", errors.New("value is not a number"))
				return
			}
			if precision >= 0 && precision <= 10 {
				scale := math.Pow10(precision)
				p = formatNumber(math.Round(f*scale) / scale)
			}
		}
		e.engine.update(c, p, m)
	})
	if err == nil && !found {
		err = errors.New("missing state_topic")
	}
	return err
}

func buildBinarySensor(e *entity) error {
	o := e.options
	name := e.name
	if meaning := onMeaning[o.text("device_class", "")]; meaning != "" {
		name += " (on = " + meaning + ")"
	}
	c := e.add("", name, kindToggle)
	c.readable = true
	on, off := o.text("payload_on", "ON"), o.text("payload_off", "OFF")
	delay := o.number("off_delay", 0)
	e.watchExpiry()
	found, err := e.listenMessages("state_topic", "value_template", nil, true, func(p string, m message) {
		e.alive()
		value := ""
		switch p {
		case on:
			value = "on"
		case off:
			value = "off"
		case payloadNone:
		default:
			return
		}
		if e.offDelay != nil {
			e.offDelay.Stop()
			e.offDelay = nil
		}
		e.engine.update(c, value, m)
		if value == "on" && delay > 0 && delay < 1e8 {
			e.offDelay = e.engine.after(e, time.Duration(delay*float64(time.Second)), func() {
				e.engine.update(c, "off", message{})
			})
		}
	})
	if err == nil && !found {
		err = errors.New("missing state_topic")
	}
	return err
}

func buildTracker(e *entity) error {
	o := e.options
	c := e.add("", e.name, kindText)
	c.readable = true
	found, err := e.listenMessages("state_topic", "value_template", nil, true, func(p string, m message) {
		switch p {
		case o.text("payload_home", "home"):
			p = "home"
		case o.text("payload_not_home", "not_home"):
			p = "not_home"
		case o.text("payload_reset", payloadNone):
			p = ""
		}
		e.engine.update(c, p, m)
	})
	if err == nil && !found {
		err = errors.New("missing state_topic")
	}
	return err
}

func buildEvent(e *entity) error {
	types := e.options.list("event_types")
	c := e.add("", e.name, kindText)
	c.readable, c.ranges = true, types
	found, err := e.listenMessages("state_topic", "value_template", nil, false, func(p string, m message) {
		if m.retained { // an old event, not one happening now
			return
		}
		v, _ := parseJSON([]byte(p))
		obj, _ := v.(map[string]any)
		if t, ok := obj["event_type"].(string); ok && slices.Contains(types, t) {
			e.engine.happened(c, t)
		}
	})
	if err == nil && !found {
		err = errors.New("missing state_topic")
	}
	return err
}

// buildTrigger handles button presses of remotes. All triggers of a device share one
// "Action" reading, which the engine adds.
func buildTrigger(e *entity) error {
	o := e.options
	if o.text("automation_type", "trigger") != "trigger" || !o.has("subtype") || !o.has("type") {
		return errors.New("incomplete trigger")
	}
	value := o.text("subtype", "")
	if t := o.text("type", ""); t != "action" {
		value += " " + t
	}
	e.trigger = &trigger{strings.ReplaceAll(value, "_", " ")}
	want := o.text("payload", "")
	found, err := e.listenMessages("topic", "value_template", nil, false, func(p string, m message) {
		if !m.retained && (want == "" || p == want) {
			e.engine.triggered(e)
		}
	})
	if err == nil && !found {
		err = errors.New("missing topic")
	}
	return err
}

func buildNumber(e *entity) error {
	o := e.options
	send, err := e.sender("command_topic", "command_template")
	if err != nil || send == nil {
		return errors.Join(err, errMissingCommand(send == nil))
	}
	low, high, step := o.number("min", 1), o.number("max", 100), o.number("step", 1)
	if low >= high || step <= 0 {
		return errors.New("invalid number range")
	}
	name := e.name
	if unit := o.text("unit_of_measurement", ""); unit != "" {
		name += " (" + unit + ")"
	}
	kind := kindSlider
	if (high-low)/step > 1000 || o.text("mode", "") == "box" { // too fine to slide
		kind = kindDouble
	}
	c := e.add("", name, kind)
	c.readable, c.ranges = true, []string{formatNumber(low), formatNumber(high), formatNumber(step)}
	c.set = func(value string) ([]outgoing, error) {
		f, err := parseRange(value, low, high)
		if err != nil {
			return nil, err
		}
		return one(send(native(f), nil))
	}
	reset := o.text("payload_reset", payloadNone)
	found, err := e.listenMessages("state_topic", "value_template", nil, true, func(p string, m message) {
		if p == reset {
			e.engine.update(c, "", m)
		} else if f, ok := parseNumber(p); ok {
			e.engine.update(c, formatNumber(f), m)
		}
	})
	c.reports = found
	return err
}

// choice adds a control that takes one of a list of values.
func (e *entity) choice(suffix, name string, values []string, commandTopic, commandTemplate, stateTopic, stateTemplate string) (*control, error) {
	send, err := e.sender(commandTopic, commandTemplate)
	if err != nil || send == nil && !e.options.has(stateTopic) {
		return nil, err
	}
	c := e.add(suffix, name, kindText)
	c.readable, c.ranges = true, values
	if send != nil {
		c.set = func(value string) ([]outgoing, error) {
			if err := oneOf(value, values); err != nil {
				return nil, err
			}
			return one(send(value, nil))
		}
	}
	c.reports, err = e.listenMessages(stateTopic, e.templateOr(stateTemplate), nil, true, func(p string, m message) {
		if p == payloadNone {
			p = ""
			if slices.Contains(values, "none") {
				p = "none"
			}
		} else if len(values) > 0 && !slices.Contains(values, p) {
			return
		}
		e.engine.update(c, p, m)
	})
	return c, err
}

// templateOr returns the option name of a state template, or value_template when it is unset.
func (e *entity) templateOr(key string) string {
	if e.options.has(key) {
		return key
	}
	return "value_template"
}

func buildSelect(e *entity) error {
	values := e.options.list("options")
	if len(values) == 0 || !e.options.has("command_topic") {
		return errors.New("missing options or command_topic")
	}
	_, err := e.choice("", e.name, values, "command_topic", "command_template", "state_topic", "value_template")
	return err
}

func buildText(e *entity) error {
	o := e.options
	send, err := e.sender("command_topic", "command_template")
	if err != nil || send == nil {
		return errors.Join(err, errMissingCommand(send == nil))
	}
	low, high := int(o.number("min", 0)), int(o.number("max", 255))
	var pattern *regexp.Regexp
	if o.has("pattern") {
		if pattern, err = regexp.Compile(o.text("pattern", "")); err != nil {
			return errors.New("invalid pattern")
		}
	}
	c := e.add("", e.name, kindText)
	c.set = func(value string) ([]outgoing, error) {
		if n := utf8.RuneCountInString(value); n < low || n > high {
			return nil, fmt.Errorf("text must have %d to %d characters", low, high)
		}
		if pattern != nil && !pattern.MatchString(value) {
			return nil, errors.New("text does not have the format the device expects")
		}
		return one(send(value, nil))
	}
	if o.text("mode", "text") == "password" { // never show it
		c.level = levelHigh
		return nil
	}
	c.readable = true
	found, err := e.listenMessages("state_topic", "value_template", nil, true, func(p string, m message) { e.engine.update(c, p, m) })
	c.reports = found
	return err
}

func buildLock(e *entity) error {
	o := e.options
	c := e.add("", e.name, kindText)
	c.readable = true
	states := map[string]string{}
	for _, s := range []string{"jammed", "locked", "locking", "open", "opening", "unlocked", "unlocking"} {
		states[o.text("state_"+s, strings.ToUpper(s))] = s
	}
	found, err := e.listenMessages("state_topic", "value_template", nil, true, func(p string, m message) {
		if p == o.text("payload_reset", payloadNone) {
			e.engine.update(c, "", m)
		} else if s, ok := states[p]; ok {
			e.engine.update(c, s, m)
		}
	})
	if err != nil {
		return err
	}
	// Without a state topic the position is not known; it is never assumed.
	if !found {
		e.controls = nil
	}
	send, err := e.sender("command_topic", "command_template")
	if err != nil || send == nil || o.has("code_format") { // IAUT cannot ask for a code
		return err
	}
	for _, a := range []struct{ id, payload string }{
		{"lock", o.text("payload_lock", "LOCK")}, {"unlock", o.text("payload_unlock", "UNLOCK")}, {"open", o.text("payload_open", "")}} {
		if a.payload != "" {
			e.addButton(a.id, title(a.id), levelHigh, func() ([]outgoing, error) {
				return one(send(a.payload, map[string]any{"code": nil}))
			})
		}
	}
	return nil
}

// span converts between device positions and percentages, as Home Assistant does.
type span struct{ low, high float64 }

func (s span) states() float64 { return s.high - s.low + 1 }
func (s span) offset() float64 { return s.low - 1 }
func (s span) percent(v float64) float64 {
	return math.Min(100, math.Max(0, math.Trunc((v-s.offset())*100/s.states())))
}
func (s span) value(percent float64) float64 { return s.states()*percent/100 + s.offset() }

func (e *entity) percentSlider(suffix, name string, level driverv1.IO_AiSecurityLevel) *control {
	c := e.add(suffix, name, kindSlider)
	c.ranges, c.level, c.readable, c.tolerance = []string{"0", "100", "1"}, level, true, 1
	return c
}

func coverLevel(o options) driverv1.IO_AiSecurityLevel {
	switch o.text("device_class", "") {
	case "awning", "blind", "curtain", "shade", "shutter":
		return levelMedium
	}
	return levelHigh // garage doors, gates, and covers that do not say what they are
}

func buildCover(e *entity) error {
	o := e.options
	level := coverLevel(o)
	low, high := o.number("position_closed", 0), o.number("position_open", 100)
	positions := span{low + 1, high}
	tilts := span{o.number("tilt_min", 0) + 1, o.number("tilt_max", 100)}
	if positions.states() == 0 || tilts.states() == 0 {
		return errors.New("invalid position range")
	}
	vars := map[string]any{"position_open": native(high), "position_closed": native(low),
		"tilt_min": native(tilts.low - 1), "tilt_max": native(tilts.high)}
	withVars := func(key string, value float64) map[string]any {
		out := map[string]any{key: native(value)}
		for k, v := range vars {
			out[k] = v
		}
		return out
	}
	state := e.add("", e.name, kindText)
	state.readable = true
	var position, tilt *control

	setPosition, err := e.sender("set_position_topic", "set_position_template")
	if err != nil {
		return err
	}
	if o.has("position_topic") || setPosition != nil {
		position = e.percentSlider("position", e.label("position (%)"), level)
		if setPosition != nil {
			position.set = func(value string) ([]outgoing, error) {
				f, err := parseRange(value, 0, 100)
				if err != nil {
					return nil, err
				}
				return one(setPosition(native(math.RoundToEven(positions.value(f))), withVars("position", f)))
			}
		}
	}
	setTilt, err := e.sender("tilt_command_topic", "tilt_command_template")
	if err != nil {
		return err
	}
	if o.has("tilt_status_topic") || setTilt != nil {
		tilt = e.percentSlider("tilt", e.label("tilt (%)"), level)
		if setTilt != nil {
			tilt.set = func(value string) ([]outgoing, error) {
				f, err := parseRange(value, 0, 100)
				if err != nil {
					return nil, err
				}
				return one(setTilt(native(math.RoundToEven(tilts.value(f))), withVars("tilt_position", f)))
			}
		}
	}
	reportTilt := func(p string, m message) {
		if f, ok := parseNumber(p); ok && tilt != nil {
			e.engine.update(tilt, formatNumber(tilts.percent(math.RoundToEven(f))), m)
		}
	}
	hasPosition, err := e.listenMessages("position_topic", "position_template", vars, true, func(p string, m message) {
		if v, err := parseJSON([]byte(p)); err == nil {
			if obj, ok := v.(map[string]any); ok {
				if obj["tilt_position"] != nil {
					reportTilt(pyString(obj["tilt_position"]), m)
				}
				if obj["position"] == nil {
					return
				}
				p = pyString(obj["position"])
			}
		}
		f, ok := parseNumber(p)
		if !ok {
			return
		}
		percent := positions.percent(f)
		e.engine.update(position, formatNumber(percent), m)
		if !o.has("state_topic") {
			e.engine.update(state, map[bool]string{true: "closed", false: "open"}[percent == 0], m)
		}
	})
	if err != nil {
		return err
	}
	hasTilt, err := e.listenMessages("tilt_status_topic", "tilt_status_template", vars, true, reportTilt)
	if err != nil {
		return err
	}
	if position != nil {
		position.reports = hasPosition
	}
	if tilt != nil {
		tilt.reports = hasTilt
	}
	hasState, err := e.listenMessages("state_topic", "value_template", nil, true, func(p string, m message) {
		switch p {
		case o.text("state_stopped", "stopped"):
			closed := state.value == "closed" || state.value == "closing"
			if hasPosition {
				closed = position.value == "0"
			}
			p = map[bool]string{true: "closed", false: "open"}[closed]
		case o.text("state_opening", "opening"):
			p = "opening"
		case o.text("state_closing", "closing"):
			p = "closing"
		case o.text("state_open", "open"):
			p = "open"
		case o.text("state_closed", "closed"):
			p = "closed"
		case payloadNone:
			p = ""
		default:
			return
		}
		e.engine.update(state, p, m)
	})
	if err != nil {
		return err
	}
	if !hasState && !hasPosition {
		e.controls = slices.DeleteFunc(e.controls, func(c *control) bool { return c == state })
	}
	send, err := e.sender("command_topic", "")
	if err != nil {
		return err
	}
	return e.movementButtons(send, level)
}

// movementButtons adds Open, Close and Stop. A payload set to null removes its button.
func (e *entity) movementButtons(send func(any, map[string]any) (outgoing, error), level driverv1.IO_AiSecurityLevel) error {
	if send == nil {
		return nil
	}
	for _, name := range []string{"open", "close", "stop"} {
		key := "payload_" + name
		value, set := e.options[key]
		if set && value == nil || !set && name == "stop" && e.platform == "valve" ||
			!set && e.platform == "valve" && e.options.flag("reports_position", false) {
			continue
		}
		payload := e.options.text(key, strings.ToUpper(name))
		buttonLevel := level
		if name == "stop" {
			buttonLevel = levelMedium
		}
		e.addButton(name, title(name), buttonLevel, func() ([]outgoing, error) { return one(send(payload, nil)) })
	}
	return nil
}

func buildValve(e *entity) error {
	o := e.options
	low, high := o.number("position_closed", 0), o.number("position_open", 100)
	positions := span{low + 1, high}
	if positions.states() == 0 {
		return errors.New("invalid position range")
	}
	vars := map[string]any{"position_open": native(high), "position_closed": native(low)}
	send, err := e.sender("command_topic", "command_template")
	if err != nil {
		return err
	}
	reports := o.flag("reports_position", false)
	state := e.add("", e.name, kindText)
	state.readable = true
	var position *control
	if reports {
		position = e.percentSlider("position", e.label("position (%)"), levelHigh)
		if send != nil {
			position.set = func(value string) ([]outgoing, error) {
				f, err := parseRange(value, 0, 100)
				if err != nil {
					return nil, err
				}
				return one(send(native(math.RoundToEven(positions.value(f))),
					map[string]any{"position": native(f), "position_open": native(high), "position_closed": native(low)}))
			}
		}
	}
	found, err := e.listenMessages("state_topic", "value_template", vars, true, func(p string, m message) {
		where := p
		if v, err := parseJSON([]byte(p)); err == nil {
			if obj, ok := v.(map[string]any); ok {
				p, where = pyString(obj["state"]), pyString(obj["position"])
			}
		}
		next := ""
		switch p {
		case o.text("state_opening", "opening"):
			next = "opening"
		case o.text("state_closing", "closing"):
			next = "closing"
		case payloadNone:
		}
		if reports {
			if f, ok := parseNumber(where); ok {
				percent := positions.percent(f)
				e.engine.update(position, formatNumber(percent), m)
				if next == "" {
					next = map[bool]string{true: "closed", false: "open"}[percent == 0]
				}
			}
		} else if next == "" {
			switch p {
			case o.text("state_open", "open"):
				next = "open"
			case o.text("state_closed", "closed"):
				next = "closed"
			case payloadNone:
			default:
				return
			}
		}
		e.engine.update(state, next, m)
	})
	if err != nil {
		return err
	}
	if position != nil {
		position.reports = found
	}
	if !found {
		e.controls = slices.DeleteFunc(e.controls, func(c *control) bool { return c == state })
	}
	return e.movementButtons(send, levelHigh)
}

// reading adds a read-only value.
func (e *entity) reading(suffix, name string, kind driverv1.IO_Type, topic, tpl string) error {
	if !e.options.has(topic) {
		return nil
	}
	c := e.add(suffix, name, kind)
	c.readable = true
	_, err := e.listenMessages(topic, e.templateOr(tpl), nil, true, func(p string, m message) {
		if p == payloadNone {
			p = ""
		} else if f, ok := parseNumber(p); kind == kindDouble && !ok {
			return
		} else if kind == kindDouble {
			p = formatNumber(f)
		}
		e.engine.update(c, p, m)
	})
	return err
}

// setpoint adds a slider with its own topics, such as a target temperature.
func (e *entity) setpoint(suffix, name string, low, high, step float64, commandTopic, commandTemplate, stateTopic, stateTemplate string) error {
	send, err := e.sender(commandTopic, commandTemplate)
	if err != nil || send == nil && !e.options.has(stateTopic) {
		return err
	}
	if low >= high || step <= 0 {
		return errors.New("invalid range")
	}
	c := e.add(suffix, name, kindSlider)
	c.readable, c.ranges = true, []string{formatNumber(low), formatNumber(high), formatNumber(step)}
	if send != nil {
		c.set = func(value string) ([]outgoing, error) {
			f, err := parseRange(value, low, high)
			if err != nil {
				return nil, err
			}
			return one(send(native(f), nil))
		}
	}
	c.reports, err = e.listenMessages(stateTopic, e.templateOr(stateTemplate), nil, true, func(p string, m message) {
		if p == payloadNone {
			e.engine.update(c, "", m)
		} else if f, ok := parseNumber(p); ok {
			e.engine.update(c, formatNumber(f), m)
		}
	})
	return err
}

func buildClimate(e *entity) error {
	o := e.options
	unit, low, high := "", 7.0, 35.0
	switch strings.ToUpper(o.text("temperature_unit", "")) {
	case "C":
		unit = " (°C)"
	case "F":
		unit, low, high = " (°F)", 44.6, 95
	}
	low, high = o.number("min_temp", low), o.number("max_temp", high)
	step := o.number("temp_step", 1)
	modes := []string{"auto", "off", "cool", "heat", "dry", "fan_only"}
	if o.has("modes") {
		modes = o.list("modes")
	}
	presets := o.list("preset_modes")
	if len(presets) > 0 {
		presets = append([]string{"none"}, presets...)
	}
	listOr := func(key string, fallback ...string) []string {
		if o.has(key) {
			return o.list(key)
		}
		return fallback
	}
	pick := func(suffix, name string, values []string, prefix, stateTemplate string) error {
		_, err := e.choice(suffix, e.label(name), values, prefix+"_command_topic", prefix+"_command_template", prefix+"_state_topic", stateTemplate)
		return err
	}
	err := errors.Join(
		e.reading("current_temperature", e.label("temperature"+unit), kindDouble, "current_temperature_topic", "current_temperature_template"),
		e.reading("current_humidity", e.label("humidity (%)"), kindDouble, "current_humidity_topic", "current_humidity_template"),
		e.reading("action", e.label("action"), kindText, "action_topic", "action_template"),
		pick("mode", "mode", modes, "mode", "mode_state_template"),
		e.setpoint("temperature", e.label("target temperature"+unit), low, high, step,
			"temperature_command_topic", "temperature_command_template", "temperature_state_topic", "temperature_state_template"),
		e.setpoint("temperature_low", e.label("lowest temperature"+unit), low, high, step,
			"temperature_low_command_topic", "temperature_low_command_template", "temperature_low_state_topic", "temperature_low_state_template"),
		e.setpoint("temperature_high", e.label("highest temperature"+unit), low, high, step,
			"temperature_high_command_topic", "temperature_high_command_template", "temperature_high_state_topic", "temperature_high_state_template"),
		e.setpoint("humidity", e.label("target humidity (%)"), o.number("min_humidity", 30), o.number("max_humidity", 99), 1,
			"target_humidity_command_topic", "target_humidity_command_template", "target_humidity_state_topic", "target_humidity_state_template"),
		pick("preset_mode", "preset", presets, "preset_mode", "preset_mode_value_template"),
		pick("fan_mode", "fan mode", listOr("fan_modes", "auto", "low", "medium", "high"), "fan_mode", "fan_mode_state_template"),
		pick("swing_mode", "swing mode", listOr("swing_modes", "on", "off"), "swing_mode", "swing_mode_state_template"),
		pick("swing_horizontal_mode", "horizontal swing mode", listOr("swing_horizontal_modes", "on", "off"), "swing_horizontal_mode", "swing_horizontal_mode_state_template"),
	)
	if err != nil {
		return err
	}
	power, err := e.sender("power_command_topic", "power_command_template")
	if err != nil || power == nil {
		return err
	}
	e.addButton("turn_on", e.label("turn on"), levelMedium, func() ([]outgoing, error) { return one(power(o.text("payload_on", "ON"), nil)) })
	e.addButton("turn_off", e.label("turn off"), levelMedium, func() ([]outgoing, error) { return one(power(o.text("payload_off", "OFF"), nil)) })
	return nil
}

func buildFan(e *entity) error {
	o := e.options
	if err := buildSwitchWith(e, "state_value_template", levelLow); err != nil {
		return err
	}
	turnOff := func() ([]outgoing, error) { return e.controls[0].set("off") }
	send, err := e.sender("percentage_command_topic", "percentage_command_template")
	if err != nil {
		return err
	}
	if send != nil || o.has("percentage_state_topic") {
		speeds := span{o.number("speed_range_min", 1), o.number("speed_range_max", 100)}
		if speeds.low >= speeds.high {
			return errors.New("invalid speed range")
		}
		c := e.percentSlider("speed", e.label("speed (%)"), levelLow)
		if send != nil {
			c.set = func(value string) ([]outgoing, error) {
				f, err := parseRange(value, 0, 100)
				if err != nil {
					return nil, err
				}
				if f == 0 {
					return turnOff()
				}
				return one(send(native(math.Ceil(speeds.value(f))), nil))
			}
		}
		if c.reports, err = e.listenMessages("percentage_state_topic", "percentage_value_template", nil, true, func(p string, m message) {
			if p == o.text("payload_reset_percentage", payloadNone) {
				e.engine.update(c, "", m)
			} else if f, ok := parseNumber(p); ok {
				e.engine.update(c, formatNumber(speeds.percent(f)), m)
			}
		}); err != nil {
			return err
		}
	}
	if _, err := e.choice("preset_mode", e.label("preset"), o.list("preset_modes"), "preset_mode_command_topic", "preset_mode_command_template",
		"preset_mode_state_topic", "preset_mode_value_template"); err != nil {
		return err
	}
	if _, err := e.choice("direction", e.label("direction"), []string{"forward", "reverse"}, "direction_command_topic", "direction_command_template",
		"direction_state_topic", "direction_value_template"); err != nil {
		return err
	}
	swing, err := e.sender("oscillation_command_topic", "oscillation_command_template")
	if err != nil || swing == nil {
		return err
	}
	on, off := o.text("payload_oscillation_on", "oscillate_on"), o.text("payload_oscillation_off", "oscillate_off")
	c := e.add("oscillation", e.label("oscillation"), kindToggle)
	c.level, c.readable = levelLow, true
	c.set = func(value string) ([]outgoing, error) {
		v, err := parseOnOff(value)
		if err != nil {
			return nil, err
		}
		return one(swing(map[bool]string{true: on, false: off}[v], nil))
	}
	c.reports, err = e.listenMessages("oscillation_state_topic", "oscillation_value_template", nil, true, func(p string, m message) {
		switch p {
		case on:
			e.engine.update(c, "on", m)
		case off:
			e.engine.update(c, "off", m)
		}
	})
	return err
}

// buildSwitchWith is an on/off control for platforms with their own state template option.
func buildSwitchWith(e *entity, stateTemplate string, level driverv1.IO_AiSecurityLevel) error {
	send, err := e.sender("command_topic", "command_template")
	if err != nil || send == nil {
		return errors.Join(err, errMissingCommand(send == nil))
	}
	on, off := e.options.text("payload_on", "ON"), e.options.text("payload_off", "OFF")
	_, err = e.toggle(stateTemplate, level, func(v bool) ([]outgoing, error) {
		return one(send(map[bool]string{true: on, false: off}[v], nil))
	})
	return err
}

func buildHumidifier(e *entity) error {
	o := e.options
	if err := buildSwitchWith(e, "state_value_template", levelMedium); err != nil {
		return err
	}
	_, err := e.choice("mode", e.label("mode"), o.list("modes"), "mode_command_topic", "mode_command_template", "mode_state_topic", "mode_state_template")
	return errors.Join(err,
		e.setpoint("humidity", e.label("target humidity (%)"), o.number("min_humidity", 0), o.number("max_humidity", 100), 1,
			"target_humidity_command_topic", "target_humidity_command_template", "target_humidity_state_topic", "target_humidity_state_template"),
		e.reading("current_humidity", e.label("humidity (%)"), kindDouble, "current_humidity_topic", "current_humidity_template"),
		e.reading("action", e.label("action"), kindText, "action_topic", "action_template"))
}
