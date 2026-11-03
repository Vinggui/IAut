package drivers

import (
	"context"
	"fmt"

	"github.com/Vinggui/iaut-center/internal/db"
	pb "github.com/Vinggui/iaut-center/internal/drivers/driverpc"
	log "github.com/sirupsen/logrus"
)

// *********************************
//   CENTER API SERVICE FUNCTIONS
// *********************************

/* serverDrivers is used to implement RPC service for drivers interecting with
the center.
*/
type serverDrivers struct {
	pb.UnimplementedCenterAPIServer
}

//SetDevice create or update a device from a driver call
func (s *serverDrivers) Report(ctx context.Context, rep *pb.ReportMessage) (*pb.Result, error) {
	res := &pb.Result{Status: false}
	driverHandler, err := getDriver(rep.GetCredential())
	if err != nil {
		return res, err
	}

	dev := getDevice(string(rep.GetCredential().GetDriverID()), string(rep.GetDeviceCode()))
	if dev == nil {
		return res, errDeviceCode
	}

	//Find output
	var output *IO
	for _, output = range dev.Outputs {
		if output.Code == string(rep.GetOutputCode()) {
			if !validateRange(output.Type, rep.GetValue(), output.Ranges) {
				return res, ErrInvalidIORange
			}
			break
		}
	}
	if output == nil {
		return res, ErrInvalidIOCode
	}

	//Everything ok, save report...
	reportDoc := &Report{
		DriverID:   driverHandler.DriverID,
		DeviceCode: dev.Code,
		Code:       output.Code,
		Value:      rep.GetValue(),
	}

	_, err = db.ReportOutput(dev.ID, reportDoc)
	if err != nil {
		return res, err
	}

	res.Status = true
	// log.Infof("Report from output \"%s\"", rep.Value)
	return res, nil
}

//SetDevice create or update a device from a driver call
func (s *serverDrivers) SetDevice(ctx context.Context, dev *pb.Device) (*pb.Result, error) {
	res := &pb.Result{Status: false}
	driverHandler, err := getDriver(dev.GetCredential())
	if err != nil {
		return res, err
	}
	if err := saveDevice(dev, driverHandler); err != nil {
		return res, err
	}
	res.Status = true
	log.Infof("Device \"%s\" updated by {%s}", dev.GetName(), driverHandler.Name)
	return res, nil
}

//GetDevice return all devices from a driver call, but only of that driver.
func (s *serverDrivers) GetDevices(cred *pb.Credential, stream pb.CenterAPI_GetDevicesServer) error {
	_, err := getDriver(cred)
	if err != nil {
		return err
	}

	//Search for this device in local database
	//Start with building our selector
	selector := &db.OpAnd{}
	selector.Add(&QueryByDriver{Value: string(cred.GetDriverID())})
	query := db.CreateQueryObj(selector, nil)

	var result []*pb.Device
	db.Find(db.DevicesDB, query, func(docs db.DocList) {
		for docs.Next() {
			doc := &Device{}
			if err := docs.ScanDoc(doc); err != nil {
				log.Fatal(err)
			}
			result = append(result, doc.ToPB())
		}
	})

	for _, dev := range result {
		if err := stream.Send(dev); err != nil {
			return err
		}
	}

	return nil
}

//DeleteDevice deletes a device from a driver call
func (s *serverDrivers) DeleteDevice(ctx context.Context, dev *pb.Device) (*pb.Result, error) {
	res := &pb.Result{Status: false}
	driverHandler, err := getDriver(dev.GetCredential())
	if err != nil {
		return res, err
	}

	err = deleteDevice(dev)
	if err != nil {
		return res, err
	}

	res.Status = true
	log.Infof("Device \"%s\" deleted by {%s}", dev.GetName(), driverHandler.Name)
	return res, nil
}

//PollRequest opens the connection to the server to send requests to a driver
func (s *serverDrivers) PollRequest(cred *pb.Credential, stream pb.CenterAPI_PollRequestServer) error {
	driverHandler, err := getDriver(cred)
	if err != nil {
		return err
	}

	//For drivers that do not keep process running... give it a timeout
	timeoutCtx := stream.Context()
	if !driverHandler.KeepProcess {
		var cancel context.CancelFunc
		timeoutCtx, cancel = context.WithTimeout(stream.Context(), driverAckMsgTimeout)
		defer cancel()
	}

	for {
		select {
		case <-timeoutCtx.Done():
			return ErrDriverTimeout
		case res := <-driverHandler.connection:
			fmt.Println("Msg Mandada!!!")
			//Driver received this message
			err = stream.Send(res)
			if err != nil {
				return err
			}
		}
	}
}

//Confirm sets an input as executed by the driver
func (s *serverDrivers) Confirm(ctx context.Context, confirm *pb.Confirmation) (*pb.Result, error) {
	res := &pb.Result{Status: false}
	_, err := getDriver(confirm.GetCredential())
	if err != nil {
		return res, err
	}

	err = saveInputConfirmation(confirm, true)
	if err != nil {
		return res, err
	}

	res.Status = true
	// log.Infof("Device \"%s\" deleted by {%s}", dev.GetName(), driverHandler.Name)
	return res, nil
}

// *********************************
//     LOGGER SERVICE FUNCTIONS
// *********************************

// serverLogger is used to implement RPC service for drivers using logger.
type serverLogger struct {
	pb.UnimplementedLoggerServer
}

//Info implements logger.Info for drivers
func (s *serverLogger) Info(ctx context.Context, in *pb.LogRequest) (*pb.Result, error) {
	res := &pb.Result{Status: false}
	driverHandler, err := getDriver(in.GetCredential())
	if err != nil {
		return res, err
	}
	log.Infof("{%s} %s", driverHandler.Name, in.GetMessage())
	res.Status = true
	return res, nil
}

//Warn implements logger.Warn for drivers
func (s *serverLogger) Warn(ctx context.Context, in *pb.LogRequest) (*pb.Result, error) {
	res := &pb.Result{Status: false}
	driverHandler, err := getDriver(in.GetCredential())
	if err != nil {
		return res, err
	}
	log.Warnf("{%s} %s", driverHandler.Name, in.GetMessage())
	res.Status = true
	return res, nil
}

//Error implements logger.Error for drivers
func (s *serverLogger) Error(ctx context.Context, in *pb.LogRequest) (*pb.Result, error) {
	res := &pb.Result{Status: false}
	driverHandler, err := getDriver(in.GetCredential())
	if err != nil {
		return res, err
	}

	log.Errorf("{%s} %s", driverHandler.Name, in.GetMessage())
	res.Status = true
	return res, nil
}
