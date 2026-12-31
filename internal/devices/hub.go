// Package devices keeps the live catalogue of devices exposed by the drivers, caches their state,
// forwards commands and fans state events out to subscribers (the API's event stream).
package devices

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/internal/store"
	"github.com/Vinggui/iaut/internal/supervisor"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

var (
	ErrNotFound    = errors.New("device not found")
	ErrNotWritable = errors.New("io is not controllable")
	ErrOffline     = errors.New("driver is not ready")
	ErrConflict    = errors.New("device already added")
)

// Source is the part of the supervisor the hub needs.
type Source interface {
	Statuses() []supervisor.Status
	Client(id string) (driverv1.DriverClient, bool)
}

type IO struct {
	ID               string   `json:"id"`
	Name             string   `json:"name"`
	Type             string   `json:"type"` // text, int, double, button, toggle, slider, color, image, stream
	Value            string   `json:"value"`
	Ranges           []string `json:"ranges,omitempty"`
	Writable         bool     `json:"writable"`
	AISecurityLevel  int      `json:"aiSecurityLevel"`
	AISuggestedLevel int      `json:"aiSuggestedLevel"`
	AIOverrideLevel  *int     `json:"aiOverrideLevel,omitempty"`
	AISequenceMinGap uint32   `json:"aiSequenceMinGapMs,omitempty"`
}

type Device struct {
	Key         string   `json:"key"` // "<driver>/<device>", stable and unique across drivers
	DriverID    string   `json:"driverId"`
	ID          string   `json:"id"`
	Name        string   `json:"name"`                 // the shared name if someone set one
	DriverName  string   `json:"driverName,omitempty"` // the driver's name, only set when Name replaces it
	Icon        string   `json:"icon,omitempty"`
	Domain      string   `json:"domain,omitempty"`
	IOs         []IO     `json:"ios"`
	Online      bool     `json:"online"`
	Identifiers []string `json:"-"`
	// The device's own settings page, as announced; not checked yet.
	ConfigurationURL string `json:"-"`
}

// Event is pushed to subscribers. Kind is "state" (Device/IO/Value set) or "catalog"
// (the device list or a driver's availability changed).
type Event struct {
	Kind   string `json:"kind"`
	Device string `json:"device,omitempty"`
	IO     string `json:"io,omitempty"`
	Value  string `json:"value,omitempty"`
	At     int64  `json:"at"`
}

type Hub struct {
	src      Source
	log      *slog.Logger
	interval time.Duration

	mu       sync.RWMutex
	devices  map[string]*Device
	conns    map[string]*conn // by driver id
	registry *store.Store
	accepted map[string][]string
	legacy   map[string]bool
	names    map[string]string // shared names by device key

	subMu sync.Mutex
	subs  map[chan Event]struct{}

	commandsMu sync.Mutex
	commands   map[InputTarget]*commandState
}

// NewManaged enables persistent device approvals, retaining existing devices on upgrade.
func NewManaged(src Source, log *slog.Logger, st *store.Store, driverIDs []string) (*Hub, error) {
	ctx := context.Background()
	if err := st.InitializeDevices(ctx, driverIDs); err != nil {
		return nil, err
	}
	accepted, legacy, err := st.AcceptedDevices(ctx)
	if err != nil {
		return nil, err
	}
	names, err := st.DeviceNames(ctx)
	if err != nil {
		return nil, err
	}
	h := New(src, log)
	h.names = names
	h.registry, h.accepted, h.legacy = st, accepted, legacy
	return h, nil
}

type conn struct {
	client   driverv1.DriverClient
	cancel   context.CancelFunc
	attached time.Time
	drops    int       // consecutive short-lived event streams
	retryAt  time.Time // set when the event stream ended and must be re-established
}

const (
	maxStreamRetry   = time.Minute
	stableStreamTime = time.Minute
)

func New(src Source, log *slog.Logger) *Hub {
	if log == nil {
		log = slog.Default()
	}
	return &Hub{src: src, log: log, interval: time.Second, devices: map[string]*Device{}, conns: map[string]*conn{}, names: map[string]string{}, subs: map[chan Event]struct{}{}}
}

// Run keeps the catalogue in sync with driver availability until ctx ends.
func (h *Hub) Run(ctx context.Context) {
	t := time.NewTicker(h.interval)
	defer t.Stop()
	h.sync(ctx)
	for {
		select {
		case <-ctx.Done():
			h.mu.Lock()
			for _, c := range h.conns {
				c.cancel()
			}
			h.conns = map[string]*conn{}
			h.mu.Unlock()
			return
		case <-t.C:
			h.sync(ctx)
		}
	}
}

func (h *Hub) sync(ctx context.Context) {
	ready := map[string]driverv1.DriverClient{}
	for _, st := range h.src.Statuses() {
		if st.State != supervisor.StateReady {
			continue
		}
		if c, ok := h.src.Client(st.ID); ok {
			ready[st.ID] = c
		}
	}
	h.mu.Lock()
	var drop, add []string
	for id, c := range h.conns {
		if cur, ok := ready[id]; !ok || cur != c.client {
			drop = append(drop, id)
		}
	}
	for _, id := range drop {
		h.conns[id].cancel()
		delete(h.conns, id)
		if _, back := ready[id]; !back {
			h.setOnlineLocked(id, false)
		}
	}
	now := time.Now()
	for id := range ready {
		if c, ok := h.conns[id]; !ok || (!c.retryAt.IsZero() && !now.Before(c.retryAt)) {
			add = append(add, id)
		}
	}
	h.mu.Unlock()
	if len(drop) > 0 {
		h.publish(Event{Kind: "catalog"})
	}
	for _, id := range add {
		h.attach(ctx, id, ready[id])
	}
}

func (h *Hub) setOnlineLocked(driverID string, online bool) {
	for _, d := range h.devices {
		if d.DriverID == driverID {
			d.Online = online
		}
	}
}

func (h *Hub) attach(ctx context.Context, id string, c driverv1.DriverClient) {
	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	resp, err := c.Discover(cctx, &driverv1.DiscoverRequest{})
	cancel()
	if err != nil {
		h.log.Warn("discover failed", "driver", id, "err", err)
		return
	}
	h.mu.RLock()
	legacy := h.legacy[id]
	h.mu.RUnlock()
	if h.registry != nil && legacy {
		imported := map[string][]string{}
		for _, d := range resp.GetDevices() {
			if d.GetId() != "" {
				dev := convert(id, d)
				imported[dev.Key] = dev.Identifiers
			}
		}
		if err := h.registry.SaveAcceptedDevices(ctx, imported, id); err != nil {
			h.log.Error("legacy device import failed", "driver", id, "err", err)
			return
		}
		h.mu.Lock()
		for key, identifiers := range imported {
			h.accepted[key] = identifiers
		}
		delete(h.legacy, id)
		h.mu.Unlock()
	}
	sctx, scancel := context.WithCancel(ctx)
	h.mu.Lock()
	cn := &conn{client: c, cancel: scancel, attached: time.Now()}
	if old := h.conns[id]; old != nil { // same driver, its event stream ended
		cn.drops = old.drops
		old.cancel()
	}
	h.conns[id] = cn
	seen := map[string]bool{}
	for _, d := range resp.GetDevices() {
		if d.GetId() == "" {
			h.log.Warn("driver returned device without id", "driver", id)
			continue
		}
		dev := convert(id, d)
		seen[dev.Key] = true
		h.devices[dev.Key] = dev
	}
	for k, d := range h.devices {
		if d.DriverID == id && !seen[k] {
			delete(h.devices, k)
		}
	}
	h.mu.Unlock()
	h.publish(Event{Kind: "catalog"})
	go func() {
		err := h.listen(sctx, id, c)
		if sctx.Err() == nil {
			h.streamEnded(id, cn, err)
		}
	}()
}

// streamEnded schedules a fresh discovery and subscription for a driver that is still
// ready but stopped sending events. Commands keep working on the existing connection.
func (h *Hub) streamEnded(id string, c *conn, err error) {
	if status.Code(err) == codes.Unimplemented {
		h.log.Warn("driver does not support events", "driver", id)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.conns[id] != c {
		return
	}
	if time.Since(c.attached) >= stableStreamTime {
		c.drops = 0
	}
	delay := min(h.interval<<min(c.drops, 10), maxStreamRetry)
	c.drops++
	c.retryAt = time.Now().Add(delay)
	h.log.Warn("driver event stream ended; reconnecting", "driver", id, "err", err, "retry_in", delay)
}

// listen applies driver events until the stream ends and returns the reason.
func (h *Hub) listen(ctx context.Context, driverID string, c driverv1.DriverClient) error {
	stream, err := c.Subscribe(ctx, &driverv1.SubscribeRequest{})
	if err != nil {
		return err
	}
	for {
		ev, err := stream.Recv()
		if err != nil {
			return err
		}
		switch ev.GetKind() {
		case driverv1.Event_KIND_STATE, driverv1.Event_KIND_MOTION:
			key := driverID + "/" + ev.GetDeviceId()
			if h.setValue(key, ev.GetIoId(), ev.GetValue()) {
				h.publish(Event{Kind: "state", Device: key, IO: ev.GetIoId(), Value: ev.GetValue()})
			}
		case driverv1.Event_KIND_DEVICE_ADDED, driverv1.Event_KIND_DEVICE_REMOVED:
			h.mu.Lock()
			if d := ev.GetDevice(); d != nil && d.GetId() != "" && ev.GetKind() == driverv1.Event_KIND_DEVICE_ADDED {
				dev := convert(driverID, d)
				h.devices[dev.Key] = dev
			} else if ev.GetKind() == driverv1.Event_KIND_DEVICE_REMOVED {
				delete(h.devices, driverID+"/"+ev.GetDeviceId())
			}
			h.mu.Unlock()
			h.publish(Event{Kind: "catalog"})
		}
	}
}

func (h *Hub) setValue(key, io, value string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := h.devices[key]
	if d == nil {
		return false
	}
	for i := range d.IOs {
		if d.IOs[i].ID == io {
			d.IOs[i].Value = value
			_, accepted := h.accepted[key]
			return h.registry == nil || accepted
		}
	}
	return false
}

// viewLocked copies a device for callers, under its shared name.
func (h *Hub) viewLocked(d *Device) Device {
	cp := *d
	if name := h.names[d.Key]; name != "" && name != d.Name {
		cp.Name, cp.DriverName = name, d.Name
	}
	cp.IOs = append([]IO(nil), d.IOs...)
	cp.Identifiers = append([]string(nil), d.Identifiers...)
	return cp
}

// List returns a snapshot of all devices, sorted by name.
func (h *Hub) List() []Device {
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := make([]Device, 0, len(h.devices))
	for _, d := range h.devices {
		if h.registry != nil {
			if _, ok := h.accepted[d.Key]; !ok {
				continue
			}
		}
		out = append(out, h.viewLocked(d))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return out[i].Key < out[j].Key
	})
	return out
}

func (h *Hub) Get(key string) (Device, bool) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	d, ok := h.devices[key]
	if !ok || (h.registry != nil && !h.isAcceptedLocked(key)) {
		return Device{}, false
	}
	return h.viewLocked(d), true
}

// Rename gives a device a name that all users see. An empty name, or the driver's own, removes it.
func (h *Hub) Rename(ctx context.Context, key, name string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	d, ok := h.devices[key]
	if !ok || (h.registry != nil && !h.isAcceptedLocked(key)) {
		return ErrNotFound
	}
	if name == d.Name {
		name = ""
	}
	if h.registry != nil {
		if err := h.registry.SetDeviceName(ctx, key, name); err != nil {
			return err
		}
	}
	if name == "" {
		delete(h.names, key)
	} else {
		h.names[key] = name
	}
	h.publish(Event{Kind: "catalog"})
	return nil
}

// Command sends a value to a writable IO and waits for the driver's answer ("done" or "accepted").
func (h *Hub) Command(ctx context.Context, key, ioID, value, user string) (string, error) {
	end, err := h.beginCommand(ctx, InputTarget{Device: key, IO: ioID})
	if err != nil {
		return "", err
	}
	defer end()
	d, ok := h.Get(key)
	if !ok {
		return "", ErrNotFound
	}
	var io *IO
	for i := range d.IOs {
		if d.IOs[i].ID == ioID {
			io = &d.IOs[i]
		}
	}
	if io == nil {
		return "", ErrNotFound
	}
	if !io.Writable {
		return "", ErrNotWritable
	}
	h.mu.RLock()
	c := h.conns[d.DriverID]
	h.mu.RUnlock()
	if c == nil {
		return "", ErrOffline
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	resp, err := c.client.Command(ctx, &driverv1.CommandRequest{
		CommandId: fmt.Sprintf("%d", time.Now().UnixNano()), DeviceId: d.ID, IoId: ioID, Value: value, User: user,
	})
	if err != nil {
		return "", err
	}
	switch resp.GetStatus() {
	case driverv1.CommandResponse_STATUS_FAILED:
		msg := resp.GetError()
		if msg == "" {
			msg = "command failed"
		}
		return "", errors.New(msg)
	case driverv1.CommandResponse_STATUS_ACCEPTED:
		return "accepted", nil
	default:
		if ctx.Value(sequenceKey{}) != nil && resp.GetStatus() != driverv1.CommandResponse_STATUS_DONE {
			return "", errors.New("driver did not confirm command completion")
		}
		return "done", nil
	}
}

// Subscribe returns a channel of events and a cancel func. Slow consumers drop events rather than block the hub.
func (h *Hub) Subscribe() (<-chan Event, func()) {
	ch := make(chan Event, 64)
	h.subMu.Lock()
	h.subs[ch] = struct{}{}
	h.subMu.Unlock()
	return ch, func() {
		h.subMu.Lock()
		delete(h.subs, ch)
		h.subMu.Unlock()
	}
}

func (h *Hub) publish(e Event) {
	e.At = time.Now().UnixMilli()
	h.subMu.Lock()
	defer h.subMu.Unlock()
	for ch := range h.subs {
		select {
		case ch <- e:
		default:
		}
	}
}

func convert(driverID string, d *driverv1.Device) *Device {
	dev := &Device{Key: driverID + "/" + d.GetId(), DriverID: driverID, ID: d.GetId(), Name: d.GetName(), Icon: d.GetIcon(), Domain: d.GetDomain(), Online: true, ConfigurationURL: d.GetConfigurationUrl()}
	if value := normalizeIdentifier(&driverv1.DeviceIdentifier{Type: "mac", Value: d.GetAddress()}); value != "" {
		dev.Identifiers = append(dev.Identifiers, value)
	}
	for _, identifier := range d.GetIdentifiers() {
		if value := normalizeIdentifier(identifier); value != "" {
			dev.Identifiers = append(dev.Identifiers, value)
		}
	}
	if dev.Name == "" {
		dev.Name = d.GetId()
	}
	idx := map[string]int{}
	add := func(io *driverv1.IO, writable bool) {
		if i, ok := idx[io.GetId()]; ok {
			dev.IOs[i].Writable = dev.IOs[i].Writable || writable
			if writable {
				dev.IOs[i].Value = io.GetValue()
				dev.IOs[i].AISecurityLevel = NormalizeAISecurity(int(io.GetAiSecurityLevel()))
				dev.IOs[i].AISuggestedLevel = dev.IOs[i].AISecurityLevel
				dev.IOs[i].AISequenceMinGap = io.GetAiSequenceMinGapMs()
			}
			return
		}
		idx[io.GetId()] = len(dev.IOs)
		dev.IOs = append(dev.IOs, IO{
			ID: io.GetId(), Name: io.GetName(), Type: ioType(io.GetType()), Value: io.GetValue(),
			Ranges: io.GetRanges(), Writable: writable,
			AISecurityLevel:  NormalizeAISecurity(int(io.GetAiSecurityLevel())),
			AISuggestedLevel: NormalizeAISecurity(int(io.GetAiSecurityLevel())),
		})
		if writable {
			dev.IOs[len(dev.IOs)-1].AISequenceMinGap = io.GetAiSequenceMinGapMs()
		}
	}
	// Outputs are what the system can set; inputs are readings. An id present in both is one IO.
	for _, io := range d.GetInputs() {
		add(io, false)
	}
	for _, io := range d.GetOutputs() {
		add(io, true)
	}
	return dev
}

// NormalizeAISecurity preserves confirmation for older or malformed driver suggestions.
func NormalizeAISecurity(level int) int {
	if level < 1 || level > 3 {
		return 2
	}
	return level
}

func ioType(t driverv1.IO_Type) string {
	s := strings.ToLower(strings.TrimPrefix(t.String(), "TYPE_"))
	if s == "unspecified" {
		return "text"
	}
	return s
}
