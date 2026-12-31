// Command mqtt runs the MQTT driver: a small broker and a client that understands
// Home Assistant's MQTT discovery format.
package main

import (
	"log/slog"
	"os"

	"github.com/Vinggui/iaut/drivers/mqtt/driver"
	"github.com/Vinggui/iaut/pkg/driversdk"
)

func main() {
	if err := driversdk.Serve(driver.New()); err != nil {
		slog.Error("MQTT driver failed", "err", err)
		os.Exit(1)
	}
}
