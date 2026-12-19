// Command iaut is the IAUT kernel.
package main

import (
	"context"
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/Vinggui/iaut/internal/kernel"
	"github.com/Vinggui/iaut/internal/supervisor"
)

func main() {
	cfgPath := flag.String("config", "iaut.json", "path to the kernel config")
	recoverDevice := flag.Bool("recover-device", false, "allow one local device recovery using an existing account")
	flag.Parse()
	log := slog.New(slog.NewTextHandler(os.Stderr, nil))

	cfg, err := kernel.LoadConfig(*cfgPath)
	if err != nil {
		log.Error("config", "err", err)
		os.Exit(1)
	}
	cfg.RecoverDevice = *recoverDevice
	k, err := kernel.New(cfg, log, supervisor.Options{})
	if err != nil {
		log.Error("init", "err", err)
		os.Exit(1)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	if err := k.Run(ctx); err != nil {
		log.Error("run", "err", err)
		os.Exit(1)
	}
}
