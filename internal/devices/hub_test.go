package devices

import (
	"context"
	"errors"
	"io"
	"sync"
	"testing"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/internal/supervisor"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type fakeStream struct {
	grpc.ClientStream
	ctx context.Context
	ch  chan *driverv1.Event
}

func (s *fakeStream) Recv() (*driverv1.Event, error) {
	select {
	case e, ok := <-s.ch:
		if !ok {
			return nil, io.EOF
		}
		return e, nil
	case <-s.ctx.Done():
		return nil, s.ctx.Err()
	}
}

type fakeDriver struct {
	driverv1.DriverClient
	events chan *driverv1.Event
	mu     sync.Mutex
	cmds   []*driverv1.CommandRequest
	fail   string
	subs   int
	subErr error
}

func (f *fakeDriver) Discover(context.Context, *driverv1.DiscoverRequest, ...grpc.CallOption) (*driverv1.DiscoverResponse, error) {
	return &driverv1.DiscoverResponse{Devices: []*driverv1.Device{{
		Id: "lamp", Name: "Lamp", Domain: "light",
		Inputs:  []*driverv1.IO{{Id: "power", Name: "Power", Type: driverv1.IO_TYPE_TOGGLE, Value: "off"}, {Id: "lux", Name: "Lux", Type: driverv1.IO_TYPE_INT, Value: "3"}},
		Outputs: []*driverv1.IO{{Id: "power", Name: "Power", Type: driverv1.IO_TYPE_TOGGLE, Value: "off"}},
	}}}, nil
}

func (f *fakeDriver) Subscribe(ctx context.Context, _ *driverv1.SubscribeRequest, _ ...grpc.CallOption) (grpc.ServerStreamingClient[driverv1.Event], error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.subs++
	if f.subErr != nil {
		return nil, f.subErr
	}
	return &fakeStream{ctx: ctx, ch: f.events}, nil
}

func (f *fakeDriver) Command(_ context.Context, r *driverv1.CommandRequest, _ ...grpc.CallOption) (*driverv1.CommandResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cmds = append(f.cmds, r)
	if f.fail != "" {
		return &driverv1.CommandResponse{Status: driverv1.CommandResponse_STATUS_FAILED, Error: f.fail}, nil
	}
	return &driverv1.CommandResponse{Status: driverv1.CommandResponse_STATUS_DONE}, nil
}

type fakeSource struct {
	mu     sync.Mutex
	state  supervisor.State
	client driverv1.DriverClient
}

func (s *fakeSource) set(st supervisor.State) {
	s.mu.Lock()
	s.state = st
	s.mu.Unlock()
}

func (s *fakeSource) Statuses() []supervisor.Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	return []supervisor.Status{{ID: "d", State: s.state}}
}

func (s *fakeSource) Client(id string) (driverv1.DriverClient, bool) { return s.client, id == "d" }

func eventually(t *testing.T, what string, f func() bool) {
	t.Helper()
	for end := time.Now().Add(3 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if f() {
			return
		}
	}
	t.Fatalf("timed out waiting for %s", what)
}

func start(t *testing.T) (*Hub, *fakeDriver, *fakeSource) {
	drv := &fakeDriver{events: make(chan *driverv1.Event, 8)}
	src := &fakeSource{state: supervisor.StateReady, client: drv}
	h := New(src, nil)
	h.interval = 20 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go h.Run(ctx)
	eventually(t, "device discovery", func() bool { _, ok := h.Get("d/lamp"); return ok })
	return h, drv, src
}

func TestDiscoveryMergesInputsAndOutputs(t *testing.T) {
	h, _, _ := start(t)
	d, _ := h.Get("d/lamp")
	if len(d.IOs) != 2 || d.Name != "Lamp" || !d.Online {
		t.Fatalf("%+v", d)
	}
	if !d.IOs[0].Writable || d.IOs[0].Type != "toggle" {
		t.Fatalf("power should be one writable toggle: %+v", d.IOs[0])
	}
	if d.IOs[1].Writable || d.IOs[1].Type != "int" {
		t.Fatalf("lux should be read-only: %+v", d.IOs[1])
	}
}

func TestStateEventsUpdateCacheAndNotifySubscribers(t *testing.T) {
	h, drv, _ := start(t)
	ch, cancel := h.Subscribe()
	defer cancel()
	drv.events <- &driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: "lamp", IoId: "power", Value: "on"}
	select {
	case e := <-ch:
		if e.Kind != "state" || e.Device != "d/lamp" || e.IO != "power" || e.Value != "on" {
			t.Fatalf("%+v", e)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no event")
	}
	if d, _ := h.Get("d/lamp"); d.IOs[0].Value != "on" {
		t.Fatalf("cache not updated: %+v", d.IOs[0])
	}
	drv.events <- &driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: "ghost", IoId: "x", Value: "1"} // ignored
}

func TestMotionEventsUpdateInputAndNotifyEachTime(t *testing.T) {
	h, drv, _ := start(t)
	h.mu.Lock()
	h.devices["d/lamp"].IOs = append(h.devices["d/lamp"].IOs, IO{ID: "detection", Type: "text"})
	h.mu.Unlock()
	ch, cancel := h.Subscribe()
	defer cancel()
	for i := 0; i < 2; i++ {
		drv.events <- &driverv1.Event{Kind: driverv1.Event_KIND_MOTION, DeviceId: "lamp", IoId: "detection", Value: "person"}
		select {
		case e := <-ch:
			if e.Kind != "state" || e.Device != "d/lamp" || e.IO != "detection" || e.Value != "person" {
				t.Fatalf("%+v", e)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("no motion event")
		}
	}
	if d, _ := h.Get("d/lamp"); d.IOs[2].Value != "person" {
		t.Fatalf("cache not updated: %+v", d.IOs[2])
	}
}

func TestCommandValidationAndErrors(t *testing.T) {
	h, drv, _ := start(t)
	ctx := context.Background()
	if res, err := h.Command(ctx, "d/lamp", "power", "on", "alice"); err != nil || res != "done" {
		t.Fatalf("%q %v", res, err)
	}
	if len(drv.cmds) != 1 || drv.cmds[0].DeviceId != "lamp" || drv.cmds[0].User != "alice" || drv.cmds[0].Value != "on" {
		t.Fatalf("%+v", drv.cmds)
	}
	if _, err := h.Command(ctx, "d/nope", "power", "on", "u"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("%v", err)
	}
	if _, err := h.Command(ctx, "d/lamp", "nope", "on", "u"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("%v", err)
	}
	if _, err := h.Command(ctx, "d/lamp", "lux", "9", "u"); !errors.Is(err, ErrNotWritable) {
		t.Fatalf("read-only IO must refuse commands: %v", err)
	}
	drv.fail = "bulb broken"
	if _, err := h.Command(ctx, "d/lamp", "power", "on", "u"); err == nil || err.Error() != "bulb broken" {
		t.Fatalf("driver failure must surface: %v", err)
	}
}

func TestDriverGoingDownMarksDevicesOfflineAndBackOnline(t *testing.T) {
	h, _, src := start(t)
	ch, cancel := h.Subscribe()
	defer cancel()
	src.set(supervisor.StateFailed)
	eventually(t, "offline", func() bool { d, _ := h.Get("d/lamp"); return !d.Online })
	select {
	case e := <-ch:
		if e.Kind != "catalog" {
			t.Fatalf("%+v", e)
		}
	case <-time.After(time.Second):
		t.Fatal("no catalog event")
	}
	if _, err := h.Command(context.Background(), "d/lamp", "power", "on", "u"); !errors.Is(err, ErrOffline) {
		t.Fatalf("%v", err)
	}
	src.set(supervisor.StateReady)
	eventually(t, "online again", func() bool { d, _ := h.Get("d/lamp"); return d.Online })
}

func TestSlowSubscriberDoesNotBlockHub(t *testing.T) {
	h, drv, _ := start(t)
	_, cancel := h.Subscribe() // never read
	defer cancel()
	for i := 0; i < 200; i++ {
		drv.events <- &driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: "lamp", IoId: "power", Value: "on"}
	}
	eventually(t, "drain", func() bool { return len(drv.events) == 0 })
}

func (f *fakeDriver) subscriptions() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.subs
}

func TestEndedEventStreamIsReestablishedWhileDriverStaysReady(t *testing.T) {
	h, drv, _ := start(t)
	eventually(t, "first subscription", func() bool { return drv.subscriptions() == 1 })
	drv.events <- &driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: "lamp", IoId: "power", Value: "on"}
	eventually(t, "first event", func() bool { d, _ := h.Get("d/lamp"); return d.IOs[0].Value == "on" })

	drv.mu.Lock()
	ended := drv.events
	drv.events = make(chan *driverv1.Event, 8)
	drv.mu.Unlock()
	close(ended)
	eventually(t, "new subscription", func() bool { return drv.subscriptions() == 2 })
	if d, ok := h.Get("d/lamp"); !ok || !d.Online {
		t.Fatalf("device should stay available: %+v", d)
	}
	drv.events <- &driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: "lamp", IoId: "lux", Value: "42"}
	eventually(t, "event on new stream", func() bool { d, _ := h.Get("d/lamp"); return d.IOs[1].Value == "42" })
	time.Sleep(5 * h.interval)
	if n := drv.subscriptions(); n != 2 {
		t.Fatalf("a healthy stream must not be replaced: %d subscriptions", n)
	}
}

func TestFailingEventStreamBacksOffAndKeepsCommandsWorking(t *testing.T) {
	drv := &fakeDriver{subErr: errors.New("no stream")}
	h := New(&fakeSource{state: supervisor.StateReady, client: drv}, nil)
	h.interval = 20 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go h.Run(ctx)
	eventually(t, "retries", func() bool { return drv.subscriptions() >= 3 })
	time.Sleep(400 * time.Millisecond) // 20 intervals; doubling delays allow only a few more tries
	if n := drv.subscriptions(); n > 7 {
		t.Fatalf("retries must back off: %d", n)
	}
	if _, err := h.Command(ctx, "d/lamp", "power", "on", "u"); err != nil {
		t.Fatalf("commands must keep working: %v", err)
	}
}

func TestDriverWithoutEventsIsNotRetried(t *testing.T) {
	drv := &fakeDriver{subErr: status.Error(codes.Unimplemented, "no events")}
	h := New(&fakeSource{state: supervisor.StateReady, client: drv}, nil)
	h.interval = 10 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go h.Run(ctx)
	eventually(t, "subscription", func() bool { return drv.subscriptions() == 1 })
	time.Sleep(10 * h.interval)
	if n := drv.subscriptions(); n != 1 {
		t.Fatalf("unsupported events must not be retried: %d", n)
	}
}
