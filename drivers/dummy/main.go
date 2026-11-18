// Command dummy is the reference/simulator driver used by tests and as an SDK template.
package main

import (
	"context"
	"log/slog"
	"os"
	"sync"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/pkg/driversdk"
)

type dummy struct {
	driverv1.UnimplementedDriverServer
	mu      sync.Mutex
	state   map[string]string
	events  chan *driverv1.Event
	dataDir string
}

func newDummy() *dummy {
	return &dummy{state: map[string]string{"switch": "off"}, events: make(chan *driverv1.Event, 16)}
}

func (d *dummy) device() *driverv1.Device {
	d.mu.Lock()
	defer d.mu.Unlock()
	return &driverv1.Device{
		Id: "dummy-1", Name: "Dummy lamp", Domain: "light", Icon: "lightbulb",
		Inputs:  []*driverv1.IO{{Id: "switch", Name: "Power", Type: driverv1.IO_TYPE_TOGGLE, Value: d.state["switch"]}},
		Outputs: []*driverv1.IO{{Id: "switch", Name: "Power", Type: driverv1.IO_TYPE_TOGGLE, Value: d.state["switch"], AiSecurityLevel: driverv1.IO_AI_SECURITY_LEVEL_LOW, AiSequenceMinGapMs: 500}},
	}
}

func (d *dummy) Init(_ context.Context, r *driverv1.InitRequest) (*driverv1.InitResponse, error) {
	d.dataDir = r.GetDataDir()
	return &driverv1.InitResponse{Ok: true, Manifest: &driverv1.Manifest{
		Name: "dummy", Version: "0.1.0", ApiVersion: "v1", Publisher: "local",
		Capabilities: []driverv1.Capability{driverv1.Capability_CAPABILITY_DISCOVERY, driverv1.Capability_CAPABILITY_BACKUP},
	}}, nil
}

func (d *dummy) Health(context.Context, *driverv1.HealthRequest) (*driverv1.HealthResponse, error) {
	return &driverv1.HealthResponse{Status: driverv1.HealthResponse_STATUS_READY}, nil
}

func (d *dummy) Discover(context.Context, *driverv1.DiscoverRequest) (*driverv1.DiscoverResponse, error) {
	return &driverv1.DiscoverResponse{Devices: []*driverv1.Device{d.device()}}, nil
}

func (d *dummy) Command(_ context.Context, r *driverv1.CommandRequest) (*driverv1.CommandResponse, error) {
	if r.GetDeviceId() != "dummy-1" || r.GetIoId() != "switch" || (r.GetValue() != "on" && r.GetValue() != "off") {
		return &driverv1.CommandResponse{CommandId: r.GetCommandId(), Status: driverv1.CommandResponse_STATUS_FAILED, Error: "unknown device/io/value"}, nil
	}
	d.mu.Lock()
	d.state["switch"] = r.GetValue()
	d.mu.Unlock()
	select {
	case d.events <- &driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: "dummy-1", IoId: "switch", Value: r.GetValue(), UnixMs: time.Now().UnixMilli()}:
	default:
	}
	return &driverv1.CommandResponse{CommandId: r.GetCommandId(), Status: driverv1.CommandResponse_STATUS_DONE}, nil
}

func (d *dummy) Subscribe(_ *driverv1.SubscribeRequest, s driverv1.Driver_SubscribeServer) error {
	for {
		select {
		case <-s.Context().Done():
			return nil
		case ev := <-d.events:
			if err := s.Send(ev); err != nil {
				return err
			}
		}
	}
}

func (d *dummy) PrepareBackup(_ context.Context, r *driverv1.PrepareBackupRequest) (*driverv1.PrepareBackupResponse, error) {
	if r.GetTargetDir() == "" {
		return &driverv1.PrepareBackupResponse{Ok: false, Error: "target_dir required"}, nil
	}
	d.mu.Lock()
	data := []byte(`{"switch":"` + d.state["switch"] + `"}`)
	d.mu.Unlock()
	if err := os.WriteFile(r.GetTargetDir()+"/dummy-state.json", data, 0o600); err != nil {
		return &driverv1.PrepareBackupResponse{Ok: false, Error: err.Error()}, nil
	}
	return &driverv1.PrepareBackupResponse{Ok: true}, nil
}

func (d *dummy) Shutdown(_ context.Context, r *driverv1.ShutdownRequest) (*driverv1.ShutdownResponse, error) {
	slog.Info("dummy shutting down", "reason", r.GetReason())
	if d.dataDir != "" {
		_ = os.WriteFile(d.dataDir+"/closed", []byte(r.GetReason()), 0o600)
	}
	return &driverv1.ShutdownResponse{Ok: true}, nil
}

func main() {
	if err := driversdk.Serve(newDummy()); err != nil {
		slog.Error("dummy driver failed", "err", err)
		os.Exit(1)
	}
}
