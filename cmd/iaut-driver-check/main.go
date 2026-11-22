// Command iaut-driver-check tests a driver executable against the IAUT v1 protocol.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/Vinggui/iaut/internal/supervisor"
	"github.com/Vinggui/iaut/pkg/drivercheck"
)

func run(args []string, out, errOut io.Writer) (result error) {
	flags := flag.NewFlagSet("iaut-driver-check", flag.ContinueOnError)
	flags.SetOutput(errOut)
	driver := flags.String("driver", "", "driver executable")
	device := flags.String("device", "", "test device ID")
	ioID := flags.String("io", "", "test writable output ID")
	value := flags.String("value", "", "value to send (required, may be empty)")
	configPath := flags.String("config", "", "optional JSON file containing string-to-string driver config")
	timeout := flags.Duration("timeout", drivercheck.DefaultTimeout, "check timeout after startup")
	flags.Usage = func() {
		fmt.Fprintln(errOut, "Usage: iaut-driver-check -driver executable -device id -io id -value value [options] [-- driver arguments]")
		fmt.Fprintln(errOut, "Warning: this starts the driver and sends a real command. Use a simulator or a test device.")
		flags.PrintDefaults()
	}
	if err := flags.Parse(args); err != nil {
		return err
	}
	hasValue := false
	flags.Visit(func(f *flag.Flag) {
		if f.Name == "value" {
			hasValue = true
		}
	})
	if *driver == "" || *device == "" || *ioID == "" || !hasValue || *timeout <= 0 {
		flags.Usage()
		return errors.New("driver, device, io, value and a positive timeout are required")
	}
	var config map[string]string
	if *configPath != "" {
		data, err := os.ReadFile(*configPath)
		if err != nil {
			return fmt.Errorf("read driver config: %w", err)
		}
		var values map[string]*string
		if err := json.Unmarshal(data, &values); err != nil || values == nil {
			return errors.New("driver config must be a JSON object with string values")
		}
		config = make(map[string]string, len(values))
		for key, value := range values {
			if value == nil {
				return fmt.Errorf("driver config value for %q must be a string", key)
			}
			config[key] = *value
		}
	}
	dir, err := os.MkdirTemp("", "iaut-check-")
	if err != nil {
		return fmt.Errorf("create test directory: %w", err)
	}
	defer func() {
		if err := os.RemoveAll(dir); err != nil {
			result = errors.Join(result, fmt.Errorf("remove test directory: %w", err))
		}
		if result == nil {
			_, result = fmt.Fprintln(out, "Driver protocol checks passed. This does not certify trust or security.")
		}
	}()
	runtimeDir, dataDir, backupDir := filepath.Join(dir, "run"), filepath.Join(dir, "data"), filepath.Join(dir, "backup")
	if err := os.Mkdir(backupDir, 0o700); err != nil {
		return fmt.Errorf("create backup directory: %w", err)
	}
	s := supervisor.New(supervisor.Options{
		RuntimeDir: runtimeDir, DataDir: dataDir, StartTimeout: *timeout, StopGrace: 5 * time.Second,
		BreakerFails: 1, Logger: slog.New(slog.NewTextHandler(errOut, nil)),
	})
	if err := s.Add(supervisor.Spec{ID: "conformance", Cmd: *driver, Args: flags.Args(), Config: config}); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), *timeout)
	defer cancel()
	defer s.Stop(context.Background(), "driver conformance check")
	if err := s.Start(ctx); err != nil {
		return fmt.Errorf("start driver: %w", err)
	}
	client, ok := s.Client("conformance")
	if !ok {
		status := s.Statuses()[0]
		if ctx.Err() != nil {
			return fmt.Errorf("driver startup timed out: %w", ctx.Err())
		}
		return fmt.Errorf("driver did not start: %s", status.LastErr)
	}
	checkCtx, checkCancel := context.WithTimeout(context.Background(), *timeout)
	defer checkCancel()
	if err := drivercheck.Check(checkCtx, client, s.Statuses()[0].Manifest, drivercheck.Command{DeviceID: *device, IOID: *ioID, Value: *value}, backupDir); err != nil {
		return err
	}
	return nil
}

func main() {
	if err := run(os.Args[1:], os.Stdout, os.Stderr); err != nil {
		if !errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(os.Stderr, "driver check:", err)
			os.Exit(1)
		}
	}
}
