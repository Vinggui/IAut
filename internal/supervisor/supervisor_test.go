package supervisor

import (
	"context"
	"database/sql"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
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
