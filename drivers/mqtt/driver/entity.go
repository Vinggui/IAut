package driver

import (
	"errors"
	"fmt"
	"log/slog"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
)

const (
	levelLow    = driverv1.IO_AI_SECURITY_LEVEL_LOW
	levelMedium = driverv1.IO_AI_SECURITY_LEVEL_MEDIUM
	levelHigh   = driverv1.IO_AI_SECURITY_LEVEL_HIGH

	payloadNone    = "None"
	maxValueLength = 1024
)

type message struct {
	topic    string
	payload  string
	retained bool
}

type outgoing struct {
	topic, payload string
	qos            byte
	retain         bool
}

type subscription struct {
	filter string
	fn     func(message)
	replay bool // give a new subscriber the last message
}

// control is one reading or control of a device, an IAUT IO.
type control struct {
	entity   *entity
	id, name string
	kind     driverv1.IO_Type
	ranges   []string
	level    driverv1.IO_AiSecurityLevel
	value    string // "" means unknown
	readable bool
	reports  bool // the device reports this value back
	// set builds the messages for a new value. Nil means read-only.
	set func(value string) ([]outgoing, error)

	tolerance float64 // rounding between a command and the value reported back

	publicID string // as published in the device, "" when not published
	reported string // last value IAUT saw while the device was available
	seen     bool
}

// entity is one discovered component and its controls.
type entity struct {
	component
	engine     *engine
	name       string
	device     options
	identity   []string
	macs       []string
	primary    bool // not a setting or diagnostic value
	optimistic bool // apply commands without waiting for a report
	subs       []subscription
	controls   []*control
	trigger    *trigger

	availability []*availability
	availMode    string
	availLatest  bool
	expireAfter  time.Duration
	expired      bool
	expiry       *time.Timer
	offDelay     *time.Timer
	warned       bool
	removed      bool
	deviceID     string
}

type availability struct {
	topic, online, offline string
	tpl                    *template
	available              bool
}

// trigger is a button press or similar, which has no state of its own.
type trigger struct{ value string }

// newEntity builds an entity, or returns nil when it should not be shown.
func newEntity(e *engine, c component) (*entity, error) {
	if c.platform == pagePlatform {
		ent := &entity{component: c, engine: e, device: c.options.object("device")}
		ent.identity, ent.macs = deviceIdentity(ent.device)
		return ent, nil
	}
	build, ok := platforms[c.platform]
	if !ok {
		return nil, errUnsupported
	}
	o := c.options
	ent := &entity{component: c, engine: e, device: o.object("device"), primary: true}
	ent.identity, ent.macs = deviceIdentity(ent.device)
	if !o.flag("enabled_by_default", true) {
		return nil, nil
	}
	if category := o.text("entity_category", ""); category != "" {
		ent.primary = false
		if !e.settings.ShowDetails && o.text("device_class", "") != "battery" {
			return nil, nil
		}
	}
	ent.name = o.text("name", "")
	if ent.name == "" {
		if ent.name = title(o.text("device_class", "")); ent.name == "" {
			ent.name = platformNames[c.platform]
		}
	}
	ent.optimistic = o.flag("optimistic", false)
	if err := ent.readAvailability(); err != nil {
		return nil, err
	}
	if err := build(ent); err != nil {
		return nil, err
	}
	if len(ent.controls) == 0 && ent.trigger == nil {
		return nil, errors.New("nothing to show or control")
	}
	return ent, nil
}

var errUnsupported = errors.New("unsupported component type")

func (e *entity) readAvailability() error {
	o := e.options
	add := func(a options, topicKey, templateKey string) error {
		topic := a.text(topicKey, "")
		if !validTopic(topic, true) {
			return errors.New("invalid availability topic")
		}
		av := &availability{topic: topic, online: a.text("payload_available", "online"), offline: a.text("payload_not_available", "offline")}
		if a.has(templateKey) {
			tpl, err := compileTemplate(a.text(templateKey, ""))
			if err != nil {
				return err
			}
			av.tpl = tpl
		}
		e.availability = append(e.availability, av)
		e.subs = append(e.subs, subscription{topic, func(m message) {
			payload, err := av.tpl.renderValue(m.payload, nil)
			if err != nil {
				e.warn("availability", err)
				return
			}
			switch payload {
			case av.online:
				av.available, e.availLatest = true, true
			case av.offline:
				av.available, e.availLatest = false, false
			default:
				return
			}
			e.engine.structureChanged()
		}, true})
		return nil
	}
	e.availMode = o.text("availability_mode", "latest")
	if o.has("availability_topic") {
		return add(o, "availability_topic", "availability_template")
	}
	for _, v := range asList(o["availability"]) {
		m, ok := v.(map[string]any)
		if !ok {
			return errors.New("invalid availability")
		}
		if err := add(m, "topic", "value_template"); err != nil {
			return err
		}
	}
	return nil
}

func (e *entity) available() bool {
	if !e.engine.connected || e.expireAfter > 0 && e.expired {
		return false
	}
	if len(e.availability) == 0 {
		return true
	}
	online := func(a *availability) bool { return a.available }
	switch e.availMode {
	case "all":
		return !slices.ContainsFunc(e.availability, func(a *availability) bool { return !a.available })
	case "any":
		return slices.ContainsFunc(e.availability, online)
	}
	return e.availLatest
}

// warn logs the first problem of an entity only: a bad template fails on every message.
func (e *entity) warn(what string, err error) {
	if !e.warned {
		e.warned = true
		slog.Warn("ignored an MQTT message that could not be read", "component", e.key, "part", what, "err", err)
	}
}

func (e *entity) compile(key string) (*template, error) {
	if !e.options.has(key) {
		return nil, nil
	}
	tpl, err := compileTemplate(e.options.text(key, ""))
	if err != nil {
		return nil, fmt.Errorf("%s: %w", key, err)
	}
	return tpl, nil
}

// listen calls fn with each rendered, non-empty message on the topic option. It reports
// whether the option is set.
func (e *entity) listen(topicKey, templateKey string, vars map[string]any, fn func(string)) (bool, error) {
	return e.listenMessages(topicKey, templateKey, vars, true, func(payload string, _ message) { fn(payload) })
}

func (e *entity) listenMessages(topicKey, templateKey string, vars map[string]any, replay bool, fn func(string, message)) (bool, error) {
	topics := e.options.list(topicKey)
	if len(topics) == 0 {
		return false, nil
	}
	tpl, err := e.compile(templateKey)
	if err != nil {
		return false, err
	}
	for _, topic := range topics {
		if !validTopic(topic, true) {
			return false, fmt.Errorf("invalid %s", topicKey)
		}
		e.subs = append(e.subs, subscription{topic, func(m message) {
			payload, err := tpl.renderValue(m.payload, vars)
			if err != nil {
				e.warn(templateKey, err)
				return
			}
			if strings.TrimSpace(payload) != "" {
				fn(payload, m)
			}
		}, replay})
	}
	return true, nil
}

// sender returns a function that builds the message for a command option, or nil when the
// option is not set.
func (e *entity) sender(topicKey, templateKey string) (func(value any, vars map[string]any) (outgoing, error), error) {
	if !e.options.has(topicKey) {
		return nil, nil
	}
	topic := e.options.text(topicKey, "")
	if !validTopic(topic, false) {
		return nil, fmt.Errorf("invalid %s", topicKey)
	}
	tpl, err := e.compile(templateKey)
	if err != nil {
		return nil, err
	}
	qos := byte(0)
	if q := e.options.number("qos", 0); q == 1 || q == 2 {
		qos = byte(q)
	}
	retain := e.options.flag("retain", false)
	return func(value any, vars map[string]any) (outgoing, error) {
		payload, err := tpl.renderCommand(value, vars)
		if err != nil {
			slog.Warn("could not build an MQTT command", "component", e.key, "err", err)
			return outgoing{}, errors.New("the device's command template could not be used")
		}
		return outgoing{topic, payload, qos, retain}, nil
	}, nil
}

// add appends a control. suffix is empty for the main control of the entity.
func (e *entity) add(suffix, name string, kind driverv1.IO_Type) *control {
	id := e.platform + "_" + e.objectID
	if suffix != "" {
		id += "_" + suffix
	}
	c := &control{entity: e, id: id, name: name, kind: kind, level: levelMedium}
	e.controls = append(e.controls, c)
	return c
}

// label names a secondary control, such as "Desk lamp brightness".
func (e *entity) label(what string) string {
	if e.name == platformNames[e.platform] || e.name == "" {
		return title(what)
	}
	return e.name + " " + what
}

func one(m outgoing, err error) ([]outgoing, error) {
	if err != nil {
		return nil, err
	}
	return []outgoing{m}, nil
}

func parseOnOff(value string) (bool, error) {
	switch value {
	case "on":
		return true, nil
	case "off":
		return false, nil
	}
	return false, errors.New("value must be on or off")
}

func onOff(on bool) string {
	if on {
		return "on"
	}
	return "off"
}

func parseRange(value string, low, high float64) (float64, error) {
	f, ok := parseNumber(value)
	if !ok || f < low || f > high {
		return 0, fmt.Errorf("value must be a number from %s to %s", formatNumber(low), formatNumber(high))
	}
	return f, nil
}

func formatNumber(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

// native turns whole numbers into integers, so that templates print them without decimals.
func native(f float64) any {
	if f == math.Trunc(f) && math.Abs(f) < 1<<53 {
		return int(f)
	}
	return f
}

func press(value string) error {
	if value != "press" {
		return errors.New("value must be press")
	}
	return nil
}

func oneOf(value string, options []string) error {
	if !slices.Contains(options, value) {
		return fmt.Errorf("value must be one of: %s", strings.Join(options, ", "))
	}
	return nil
}

// title turns device_class style names into labels: "carbon_dioxide" gives "Carbon dioxide".
func title(s string) string {
	s = strings.ReplaceAll(s, "_", " ")
	if s == "" {
		return ""
	}
	return strings.ToUpper(s[:1]) + s[1:]
}
