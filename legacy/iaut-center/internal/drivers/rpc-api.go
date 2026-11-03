package drivers

import (
	"errors"
	"net"

	pb "github.com/Vinggui/iaut-center/internal/drivers/driverpc"
	log "github.com/sirupsen/logrus"
	"google.golang.org/grpc"
)

//Private variables
var (
	port = ":50042"

	grpcServer *grpc.Server
)

//Errors
var (
	errInvalidToken       = errors.New("Invalid token for given driver")
	errDeviceCode         = errors.New("Invalid device code")
	errDeviceDontExist    = errors.New("Device does not exist")
	ErrInvalidAddress     = errors.New("Invalid device address")
	errIcon               = errors.New("Invalid icon for device")
	errInput              = errors.New("Invalid input for device")
	errOutput             = errors.New("Invalid output for device")
	ErrInvalidName        = errors.New("IO has invalid name")
	ErrInvalidIOCode      = errors.New("IO has invalid code")
	ErrInvalidIOType      = errors.New("IO has invalid type")
	ErrInvalidIOValue     = errors.New("IO has invalid value for its type")
	ErrInvalidIORange     = errors.New("IO has invalid value for its given ranges")
	ErrDuplicatedDocs     = errors.New("Database contains duplicated documents")
	ErrDriverNotConnected = errors.New("Driver is not connected")
	ErrDriverTimeout      = errors.New("Driver exceeded timeout to receive the request")
)

func runExternalAPI() {
	lis, err := net.Listen("tcp", port)
	if err != nil {
		log.Fatalf("failed to listen: %v", err)
	}
	grpcServer = grpc.NewServer()

	pb.RegisterLoggerServer(grpcServer, &serverLogger{})
	pb.RegisterCenterAPIServer(grpcServer, &serverDrivers{})

	go func() {
		if err := grpcServer.Serve(lis); err != nil {
			log.Fatalf("failed to serve: %v", err)
		}
	}()
}
