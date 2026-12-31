package driver

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"math"
	"slices"
	"strings"
	"sync"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"google.golang.org/protobuf/proto"
)

const (
	flushDelay    = 150 * time.Millisecond
	maxEntities   = 10000
	confirmWait   = 2 * time.Second
	streamBacklog = 4096
)

// engine turns MQTT messages into devices and commands into MQTT messages.
type engine struct {
	mu        sync.Mutex
	settings  settings
	connected bool
	entities  map[string]*entity         // by discovery key
	bySource  map[string]map[string]bool // discovery topic to the keys it announced
	raw       map[string][]component     // discovery topic to its components, to ignore repeats
	exact     map[string][]*topicUser
	wildcard  map[string][]*topicUser
	last      map[string]message // last message of each subscribed topic
	devices   map[string]*driverv1.Device
	controls  map[string]map[string]*control // device ID and IO ID
	streams   map[chan *driverv1.Event]bool
	watchers  map[chan struct{}]bool
	flush     *time.Timer
	skipped   map[string]bool
	activity  time.Time

	// subscriptionsChanged tells the client that wanted() may differ. It must not block.
	subscriptionsChanged func()
	// request publishes a message that asks a device for its state. It must not block.
	request func(outgoing)
}

type topicUser struct {
	entity *entity
	sub    subscription
}

func newEngine() *engine {
	e := &engine{subscriptionsChanged: func() {}, request: func(outgoing) {}, streams: map[chan *driverv1.Event]bool{}, watchers: map[chan struct{}]bool{}}
	e.clear()
	return e
}

func (e *engine) clear() {
	e.entities, e.bySource, e.raw = map[string]*entity{}, map[string]map[string]bool{}, map[string][]component{}
	e.exact, e.wildcard, e.last = map[string][]*topicUser{}, map[string][]*topicUser{}, map[string]message{}
	e.controls, e.skipped = map[string]map[string]*control{}, map[string]bool{}
	if e.devices == nil {
		e.devices = map[string]*driverv1.Device{}
	}
}

// reset forgets every device, for example because the broker changed.
func (e *engine) reset(s settings) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, ent := range e.entities {
		e.stop(ent)
	}
	e.clear()
	e.settings, e.connected = s, false
	e.publish()
}

func (e *engine) setConnected(connected bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.connected != connected {
		e.connected = connected
		e.activity = time.Now()
		e.publish()
	}
}

// after runs fn under the engine lock unless the entity was removed or replaced meanwhile.
func (e *engine) after(ent *entity, d time.Duration, fn func()) *time.Timer {
	return time.AfterFunc(d, func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		if !ent.removed {
			fn()
		}
	})
}

func (e *engine) stop(ent *entity) {
	ent.removed = true
	for _, t := range []*time.Timer{ent.expiry, ent.offDelay} {
		if t != nil {
			t.Stop()
		}
	}
}

// discoveryFilters are the topics that announce devices.
func (e *engine) discoveryFilters() []string {
	p := e.settings.Prefix
	return []string{p + "/+/+/config", p + "/+/+/+/config", tasmotaPrefix + "+/config", tasmotaPrefix + "+/sensors"}
}

// wanted lists the topic filters to subscribe to.
func (e *engine) wanted() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := e.discoveryFilters()
	for filter := range e.exact {
		out = append(out, filter)
	}
	for filter := range e.wildcard {
		out = append(out, filter)
	}
	return out
}

func (e *engine) receive(m message) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.activity = time.Now()
	if rest, ok := strings.CutPrefix(m.topic, e.settings.Prefix+"/"); ok && discoveryTopic.MatchString(rest) {
		found, err := parseDiscovery(m.topic, rest, []byte(m.payload))
		if err != nil {
			slog.Warn("ignored an MQTT discovery message", "topic", m.topic, "err", err)
			return
		}
		e.announce(m.topic, found)
		return
	}
	if rest, ok := strings.CutPrefix(m.topic, tasmotaPrefix); ok {
		e.tasmota(m, rest)
		return
	}
	users := slices.Clone(e.exact[m.topic])
	for filter, u := range e.wildcard {
		if topicMatches(filter, m.topic) {
			users = append(users, u...)
		}
	}
	if len(e.exact[m.topic]) > 0 {
		e.last[m.topic] = m
	}
	for _, u := range users {
		if !u.entity.removed {
			u.sub.fn(m)
		}
	}
}

// announce replaces the entities that a discovery topic created earlier.
func (e *engine) announce(source string, found []component) {
	if sameComponents(e.raw[source], found) {
		return // devices repeat their announcements; keep the known state
	}
	old := e.bySource[source]
	keys := map[string]bool{}
	for _, c := range found {
		keys[c.key] = true
	}
	for key := range old {
		if !keys[key] {
			e.remove(key)
		}
	}
	delete(e.bySource, source)
	delete(e.raw, source)
	if len(found) > 0 {
		e.bySource[source], e.raw[source] = keys, found
	}
	for _, c := range found {
		e.replace(c)
	}
	e.structureChanged()
	e.subscriptionsChanged()
}

func (e *engine) replace(c component) {
	previous := e.entities[c.key]
	if previous == nil && len(e.entities) >= maxEntities {
		e.skip(c, errors.New("too many MQTT entities"))
		return
	}
	copied := c
	copied.options = cloneJSON(map[string]any(c.options)).(map[string]any)
	ent, err := newEntity(e, copied)
	last := map[string]message{}
	if previous != nil {
		for _, sub := range previous.subs {
			if m, ok := e.last[sub.filter]; ok {
				last[sub.filter] = m
			}
		}
	}
	e.remove(c.key)
	if err != nil {
		e.skip(c, err)
		return
	}
	if ent == nil {
		return
	}
	if previous != nil { // a changed announcement does not change what the device reported
		for _, a := range ent.availability {
			for _, p := range previous.availability {
				if a.topic == p.topic {
					a.available = p.available
				}
			}
		}
		ent.availLatest = previous.availLatest
		for _, c := range ent.controls {
			for _, p := range previous.controls {
				if c.id == p.id && c.kind == p.kind {
					c.value, c.reported, c.seen = p.value, p.reported, p.seen
				}
			}
		}
	}
	e.entities[c.key] = ent
	for _, sub := range ent.subs {
		users := e.exact
		if strings.ContainsAny(sub.filter, "+#") {
			users = e.wildcard
		}
		users[sub.filter] = append(users[sub.filter], &topicUser{ent, sub})
		if m, ok := last[sub.filter]; ok { // still subscribed, so it is not sent again
			e.last[sub.filter] = m
		}
	}
	for _, sub := range ent.subs {
		if m, ok := e.last[sub.filter]; ok && sub.replay {
			m.retained = true // not news
			sub.fn(m)
		}
	}
}

func (e *engine) skip(c component, err error) {
	if e.skipped[c.key] {
		return
	}
	e.skipped[c.key] = true
	if errors.Is(err, errUnsupported) {
		slog.Info("MQTT component type is not supported", "type", c.platform, "component", c.key)
	} else {
		slog.Warn("ignored an MQTT component", "component", c.key, "type", c.platform, "err", err)
	}
}

func (e *engine) remove(key string) {
	ent := e.entities[key]
	if ent == nil {
		return
	}
	e.stop(ent)
	delete(e.entities, key)
	for _, sub := range ent.subs {
		for _, users := range []map[string][]*topicUser{e.exact, e.wildcard} {
			left := slices.DeleteFunc(users[sub.filter], func(u *topicUser) bool { return u.entity == ent })
			if len(left) == 0 {
				delete(users, sub.filter)
				delete(e.last, sub.filter)
			} else {
				users[sub.filter] = left
			}
		}
	}
}

func sameComponents(a, b []component) bool {
	return slices.EqualFunc(a, b, func(a, b component) bool {
		return a.key == b.key && a.platform == b.platform && equalJSON(map[string]any(a.options), map[string]any(b.options))
	})
}

func equalJSON(a, b any) bool {
	switch a := a.(type) {
	case map[string]any:
		b, ok := b.(map[string]any)
		if !ok || len(a) != len(b) {
			return false
		}
		for k, v := range a {
			other, ok := b[k]
			if !ok || !equalJSON(v, other) {
				return false
			}
		}
		return true
	case []any:
		b, ok := b.([]any)
		return ok && slices.EqualFunc(a, b, equalJSON)
	}
	switch b.(type) {
	case map[string]any, []any:
		return false
	}
	return a == b
}

// update stores a value the device reported.
func (e *engine) update(c *control, value string, m message) {
	if len(value) > maxValueLength {
		value = strings.ToValidUTF8(value[:maxValueLength], "")
	}
	value = strings.ToValidUTF8(value, "\uFFFD")
	if c.value == value {
		e.wake()
		return
	}
	first := c.value == ""
	c.value = value
	e.wake()
	if first && m.retained && !c.seen {
		e.structureChanged() // the state at startup is not an event for rules
		return
	}
	e.report(c)
}

// report sends a changed value to IAUT. While the device is missing or unavailable there,
// publish sends it later.
func (e *engine) report(c *control) {
	if !c.readable || c.publicID == "" || c.entity.deviceID == "" || !c.entity.available() || e.flush != nil {
		e.structureChanged()
		return
	}
	e.sendState(c)
}

func (e *engine) sendState(c *control) {
	c.reported, c.seen = c.value, true
	if d := e.devices[c.entity.deviceID]; d != nil {
		for _, io := range slices.Concat(d.Inputs, d.Outputs) {
			if io.Id == c.publicID {
				io.Value = c.value
			}
		}
	}
	e.send(&driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: c.entity.deviceID, IoId: c.publicID,
		Value: c.value, UnixMs: time.Now().UnixMilli()})
}

// happened reports an event, which counts also when it repeats.
func (e *engine) happened(c *control, value string) {
	c.value = value
	if e.flush != nil || c.publicID == "" {
		c.reported, c.seen = value, true // publish must not report it a second time
		e.publish()
	}
	if !c.entity.available() {
		return
	}
	c.reported, c.seen = value, true
	e.momentary(c.entity.deviceID, c.publicID, value)
}

func (e *engine) triggered(ent *entity) {
	if e.flush != nil || ent.deviceID == "" {
		e.publish()
	}
	if ent.deviceID != "" {
		e.momentary(ent.deviceID, actionID, ent.trigger.value)
	}
}

func (e *engine) momentary(device, io, value string) {
	if d := e.devices[device]; d != nil {
		for _, in := range d.Inputs {
			if in.Id == io {
				in.Value = value
			}
		}
	}
	e.send(&driverv1.Event{Kind: driverv1.Event_KIND_MOTION, DeviceId: device, IoId: io, Value: value, UnixMs: time.Now().UnixMilli()})
}

func (e *engine) send(event *driverv1.Event) {
	for ch := range e.streams {
		// Devices are changed in place later, so each stream gets its own copy.
		select {
		case ch <- proto.Clone(event).(*driverv1.Event):
		default: // too slow: end the stream, IAUT then starts over with a full list
			delete(e.streams, ch)
			close(ch)
		}
	}
}

// structureChanged publishes devices again shortly; announcements come in bursts.
func (e *engine) structureChanged() {
	if e.flush == nil {
		e.flush = time.AfterFunc(flushDelay, func() {
			e.mu.Lock()
			defer e.mu.Unlock()
			if e.flush != nil {
				e.publish()
			}
		})
	}
}

const actionID = "action"

// publish rebuilds the device list and sends what changed.
func (e *engine) publish() {
	if e.flush != nil {
		e.flush.Stop()
		e.flush = nil
	}
	next, controls := e.buildDevices()
	for id := range e.devices {
		if next[id] == nil {
			e.send(&driverv1.Event{Kind: driverv1.Event_KIND_DEVICE_REMOVED, DeviceId: id})
		}
	}
	for id, d := range next {
		if !proto.Equal(e.devices[id], d) {
			e.send(&driverv1.Event{Kind: driverv1.Event_KIND_DEVICE_ADDED, Device: d})
		}
	}
	e.devices, e.controls = next, controls
	for _, ios := range controls {
		for _, c := range ios {
			if !c.readable || !c.entity.available() {
				continue
			}
			if c.seen && c.reported != c.value {
				e.sendState(c) // changed while the device was not published
			}
			if c.value != "" {
				c.reported, c.seen = c.value, true
			}
		}
	}
	e.wake()
}

func (e *engine) buildDevices() (map[string]*driverv1.Device, map[string]map[string]*control) {
	devices, controls := map[string]*driverv1.Device{}, map[string]map[string]*control{}
	for _, group := range e.groups() {
		d := &driverv1.Device{Id: deviceID(group)}
		rank, icon := len(domains), ""
		macs, ids, actions := map[string]bool{}, map[string]*control{}, []string{}
		action := ""
		for _, ent := range group {
			ent.deviceID = d.Id
			if d.Name == "" {
				d.Name = ent.device.text("name", "")
			}
			if d.ConfigurationUrl == "" {
				d.ConfigurationUrl = configurationURL(ent.device)
			}
			for i, x := range domains {
				if x.platform == ent.platform && ent.primary && i < rank {
					rank = i
				}
			}
			for _, mac := range ent.macs {
				if !macs[mac] {
					macs[mac] = true
					d.Identifiers = append(d.Identifiers, &driverv1.DeviceIdentifier{Type: "mac", Value: mac})
				}
			}
			if ent.trigger != nil {
				if !slices.Contains(actions, ent.trigger.value) {
					actions = append(actions, ent.trigger.value)
				}
				continue
			}
			for _, c := range ent.controls {
				id := c.id
				if ids[id] != nil { // two nodes of one device used the same name
					sum := sha256.Sum256([]byte(ent.key))
					id += "_" + hex.EncodeToString(sum[:4])
				}
				ids[id], c.publicID = c, id
				in, out := c.message()
				if in != nil {
					d.Inputs = append(d.Inputs, in)
				}
				if out != nil {
					d.Outputs = append(d.Outputs, out)
				}
			}
		}
		if len(actions) > 0 {
			slices.Sort(actions)
			if old := e.devices[d.Id]; old != nil {
				for _, in := range old.Inputs {
					if in.Id == actionID {
						action = in.Value
					}
				}
			}
			d.Inputs = append(d.Inputs, &driverv1.IO{Id: actionID, Name: "Action", Type: driverv1.IO_TYPE_TEXT, Value: action, Ranges: actions})
		}
		if len(d.Inputs)+len(d.Outputs) == 0 && d.ConfigurationUrl == "" {
			continue
		}
		if d.Name == "" {
			d.Name = group[0].name
			if d.Name == platformNames[group[0].platform] {
				d.Name = title(group[0].objectID)
			}
		}
		d.Domain, icon = "sensor", "sensors"
		if rank < len(domains) {
			d.Domain, icon = domains[rank].domain, domains[rank].icon
		} else if len(d.Inputs) == 0 {
			d.Domain, icon = "device", "devices_other"
		}
		d.Icon = icon
		devices[d.Id], controls[d.Id] = d, ids
	}
	return devices, controls
}

// message describes a control to IAUT. An unavailable device keeps its readings listed but
// offers no controls.
func (c *control) message() (in, out *driverv1.IO) {
	if !c.entity.available() {
		return &driverv1.IO{Id: c.publicID, Name: c.name, Type: driverv1.IO_TYPE_TEXT, Value: "unavailable"}, nil
	}
	if c.readable {
		in = &driverv1.IO{Id: c.publicID, Name: c.name, Type: c.kind, Value: c.value, Ranges: c.ranges}
	}
	if c.set != nil {
		out = &driverv1.IO{Id: c.publicID, Name: c.name, Type: c.kind, Value: c.value, Ranges: c.ranges, AiSecurityLevel: c.level}
	}
	return in, out
}

// groups collects the entities of each device. Entities belong together when any of the
// identifiers in their device blocks match.
func (e *engine) groups() [][]*entity {
	keys := make([]string, 0, len(e.entities))
	for key := range e.entities {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	parent := map[string]string{}
	var root func(string) string
	root = func(k string) string {
		if parent[k] != k {
			parent[k] = root(parent[k])
		}
		return parent[k]
	}
	names := map[string][]string{}
	for _, key := range keys {
		ids := e.entities[key].identity
		if len(ids) == 0 {
			ids = []string{"entity:" + key}
		}
		names[key] = ids
		for _, id := range ids {
			if parent[id] == "" {
				parent[id] = id
			}
			parent[root(id)] = root(ids[0])
		}
	}
	order, members := []string{}, map[string][]*entity{}
	for _, key := range keys {
		r := root(names[key][0])
		if members[r] == nil {
			order = append(order, r)
		}
		members[r] = append(members[r], e.entities[key])
	}
	out := make([][]*entity, 0, len(order))
	for _, r := range order {
		group := members[r]
		slices.SortStableFunc(group, func(a, b *entity) int {
			if a.primary != b.primary {
				if a.primary {
					return -1
				}
				return 1
			}
			return platformRank(a.platform) - platformRank(b.platform)
		})
		out = append(out, group)
	}
	return out
}

func platformRank(platform string) int {
	for i, d := range domains {
		if d.platform == platform {
			return i
		}
	}
	return len(domains)
}

// deviceID is stable across restarts: it depends only on what identifies the device.
func deviceID(group []*entity) string {
	id := ""
	for _, ent := range group {
		for _, candidate := range ent.identity {
			// Prefer identifiers over network addresses; "connection:" sorts before "id:".
			if id == "" || strings.HasPrefix(candidate, "id:") != strings.HasPrefix(id, "id:") && strings.HasPrefix(candidate, "id:") ||
				strings.HasPrefix(candidate, "id:") == strings.HasPrefix(id, "id:") && candidate < id {
				id = candidate
			}
		}
	}
	if id == "" {
		id = "entity:" + group[0].key
	}
	sum := sha256.Sum256([]byte(id))
	return "mqtt-" + hex.EncodeToString(sum[:8])
}

func (e *engine) list() []*driverv1.Device {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.flush != nil {
		e.publish()
	}
	return e.copyDevices()
}

func (e *engine) copyDevices() []*driverv1.Device {
	out := make([]*driverv1.Device, 0, len(e.devices))
	for _, d := range e.devices {
		out = append(out, proto.Clone(d).(*driverv1.Device))
	}
	slices.SortFunc(out, func(a, b *driverv1.Device) int { return strings.Compare(a.Id, b.Id) })
	return out
}

// stream returns the current devices and a channel of later changes. The channel closes
// when the reader is too slow.
func (e *engine) stream() ([]*driverv1.Device, chan *driverv1.Event, func()) {
	e.mu.Lock()
	defer e.mu.Unlock()
	ch := make(chan *driverv1.Event, streamBacklog)
	e.streams[ch] = true
	return e.copyDevices(), ch, func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		delete(e.streams, ch)
	}
}

// wake lets commands check whether the device has reported their value.
func (e *engine) wake() {
	for ch := range e.watchers {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

// command prepares the messages for a new value.
func (e *engine) command(device, io, value string) (*control, []outgoing, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	c := e.controls[device][io]
	if c == nil || c.entity.removed {
		return nil, nil, errors.New("unknown device or control")
	}
	if !c.entity.available() {
		return nil, nil, errors.New("device is unavailable")
	}
	if c.set == nil {
		return nil, nil, errors.New("this value is read-only")
	}
	if len(value) > maxValueLength {
		return nil, nil, errors.New("value is too long")
	}
	messages, err := c.set(value)
	return c, messages, err
}

// sent records a command that was published. It reports whether the device confirmed it.
func (e *engine) sent(c *control, value string) bool {
	if !c.readable {
		return false
	}
	watch := make(chan struct{}, 1)
	e.mu.Lock()
	if !c.reports || c.entity.optimistic {
		if !c.entity.removed {
			e.update(c, value, message{})
		}
		e.mu.Unlock()
		return false
	}
	e.watchers[watch] = true
	e.mu.Unlock()
	defer func() {
		e.mu.Lock()
		delete(e.watchers, watch)
		e.mu.Unlock()
	}()
	timeout := time.NewTimer(confirmWait)
	defer timeout.Stop()
	for {
		e.mu.Lock()
		match, removed := c.matches(value), c.entity.removed
		e.mu.Unlock()
		if match || removed {
			return match
		}
		select {
		case <-watch:
		case <-timeout.C:
			return false
		}
	}
}

func (c *control) matches(value string) bool {
	if strings.EqualFold(c.value, value) {
		return true
	}
	x, ok1 := parseNumber(c.value)
	y, ok2 := parseNumber(value)
	return ok1 && ok2 && math.Abs(x-y) <= c.tolerance
}
