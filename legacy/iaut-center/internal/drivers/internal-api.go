package drivers

import (
	pb "github.com/Vinggui/iaut-center/internal/drivers/driverpc"
	"github.com/Vinggui/iaut-center/internal/msgs"
	log "github.com/sirupsen/logrus"
)

//Private variables
// var ()

/*
Post send an inputID to the device's driver with the command and value to be executed.
*/
func Post(input *msgs.DeviceInput) error {
	d, err := GetHandler(input.DriverID)
	if err != nil {
		log.Error(err)
		return err
	}

	dev := getDevice(input.DriverID, input.DeviceCode)
	if dev == nil {
		return errDeviceCode
	}

	//Find in
	var in *IO
	for _, in = range dev.Inputs {
		if in.Code == input.InputCode {
			if !validateRange(in.Type, input.Value, in.Ranges) {
				return ErrInvalidIORange
			}
			break
		}
	}
	if in == nil {
		return ErrInvalidIOCode
	}

	//Convert to protobuf struct
	pbMsg := &pb.Request{
		Type: pb.Request_INPUT,
		Input: &pb.InputCommand{
			UserName:     input.UserName,
			DeviceAddres: []byte(input.DeviceAddres),
			DeviceCode:   []byte(input.DeviceCode),
			InputCode:    []byte(input.InputCode),
			Value:        input.Value,
		},
	}
	return d.Request(pbMsg)
}

/*GetHandler search for a specific driveID input and returns its handler.
 */
func GetHandler(driverID string) (*Driver, error) {
	handler, ok := driversMap[driverID]
	if !ok {
		return nil, ErrDriverNotFound
	}
	return handler, nil
}
