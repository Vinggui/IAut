// Package supervisor starts, monitors, restarts and gracefully stops driver processes.
package supervisor

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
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
	Cmd      string
	Args     []string
	Env      []string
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

// Supervisor owns every driver process.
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
	if spec.ID == "" || spec.Cmd == "" {
		return errors.New("driver id and cmd are required")
	}
	if spec.ID == "." || spec.ID == ".." || strings.ContainsAny(spec.ID, `/\`) {
		return errors.New("driver id must be a single path component")
	}
	if _, dup := s.drivers[spec.ID]; dup {
		return fmt.Errorf("duplicate driver %q", spec.ID)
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

// Stop shuts drivers down in reverse priority order: Shutdown RPC, then SIGTERM, then SIGKILL.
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

	mu       sync.Mutex
	state    State
	restarts int
	lastErr  string
	manifest *driverv1.Manifest
	conn     *grpc.ClientConn
	cli      driverv1.DriverClient
	cmd      *exec.Cmd
	exited   chan struct{}
	cancel   context.CancelFunc
	loopDone chan struct{}
	firstTry chan struct{}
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
			m.terminate(o.StopGrace)
			consecutive++
			signalFirst()
			if consecutive >= o.BreakerFails {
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
			m.terminate(o.StopGrace)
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

// launch starts the process, connects and performs the Init handshake.
func (m *managed) launch(ctx context.Context) error {
	o := m.sup.opts
	sock := filepath.Join(o.RuntimeDir, m.spec.ID+".sock")
	_ = os.Remove(sock)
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

	cmd := exec.Command(m.spec.Cmd, m.spec.Args...)
	cmd.Env = append(append(os.Environ(), m.spec.Env...), driversdk.EnvSocket+"="+sock)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	configureProc(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	exited := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(exited)
	}()
	m.mu.Lock()
	m.cmd, m.exited = cmd, exited
	m.mu.Unlock()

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
			return errors.New("process exited")
		case <-t.C:
			hctx, cancel := context.WithTimeout(ctx, o.HealthInterval)
			h, err := cli.Health(hctx, &driverv1.HealthRequest{})
			cancel()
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

// terminate force-ends the process group: SIGTERM, then SIGKILL after grace.
func (m *managed) terminate(grace time.Duration) {
	m.mu.Lock()
	cmd, exited, conn := m.cmd, m.exited, m.conn
	m.cmd, m.conn, m.cli = nil, nil, nil
	m.mu.Unlock()
	if conn != nil {
		_ = conn.Close()
	}
	if cmd == nil {
		return
	}
	signalGroup(cmd, syscall.SIGTERM)
	select {
	case <-exited:
	case <-time.After(grace):
		signalGroup(cmd, syscall.SIGKILL)
		<-exited
	}
}

// stop runs the graceful close cycle for one driver.
func (m *managed) stop(ctx context.Context, reason string) {
	m.mu.Lock()
	cancel, done, cli, exited := m.cancel, m.loopDone, m.cli, m.exited
	m.mu.Unlock()
	if cancel != nil {
		cancel() // no more restarts
		<-done
	}
	grace := m.sup.opts.StopGrace
	if cli != nil {
		sctx, c := context.WithTimeout(ctx, grace)
		deadline := time.Now().Add(grace).UnixMilli()
		if _, err := cli.Shutdown(sctx, &driverv1.ShutdownRequest{Reason: reason, DeadlineUnixMs: deadline}); err != nil {
			m.log().Warn("driver shutdown rpc failed", "err", err)
		}
		c()
		select {
		case <-exited:
		case <-time.After(grace):
		case <-ctx.Done():
		}
	}
	m.terminate(grace)
	m.set(StateStopped, nil)
}
