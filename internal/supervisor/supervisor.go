// Package supervisor starts, monitors, restarts and gracefully stops driver runtimes.
package supervisor

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/pkg/driversdk"
	_ "modernc.org/sqlite"
)

// APIVersion is the driver protocol version the kernel speaks.
const APIVersion = "v1"

// State is the lifecycle state of a driver.
type State string

const (
	StateStopped  State = "stopped"
	StateStarting State = "starting"
	StateReady    State = "ready"
	StateFailed   State = "failed"
	StateBroken   State = "broken" // circuit breaker open: too many failed starts
)

// Spec describes one installed, enabled driver.
type Spec struct {
	ID       string
	Runtime  string // "process" (default), "container", "inprocess", or "external"
	Cmd      string
	Socket   string
	Args     []string
	Env      []string
	Image    string
	Network  string
	Builtin  string
	Priority int // lower starts first and stops last
	Config   map[string]string
}

// Options tunes the supervisor. Zero values get sensible defaults.
type Options struct {
	RuntimeDir     string // sockets live here
	DataDir        string // per-driver data dirs are created under it
	StartTimeout   time.Duration
	HealthInterval time.Duration
	HealthFailures int
	StopGrace      time.Duration
	BackoffMin     time.Duration
	BackoffMax     time.Duration
	BreakerFails   int // consecutive failed starts before the breaker opens
	Logger         *slog.Logger
	Builtins       map[string]func() driverv1.DriverServer
	BackupRoot     string
}

func (o *Options) defaults() {
	if o.StartTimeout == 0 {
		o.StartTimeout = 10 * time.Second
	}
	if o.HealthInterval == 0 {
		o.HealthInterval = 5 * time.Second
	}
	if o.HealthFailures == 0 {
		o.HealthFailures = 3
	}
	if o.StopGrace == 0 {
		o.StopGrace = 10 * time.Second
	}
	if o.BackoffMin == 0 {
		o.BackoffMin = time.Second
	}
	if o.BackoffMax == 0 {
		o.BackoffMax = time.Minute
	}
	if o.BreakerFails == 0 {
		o.BreakerFails = 5
	}
	if o.Logger == nil {
		o.Logger = slog.Default()
	}
}

// Status is a snapshot of one driver.
type Status struct {
	ID       string
	State    State
	Restarts int
	LastErr  string
	Manifest *driverv1.Manifest
}

// Supervisor owns every driver runtime.
type Supervisor struct {
	opts    Options
	mu      sync.Mutex
	drivers map[string]*managed
	order   []string
	started bool
}

// New creates a supervisor.
func New(opts Options) *Supervisor {
	opts.defaults()
	return &Supervisor{opts: opts, drivers: map[string]*managed{}}
}

// Add registers a driver. Must be called before Start.
func (s *Supervisor) Add(spec Spec) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.started {
		return errors.New("supervisor already started")
	}
	if spec.ID == "" {
		return errors.New("driver id is required")
	}
	if spec.ID == "." || spec.ID == ".." || strings.ContainsAny(spec.ID, `/\`) {
		return errors.New("driver id must be a single path component")
	}
	if _, dup := s.drivers[spec.ID]; dup {
		return fmt.Errorf("duplicate driver %q", spec.ID)
	}
	switch spec.Runtime {
	case "", "process":
		if spec.Cmd == "" || spec.Image != "" || spec.Builtin != "" || spec.Network != "" || spec.Socket != "" {
			return errors.New("process driver requires cmd and cannot specify container or builtin options")
		}
	case "container":
		if spec.Image == "" || strings.HasPrefix(spec.Image, "-") || strings.ContainsAny(spec.Image, " \t\r\n") || spec.Cmd != "" || spec.Builtin != "" || spec.Socket != "" || (spec.Network != "" && spec.Network != "bridge" && spec.Network != "host" && spec.Network != "none") {
			return errors.New("container driver requires image and a supported network mode")
		}
	case "inprocess":
		if spec.Builtin == "" || s.opts.Builtins[spec.Builtin] == nil || spec.Cmd != "" || spec.Image != "" || spec.Network != "" || spec.Socket != "" || len(spec.Args) != 0 || len(spec.Env) != 0 {
			return errors.New("in-process driver requires a registered builtin and no process or container options")
		}
	case "external":
		if !filepath.IsAbs(spec.Socket) || spec.Cmd != "" || spec.Image != "" || spec.Builtin != "" || spec.Network != "" || len(spec.Args) != 0 || len(spec.Env) != 0 {
			return errors.New("external driver requires an absolute socket path and no runtime options")
		}
	default:
		return fmt.Errorf("unknown driver runtime %q", spec.Runtime)
	}
	s.drivers[spec.ID] = &managed{spec: spec, sup: s, state: StateStopped}
	s.order = append(s.order, spec.ID)
	return nil
}

// tiers groups drivers by priority, ascending. Caller must hold s.mu.
func (s *Supervisor) tiers() [][]*managed {
	byPrio := map[int][]*managed{}
	for _, id := range s.order {
		m := s.drivers[id]
		byPrio[m.spec.Priority] = append(byPrio[m.spec.Priority], m)
	}
	prios := make([]int, 0, len(byPrio))
	for p := range byPrio {
		prios = append(prios, p)
	}
	sort.Ints(prios)
	out := make([][]*managed, 0, len(prios))
	for _, p := range prios {
		out = append(out, byPrio[p])
	}
	return out
}

// Start launches all drivers tier by tier (parallel inside a tier) and waits for the first
// start attempt of each to resolve. A failing driver never blocks boot: it keeps retrying in
// the background and is reported through Statuses.
func (s *Supervisor) Start(ctx context.Context) error {
	s.mu.Lock()
	if s.started {
		s.mu.Unlock()
		return errors.New("supervisor already started")
	}
	s.started = true
	tiers := s.tiers()
	s.mu.Unlock()

	if err := os.MkdirAll(s.opts.RuntimeDir, 0o700); err != nil {
		return err
	}
	for _, tier := range tiers {
		var wg sync.WaitGroup
		for _, m := range tier {
			wg.Add(1)
			go func() {
				defer wg.Done()
				m.begin(ctx)
			}()
		}
		wg.Wait()
	}
	return nil
}

// Stop shuts drivers down in reverse priority order and escalates after Shutdown.
func (s *Supervisor) Stop(ctx context.Context, reason string) {
	s.mu.Lock()
	tiers := s.tiers()
	s.mu.Unlock()
	for i := len(tiers) - 1; i >= 0; i-- {
		var wg sync.WaitGroup
		for _, m := range tiers[i] {
			wg.Add(1)
			go func() {
				defer wg.Done()
				m.stop(ctx, reason)
			}()
		}
		wg.Wait()
	}
}

// Client returns the gRPC client of a ready driver.
func (s *Supervisor) Client(id string) (driverv1.DriverClient, bool) {
	s.mu.Lock()
	m := s.drivers[id]
	s.mu.Unlock()
	if m == nil {
		return nil, false
	}
	return m.client()
}

// PageSocket is where a ready driver may serve its own page: "page.sock" in its data directory.
func (s *Supervisor) PageSocket(id string) (string, bool) {
	if _, ready := s.Client(id); !ready {
		return "", false
	}
	path, err := filepath.Abs(filepath.Join(s.opts.DataDir, id, "page.sock"))
	return path, err == nil
}

// Statuses lists all drivers in registration order.
func (s *Supervisor) Statuses() []Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Status, 0, len(s.order))
	for _, id := range s.order {
		out = append(out, s.drivers[id].status())
	}
	return out
}

// BackupAll asks every ready, backup-capable driver to export its state into dir/<id>.
func (s *Supervisor) BackupAll(ctx context.Context, dir string) map[string]error {
	res := map[string]error{}
	for _, st := range s.Statuses() {
		c, ok := s.Client(st.ID)
		if !ok || !hasCap(st.Manifest, driverv1.Capability_CAPABILITY_BACKUP) {
			continue
		}
		target := filepath.Join(dir, st.ID)
		s.mu.Lock()
		m := s.drivers[st.ID]
		s.mu.Unlock()
		if m.spec.Runtime == "external" {
			res[st.ID] = m.backupExternal(ctx, c, target)
			continue
		}
		if m.spec.Runtime == "container" {
			root, rootErr := filepath.Abs(s.opts.BackupRoot)
			dest, destErr := filepath.Abs(target)
			rel, relErr := filepath.Rel(root, dest)
			if s.opts.BackupRoot == "" || rootErr != nil || destErr != nil || relErr != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
				res[st.ID] = errors.New("container backup destination is outside the mounted backup directory")
				continue
			}
			target = dest
		}
		if err := os.MkdirAll(target, 0o700); err != nil {
			res[st.ID] = err
			continue
		}
		r, err := c.PrepareBackup(ctx, &driverv1.PrepareBackupRequest{TargetDir: target})
		switch {
		case err != nil:
			res[st.ID] = err
		case !r.GetOk():
			res[st.ID] = errors.New(r.GetError())
		default:
			res[st.ID] = nil
		}
	}
	return res
}

// backupExternal collects a sidecar's backup through its own data directory, the only
// directory both sides share, so the sidecar never needs access to other backups.
func (m *managed) backupExternal(ctx context.Context, c driverv1.DriverClient, target string) error {
	dataDir, err := filepath.Abs(filepath.Join(m.sup.opts.DataDir, m.spec.ID))
	if err != nil {
		return err
	}
	staging, err := os.MkdirTemp(dataDir, ".backup-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(staging)
	r, err := c.PrepareBackup(ctx, &driverv1.PrepareBackupRequest{TargetDir: staging})
	if err != nil {
		return err
	}
	if !r.GetOk() {
		return errors.New(r.GetError())
	}
	root, err := os.OpenRoot(staging) // refuses links that lead outside the staging directory
	if err != nil {
		return err
	}
	defer root.Close()
	return fs.WalkDir(root.FS(), ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		dest := filepath.Join(target, name)
		if d.IsDir() {
			return os.MkdirAll(dest, 0o700)
		}
		if !d.Type().IsRegular() {
			return fmt.Errorf("driver backup contains an unsupported file %q", name)
		}
		in, err := root.Open(name)
		if err != nil {
			return err
		}
		defer in.Close()
		out, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			return err
		}
		if _, err := io.Copy(out, in); err != nil {
			out.Close()
			return err
		}
		return out.Close()
	})
}

func hasCap(m *driverv1.Manifest, c driverv1.Capability) bool {
	for _, x := range m.GetCapabilities() {
		if x == c {
			return true
		}
	}
	return false
}

type managed struct {
	spec Spec
	sup  *Supervisor

	mu        sync.Mutex
	state     State
	restarts  int
	lastErr   string
	manifest  *driverv1.Manifest
	conn      *grpc.ClientConn
	cli       driverv1.DriverClient
	cmd       *exec.Cmd
	server    *grpc.Server
	container string
	exited    chan struct{}
	cancel    context.CancelFunc
	loopDone  chan struct{}
	firstTry  chan struct{}
}

func (m *managed) log() *slog.Logger { return m.sup.opts.Logger.With("driver", m.spec.ID) }

func (m *managed) status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	return Status{ID: m.spec.ID, State: m.state, Restarts: m.restarts, LastErr: m.lastErr, Manifest: m.manifest}
}

func (m *managed) client() (driverv1.DriverClient, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.cli, m.state == StateReady && m.cli != nil
}

func (m *managed) set(st State, err error) {
	m.mu.Lock()
	m.state = st
	if err != nil {
		m.lastErr = err.Error()
	}
	m.mu.Unlock()
}

// begin starts the supervision loop and blocks until the first attempt resolved.
func (m *managed) begin(parent context.Context) {
	ctx, cancel := context.WithCancel(context.WithoutCancel(parent))
	m.mu.Lock()
	m.cancel = cancel
	m.loopDone = make(chan struct{})
	m.firstTry = make(chan struct{})
	m.mu.Unlock()
	go m.loop(ctx)
	select {
	case <-m.firstTry:
	case <-parent.Done():
	}
}

func (m *managed) loop(ctx context.Context) {
	defer close(m.loopDone)
	o := m.sup.opts
	backoff := o.BackoffMin
	consecutive := 0
	first := true
	signalFirst := func() {
		if first {
			first = false
			close(m.firstTry)
		}
	}
	defer signalFirst()

	for ctx.Err() == nil {
		m.set(StateStarting, nil)
		err := m.launch(ctx)
		if err != nil {
			m.log().Warn("driver start failed", "err", err)
			m.set(StateFailed, err)
			if cleanupErr := m.terminate(o.StopGrace, true); cleanupErr != nil {
				m.log().Error("driver cleanup failed; restart disabled", "err", cleanupErr)
				m.set(StateBroken, cleanupErr)
				signalFirst()
				return
			}
			consecutive++
			signalFirst()
			if consecutive >= o.BreakerFails && m.spec.Runtime != "external" {
				m.log().Error("driver circuit breaker open")
				m.set(StateBroken, err)
				return
			}
		} else {
			consecutive = 0
			backoff = o.BackoffMin
			m.set(StateReady, nil)
			signalFirst()
			err = m.watch(ctx)
			if ctx.Err() != nil {
				return
			}
			m.log().Warn("driver went down", "err", err)
			m.set(StateFailed, err)
			if cleanupErr := m.terminate(o.StopGrace, true); cleanupErr != nil {
				m.log().Error("driver cleanup failed; restart disabled", "err", cleanupErr)
				m.set(StateBroken, cleanupErr)
				return
			}
		}
		m.mu.Lock()
		m.restarts++
		m.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		if backoff *= 2; backoff > o.BackoffMax {
			backoff = o.BackoffMax
		}
	}
}

func prepareDatabase(path string) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	created := err == nil
	if created {
		if err := f.Close(); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrExist) {
		return err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("driver database path is not a regular file")
	}
	if err := os.Chmod(path, 0o600); err != nil {
		return err
	}
	dsn := (&url.URL{Scheme: "file", Path: path}).String()
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return err
	}
	if created || info.Size() == 0 {
		_, err = db.Exec("PRAGMA user_version = 0")
	} else {
		var version int
		err = db.QueryRow("PRAGMA schema_version").Scan(&version)
	}
	if err != nil {
		db.Close()
		return err
	}
	return db.Close()
}

func (m *managed) startRuntime(sock, dataDir string) (chan struct{}, error) {
	exited := make(chan struct{})
	if m.spec.Runtime == "inprocess" {
		impl := m.sup.opts.Builtins[m.spec.Builtin]()
		if impl == nil {
			return nil, errors.New("builtin driver factory returned nil")
		}
		listener, err := net.Listen("unix", sock)
		if err != nil {
			return nil, err
		}
		server := grpc.NewServer()
		driverv1.RegisterDriverServer(server, impl)
		m.mu.Lock()
		m.server, m.exited = server, exited
		m.mu.Unlock()
		go func() {
			if err := server.Serve(listener); err != nil {
				m.log().Error("in-process driver server exited", "err", err)
			}
			close(exited)
		}()
		return exited, nil
	}

	var cmd *exec.Cmd
	var container string
	if m.spec.Runtime == "container" {
		token := make([]byte, 12)
		if _, err := rand.Read(token); err != nil {
			return nil, err
		}
		container = "iaut-driver-" + hex.EncodeToString(token)
		network := m.spec.Network
		if network == "" {
			network = "bridge"
		}
		args := []string{"run", "--pull=never", "--rm", "--name", container, "--label", "io.iaut.driver.managed=true", "--network", network,
			"--user", fmt.Sprintf("%d:%d", os.Getuid(), os.Getgid()),
			"--env", driversdk.EnvSocket + "=" + sock}
		for _, env := range m.spec.Env {
			key, _, ok := strings.Cut(env, "=")
			if !ok || key == "" || key == driversdk.EnvSocket {
				return nil, errors.New("invalid container environment variable")
			}
			args = append(args, "--env", key)
		}
		mounts := []string{filepath.Dir(sock), dataDir}
		if m.sup.opts.BackupRoot != "" {
			backup, err := filepath.Abs(m.sup.opts.BackupRoot)
			if err != nil {
				return nil, err
			}
			if err := os.MkdirAll(backup, 0o700); err != nil {
				return nil, err
			}
			mounts = append(mounts, backup)
		}
		for _, dir := range mounts {
			if strings.Contains(dir, ",") {
				return nil, errors.New("container mount paths cannot contain commas")
			}
			args = append(args, "--mount", "type=bind,src="+dir+",dst="+dir)
		}
		args = append(args, m.spec.Image)
		args = append(args, m.spec.Args...)
		cmd = exec.Command("docker", args...)
		cmd.Env = append(os.Environ(), m.spec.Env...)
	} else {
		cmd = exec.Command(m.spec.Cmd, m.spec.Args...)
		cmd.Env = append(append(os.Environ(), m.spec.Env...), driversdk.EnvSocket+"="+sock)
	}
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	configureProc(cmd)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	go func() {
		_ = cmd.Wait()
		close(exited)
	}()
	m.mu.Lock()
	m.cmd, m.exited, m.container = cmd, exited, container
	m.mu.Unlock()
	return exited, nil
}

// launch starts the runtime, connects and performs the Init handshake.
func (m *managed) launch(ctx context.Context) error {
	o := m.sup.opts
	runtimeDir, err := filepath.Abs(o.RuntimeDir)
	if err != nil {
		return err
	}
	if m.spec.Runtime == "container" {
		runtimeDir = filepath.Join(runtimeDir, m.spec.ID+".container")
		if err := os.MkdirAll(runtimeDir, 0o700); err != nil {
			return err
		}
		info, err := os.Lstat(runtimeDir)
		if err != nil || !info.IsDir() {
			return errors.New("container runtime path is not a directory")
		}
		if err := os.Chmod(runtimeDir, 0o700); err != nil {
			return err
		}
	}
	socketName := m.spec.ID + ".sock"
	if m.spec.Runtime == "container" {
		socketName = "driver.sock"
	}
	sock := filepath.Join(runtimeDir, socketName)
	if m.spec.Runtime == "external" {
		sock = m.spec.Socket
	} else {
		_ = os.Remove(sock)
	}
	dataDir, err := filepath.Abs(filepath.Join(o.DataDir, m.spec.ID))
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	info, err := os.Lstat(dataDir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return errors.New("driver data path is not a directory")
	}
	if err := os.Chmod(dataDir, 0o700); err != nil {
		return err
	}
	databasePath := filepath.Join(dataDir, "driver.sqlite3")
	if err := prepareDatabase(databasePath); err != nil {
		return fmt.Errorf("prepare driver database: %w", err)
	}

	var exited chan struct{}
	if m.spec.Runtime != "external" {
		exited, err = m.startRuntime(sock, dataDir)
		if err != nil {
			return err
		}
	}

	conn, err := grpc.NewClient("unix:"+sock, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		return err
	}
	cli := driverv1.NewDriverClient(conn)
	m.mu.Lock()
	m.conn, m.cli = conn, cli
	m.mu.Unlock()

	hctx, cancel := context.WithTimeout(ctx, o.StartTimeout)
	defer cancel()
	if m.spec.Runtime == "external" {
		// Reset an already initialized driver left behind by an unclean kernel exit.
		probe, done := context.WithTimeout(hctx, time.Second)
		health, healthErr := cli.Health(probe, &driverv1.HealthRequest{})
		done()
		if healthErr == nil && health.GetStatus() == driverv1.HealthResponse_STATUS_READY {
			stopCtx, stop := context.WithTimeout(hctx, o.StopGrace)
			response, stopErr := cli.Shutdown(stopCtx, &driverv1.ShutdownRequest{Reason: "kernel reconnect", DeadlineUnixMs: time.Now().Add(o.StopGrace).UnixMilli()})
			stop()
			if stopErr != nil {
				return fmt.Errorf("reset external driver before reconnect: %w", stopErr)
			}
			if !response.GetOk() {
				return fmt.Errorf("external driver refused reconnect shutdown: %s", response.GetError())
			}
		}
	}
	var resp *driverv1.InitResponse
	for {
		resp, err = cli.Init(hctx, &driverv1.InitRequest{
			KernelApiVersion: APIVersion, DriverId: m.spec.ID, DataDir: dataDir, Config: m.spec.Config, DatabasePath: databasePath,
		})
		if err == nil {
			break
		}
		select {
		case <-exited:
			return errors.New("driver exited during start")
		case <-hctx.Done():
			return fmt.Errorf("init timeout: %w", err)
		case <-time.After(50 * time.Millisecond):
		}
	}
	if !resp.GetOk() {
		return fmt.Errorf("driver refused init: %s", resp.GetError())
	}
	if v := resp.GetManifest().GetApiVersion(); v != APIVersion {
		return fmt.Errorf("incompatible driver api version %q", v)
	}
	m.mu.Lock()
	m.manifest = resp.GetManifest()
	m.mu.Unlock()

	for { // wait until Health reports READY
		h, err := cli.Health(hctx, &driverv1.HealthRequest{})
		if err == nil && h.GetStatus() == driverv1.HealthResponse_STATUS_READY {
			return nil
		}
		select {
		case <-exited:
			return errors.New("driver exited during start")
		case <-hctx.Done():
			return errors.New("driver not ready before timeout")
		case <-time.After(50 * time.Millisecond):
		}
	}
}

// watch returns when the process exits or health fails repeatedly.
func (m *managed) watch(ctx context.Context) error {
	o := m.sup.opts
	m.mu.Lock()
	exited, cli := m.exited, m.cli
	m.mu.Unlock()
	fails := 0
	t := time.NewTicker(o.HealthInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-exited:
			return errors.New("driver runtime exited")
		case <-t.C:
			hctx, cancel := context.WithTimeout(ctx, o.HealthInterval)
			h, err := cli.Health(hctx, &driverv1.HealthRequest{})
			cancel()
			if err == nil && m.spec.Runtime == "external" && h.GetStatus() == driverv1.HealthResponse_STATUS_STARTING {
				// The sidecar restarted between health checks and lost its Init.
				return errors.New("external driver restarted and needs initialization")
			}
			if err != nil || h.GetStatus() == driverv1.HealthResponse_STATUS_FAILING {
				if fails++; fails >= o.HealthFailures {
					return fmt.Errorf("health check failing: %v", err)
				}
				continue
			}
			fails = 0
		}
	}
}

// terminate stops the runtime, escalating to a forced stop when necessary.
func (m *managed) terminate(grace time.Duration, shutdown bool) error {
	m.mu.Lock()
	cmd, exited, conn, cli, server, container := m.cmd, m.exited, m.conn, m.cli, m.server, m.container
	m.cmd, m.conn, m.cli, m.server, m.container = nil, nil, nil, nil, ""
	m.mu.Unlock()
	var inprocessErr error
	if m.spec.Runtime == "external" && shutdown && cli != nil {
		timeout := min(grace, 2*time.Second)
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		response, err := cli.Shutdown(ctx, &driverv1.ShutdownRequest{Reason: "driver restart", DeadlineUnixMs: time.Now().Add(timeout).UnixMilli()})
		if err != nil {
			m.log().Warn("external driver restart request failed", "err", err)
		} else if !response.GetOk() {
			m.log().Warn("external driver refused restart", "err", response.GetError())
		}
		cancel()
	}
	if server != nil && shutdown && cli != nil {
		ctx, cancel := context.WithTimeout(context.Background(), grace)
		response, err := cli.Shutdown(ctx, &driverv1.ShutdownRequest{Reason: "driver restart", DeadlineUnixMs: time.Now().Add(grace).UnixMilli()})
		if err != nil {
			m.log().Warn("in-process driver shutdown failed", "err", err)
			inprocessErr = fmt.Errorf("in-process driver shutdown failed: %w", err)
		} else if !response.GetOk() {
			m.log().Warn("in-process driver refused shutdown", "err", response.GetError())
			inprocessErr = fmt.Errorf("in-process driver refused shutdown: %s", response.GetError())
		}
		cancel()
	}
	if conn != nil {
		_ = conn.Close()
	}
	if server != nil {
		server.Stop()
		<-exited
		return inprocessErr
	}
	if cmd != nil {
		if container != "" {
			select {
			case <-exited:
			default:
				ctx, cancel := context.WithTimeout(context.Background(), grace+3*time.Second)
				err := exec.CommandContext(ctx, "docker", "stop", "--time", fmt.Sprint(int(grace.Seconds())), container).Run()
				cancel()
				if err != nil {
					m.log().Warn("container stop failed; forcing removal", "err", err)
				}
			}
		}
		signalGroup(cmd, syscall.SIGTERM)
		select {
		case <-exited:
		case <-time.After(grace):
			signalGroup(cmd, syscall.SIGKILL)
			<-exited
		}
	}
	if container != "" {
		retain := func(err error) error {
			m.mu.Lock()
			m.container = container
			m.mu.Unlock()
			return err
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, "docker", "container", "ls", "--all", "--filter", "name="+container, "--format", "{{.Names}}").Output()
		if err != nil {
			return retain(fmt.Errorf("cannot verify container cleanup: %w", err))
		}
		for _, name := range strings.Fields(string(out)) {
			if name == container {
				if err := exec.CommandContext(ctx, "docker", "rm", "--force", container).Run(); err != nil {
					return retain(fmt.Errorf("cannot remove driver container: %w", err))
				}
			}
		}
	}
	return nil
}

// stop runs the graceful close cycle for one driver.
func (m *managed) stop(ctx context.Context, reason string) {
	m.mu.Lock()
	cancel, done, cli, exited, server := m.cancel, m.loopDone, m.cli, m.exited, m.server
	m.mu.Unlock()
	if cancel != nil {
		cancel() // no more restarts
		<-done
	}
	grace := m.sup.opts.StopGrace
	var shutdownErr error
	if cli != nil {
		sctx, c := context.WithTimeout(ctx, grace)
		deadline := time.Now().Add(grace).UnixMilli()
		response, err := cli.Shutdown(sctx, &driverv1.ShutdownRequest{Reason: reason, DeadlineUnixMs: deadline})
		if err != nil {
			m.log().Warn("driver shutdown rpc failed", "err", err)
			shutdownErr = fmt.Errorf("driver shutdown failed: %w", err)
		} else if !response.GetOk() {
			shutdownErr = fmt.Errorf("driver refused shutdown: %s", response.GetError())
			m.log().Warn("driver refused shutdown", "err", response.GetError())
		}
		c()
		if server == nil && exited != nil {
			select {
			case <-exited:
			case <-time.After(grace):
			case <-ctx.Done():
			}
		}
	}
	if err := errors.Join(shutdownErr, m.terminate(grace, false)); err != nil {
		m.log().Error("driver cleanup failed", "err", err)
		m.set(StateFailed, err)
	} else {
		m.set(StateStopped, nil)
	}
}
