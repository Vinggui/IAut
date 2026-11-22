// Package drivertest adapts the public driver checks to the Go test runner.
package drivertest

import (
	"context"
	"testing"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/pkg/drivercheck"
)

type Case = drivercheck.Command

// Run initializes, checks and shuts down a driver.
func Run(t *testing.T, c driverv1.DriverClient, good Case) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), drivercheck.DefaultTimeout)
	defer cancel()
	init, err := c.Init(ctx, &driverv1.InitRequest{KernelApiVersion: "v1", DriverId: "conformance", DataDir: t.TempDir()})
	if err != nil || !init.GetOk() {
		t.Fatalf("Init failed: %v %v", err, init.GetError())
	}
	if err := drivercheck.Check(ctx, c, init.GetManifest(), good, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	sd, err := c.Shutdown(ctx, &driverv1.ShutdownRequest{Reason: "conformance", DeadlineUnixMs: time.Now().Add(5 * time.Second).UnixMilli()})
	if err != nil || !sd.GetOk() {
		t.Errorf("Shutdown: %v %v", err, sd)
	}
}
