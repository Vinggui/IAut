// Package kernel wires configuration to the driver supervisor and owns the system lifecycle.
package kernel

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/Vinggui/iaut/internal/supervisor"
)

// DriverConfig is one installed driver in the config file.
type DriverConfig struct {
	ID       string            `json:"id"`
	Cmd      string            `json:"cmd"`
	Args     []string          `json:"args,omitempty"`
	Priority int               `json:"priority,omitempty"`
	Enabled  bool              `json:"enabled"`
	Source   string            `json:"source"` // "local" or "registry"
	Config   map[string]string `json:"config,omitempty"`
}

// Config is the kernel configuration.
type Config struct {
	DataDir          string         `json:"data_dir"`
	RuntimeDir       string         `json:"runtime_dir"`
	BackupOnShutdown bool           `json:"backup_on_shutdown"`
	Drivers          []DriverConfig `json:"drivers"`
}

// LoadConfig reads and validates a JSON config file.
func LoadConfig(path string) (Config, error) {
	var c Config
	b, err := os.ReadFile(path)
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return c, fmt.Errorf("parse %s: %w", path, err)
	}
	if c.DataDir == "" {
		c.DataDir = "data"
	}
	if c.RuntimeDir == "" {
		c.RuntimeDir = filepath.Join(os.TempDir(), "iaut")
	}
	for _, d := range c.Drivers {
		if d.Source != "local" && d.Source != "registry" {
			return c, fmt.Errorf("driver %q: source must be local or registry", d.ID)
		}
	}
	return c, nil
}

// Kernel is the running system.
type Kernel struct {
	cfg Config
	log *slog.Logger
	Sup *supervisor.Supervisor
}

// New builds a kernel and registers every enabled driver.
func New(cfg Config, log *slog.Logger, supOpts supervisor.Options) (*Kernel, error) {
	supOpts.DataDir = filepath.Join(cfg.DataDir, "drivers")
	supOpts.RuntimeDir = cfg.RuntimeDir
	supOpts.Logger = log
	k := &Kernel{cfg: cfg, log: log, Sup: supervisor.New(supOpts)}
	for _, d := range cfg.Drivers {
		if !d.Enabled {
			continue
		}
		if err := k.Sup.Add(supervisor.Spec{ID: d.ID, Cmd: d.Cmd, Args: d.Args, Priority: d.Priority, Config: d.Config}); err != nil {
			return nil, err
		}
	}
	return k, nil
}

// Run starts the system and blocks until ctx is cancelled, then runs the close cycle.
func (k *Kernel) Run(ctx context.Context) error {
	if err := k.Sup.Start(ctx); err != nil {
		return err
	}
	k.log.Info("kernel running")
	<-ctx.Done()
	return k.Shutdown("shutdown")
}

// Shutdown runs the close cycle: optional backup, then ordered driver shutdown.
func (k *Kernel) Shutdown(reason string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	k.log.Info("kernel closing", "reason", reason)
	if k.cfg.BackupOnShutdown {
		dir := filepath.Join(k.cfg.DataDir, "backups", time.Now().UTC().Format("20060102-150405"))
		for id, err := range k.Sup.BackupAll(ctx, dir) {
			if err != nil {
				k.log.Error("driver backup failed", "driver", id, "err", err)
			}
		}
	}
	k.Sup.Stop(ctx, reason)
	return nil
}
