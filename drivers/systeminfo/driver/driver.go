// Package driver exposes read-only system telemetry as an IAUT device.
package driver

import (
	"context"
	"log/slog"
	"os"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
)

const deviceID = "system-info"

type driver struct {
	driverv1.UnimplementedDriverServer
	collector collector
	interval  time.Duration
}

// New returns a system telemetry driver.
func New() driverv1.DriverServer {
	return &driver{collector: collector{procRoot: "/proc", sysRoot: "/sys", diskPath: "/",
		cpu: &cpuSampler{}, queryGPU: gpuSource(os.Getenv("IAUT_GPU_METRICS_URL"))}, interval: 5 * time.Second}
}

func (d *driver) Init(context.Context, *driverv1.InitRequest) (*driverv1.InitResponse, error) {
	return &driverv1.InitResponse{Ok: true, Manifest: &driverv1.Manifest{
		Name: "System info", Version: "0.2.0", ApiVersion: "v1", Publisher: "IAUT",
		Capabilities: []driverv1.Capability{driverv1.Capability_CAPABILITY_DISCOVERY},
	}}, nil
}

func (d *driver) Health(context.Context, *driverv1.HealthRequest) (*driverv1.HealthResponse, error) {
	return &driverv1.HealthResponse{Status: driverv1.HealthResponse_STATUS_READY}, nil
}

var fields = []struct{ id, name string }{
	{"memory", "System memory (Linux/WSL)"},
	{"cpu_usage", "CPU usage (Linux/WSL)"},
	{"uptime", "Uptime (Linux/WSL)"},
	{"disk", "Disk space (Linux/WSL)"},
	{"cpu_temperature", "CPU temperature"},
	{"case_temperature", "Case / ambient temperature"},
	{"gpu_usage", "NVIDIA GPU usage"},
	{"gpu_temperature", "NVIDIA GPU temperature"},
	{"gpu_memory", "NVIDIA GPU memory"},
	{"gpu_power", "NVIDIA GPU power"},
	{"gpu_fan", "NVIDIA GPU fan speed"},
}

func (d *driver) Discover(ctx context.Context, _ *driverv1.DiscoverRequest) (*driverv1.DiscoverResponse, error) {
	values, problems := d.collector.sample(ctx)
	for id, err := range problems {
		slog.Warn("system info reading unavailable", "reading", id, "err", err)
	}
	device := &driverv1.Device{Id: deviceID, Name: "System info", Domain: "sensor", Icon: "monitor_heart"}
	for _, field := range fields {
		device.Inputs = append(device.Inputs, &driverv1.IO{Id: field.id, Name: field.name, Type: driverv1.IO_TYPE_TEXT, Value: values[field.id]})
	}
	return &driverv1.DiscoverResponse{Devices: []*driverv1.Device{device}}, nil
}

func (d *driver) Subscribe(_ *driverv1.SubscribeRequest, stream driverv1.Driver_SubscribeServer) error {
	ticker := time.NewTicker(d.interval)
	defer ticker.Stop()
	var previous map[string]string
	problemsBefore := map[string]string{}
	for {
		values, problems := d.collector.sample(stream.Context())
		for id, err := range problems {
			if problemsBefore[id] != err.Error() {
				slog.Warn("system info reading unavailable", "reading", id, "err", err)
			}
			problemsBefore[id] = err.Error()
		}
		for id := range problemsBefore {
			if _, failed := problems[id]; !failed {
				slog.Info("system info reading restored", "reading", id)
				delete(problemsBefore, id)
			}
		}
		for _, field := range fields {
			if previous != nil && previous[field.id] == values[field.id] {
				continue
			}
			if err := stream.Send(&driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: deviceID,
				IoId: field.id, Value: values[field.id], UnixMs: time.Now().UnixMilli()}); err != nil {
				return err
			}
		}
		previous = values
		select {
		case <-stream.Context().Done():
			return stream.Context().Err()
		case <-ticker.C:
		}
	}
}

func (d *driver) Command(_ context.Context, request *driverv1.CommandRequest) (*driverv1.CommandResponse, error) {
	return &driverv1.CommandResponse{CommandId: request.GetCommandId(), Status: driverv1.CommandResponse_STATUS_FAILED, Error: "system info is read-only"}, nil
}

func (d *driver) Shutdown(context.Context, *driverv1.ShutdownRequest) (*driverv1.ShutdownResponse, error) {
	return &driverv1.ShutdownResponse{Ok: true}, nil
}
