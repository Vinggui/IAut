// Command systeminfo runs the optional system telemetry driver.
package main

import (
	"log/slog"
	"os"

	"github.com/Vinggui/iaut/drivers/systeminfo/driver"
	"github.com/Vinggui/iaut/pkg/driversdk"
)

func main() {
	if err := driversdk.Serve(driver.New()); err != nil {
		slog.Error("system info driver failed", "err", err)
		os.Exit(1)
	}
}
