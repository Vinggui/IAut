// Command dummy runs the reference/simulator driver as a separate process.
package main

import (
	"log/slog"
	"os"

	"github.com/Vinggui/iaut/drivers/dummy/driver"
	"github.com/Vinggui/iaut/pkg/driversdk"
)

func main() {
	if err := driversdk.Serve(driver.New()); err != nil {
		slog.Error("dummy driver failed", "err", err)
		os.Exit(1)
	}
}
