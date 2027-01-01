// A complete IAut driver for one pretend fan.
package main

import (
	"context"
	"log"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/pkg/driversdk"
)

type fan struct {
	driverv1.UnimplementedDriverServer
	events chan *driverv1.Event
}

func (f *fan) Init(context.Context, *driverv1.InitRequest) (*driverv1.InitResponse, error) {
	return &driverv1.InitResponse{Ok: true, Manifest: &driverv1.Manifest{Name: "Fan", Version: "0.1.0", ApiVersion: "v1"}}, nil
}

func (f *fan) Health(context.Context, *driverv1.HealthRequest) (*driverv1.HealthResponse, error) {
	return &driverv1.HealthResponse{Status: driverv1.HealthResponse_STATUS_READY}, nil
}

// What the device can do. IAut makes the card, the permissions and the automation blocks from this.
func (f *fan) Discover(context.Context, *driverv1.DiscoverRequest) (*driverv1.DiscoverResponse, error) {
	power := []*driverv1.IO{{Id: "power", Name: "Power", Type: driverv1.IO_TYPE_TOGGLE, Value: "off",
		AiSecurityLevel: driverv1.IO_AI_SECURITY_LEVEL_LOW}}
	return &driverv1.DiscoverResponse{Devices: []*driverv1.Device{
		{Id: "fan-1", Name: "Fan", Domain: "fan", Inputs: power, Outputs: power}}}, nil
}

func (f *fan) Command(_ context.Context, r *driverv1.CommandRequest) (*driverv1.CommandResponse, error) {
	if r.DeviceId != "fan-1" || r.IoId != "power" {
		return &driverv1.CommandResponse{CommandId: r.CommandId, Status: driverv1.CommandResponse_STATUS_FAILED, Error: "unknown device"}, nil
	}
	// Talk to the real fan here, then report what it did.
	f.events <- &driverv1.Event{Kind: driverv1.Event_KIND_STATE, DeviceId: r.DeviceId, IoId: r.IoId, Value: r.Value}
	return &driverv1.CommandResponse{CommandId: r.CommandId, Status: driverv1.CommandResponse_STATUS_DONE}, nil
}

func (f *fan) Subscribe(_ *driverv1.SubscribeRequest, stream driverv1.Driver_SubscribeServer) error {
	for {
		select {
		case <-stream.Context().Done():
			return nil
		case event := <-f.events:
			if err := stream.Send(event); err != nil {
				return err
			}
		}
	}
}

func (f *fan) Shutdown(context.Context, *driverv1.ShutdownRequest) (*driverv1.ShutdownResponse, error) {
	return &driverv1.ShutdownResponse{Ok: true}, nil
}

func main() {
	if err := driversdk.Serve(&fan{events: make(chan *driverv1.Event, 16)}); err != nil {
		log.Fatal(err)
	}
}
