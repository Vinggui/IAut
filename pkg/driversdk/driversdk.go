// Package driversdk lets a Go program act as an IAUT driver.
package driversdk

import (
	"context"
	"errors"
	"net"
	"os"
	"os/signal"
	"syscall"

	"google.golang.org/grpc"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
)

// EnvSocket is the environment variable carrying the unix socket path the driver must listen on.
const EnvSocket = "IAUT_DRIVER_SOCKET"

// Serve runs impl on the socket given by the kernel and blocks until Shutdown is
// called by the kernel or the process receives SIGTERM/SIGINT.
func Serve(impl driverv1.DriverServer) error {
	path := os.Getenv(EnvSocket)
	if path == "" {
		return errors.New(EnvSocket + " not set")
	}
	return ServeOn(path, impl)
}

// ServeOn is Serve with an explicit socket path.
func ServeOn(path string, impl driverv1.DriverServer) error {
	_ = os.Remove(path)
	lis, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	defer os.Remove(path)

	stop := make(chan struct{})
	srv := grpc.NewServer()
	driverv1.RegisterDriverServer(srv, &shutdownHook{DriverServer: impl, done: stop})

	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer cancel()
	go func() {
		select {
		case <-ctx.Done():
			_, _ = impl.Shutdown(context.Background(), &driverv1.ShutdownRequest{Reason: "signal"})
		case <-stop:
		}
		srv.GracefulStop()
	}()
	return srv.Serve(lis)
}

type shutdownHook struct {
	driverv1.DriverServer
	done chan struct{}
}

func (h *shutdownHook) Shutdown(ctx context.Context, r *driverv1.ShutdownRequest) (*driverv1.ShutdownResponse, error) {
	resp, err := h.DriverServer.Shutdown(ctx, r)
	select {
	case <-h.done:
	default:
		close(h.done)
	}
	return resp, err
}
