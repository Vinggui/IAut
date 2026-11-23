package kernel

import (
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/supervisor"
)

func TestLoadConfigValidation(t *testing.T) {
	p := filepath.Join(t.TempDir(), "c.json")
	_ = os.WriteFile(p, []byte(`{"drivers":[{"id":"a","cmd":"x","enabled":true,"source":"internet"}]}`), 0o600)
	if _, err := LoadConfig(p); err == nil {
		t.Fatal("unknown driver source must be rejected")
	}
	_ = os.WriteFile(p, []byte(`{"drivers":[{"id":"a","cmd":"x","enabled":true,"source":"local"}]}`), 0o600)
	c, err := LoadConfig(p)
	if err != nil || c.DataDir != "data" {
		t.Fatalf("%v %+v", err, c)
	}
}

func TestDisabledDriversAreNotStarted(t *testing.T) {
	cfg := Config{DataDir: t.TempDir(), RuntimeDir: t.TempDir(), Drivers: []DriverConfig{{ID: "off", Cmd: "x", Source: "local"}}}
	k, err := New(cfg, slog.Default(), supervisor.Options{})
	if err != nil {
		t.Fatal(err)
	}
	if n := len(k.Sup.Statuses()); n != 0 {
		t.Fatalf("disabled driver registered: %d", n)
	}
}

func TestConfiguredBuiltinDriver(t *testing.T) {
	rt, err := os.MkdirTemp("", "iaut")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(rt) })
	cfg := Config{DataDir: t.TempDir(), RuntimeDir: rt,
		Drivers: []DriverConfig{{ID: "dummy-inprocess", Runtime: "inprocess", Builtin: "dummy", Enabled: true, Source: "local"}}}
	k, err := New(cfg, slog.Default(), supervisor.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { k.St.Close() })
	if err := k.Sup.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer k.Sup.Stop(context.Background(), "test")
	if status := k.Sup.Statuses()[0]; status.State != supervisor.StateReady {
		t.Fatalf("builtin driver not ready: %+v", status)
	}
}

func TestInitialAIConfigSurvivesRestartWithoutOverwritingSettings(t *testing.T) {
	cfg := Config{DataDir: t.TempDir(), RuntimeDir: t.TempDir(),
		InitialAI: &ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyQuery,
			Local: ai.Endpoint{Endpoint: "http://ollama:11434", Model: "test"}}}
	k, err := New(cfg, slog.Default(), supervisor.Options{})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := k.St.Setting(context.Background(), "ai.config")
	if err != nil || !strings.Contains(raw, `"model":"test"`) {
		k.St.Close()
		t.Fatalf("initial config missing: %s %v", raw, err)
	}
	if err := k.St.SetSetting(context.Background(), "ai.config", `{"mode":"disabled","autonomy":"query"}`); err != nil {
		k.St.Close()
		t.Fatal(err)
	}
	if err := k.St.Close(); err != nil {
		t.Fatal(err)
	}
	k, err = New(cfg, slog.Default(), supervisor.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer k.St.Close()
	raw, err = k.St.Setting(context.Background(), "ai.config")
	if err != nil || raw != `{"mode":"disabled","autonomy":"query"}` {
		t.Fatalf("saved choice overwritten on restart: %s %v", raw, err)
	}
}

func TestRunStartsDriversAndBacksUpOnShutdown(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "dummy")
	if out, err := exec.Command("go", "build", "-o", bin, "github.com/Vinggui/iaut/drivers/dummy").CombinedOutput(); err != nil {
		t.Fatal(string(out))
	}
	rt, _ := os.MkdirTemp("", "iaut")
	defer os.RemoveAll(rt)
	cfg := Config{
		DataDir: t.TempDir(), RuntimeDir: rt, BackupOnShutdown: true,
		Drivers: []DriverConfig{{ID: "d1", Cmd: bin, Enabled: true, Source: "local"}},
	}
	k, err := New(cfg, slog.Default(), supervisor.Options{StopGrace: 3 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- k.Run(ctx) }()

	deadline := time.Now().Add(5 * time.Second)
	for {
		if st := k.Sup.Statuses(); len(st) == 1 && st[0].State == supervisor.StateReady {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("driver never ready")
		}
		time.Sleep(20 * time.Millisecond)
	}
	for len(k.Hub.Discoveries()) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("dummy device was not discovered")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if _, ok := k.Hub.Get("d1/dummy-1"); ok {
		t.Fatal("new device was active without approval")
	}
	if err := k.Hub.Accept(ctx, "d1/dummy-1"); err != nil {
		t.Fatalf("approve dummy: %v", err)
	}
	if _, err := k.Hub.Command(ctx, "d1/dummy-1", "switch", "on", "test"); err != nil {
		t.Fatalf("command approved dummy: %v", err)
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("kernel did not shut down")
	}
	if _, err := os.Stat(filepath.Join(cfg.DataDir, "drivers", "d1", "closed")); err != nil {
		t.Errorf("driver close cycle missing: %v", err)
	}
	m, _ := filepath.Glob(filepath.Join(cfg.DataDir, "backups", "*", "d1", "dummy-state.json"))
	if len(m) != 1 {
		t.Errorf("backup-on-shutdown file missing: %v", m)
	}
}

func TestRunServesAPIAndClosesStore(t *testing.T) {
	cfg := Config{DataDir: t.TempDir(), RuntimeDir: t.TempDir(), Listen: "127.0.0.1:0", BackupOnShutdown: true}
	k, err := New(cfg, slog.Default(), supervisor.Options{})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- k.Run(ctx) }()
	var addr string
	select {
	case addr = <-k.Addr:
	case <-time.After(5 * time.Second):
		t.Fatal("api did not start")
	}
	b, err := os.ReadFile(filepath.Join(cfg.DataDir, "connection-link.txt"))
	if err != nil {
		t.Fatal(err)
	}
	link, err := url.Parse(strings.TrimSpace(string(b)))
	if err != nil {
		t.Fatal(err)
	}
	q, _ := url.ParseQuery(strings.TrimPrefix(link.Fragment, "connect?"))
	req, _ := http.NewRequest("GET", "http://"+addr+"/api/v1/setup", nil)
	req.Header.Set("X-Iaut-Device", q.Get("bootstrap"))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("status %d", resp.StatusCode)
	}
	req, _ = http.NewRequest("GET", "http://"+addr+"/api/v1/system", nil)
	req.Header.Set("X-Iaut-Device", q.Get("bootstrap"))
	req.Header.Set("Origin", "http://other.example")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var sys struct{ ID, Name string }
	json.NewDecoder(resp.Body).Decode(&sys)
	resp.Body.Close()
	if sys.ID == "" || sys.Name == "" || resp.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("system info/CORS wrong: %+v %v", sys, resp.Header)
	}
	if id, err := k.St.Setting(ctx, "system.id"); err != nil || id != sys.ID || len(id) != 64 {
		t.Fatal("system id not persisted")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("shutdown hung")
	}
	if _, err := http.Get("http://" + addr + "/api/v1/setup"); err == nil {
		t.Fatal("server still up after shutdown")
	}
	matches, _ := filepath.Glob(filepath.Join(cfg.DataDir, "backups", "*", "iaut.db"))
	if len(matches) != 1 {
		t.Fatalf("store backup missing: %v", matches)
	}
}

func TestOriginURL(t *testing.T) {
	for in, want := range map[string]string{
		"127.0.0.1:8080": "http://127.0.0.1:8080",
		"0.0.0.0:8080":   "http://127.0.0.1:8080",
		"[::]:9000":      "http://127.0.0.1:9000",
		"192.168.1.5:80": "http://192.168.1.5:80",
	} {
		a, err := net.ResolveTCPAddr("tcp", in)
		if err != nil {
			t.Fatal(err)
		}
		if got := originURL(a); got != want {
			t.Errorf("%s: got %s want %s", in, got, want)
		}
	}
}

func TestRunStartsRemoteManagerOff(t *testing.T) {
	cfg := Config{DataDir: t.TempDir(), RuntimeDir: t.TempDir(), Listen: "127.0.0.1:0"}
	k, err := New(cfg, slog.Default(), supervisor.Options{})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- k.Run(ctx) }()
	select {
	case <-k.Addr:
	case <-time.After(5 * time.Second):
		t.Fatal("api did not start")
	}
	if k.Remote == nil || k.Remote.Status().State != "off" {
		t.Fatalf("remote access must default to off: %+v", k.Remote)
	}
	cancel()
	<-done
}
