// Package kernel wires configuration to the driver supervisor and owns the system lifecycle.
package kernel

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	dummydriver "github.com/Vinggui/iaut/drivers/dummy/driver"
	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/api"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/automation"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/remote"
	"github.com/Vinggui/iaut/internal/store"
	"github.com/Vinggui/iaut/internal/supervisor"
)

// DriverConfig is one installed driver in the config file.
type DriverConfig struct {
	ID       string            `json:"id"`
	Runtime  string            `json:"runtime,omitempty"`
	Cmd      string            `json:"cmd"`
	Socket   string            `json:"socket,omitempty"`
	Args     []string          `json:"args,omitempty"`
	Image    string            `json:"image,omitempty"`
	Network  string            `json:"network,omitempty"`
	Builtin  string            `json:"builtin,omitempty"`
	Priority int               `json:"priority,omitempty"`
	Enabled  bool              `json:"enabled"`
	Source   string            `json:"source"` // "local" or "registry"
	Config   map[string]string `json:"config,omitempty"`
}

// Config is the kernel configuration.
type Config struct {
	Name             string         `json:"name"`    // shown in the UI; defaults to the hostname
	WebDir           string         `json:"web_dir"` // built web app to serve at /; "" serves the API only
	DataDir          string         `json:"data_dir"`
	RuntimeDir       string         `json:"runtime_dir"`
	Listen           string         `json:"listen"` // HTTP address, "" disables the API
	BackupOnShutdown bool           `json:"backup_on_shutdown"`
	Cloudflared      string         `json:"cloudflared"` // cloudflared binary for remote access; "" looks it up in PATH
	Drivers          []DriverConfig `json:"drivers"`
	InitialAI        *ai.Config     `json:"initial_ai,omitempty"` // seeded only when no AI settings exist
	RecoverDevice    bool           `json:"-"`                    // explicit host command-line option only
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
	if c.Listen == "" {
		c.Listen = "127.0.0.1:8080"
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
	cfg             Config
	log             *slog.Logger
	tokenOutput     io.Writer
	Sup             *supervisor.Supervisor
	Hub             *devices.Hub
	Eng             *automation.Engine
	api             *api.Server
	St              *store.Store
	Au              *auth.Service
	id              string
	messagingCancel context.CancelFunc
	messagingWG     sync.WaitGroup
	srv             *http.Server
	// Remote keeps the optional tunnel to the outside; nil when the API is disabled.
	Remote *remote.Manager
	// Addr is the bound API address once Run has started listening.
	Addr chan string
}

// New builds a kernel and registers every enabled driver.
func New(cfg Config, log *slog.Logger, supOpts supervisor.Options) (*Kernel, error) {
	supOpts.DataDir = filepath.Join(cfg.DataDir, "drivers")
	supOpts.BackupRoot = filepath.Join(cfg.DataDir, "backups")
	supOpts.RuntimeDir = cfg.RuntimeDir
	supOpts.Logger = log
	builtins := make(map[string]func() driverv1.DriverServer, len(supOpts.Builtins)+1)
	for name, factory := range supOpts.Builtins {
		builtins[name] = factory
	}
	if builtins["dummy"] == nil {
		builtins["dummy"] = func() driverv1.DriverServer { return dummydriver.New() }
	}
	supOpts.Builtins = builtins
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, err
	}
	st, err := store.Open(filepath.Join(cfg.DataDir, "iaut.db"))
	if err != nil {
		return nil, err
	}
	k := &Kernel{cfg: cfg, log: log, tokenOutput: os.Stdout, Sup: supervisor.New(supOpts), St: st, Addr: make(chan string, 1)}
	if cfg.InitialAI != nil {
		if err := api.InitAI(context.Background(), st, *cfg.InitialAI); err != nil {
			st.Close()
			return nil, fmt.Errorf("initialize AI settings: %w", err)
		}
	}
	legacy, err := os.ReadFile(filepath.Join(cfg.DataDir, "system_id"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		st.Close()
		return nil, fmt.Errorf("read legacy identity: %w", err)
	}
	k.id, err = st.SystemIdentity(context.Background(), strings.TrimSpace(string(legacy)))
	if err != nil {
		st.Close()
		return nil, fmt.Errorf("initialize identity: %w", err)
	}
	k.Au = auth.New(st, auth.Config{})
	var driverIDs []string
	for _, d := range cfg.Drivers {
		driverIDs = append(driverIDs, d.ID)
		if !d.Enabled {
			continue
		}
		if err := k.Sup.Add(supervisor.Spec{ID: d.ID, Runtime: d.Runtime, Cmd: d.Cmd, Socket: d.Socket, Args: d.Args, Image: d.Image, Network: d.Network, Builtin: d.Builtin, Priority: d.Priority, Config: d.Config}); err != nil {
			st.Close()
			return nil, err
		}
	}
	k.Hub, err = devices.NewManaged(k.Sup, log, st, driverIDs)
	if err != nil {
		st.Close()
		return nil, fmt.Errorf("initialize device approvals: %w", err)
	}
	k.Eng = automation.NewEngine(k.Hub, st, log)
	return k, nil
}

// info returns the database-backed identity and display name.
func (k *Kernel) info() api.Info {
	name := k.cfg.Name
	if name == "" {
		name, _ = os.Hostname()
	}
	if name == "" {
		name = "IAUT"
	}
	return api.Info{ID: k.id, Name: name}
}

// Run starts the system and blocks until ctx is cancelled, then runs the close cycle.
func (k *Kernel) Run(ctx context.Context) error {
	if err := k.Sup.Start(ctx); err != nil {
		return err
	}
	go k.Hub.Run(ctx)
	if k.cfg.Listen != "" {
		ln, err := net.Listen("tcp", k.cfg.Listen)
		if err != nil {
			k.Shutdown("listen failed")
			return err
		}
		if k.cfg.WebDir == "" {
			k.log.Warn("web_dir is not set: only the API is served, the web UI is not available from this address")
		} else if _, err := os.Stat(filepath.Join(k.cfg.WebDir, "index.html")); err != nil {
			k.log.Warn("web_dir has no index.html: build the web app first", "web_dir", k.cfg.WebDir)
		}
		k.Remote = remote.NewManager(originURL(ln.Addr()), remote.NewCloudflareFactory(k.cfg.Cloudflared), k.log)
		if rc, err := api.LoadRemoteConfig(ctx, k.St); err != nil {
			k.log.Error("remote access config unreadable; remote access stays off", "err", err)
		} else {
			k.Remote.Apply(rc)
		}
		if err := os.Remove(filepath.Join(k.cfg.DataDir, "connection-link.txt")); err != nil && !errors.Is(err, os.ErrNotExist) {
			ln.Close()
			k.Shutdown("bootstrap failed")
			return fmt.Errorf("remove obsolete connection link: %w", err)
		}
		users, err := k.St.CountUsers(ctx)
		if err != nil {
			ln.Close()
			k.Shutdown("bootstrap failed")
			return fmt.Errorf("check first setup: %w", err)
		}
		recovery := false
		if !k.cfg.RecoverDevice {
			err = k.St.SetSetting(ctx, "device_recovery.flag", "")
		} else if users == 0 {
			err = errors.New("device recovery requires an existing account; use first setup instead")
		} else {
			recovery, err = k.St.ClaimRecoveryStart(ctx)
		}
		if err != nil {
			ln.Close()
			k.Shutdown("bootstrap failed")
			return fmt.Errorf("initialize device recovery: %w", err)
		}
		bootstrap := ""
		if users == 0 || recovery {
			buf := make([]byte, 32)
			if _, err := rand.Read(buf); err != nil {
				ln.Close()
				k.Shutdown("bootstrap failed")
				return err
			}
			bootstrap = hex.EncodeToString(buf)
			width := len(bootstrap) + 6
			left := (width - len(" Token ")) / 2
			header := strings.Repeat("#", left) + " Token " + strings.Repeat("#", width-left-len(" Token "))
			if _, err := fmt.Fprintf(k.tokenOutput, "%s\n#  %s  #\n%s\n", header, bootstrap, strings.Repeat("#", width)); err != nil {
				ln.Close()
				k.Shutdown("bootstrap failed")
				return fmt.Errorf("print setup token: %w", err)
			}
			if recovery {
				k.log.Info("local device recovery token is valid for 10 minutes; keep it private")
			} else {
				k.log.Info("local setup token is valid for 10 minutes; keep it private")
			}
		} else if _, err := fmt.Fprintln(k.tokenOutput, "IAUT setup is already complete; use a connection invitation."); err != nil {
			ln.Close()
			k.Shutdown("bootstrap failed")
			return fmt.Errorf("print setup status: %w", err)
		}
		k.api = api.New(k.St, k.Au, k.Sup).SetInfo(k.info()).SetLocalURL(func() string { return lanURL(ln.Addr()) }).SetWebDir(k.cfg.WebDir).SetHouseMediaDir(filepath.Join(k.cfg.DataDir, "house3d-media")).SetDevices(k.Hub).SetRules(k.Eng).SetRemote(k.Remote).SetUpdater(os.Getenv("IAUT_UPDATER_SOCKET"))
		if err := k.api.SetGPUHistory(os.Getenv("IAUT_GPU_METRICS_URL"), k.log); err != nil {
			ln.Close()
			k.Shutdown("GPU history initialization failed")
			return fmt.Errorf("initialize GPU history: %w", err)
		}
		if bootstrap != "" {
			if recovery {
				k.api.SetRecovery(bootstrap)
			} else {
				k.api.SetBootstrap(bootstrap)
			}
		}
		k.Eng.SetAI(k.api.RunRuleAI)
		messagingCtx, messagingCancel := context.WithCancel(ctx)
		k.messagingCancel = messagingCancel
		k.messagingWG.Add(1)
		go func() { defer k.messagingWG.Done(); k.api.RunMessaging(messagingCtx, k.log) }()
		k.srv = &http.Server{Handler: k.api.Handler(), ReadHeaderTimeout: 10 * time.Second}
		go func() {
			if err := k.srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
				k.log.Error("http", "err", err)
			}
		}()
		k.Addr <- ln.Addr().String()
		k.log.Info("api listening", "addr", ln.Addr().String())
	}
	go k.Eng.Run(ctx)
	k.log.Info("kernel running")
	<-ctx.Done()
	return k.Shutdown("shutdown")
}

// Shutdown runs the close cycle: optional backup, then ordered driver shutdown.
func (k *Kernel) Shutdown(reason string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	k.log.Info("kernel closing", "reason", reason)
	if k.messagingCancel != nil {
		k.messagingCancel()
	}
	k.messagingWG.Wait()
	if k.Remote != nil {
		k.Remote.Stop()
	}
	if k.api != nil {
		k.api.Stop()
	}
	if k.srv != nil {
		k.srv.Shutdown(ctx)
	}
	if k.cfg.BackupOnShutdown {
		dir := filepath.Join(k.cfg.DataDir, "backups", time.Now().UTC().Format("20060102-150405"))
		if err := os.MkdirAll(dir, 0o700); err == nil {
			if err := k.St.Backup(ctx, filepath.Join(dir, "iaut.db")); err != nil {
				k.log.Error("store backup failed", "err", err)
			}
		}
		for id, err := range k.Sup.BackupAll(ctx, dir) {
			if err != nil {
				k.log.Error("driver backup failed", "driver", id, "err", err)
			}
		}
	}
	k.Sup.Stop(ctx, reason)
	return k.St.Close()
}

// originURL is the local address a tunnel forwards to. A wildcard listen address is reached
// through loopback.
func originURL(a net.Addr) string {
	host, port, err := net.SplitHostPort(a.String())
	if err != nil {
		return "http://" + a.String()
	}
	if ip := net.ParseIP(host); host == "" || ip != nil && ip.IsUnspecified() {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port)
}
