package driver

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

// options is the configuration of one discovered component, with full option names.
type options map[string]any

func (o options) has(key string) bool { v, ok := o[key]; return ok && v != nil }

// text returns an option as Home Assistant's cv.string would, or a default.
func (o options) text(key, fallback string) string {
	switch v := o[key].(type) {
	case nil, map[string]any, []any:
		return fallback
	default:
		return pyString(v)
	}
}

func (o options) number(key string, fallback float64) float64 {
	switch v := o[key].(type) {
	case int:
		return float64(v)
	case float64:
		return v
	case string:
		if f, ok := parseNumber(v); ok {
			return f
		}
	}
	return fallback
}

func (o options) flag(key string, fallback bool) bool {
	switch v := o[key].(type) {
	case bool:
		return v
	case int:
		return v != 0
	case string:
		switch strings.ToLower(v) {
		case "true", "yes", "on", "enable", "1":
			return true
		case "false", "no", "off", "disable", "0":
			return false
		}
	}
	return fallback
}

func (o options) list(key string) []string {
	out := []string{}
	for _, v := range asList(o[key]) {
		switch v.(type) {
		case nil, map[string]any, []any:
		default:
			out = append(out, pyString(v))
		}
	}
	return out
}

func asList(v any) []any {
	switch v := v.(type) {
	case nil:
		return nil
	case []any:
		return v
	default:
		return []any{v}
	}
}

func (o options) object(key string) options {
	m, _ := o[key].(map[string]any)
	return m
}

// component is one entity announced by a device.
type component struct {
	key      string // unique: discovery topic plus the component in it
	platform string
	objectID string
	options  options
}

const (
	maxDiscovery  = 4 << 20
	maxComponents = 1000
)

var (
	discoveryTopic = regexp.MustCompile(`^([a-zA-Z0-9_]+)/(?:([a-zA-Z0-9_-]+)/)?([a-zA-Z0-9_-]+)/config$`)
	// Options of a device message that apply to each of its components.
	sharedOptions = []string{"availability", "availability_mode", "availability_template", "availability_topic",
		"command_topic", "encoding", "message_expiry_interval", "payload_available", "payload_not_available", "state_topic", "qos"}
)

// parseDiscovery reads one discovery message. rest is the topic below the discovery prefix.
// No components and no error means that the device or component was removed.
func parseDiscovery(topic, rest string, payload []byte) ([]component, error) {
	match := discoveryTopic.FindStringSubmatch(rest)
	if match == nil {
		return nil, errors.New("not a discovery topic")
	}
	if len(payload) == 0 {
		return nil, nil
	}
	if len(payload) > maxDiscovery {
		return nil, errors.New("discovery message is too large")
	}
	v, err := parseJSON(payload)
	if err != nil {
		return nil, errors.New("discovery message is not JSON")
	}
	raw, ok := v.(map[string]any)
	if !ok {
		return nil, errors.New("discovery message is not a JSON object")
	}
	if match[1] != "device" {
		expand(raw)
		applyTopicBase(raw)
		return []component{{key: topic, platform: match[1], objectID: match[3], options: raw}}, nil
	}
	if raw["migrate_discovery"] != nil || raw["migr_discvry"] != nil {
		return nil, nil
	}
	expand(raw)
	device := options(raw).object("device")
	if device == nil {
		return nil, errors.New("device message has no device")
	}
	var out []component
	add := func(components, device options) error {
		for id, v := range components {
			c, ok := v.(map[string]any)
			if !ok {
				return fmt.Errorf("component %q is not a JSON object", id)
			}
			expand(c)
			if len(c) == 1 && c["platform"] != nil { // how a device removes one component
				continue
			}
			for _, key := range sharedOptions {
				if _, set := c[key]; !set && raw[key] != nil {
					c[key] = cloneJSON(raw[key])
				}
			}
			if _, set := c["~"]; !set && raw["~"] != nil {
				c["~"] = raw["~"]
			}
			applyTopicBase(c)
			c["device"] = map[string]any(device)
			out = append(out, component{key: topic + "#" + id, platform: options(c).text("platform", ""), objectID: id, options: c})
			if len(out) > maxComponents {
				return errors.New("device has too many components")
			}
		}
		return nil
	}
	if err := add(options(raw).object("components"), device); err != nil {
		return nil, err
	}
	for _, v := range asList(raw["child_devices"]) {
		if child, ok := v.(map[string]any); ok {
			replaceKeys(child, deviceAbbreviations)
			replaceKeys(child, abbreviations)
			if err := add(options(child).object("components"), child); err != nil {
				return nil, err
			}
		}
	}
	if configurationURL(device) != "" { // worth showing also when there is nothing to control yet
		out = append(out, component{key: topic + "#", platform: pagePlatform, objectID: match[3], options: options{"device": map[string]any(device)}})
	}
	slices.SortFunc(out, func(a, b component) int { return strings.Compare(a.key, b.key) })
	return out, nil
}

// pagePlatform stands for a device's own settings page. It has no readings or controls.
const pagePlatform = "iaut settings page"

// configurationURL returns the address of a device's own settings page, if it has one.
func configurationURL(device options) string {
	value := device.text("configuration_url", "")
	u, err := url.Parse(value)
	if err != nil || len(value) > 2048 || u.Scheme != "http" && u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
		return ""
	}
	return value
}

func cloneJSON(v any) any {
	switch v := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, x := range v {
			out[k] = cloneJSON(x)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, x := range v {
			out[i] = cloneJSON(x)
		}
		return out
	}
	return v
}

func replaceKeys(m map[string]any, names map[string]string) {
	for short, long := range names {
		if v, ok := m[short]; ok && short != long {
			delete(m, short)
			m[long] = v
		}
	}
}

// expand replaces abbreviated option names, also those of the device and availability blocks.
func expand(m map[string]any) {
	replaceKeys(m, abbreviations)
	for _, a := range asList(m["availability"]) {
		if a, ok := a.(map[string]any); ok {
			replaceKeys(a, abbreviations)
		}
	}
	if d, ok := m["device"].(map[string]any); ok {
		replaceKeys(d, deviceAbbreviations)
		if child, ok := d["child_device"].(map[string]any); ok {
			replaceKeys(child, deviceAbbreviations)
			m["device"] = child // the entity belongs to the child
		}
	}
}

// applyTopicBase fills in "~", which stands for a common topic at the start or end of topics.
func applyTopicBase(m map[string]any) {
	base, ok := m["~"].(string)
	delete(m, "~")
	if !ok {
		return
	}
	apply := func(m map[string]any, key string) {
		if s, ok := m[key].(string); ok && s != "" {
			if s[0] == '~' {
				s = base + s[1:]
			}
			if s != "" && s[len(s)-1] == '~' {
				s = s[:len(s)-1] + base
			}
			m[key] = s
		}
	}
	for key := range m {
		if strings.HasSuffix(key, "topic") {
			apply(m, key)
		}
	}
	for _, a := range asList(m["availability"]) {
		if a, ok := a.(map[string]any); ok {
			apply(a, "topic")
		}
	}
}

// deviceIdentity lists everything that identifies a device; devices that share one are the same.
func deviceIdentity(device options) (ids []string, macs []string) {
	for _, id := range device.list("identifiers") {
		if id != "" {
			ids = append(ids, "id:"+id)
		}
	}
	for _, c := range asList(device["connections"]) {
		pair := asList(c)
		if len(pair) != 2 {
			continue
		}
		kind, value := strings.ToLower(pyString(pair[0])), strings.ToLower(pyString(pair[1]))
		if value == "" {
			continue
		}
		ids = append(ids, "connection:"+kind+":"+value)
		if kind == "mac" {
			macs = append(macs, value)
		}
	}
	return ids, macs
}

func validTopic(topic string, filter bool) bool {
	if topic == "" || len(topic) > 1024 || strings.ContainsRune(topic, 0) || strings.HasPrefix(topic, "$") {
		return false
	}
	if !filter {
		return !strings.ContainsAny(topic, "+#")
	}
	parts := strings.Split(topic, "/")
	for i, part := range parts {
		if strings.ContainsAny(part, "+#") && len(part) != 1 || part == "#" && i != len(parts)-1 {
			return false
		}
	}
	return true
}

func topicMatches(filter, topic string) bool {
	f, t := strings.Split(filter, "/"), strings.Split(topic, "/")
	for i, part := range f {
		if part == "#" {
			return true
		}
		if i >= len(t) || part != "+" && part != t[i] {
			return false
		}
	}
	return len(f) == len(t)
}
