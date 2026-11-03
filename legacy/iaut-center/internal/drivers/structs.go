package drivers

import (
	"context"
	"time"

	"github.com/Vinggui/iaut-center/internal/db"
	pb "github.com/Vinggui/iaut-center/internal/drivers/driverpc"
	"github.com/Vinggui/iaut-center/internal/fdb"
	"github.com/Vinggui/iaut-center/internal/signals"
)

//Private variables
var (
	driverAckMsgTimeout = time.Second * 5
)

/*
Driver stores the driver properties.
*/
type Driver struct {
	db.LocalDBFields
	fdb.ForeignDBFields
	DriverID    string `json:"driverID"`
	Address     string `json:"address"`
	InstallType string `json:"installType"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	KeepProcess bool   `json:"keepProcess"`
	folder      string
	connection  chan *pb.Request
	token       string
}

/*Validate returns true if the given token is the correct
 */
func (d *Driver) Validate(token string) bool {
	return d.token == token
}

/*Request sends a message to the driver
 */
func (d *Driver) Request(command *pb.Request) error {
	//try a first transmission
	select {
	case d.connection <- command:
		return nil
	default:
	}

	//Try to start if the dirver is a non keep process type
	if !d.KeepProcess {
		runDriver(d)
	} else {
		return ErrDriverNotConnected
	}

	// Set a timeout for the driver to get this request
	localCtx, cancel := context.WithTimeout(signals.GetContext(), driverAckMsgTimeout)
	defer cancel()

	select {
	case d.connection <- command:
		return nil
	case <-localCtx.Done():
		return ErrDriverTimeout
	}

}

/*Device holds the fields of a device in the system
 */
type Device struct {
	db.LocalDBFields
	fdb.ForeignDBFields
	ID           string `json:"identification"`
	Code         string `json:"code"`
	Address      string `json:"address"`
	Name         string `json:"name"`
	Presentation string `json:"presentation"` //User may modify this field
	Icon         string `json:"icon"`
	DriverID     string `json:"driverID"`
	Inputs       []*IO  `json:"inputs"`
	Outputs      []*IO  `json:"outputs"`
}

/*ToPB Returns the proto structure in use for this system
 */
func (d *Device) ToPB() *pb.Device {
	pbInputs := []*pb.IO{}
	for _, in := range d.Inputs {
		pbInput := &pb.IO{
			Type:   in.Type,
			Code:   []byte(in.Code),
			Name:   in.Name,
			Value:  in.Value,
			Ranges: in.Ranges,
		}
		pbInputs = append(pbInputs, pbInput)
	}

	pbOutputs := []*pb.IO{}
	for _, out := range d.Outputs {
		pbInput := &pb.IO{
			Type:   out.Type,
			Code:   []byte(out.Code),
			Name:   out.Name,
			Value:  out.Value,
			Ranges: out.Ranges,
		}
		pbOutputs = append(pbOutputs, pbInput)

	}

	dev := &pb.Device{
		Code:    []byte(d.Code),
		Address: []byte(d.Address),
		Name:    d.Name,
		Icon:    d.Icon,
		Inputs:  pbInputs,
		Outputs: pbOutputs,
	}

	return dev
}

/*IO holds the fields of an IO of a device in the system
 */
type IO struct {
	db.LocalDBFields
	fdb.ForeignDBFields
	// DeviceCode     string        `json:"deviceID"` //Support for SQL DBs
	Type         pb.IO_IOTypes `json:"type"`
	Code         string        `json:"code"`
	Name         string        `json:"name"`
	Presentation string        `json:"presentation"` //User may modify this field
	Value        string        `json:"value"`
	Executed     bool          `json:"executed"`
	Ranges       []string      `json:"ranges"`
}

/*Report saves the output reports made by drivers
 */
type Report struct {
	db.LocalDBFields
	fdb.ForeignDBFields
	DriverID   string `json:"driverID"`
	DeviceCode string `json:"deviceCode"`
	Code       string `json:"code"`
	Value      string `json:"value"`
}

//Structs used for this module query within local DB

/*QueryByDriver holds the struct to find in database by the driverID
 */
type QueryByDriver struct {
	Value string `json:"driverID"`
}

/*QueryByDevice holds the struct to find in database by the deviceCode
 */
type QueryByDevice struct {
	Value string `json:"deviceCode"`
}

/*QueryByCode holds the struct to find in database by the driverID
 */
type QueryByCode struct {
	Value string `json:"code"`
}

/*QueryByAddress holds the struct to find in database by the driverID
 */
type QueryByAddress struct {
	Value string `json:"address"`
}
