// Package drivertest is the conformance suite every IAUT driver must pass.
package drivertest

import (
	"context"
	"testing"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
)

// Case is a command the driver must accept, with the value the device must report afterwards.
type Case struct {
	DeviceID, IOID, Value string
}

// Run exercises the driver contract against c. The driver must expose at least one
// device that accepts good. It ends by calling Shutdown, so the driver stops.
func Run(t *testing.T, c driverv1.DriverClient, good Case) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	init, err := c.Init(ctx, &driverv1.InitRequest{KernelApiVersion: "v1", DriverId: "conformance", DataDir: t.TempDir()})
	if err != nil || !init.GetOk() {
		t.Fatalf("Init failed: %v %v", err, init.GetError())
	}
	m := init.GetManifest()
	if m.GetName() == "" || m.GetVersion() == "" || m.GetApiVersion() != "v1" {
		t.Fatalf("invalid manifest: %v", m)
	}

	h, err := c.Health(ctx, &driverv1.HealthRequest{})
	if err != nil || h.GetStatus() != driverv1.HealthResponse_STATUS_READY {
		t.Fatalf("driver not ready: %v %v", err, h)
	}

	d, err := c.Discover(ctx, &driverv1.DiscoverRequest{})
	if err != nil || len(d.GetDevices()) == 0 {
		t.Fatalf("Discover: %v %v", err, d)
	}
	for _, dev := range d.GetDevices() {
		if dev.GetId() == "" || dev.GetName() == "" || dev.GetDomain() == "" {
			t.Errorf("device missing id/name/domain: %v", dev)
		}
		for _, io := range append(append([]*driverv1.IO{}, dev.GetInputs()...), dev.GetOutputs()...) {
			if io.GetId() == "" || io.GetType() == driverv1.IO_TYPE_UNSPECIFIED {
				t.Errorf("invalid IO on %s: %v", dev.GetId(), io)
			}
		}
	}

	sub, err := c.Subscribe(ctx, &driverv1.SubscribeRequest{})
	if err != nil {
		t.Fatalf("Subscribe: %v", err)
	}

	r, err := c.Command(ctx, &driverv1.CommandRequest{CommandId: "c1", DeviceId: good.DeviceID, IoId: good.IOID, Value: good.Value})
	if err != nil || r.GetCommandId() != "c1" || r.GetStatus() == driverv1.CommandResponse_STATUS_FAILED {
		t.Fatalf("good command rejected: %v %v", err, r)
	}
	ev, err := sub.Recv()
	if err != nil || ev.GetKind() != driverv1.Event_KIND_STATE || ev.GetValue() != good.Value {
		t.Errorf("expected state event with value %q, got %v %v", good.Value, ev, err)
	}

	bad, err := c.Command(ctx, &driverv1.CommandRequest{CommandId: "c2", DeviceId: "nope", IoId: "nope", Value: "x"})
	if err != nil || bad.GetStatus() != driverv1.CommandResponse_STATUS_FAILED || bad.GetError() == "" {
		t.Errorf("bad command must fail with an error message: %v %v", err, bad)
	}

	if hasBackup(m) {
		pb, err := c.PrepareBackup(ctx, &driverv1.PrepareBackupRequest{TargetDir: t.TempDir()})
		if err != nil || !pb.GetOk() {
			t.Errorf("PrepareBackup: %v %v", err, pb)
		}
	}

	sd, err := c.Shutdown(ctx, &driverv1.ShutdownRequest{Reason: "conformance", DeadlineUnixMs: time.Now().Add(5 * time.Second).UnixMilli()})
	if err != nil || !sd.GetOk() {
		t.Errorf("Shutdown: %v %v", err, sd)
	}
}

func hasBackup(m *driverv1.Manifest) bool {
	for _, c := range m.GetCapabilities() {
		if c == driverv1.Capability_CAPABILITY_BACKUP {
			return true
		}
	}
	return false
}
