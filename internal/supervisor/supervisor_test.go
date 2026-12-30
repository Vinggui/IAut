package supervisor

import (
	"context"
	"database/sql"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"google.golang.org/grpc"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	dummydriver "github.com/Vinggui/iaut/drivers/dummy/driver"
	"github.com/Vinggui/iaut/internal/drivertest"
)

var dummyBin string

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "iaut-dummy")
	if err != nil {
		panic(err)
	}
	dummyBin = filepath.Join(dir, "dummy")
	out, err := exec.Command("go", "build", "-o", dummyBin, "github.com/Vinggui/iaut/drivers/dummy").CombinedOutput()
	if err != nil {
		panic(string(out))
	}
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

func newSup(t *testing.T, mod func(*Options)) *Supervisor {
	t.Helper()
	// unix socket paths are length limited, so keep the runtime dir short
	rt, err := os.MkdirTemp("", "iaut")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(rt) })
	o := Options{
		RuntimeDir: rt, DataDir: t.TempDir(),
		StartTimeout: 5 * time.Second, HealthInterval: 100 * time.Millisecond,
		StopGrace: 3 * time.Second, BackoffMin: 50 * time.Millisecond, BackoffMax: 200 * time.Millisecond,
	}
	if mod != nil {
		mod(&o)
	}
	return New(o)
}

func waitState(t *testing.T, s *Supervisor, id string, want State, d time.Duration) Status {
	t.Helper()
	deadline := time.Now().Add(d)
	for {
		for _, st := range s.Statuses() {
			if st.ID == id && st.State == want {
				return st
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("driver %s never reached %s: %+v", id, want, s.Statuses())
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestStartReadyAndCommand(t *testing.T) {
	s := newSup(t, nil)
	if err := s.Add(Spec{ID: "d1", Cmd: dummyBin}); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer s.Stop(ctx, "test")

	st := waitState(t, s, "d1", StateReady, 5*time.Second)
	if st.Manifest.GetName() != "dummy" {
		t.Errorf("manifest = %v", st.Manifest)
	}
	c, ok := s.Client("d1")
	if !ok {
		t.Fatal("no client")
	}
	r, err := c.Command(ctx, &driverv1.CommandRequest{CommandId: "x", DeviceId: "dummy-1", IoId: "switch", Value: "on"})
	if err != nil || r.GetStatus() != driverv1.CommandResponse_STATUS_DONE {
		t.Fatalf("command: %v %v", err, r)
	}
}

func TestExternalDriverReconnectsAndPreservesSocket(t *testing.T) {
	s := newSup(t, func(o *Options) {
		o.StartTimeout = 200 * time.Millisecond
		o.BreakerFails = 1
		o.HealthInterval = 100 * time.Millisecond
		o.HealthFailures = 1
	})
	socket := filepath.Join(s.opts.RuntimeDir, "external.sock")
	if err := s.Add(Spec{ID: "external", Runtime: "external", Socket: socket}); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer s.Stop(ctx, "test")
	time.Sleep(500 * time.Millisecond)
	if s.Statuses()[0].State == StateBroken {
		t.Fatal("external driver stopped retrying while its sidecar was unavailable")
	}
	start := func() *grpc.Server {
		_ = os.Remove(socket)
		listener, err := net.Listen("unix", socket)
		if err != nil {
			t.Fatal(err)
		}
		server := grpc.NewServer()
		driverv1.RegisterDriverServer(server, dummydriver.New())
		go server.Serve(listener)
		return server
	}
	child := start()
	defer func() { child.Stop() }()
	waitState(t, s, "external", StateReady, 5*time.Second)
	if _, err := os.Stat(socket); err != nil {
		t.Fatalf("external socket removed: %v", err)
	}
	child.Stop()
	waitState(t, s, "external", StateFailed, 5*time.Second)
	child = start()
	waitState(t, s, "external", StateReady, 5*time.Second)
	s.Stop(ctx, "test")
	if _, err := os.Stat(filepath.Join(s.opts.DataDir, "external", "closed")); err != nil {
		t.Fatalf("external driver did not receive shutdown: %v", err)
	}
}

type failingExternalDriver struct {
	driverv1.DriverServer
	failing atomic.Bool
}

func (d *failingExternalDriver) Health(ctx context.Context, req *driverv1.HealthRequest) (*driverv1.HealthResponse, error) {
	if d.failing.Load() {
		return &driverv1.HealthResponse{Status: driverv1.HealthResponse_STATUS_FAILING}, nil
	}
	return d.DriverServer.Health(ctx, req)
}

// restartableDriver loses its initialization, like a sidecar that restarted unnoticed.
type restartableDriver struct {
	driverv1.DriverServer
	initialized atomic.Bool
	inits       atomic.Int32
}

func (d *restartableDriver) Init(ctx context.Context, req *driverv1.InitRequest) (*driverv1.InitResponse, error) {
	d.inits.Add(1)
	d.initialized.Store(true)
	return d.DriverServer.Init(ctx, req)
}

func (d *restartableDriver) Health(ctx context.Context, req *driverv1.HealthRequest) (*driverv1.HealthResponse, error) {
	if !d.initialized.Load() {
		return &driverv1.HealthResponse{Status: driverv1.HealthResponse_STATUS_STARTING}, nil
	}
	return d.DriverServer.Health(ctx, req)
}

func TestExternalDriverIsReinitializedAfterFastRestart(t *testing.T) {
	s := newSup(t, func(o *Options) { o.HealthInterval = 50 * time.Millisecond })
	socket := filepath.Join(s.opts.RuntimeDir, "fast.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	server := grpc.NewServer()
	driver := &restartableDriver{DriverServer: dummydriver.New()}
	driverv1.RegisterDriverServer(server, driver)
	go server.Serve(listener)
	defer server.Stop()
	if err := s.Add(Spec{ID: "external", Runtime: "external", Socket: socket}); err != nil {
		t.Fatal(err)
	}
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer s.Stop(context.Background(), "test")
	waitState(t, s, "external", StateReady, 5*time.Second)
	driver.initialized.Store(false)
	for end := time.Now().Add(5 * time.Second); driver.inits.Load() < 2; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("restarted external driver was not initialized again")
		}
	}
	waitState(t, s, "external", StateReady, 5*time.Second)
}

func TestExternalUnhealthyDriverReceivesRestartRequest(t *testing.T) {
	s := newSup(t, func(o *Options) {
		o.HealthInterval = 50 * time.Millisecond
		o.HealthFailures = 1
	})
	socket := filepath.Join(s.opts.RuntimeDir, "unhealthy.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	server := grpc.NewServer()
	driver := &failingExternalDriver{DriverServer: dummydriver.New()}
	driverv1.RegisterDriverServer(server, driver)
	go server.Serve(listener)
	defer server.Stop()
	if err := s.Add(Spec{ID: "external", Runtime: "external", Socket: socket}); err != nil {
		t.Fatal(err)
	}
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer s.Stop(context.Background(), "test")
	waitState(t, s, "external", StateReady, 5*time.Second)
	driver.failing.Store(true)
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(filepath.Join(s.opts.DataDir, "external", "closed")); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("unhealthy external driver did not receive shutdown request")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestContainerDriverLifecycleWithDockerStub(t *testing.T) {
	dir := t.TempDir()
	trace := filepath.Join(dir, "calls")
	docker := `#!/bin/sh
printf '%s\n' "$@" >> "$FAKE_TRACE"
case "$1" in
  run)
    shift
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --pull=never|--rm) shift ;;
        --name|--label|--network|--user|--mount) shift 2 ;;
        --env) export "$2"; shift 2 ;;
        test-image) shift; exec "$FAKE_DRIVER" "$@" ;;
        *) exit 2 ;;
      esac
    done
    exit 2 ;;
  container) exit 0 ;;
  stop|rm) exit 0 ;;
  *) exit 2 ;;
esac
`
	if err := os.WriteFile(filepath.Join(dir, "docker"), []byte(docker), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("FAKE_TRACE", trace)
	t.Setenv("FAKE_DRIVER", dummyBin)
	backupRoot := t.TempDir()
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	relativeBackup, err := filepath.Rel(cwd, backupRoot)
	if err != nil {
		t.Fatal(err)
	}
	s := newSup(t, func(o *Options) { o.BackupRoot = relativeBackup })
	if err := s.Add(Spec{ID: "container", Runtime: "container", Image: "test-image"}); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	waitState(t, s, "container", StateReady, 5*time.Second)
	client, ok := s.Client("container")
	if !ok {
		t.Fatal("container driver not connected")
	}
	devices, err := client.Discover(ctx, &driverv1.DiscoverRequest{})
	if err != nil || len(devices.GetDevices()) != 1 {
		t.Fatalf("container discovery: %v %v", devices, err)
	}
	backup := s.BackupAll(ctx, filepath.Join(relativeBackup, "snapshot"))
	if err := backup["container"]; err != nil {
		t.Fatalf("container backup: %v", err)
	}
	if _, err := os.Stat(filepath.Join(backupRoot, "snapshot", "container", "dummy-state.json")); err != nil {
		t.Fatalf("container backup file: %v", err)
	}
	if err := s.BackupAll(ctx, t.TempDir())["container"]; err == nil {
		t.Fatal("accepted a backup outside the mounted root")
	}
	s.Stop(ctx, "container-test")
	if got := s.Statuses()[0]; got.State != StateStopped {
		t.Fatalf("container stop: %+v", got)
	}
	if data, err := os.ReadFile(filepath.Join(s.opts.DataDir, "container", "closed")); err != nil || string(data) != "container-test" {
		t.Fatalf("container did not receive shutdown: %q %v", data, err)
	}
	calls, err := os.ReadFile(trace)
	if err != nil || !strings.Contains(string(calls), "run\n") || !strings.Contains(string(calls), "container\n") ||
		!strings.Contains(string(calls), "type=bind,src="+backupRoot+",dst="+backupRoot) {
		t.Fatalf("docker calls: %q %v", calls, err)
	}
}

func TestInProcessDriverLifecycle(t *testing.T) {
	s := newSup(t, func(o *Options) {
		o.Builtins = map[string]func() driverv1.DriverServer{"dummy": func() driverv1.DriverServer { return dummydriver.New() }}
	})
	if err := s.Add(Spec{ID: "thread", Runtime: "inprocess", Builtin: "dummy"}); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	waitState(t, s, "thread", StateReady, 5*time.Second)
	client, ok := s.Client("thread")
	if !ok {
		t.Fatal("in-process driver not connected")
	}
	response, err := client.Command(ctx, &driverv1.CommandRequest{CommandId: "test", DeviceId: "dummy-1", IoId: "switch", Value: "on"})
	if err != nil || response.GetStatus() != driverv1.CommandResponse_STATUS_DONE {
		t.Fatalf("command: %v %v", response, err)
	}
	s.Stop(ctx, "thread-test")
	if got := s.Statuses()[0]; got.State != StateStopped {
		t.Fatalf("thread stop: %+v", got)
	}
	if data, err := os.ReadFile(filepath.Join(s.opts.DataDir, "thread", "closed")); err != nil || string(data) != "thread-test" {
		t.Fatalf("in-process driver did not receive shutdown: %q %v", data, err)
	}
}

type refusingShutdownDriver struct {
	driverv1.UnimplementedDriverServer
}

func (*refusingShutdownDriver) Init(context.Context, *driverv1.InitRequest) (*driverv1.InitResponse, error) {
	return &driverv1.InitResponse{Ok: true, Manifest: &driverv1.Manifest{ApiVersion: APIVersion}}, nil
}

func (*refusingShutdownDriver) Health(context.Context, *driverv1.HealthRequest) (*driverv1.HealthResponse, error) {
	return &driverv1.HealthResponse{Status: driverv1.HealthResponse_STATUS_READY}, nil
}

func (*refusingShutdownDriver) Shutdown(context.Context, *driverv1.ShutdownRequest) (*driverv1.ShutdownResponse, error) {
	return &driverv1.ShutdownResponse{Ok: false, Error: "cleanup failed"}, nil
}

func TestInProcessDriverShutdownFailureIsReported(t *testing.T) {
	s := newSup(t, func(o *Options) {
		o.Builtins = map[string]func() driverv1.DriverServer{"refusing": func() driverv1.DriverServer { return &refusingShutdownDriver{} }}
	})
	if err := s.Add(Spec{ID: "refusing", Runtime: "inprocess", Builtin: "refusing"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	waitState(t, s, "refusing", StateReady, 5*time.Second)
	s.Stop(context.Background(), "test")
	if status := s.Statuses()[0]; status.State != StateFailed || !strings.Contains(status.LastErr, "cleanup failed") {
		t.Fatalf("driver refusal was not reported: %+v", status)
	}
}

func TestContainerCleanupFailureIsReportedAndRetried(t *testing.T) {
	dir := t.TempDir()
	flag := filepath.Join(dir, "unavailable")
	if err := os.WriteFile(flag, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	script := `#!/bin/sh
case "$1" in
  run) exit 1 ;;
  container) [ ! -e "$FAKE_UNAVAILABLE" ] ;;
  *) exit 1 ;;
esac
`
	if err := os.WriteFile(filepath.Join(dir, "docker"), []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("FAKE_UNAVAILABLE", flag)
	s := newSup(t, func(o *Options) { o.BreakerFails = 1 })
	if err := s.Add(Spec{ID: "container", Runtime: "container", Image: "test-image"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	if status := waitState(t, s, "container", StateBroken, 5*time.Second); !strings.Contains(status.LastErr, "cleanup") {
		t.Fatalf("cleanup error not reported: %+v", status)
	}
	s.Stop(context.Background(), "test")
	if status := s.Statuses()[0]; status.State != StateFailed {
		t.Fatalf("unverified cleanup reported as stopped: %+v", status)
	}
	if err := os.Remove(flag); err != nil {
		t.Fatal(err)
	}
	s.Stop(context.Background(), "retry")
	if status := s.Statuses()[0]; status.State != StateStopped {
		t.Fatalf("cleanup was not retried: %+v", status)
	}
}

func TestContainerStartupFailureStopsAndRemovesContainer(t *testing.T) {
	dir := t.TempDir()
	trace := filepath.Join(dir, "calls")
	script := `#!/bin/sh
printf '%s\n' "$1" >> "$FAKE_TRACE"
case "$1" in
  run) exec sleep 30 ;;
  stop) exit 1 ;;
  container) name="$5"; printf '%s\n' "${name#name=}" ;;
  rm) exit 0 ;;
  *) exit 2 ;;
esac
`
	if err := os.WriteFile(filepath.Join(dir, "docker"), []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("FAKE_TRACE", trace)
	s := newSup(t, func(o *Options) {
		o.StartTimeout = 300 * time.Millisecond
		o.StopGrace = 300 * time.Millisecond
		o.BreakerFails = 1
	})
	if err := s.Add(Spec{ID: "container", Runtime: "container", Image: "test-image"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	waitState(t, s, "container", StateBroken, 3*time.Second)
	calls, err := os.ReadFile(trace)
	if err != nil || !strings.Contains(string(calls), "stop\n") || !strings.Contains(string(calls), "rm\n") {
		t.Fatalf("container was not stopped and removed: %q %v", calls, err)
	}
	s.Stop(context.Background(), "test")
}

func TestRejectInvalidDriverRuntimeSpecifications(t *testing.T) {
	s := newSup(t, nil)
	for _, spec := range []Spec{
		{ID: "bad-mode", Runtime: "other", Cmd: dummyBin},
		{ID: "no-image", Runtime: "container"},
		{ID: "bad-network", Runtime: "container", Image: "image", Network: "invalid"},
		{ID: "bad-image", Runtime: "container", Image: "--privileged"},
		{ID: "unknown-builtin", Runtime: "inprocess", Builtin: "missing"},
		{ID: "mixed", Runtime: "container", Image: "image", Cmd: dummyBin},
	} {
		if err := s.Add(spec); err == nil {
			t.Errorf("accepted invalid runtime specification %q", spec.ID)
		}
	}
}

func TestDriverDatabasesAreSeparateAndPersistent(t *testing.T) {
	s := newSup(t, nil)
	for _, id := range []string{"d1", "d2"} {
		if err := s.Add(Spec{ID: id, Cmd: dummyBin}); err != nil {
			t.Fatal(err)
		}
	}
	ctx := context.Background()
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"d1", "d2"} {
		waitState(t, s, id, StateReady, 5*time.Second)
		dir := filepath.Join(s.opts.DataDir, id)
		path := filepath.Join(dir, "driver.sqlite3")
		if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
			t.Fatalf("private database %s: %v %v", id, info, err)
		}
		if info, err := os.Stat(dir); err != nil || info.Mode().Perm() != 0o700 {
			t.Fatalf("private directory %s: %v %v", id, info, err)
		}
		db, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec("CREATE TABLE secrets (value TEXT); INSERT INTO secrets VALUES (?)", id); err != nil {
			t.Fatal(err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
	}
	s.Stop(ctx, "restart")
	restarted := New(s.opts)
	for _, id := range []string{"d1", "d2"} {
		if err := restarted.Add(Spec{ID: id, Cmd: dummyBin}); err != nil {
			t.Fatal(err)
		}
	}
	if err := restarted.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer restarted.Stop(ctx, "test")
	for _, id := range []string{"d1", "d2"} {
		waitState(t, restarted, id, StateReady, 5*time.Second)
		db, err := sql.Open("sqlite", filepath.Join(s.opts.DataDir, id, "driver.sqlite3"))
		if err != nil {
			t.Fatal(err)
		}
		var got string
		err = db.QueryRow("SELECT value FROM secrets").Scan(&got)
		db.Close()
		if err != nil || got != id {
			t.Fatalf("database for %s: got %q, err=%v", id, got, err)
		}
	}
}

func TestRejectDriverIDsThatEscapeStorage(t *testing.T) {
	s := newSup(t, nil)
	for _, id := range []string{".", "..", "../other", "x/y", `x\y`} {
		if err := s.Add(Spec{ID: id, Cmd: dummyBin}); err == nil {
			t.Errorf("accepted unsafe driver ID %q", id)
		}
	}
}

func TestDriverDatabaseRejectsSymlink(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "other")
	if err := os.WriteFile(target, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "driver.sqlite3")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if err := prepareDatabase(link); err == nil {
		t.Fatal("accepted a symlink as a driver database")
	}
	if data, err := os.ReadFile(target); err != nil || string(data) != "keep" {
		t.Fatalf("changed symlink target: %q, %v", data, err)
	}
}

func TestFailingDriverDoesNotBlockBootAndBreakerOpens(t *testing.T) {
	s := newSup(t, func(o *Options) { o.BreakerFails = 3 })
	_ = s.Add(Spec{ID: "bad", Cmd: "/bin/false"})
	_ = s.Add(Spec{ID: "good", Cmd: dummyBin})
	ctx := context.Background()
	start := time.Now()
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer s.Stop(ctx, "test")
	if time.Since(start) > 4*time.Second {
		t.Errorf("boot blocked by failing driver: %v", time.Since(start))
	}
	waitState(t, s, "good", StateReady, 5*time.Second)
	st := waitState(t, s, "bad", StateBroken, 5*time.Second)
	if st.LastErr == "" {
		t.Error("expected last error")
	}
}

func TestCrashRestart(t *testing.T) {
	s := newSup(t, nil)
	_ = s.Add(Spec{ID: "d1", Cmd: dummyBin})
	ctx := context.Background()
	_ = s.Start(ctx)
	defer s.Stop(ctx, "test")
	waitState(t, s, "d1", StateReady, 5*time.Second)

	m := s.drivers["d1"]
	m.mu.Lock()
	pid := m.cmd.Process.Pid
	m.mu.Unlock()
	_ = syscall.Kill(pid, syscall.SIGKILL)

	deadline := time.Now().Add(8 * time.Second)
	for {
		st := s.Statuses()[0]
		if st.State == StateReady && st.Restarts >= 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("driver not restarted: %+v", st)
		}
		time.Sleep(20 * time.Millisecond)
	}
	if _, ok := s.Client("d1"); !ok {
		t.Error("client unavailable after restart")
	}
}

func TestGracefulShutdownRunsDriverCloseCycle(t *testing.T) {
	s := newSup(t, nil)
	_ = s.Add(Spec{ID: "d1", Cmd: dummyBin})
	ctx := context.Background()
	_ = s.Start(ctx)
	waitState(t, s, "d1", StateReady, 5*time.Second)

	s.Stop(ctx, "system-stop")
	if st := s.Statuses()[0]; st.State != StateStopped {
		t.Errorf("state = %s", st.State)
	}
	b, err := os.ReadFile(filepath.Join(s.opts.DataDir, "d1", "closed"))
	if err != nil || string(b) != "system-stop" {
		t.Fatalf("driver close cycle did not run: %q %v", b, err)
	}
}

func TestStopOrderIsReverseOfStartOrder(t *testing.T) {
	s := newSup(t, nil)
	_ = s.Add(Spec{ID: "a", Cmd: dummyBin, Priority: 1})
	_ = s.Add(Spec{ID: "b", Cmd: dummyBin, Priority: 2})
	ctx := context.Background()
	_ = s.Start(ctx)
	waitState(t, s, "a", StateReady, 5*time.Second)
	waitState(t, s, "b", StateReady, 5*time.Second)
	s.Stop(ctx, "order")

	mt := func(id string) time.Time {
		fi, err := os.Stat(filepath.Join(s.opts.DataDir, id, "closed"))
		if err != nil {
			t.Fatal(err)
		}
		return fi.ModTime()
	}
	if mt("b").After(mt("a")) {
		t.Errorf("b (priority 2) must close before a (priority 1)")
	}
}

func TestStopKillsStuckDriver(t *testing.T) {
	s := newSup(t, func(o *Options) {
		o.StopGrace = 300 * time.Millisecond
		o.StartTimeout = 500 * time.Millisecond
		o.BreakerFails = 1
	})
	// ignores everything and never opens the socket: must still be reaped by Stop.
	_ = s.Add(Spec{ID: "stuck", Cmd: "/bin/sh", Args: []string{"-c", "trap '' TERM; sleep 30"}})
	ctx := context.Background()
	_ = s.Start(ctx)
	done := make(chan struct{})
	go func() { s.Stop(ctx, "t"); close(done) }()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("Stop hung on stuck driver")
	}
}

func TestOrphanPrevention(t *testing.T) {
	// a driver started via the supervisor lives in its own process group (killable as a unit)
	s := newSup(t, nil)
	_ = s.Add(Spec{ID: "d1", Cmd: dummyBin})
	ctx := context.Background()
	_ = s.Start(ctx)
	defer s.Stop(ctx, "t")
	waitState(t, s, "d1", StateReady, 5*time.Second)
	m := s.drivers["d1"]
	m.mu.Lock()
	pid := m.cmd.Process.Pid
	m.mu.Unlock()
	pgid, err := syscall.Getpgid(pid)
	if err != nil || pgid != pid {
		t.Errorf("driver must lead its own process group: pgid=%d pid=%d err=%v", pgid, pid, err)
	}
}

func TestBackupAll(t *testing.T) {
	s := newSup(t, nil)
	_ = s.Add(Spec{ID: "d1", Cmd: dummyBin})
	ctx := context.Background()
	_ = s.Start(ctx)
	defer s.Stop(ctx, "t")
	waitState(t, s, "d1", StateReady, 5*time.Second)

	dir := t.TempDir()
	res := s.BackupAll(ctx, dir)
	if err, ok := res["d1"]; !ok || err != nil {
		t.Fatalf("backup result: %v", res)
	}
	if _, err := os.Stat(filepath.Join(dir, "d1", "dummy-state.json")); err != nil {
		t.Error(err)
	}
}

type backupExternalDriver struct {
	driverv1.DriverServer
	link bool
	dir  atomic.Value
}

func (d *backupExternalDriver) PrepareBackup(_ context.Context, r *driverv1.PrepareBackupRequest) (*driverv1.PrepareBackupResponse, error) {
	d.dir.Store(r.GetTargetDir())
	err := os.WriteFile(filepath.Join(r.GetTargetDir(), "state"), []byte("saved"), 0o600)
	if d.link {
		err = os.Symlink("/etc/hostname", filepath.Join(r.GetTargetDir(), "link"))
	}
	return &driverv1.PrepareBackupResponse{Ok: err == nil}, nil
}

func TestExternalBackupIsCollectedFromDriverDataDir(t *testing.T) {
	for _, link := range []bool{false, true} {
		s := newSup(t, nil)
		socket := filepath.Join(s.opts.RuntimeDir, "backup.sock")
		listener, err := net.Listen("unix", socket)
		if err != nil {
			t.Fatal(err)
		}
		server := grpc.NewServer()
		driver := &backupExternalDriver{DriverServer: dummydriver.New(), link: link}
		driverv1.RegisterDriverServer(server, driver)
		go server.Serve(listener)
		defer server.Stop()
		if err := s.Add(Spec{ID: "external", Runtime: "external", Socket: socket}); err != nil {
			t.Fatal(err)
		}
		if err := s.Start(context.Background()); err != nil {
			t.Fatal(err)
		}
		defer s.Stop(context.Background(), "test")
		waitState(t, s, "external", StateReady, 5*time.Second)
		dir := t.TempDir()
		err = s.BackupAll(context.Background(), dir)["external"]
		if staging := driver.dir.Load().(string); filepath.Dir(staging) != filepath.Join(s.opts.DataDir, "external") {
			t.Fatalf("staging outside the driver's data directory: %s", staging)
		} else if _, statErr := os.Stat(staging); !os.IsNotExist(statErr) {
			t.Fatalf("staging directory was not removed: %v", statErr)
		}
		if link {
			if err == nil {
				t.Fatal("a link in a driver backup must be refused")
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		if data, err := os.ReadFile(filepath.Join(dir, "external", "state")); err != nil || string(data) != "saved" {
			t.Fatalf("%q %v", data, err)
		}
	}
}

func TestAddValidation(t *testing.T) {
	s := newSup(t, nil)
	if err := s.Add(Spec{}); err == nil {
		t.Error("empty spec must fail")
	}
	_ = s.Add(Spec{ID: "a", Cmd: "x"})
	if err := s.Add(Spec{ID: "a", Cmd: "x"}); err == nil || !strings.Contains(err.Error(), "duplicate") {
		t.Errorf("duplicate must fail: %v", err)
	}
}

// The dummy driver must pass the shared conformance suite.
func TestDummyConformance(t *testing.T) {
	s := newSup(t, nil)
	_ = s.Add(Spec{ID: "conf", Cmd: dummyBin})
	ctx := context.Background()
	_ = s.Start(ctx)
	defer s.Stop(ctx, "t")
	waitState(t, s, "conf", StateReady, 5*time.Second)
	c, _ := s.Client("conf")
	// Init is idempotent for the dummy, so the suite can run against an already-started driver.
	drivertest.Run(t, c, drivertest.Case{DeviceID: "dummy-1", IOID: "switch", Value: "on"})
}
