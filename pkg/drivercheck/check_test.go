package drivercheck

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"google.golang.org/grpc"
)

type fakeStream struct {
	grpc.ClientStream
	ctx    context.Context
	events <-chan *driverv1.Event
}

func (s *fakeStream) Recv() (*driverv1.Event, error) {
	select {
	case event := <-s.events:
		return event, nil
	case <-s.ctx.Done():
		return nil, s.ctx.Err()
	}
}

type fakeDriver struct {
	driverv1.DriverClient
	devices  []*driverv1.Device
	events   chan *driverv1.Event
	status   driverv1.CommandResponse_Status
	noEvent  bool
	badOK    bool
	backups  int
	commands int
}

func newFake() *fakeDriver {
	return &fakeDriver{
		devices: []*driverv1.Device{{Id: "lamp", Name: "Lamp", Domain: "light",
			Outputs: []*driverv1.IO{{Id: "power", Type: driverv1.IO_TYPE_TOGGLE}}}},
		events: make(chan *driverv1.Event, 4), status: driverv1.CommandResponse_STATUS_DONE,
	}
}

func (f *fakeDriver) Health(context.Context, *driverv1.HealthRequest, ...grpc.CallOption) (*driverv1.HealthResponse, error) {
	return &driverv1.HealthResponse{Status: driverv1.HealthResponse_STATUS_READY}, nil
}

func (f *fakeDriver) Discover(context.Context, *driverv1.DiscoverRequest, ...grpc.CallOption) (*driverv1.DiscoverResponse, error) {
	return &driverv1.DiscoverResponse{Devices: f.devices}, nil
}

func (f *fakeDriver) Subscribe(ctx context.Context, _ *driverv1.SubscribeRequest, _ ...grpc.CallOption) (grpc.ServerStreamingClient[driverv1.Event], error) {
	return &fakeStream{ctx: ctx, events: f.events}, nil
}

func (f *fakeDriver) Command(_ context.Context, req *driverv1.CommandRequest, _ ...grpc.CallOption) (*driverv1.CommandResponse, error) {
	f.commands++
	if req.GetCommandId() == "drivercheck-invalid" {
		if f.badOK {
			return &driverv1.CommandResponse{CommandId: req.GetCommandId(), Status: driverv1.CommandResponse_STATUS_DONE}, nil
		}
		return &driverv1.CommandResponse{CommandId: req.GetCommandId(), Status: driverv1.CommandResponse_STATUS_FAILED, Error: "unknown device"}, nil
	}
	if !f.noEvent {
		f.events <- &driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: "other", IoId: req.GetIoId(), Value: req.GetValue()}
		f.events <- &driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: req.GetDeviceId(), IoId: req.GetIoId(), Value: req.GetValue()}
	}
	return &driverv1.CommandResponse{CommandId: req.GetCommandId(), Status: f.status}, nil
}

func (f *fakeDriver) PrepareBackup(context.Context, *driverv1.PrepareBackupRequest, ...grpc.CallOption) (*driverv1.PrepareBackupResponse, error) {
	f.backups++
	return &driverv1.PrepareBackupResponse{Ok: true}, nil
}

func TestCheckValidatesDriverAndBackup(t *testing.T) {
	driver := newFake()
	manifest := &driverv1.Manifest{Name: "test", Version: "1", ApiVersion: "v1", Capabilities: []driverv1.Capability{driverv1.Capability_CAPABILITY_BACKUP}}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := Check(ctx, driver, manifest, Command{DeviceID: "lamp", IOID: "power", Value: "on"}, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	if driver.commands != 2 || driver.backups != 1 {
		t.Fatalf("commands=%d backups=%d", driver.commands, driver.backups)
	}
}

func TestCheckRejectsContractViolations(t *testing.T) {
	for name, modify := range map[string]func(*fakeDriver){
		"missing output":     func(d *fakeDriver) { d.devices[0].Outputs = nil },
		"duplicate devices":  func(d *fakeDriver) { d.devices = append(d.devices, d.devices[0]) },
		"duplicate outputs":  func(d *fakeDriver) { d.devices[0].Outputs = append(d.devices[0].Outputs, d.devices[0].Outputs[0]) },
		"unknown type":       func(d *fakeDriver) { d.devices[0].Outputs[0].Type = 999 },
		"unspecified status": func(d *fakeDriver) { d.status = driverv1.CommandResponse_STATUS_UNSPECIFIED },
		"invalid accepted":   func(d *fakeDriver) { d.badOK = true },
	} {
		t.Run(name, func(t *testing.T) {
			driver := newFake()
			modify(driver)
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			err := Check(ctx, driver, &driverv1.Manifest{Name: "test", Version: "1", ApiVersion: "v1"},
				Command{DeviceID: "lamp", IOID: "power", Value: "on"}, "")
			if err == nil {
				t.Fatal("invalid driver accepted")
			}
		})
	}
}

func TestCheckRequiresMatchingEventAndHonorsCancellation(t *testing.T) {
	driver := newFake()
	driver.noEvent = true
	driver.events <- &driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: "other", IoId: "power", Value: "on"}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	err := Check(ctx, driver, &driverv1.Manifest{Name: "test", Version: "1", ApiVersion: "v1"},
		Command{DeviceID: "lamp", IOID: "power", Value: "on"}, "")
	if !errors.Is(err, context.DeadlineExceeded) || !strings.Contains(err.Error(), "matching state event") {
		t.Fatalf("expected event timeout, got %v", err)
	}
}

func TestCheckValidatesBackupDirectoryBeforeSendingCommand(t *testing.T) {
	driver := newFake()
	manifest := &driverv1.Manifest{Name: "test", Version: "1", ApiVersion: "v1", Capabilities: []driverv1.Capability{driverv1.Capability_CAPABILITY_BACKUP}}
	err := Check(context.Background(), driver, manifest, Command{DeviceID: "lamp", IOID: "power", Value: "on"}, "")
	if err == nil || driver.commands != 0 {
		t.Fatalf("backup validation: commands=%d err=%v", driver.commands, err)
	}
}
