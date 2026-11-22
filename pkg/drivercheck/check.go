// Package drivercheck checks a running, initialized IAUT driver against the v1 protocol.
package drivercheck

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
)

// Command identifies a test output and a value that the driver must report.
type Command struct {
	DeviceID string
	IOID     string
	Value    string
}

// Check exercises discovery, commands, events, and, when declared, backup.
// The driver must already be initialized and ready. It sends a real command and
// may change a device's state; use a simulator or a device safe for testing.
// backupDir must be an existing, empty directory. Check does not stop the driver.
func Check(ctx context.Context, client driverv1.DriverClient, manifest *driverv1.Manifest, command Command, backupDir string) error {
	if client == nil || manifest == nil {
		return errors.New("driver client and manifest are required")
	}
	if strings.TrimSpace(command.DeviceID) == "" || strings.TrimSpace(command.IOID) == "" {
		return errors.New("test device and output IDs are required")
	}
	if manifest.GetName() == "" || manifest.GetVersion() == "" || manifest.GetApiVersion() != "v1" {
		return errors.New("manifest requires a name, version and v1 API version")
	}
	hasBackup := false
	for _, capability := range manifest.GetCapabilities() {
		hasBackup = hasBackup || capability == driverv1.Capability_CAPABILITY_BACKUP
	}
	if hasBackup {
		if backupDir == "" {
			return errors.New("backup directory is required for a backup-capable driver")
		}
		info, err := os.Stat(backupDir)
		if err != nil {
			return fmt.Errorf("backup directory: %w", err)
		}
		if !info.IsDir() {
			return errors.New("backup directory is not a directory")
		}
	}
	health, err := client.Health(ctx, &driverv1.HealthRequest{})
	if err != nil {
		return fmt.Errorf("health: %w", err)
	}
	if health.GetStatus() != driverv1.HealthResponse_STATUS_READY {
		return fmt.Errorf("health: driver is not ready (%s)", health.GetStatus())
	}
	discovered, err := client.Discover(ctx, &driverv1.DiscoverRequest{})
	if err != nil {
		return fmt.Errorf("discover: %w", err)
	}
	ids := make(map[string]bool)
	found := false
	for _, dev := range discovered.GetDevices() {
		if dev.GetId() == "" || dev.GetName() == "" || dev.GetDomain() == "" {
			return errors.New("discover: every device needs an ID, name and domain")
		}
		if ids[dev.GetId()] {
			return fmt.Errorf("discover: duplicate device ID %q", dev.GetId())
		}
		ids[dev.GetId()] = true
		for _, ios := range [][]*driverv1.IO{dev.GetInputs(), dev.GetOutputs()} {
			seen := make(map[string]bool)
			for _, io := range ios {
				if io.GetId() == "" || io.GetType() == driverv1.IO_TYPE_UNSPECIFIED {
					return fmt.Errorf("discover: device %q has an IO without an ID or type", dev.GetId())
				}
				if _, ok := driverv1.IO_Type_name[int32(io.GetType())]; !ok {
					return fmt.Errorf("discover: device %q IO %q has an unknown type", dev.GetId(), io.GetId())
				}
				if seen[io.GetId()] {
					return fmt.Errorf("discover: duplicate IO %q on device %q", io.GetId(), dev.GetId())
				}
				seen[io.GetId()] = true
			}
		}
		if dev.GetId() == command.DeviceID {
			for _, io := range dev.GetOutputs() {
				found = found || io.GetId() == command.IOID
			}
		}
	}
	if !found {
		return fmt.Errorf("discover: test output %s/%s not found", command.DeviceID, command.IOID)
	}

	streamCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	stream, err := client.Subscribe(streamCtx, &driverv1.SubscribeRequest{})
	if err != nil {
		return fmt.Errorf("subscribe: %w", err)
	}
	response, err := client.Command(ctx, &driverv1.CommandRequest{CommandId: "drivercheck-valid", DeviceId: command.DeviceID, IoId: command.IOID, Value: command.Value})
	if err != nil {
		return fmt.Errorf("command: %w", err)
	}
	if response.GetCommandId() != "drivercheck-valid" ||
		(response.GetStatus() != driverv1.CommandResponse_STATUS_ACCEPTED && response.GetStatus() != driverv1.CommandResponse_STATUS_DONE) {
		return fmt.Errorf("command was not accepted: status=%s error=%q", response.GetStatus(), response.GetError())
	}
	for {
		event, err := stream.Recv()
		if err != nil {
			return fmt.Errorf("waiting for matching state event: %w", err)
		}
		if event.GetKind() == driverv1.Event_KIND_STATE && event.GetDeviceId() == command.DeviceID &&
			event.GetIoId() == command.IOID && event.GetValue() == command.Value {
			break
		}
	}
	missing := "drivercheck-nonexistent"
	for ids[missing] {
		missing += "-"
	}
	bad, err := client.Command(ctx, &driverv1.CommandRequest{CommandId: "drivercheck-invalid", DeviceId: missing, IoId: command.IOID, Value: command.Value})
	if err != nil {
		return fmt.Errorf("invalid command: %w", err)
	}
	if bad.GetCommandId() != "drivercheck-invalid" || bad.GetStatus() != driverv1.CommandResponse_STATUS_FAILED || bad.GetError() == "" {
		return errors.New("invalid command must return its ID, failed status and an error")
	}
	if hasBackup {
		resp, err := client.PrepareBackup(ctx, &driverv1.PrepareBackupRequest{TargetDir: backupDir})
		if err != nil {
			return fmt.Errorf("prepare backup: %w", err)
		}
		if !resp.GetOk() {
			return fmt.Errorf("prepare backup failed: %s", resp.GetError())
		}
	}
	return nil
}

// DefaultTimeout bounds an entire check, including waiting for the state event.
const DefaultTimeout = 20 * time.Second
