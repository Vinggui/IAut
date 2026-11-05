package remote

import (
	"context"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// TestMain lets the test binary act as a fake cloudflared when FAKE_CLOUDFLARED is set.
func TestMain(m *testing.M) {
	if mode := os.Getenv("FAKE_CLOUDFLARED"); mode != "" {
		fakeCloudflared(mode)
		return
	}
	os.Exit(m.Run())
}

func fakeCloudflared(mode string) {
	if f := os.Getenv("FAKE_OUT"); f != "" {
		os.WriteFile(f, []byte(strings.Join(os.Args[1:], " ")+"\ntoken="+os.Getenv("TUNNEL_TOKEN")), 0o600)
	}
	switch mode {
	case "quick":
		fmt.Fprintln(os.Stderr, "2026-11-04T10:00:00Z INF |  https://brave-otter-12.trycloudflare.com  |")
		fmt.Fprintln(os.Stderr, "2026-11-04T10:00:01Z INF Registered tunnel connection connIndex=0")
	case "named":
		fmt.Fprintln(os.Stderr, "2026-11-04T10:00:01Z INF Registered tunnel connection connIndex=0")
	case "fail":
		fmt.Fprintln(os.Stderr, "2026-11-04T10:00:01Z ERR Provided Tunnel token is not valid.")
		os.Exit(1)
	}
	time.Sleep(time.Minute)
}

func fake(t *testing.T, mode string) (Factory, string) {
	t.Helper()
	out := t.TempDir() + "/args"
	return func(c Config, origin string) Provider {
		return &Cloudflare{Bin: os.Args[0], Config: c, Origin: origin, MinBackoff: 20 * time.Millisecond,
			ExtraEnv: []string{"FAKE_CLOUDFLARED=" + mode, "FAKE_OUT=" + out}}
	}, out
}

func waitState(t *testing.T, m *Manager, want string) Status {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if s := m.Status(); s.State == want {
			return s
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("state never became %q: %+v", want, m.Status())
	return Status{}
}

func TestValidate(t *testing.T) {
	ok := []Config{
		{Provider: ProviderNone},
		{Provider: ProviderCloudflare, Mode: ModeQuick},
		{Provider: ProviderCloudflare, Mode: ModeNamed, Hostname: "home.example.com", Token: "eyJabc"},
	}
	for _, c := range ok {
		if err := c.Validate(); err != nil {
			t.Errorf("%+v: %v", c, err)
		}
	}
	bad := []Config{
		{Provider: "ngrok"},
		{Provider: ProviderCloudflare, Mode: "magic"},
		{Provider: ProviderCloudflare, Mode: ModeNamed, Hostname: "home.example.com"},
		{Provider: ProviderCloudflare, Mode: ModeNamed, Hostname: "localhost", Token: "x"},
		{Provider: ProviderCloudflare, Mode: ModeNamed, Hostname: "bad_host.example.com", Token: "x"},
		{Provider: ProviderCloudflare, Mode: ModeNamed, Hostname: "home.example.com", Token: "a b"},
	}
	for _, c := range bad {
		if err := c.Validate(); err == nil {
			t.Errorf("%+v should be rejected", c)
		}
	}
	c := Config{Provider: " cloudflare ", Hostname: " HTTPS://Home.Example.com/ "}
	c.Normalize()
	if c.Provider != ProviderCloudflare || c.Mode != ModeNamed || c.Hostname != "home.example.com" {
		t.Fatalf("normalize: %+v", c)
	}
}

func TestQuickTunnelReportsPublicURL(t *testing.T) {
	f, out := fake(t, "quick")
	m := NewManager("http://127.0.0.1:8080", f, nil)
	defer m.Stop()
	m.Apply(Config{Provider: ProviderCloudflare, Mode: ModeQuick})
	s := waitState(t, m, StateOnline)
	if s.URL != "https://brave-otter-12.trycloudflare.com" || s.Provider != ProviderCloudflare {
		t.Fatalf("%+v", s)
	}
	b, _ := os.ReadFile(out)
	if !strings.Contains(string(b), "--url http://127.0.0.1:8080") || !strings.HasSuffix(string(b), "token=") {
		t.Fatalf("quick tunnel args: %q", b)
	}
}

func TestNamedTunnelPassesTokenThroughEnvironment(t *testing.T) {
	f, out := fake(t, "named")
	m := NewManager("http://127.0.0.1:8080", f, nil)
	defer m.Stop()
	m.Apply(Config{Provider: ProviderCloudflare, Mode: ModeNamed, Hostname: "home.example.com", Token: "eyJsecret"})
	s := waitState(t, m, StateOnline)
	if s.URL != "https://home.example.com" {
		t.Fatalf("%+v", s)
	}
	b, _ := os.ReadFile(out)
	if strings.Contains(strings.Split(string(b), "\n")[0], "eyJsecret") || !strings.HasSuffix(string(b), "token=eyJsecret") {
		t.Fatalf("token must be in the environment, not the arguments: %q", b)
	}
}

func TestFailureShowsCloudflaredErrorAndRetries(t *testing.T) {
	f, out := fake(t, "fail")
	m := NewManager("http://127.0.0.1:8080", f, nil)
	defer m.Stop()
	m.Apply(Config{Provider: ProviderCloudflare, Mode: ModeNamed, Hostname: "home.example.com", Token: "bad"})
	s := waitState(t, m, StateError)
	if s.Error != "Provided Tunnel token is not valid." {
		t.Fatalf("%+v", s)
	}
	// It keeps retrying: the fake is started again after the backoff.
	os.Remove(out)
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(out); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("cloudflared was not restarted")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestMissingBinary(t *testing.T) {
	m := NewManager("http://127.0.0.1:8080", NewCloudflareFactory("/nonexistent/cloudflared"), nil)
	defer m.Stop()
	m.Apply(Config{Provider: ProviderCloudflare, Mode: ModeQuick})
	if s := waitState(t, m, StateError); !strings.Contains(s.Error, "not installed") {
		t.Fatalf("%+v", s)
	}
}

func TestApplyNoneAndStopTurnOff(t *testing.T) {
	f, _ := fake(t, "quick")
	m := NewManager("http://127.0.0.1:8080", f, nil)
	if s := m.Status(); s.State != StateOff {
		t.Fatalf("%+v", s)
	}
	m.Apply(Config{Provider: ProviderCloudflare, Mode: ModeQuick})
	waitState(t, m, StateOnline)
	m.Apply(Config{Provider: ProviderNone})
	if s := m.Status(); s.State != StateOff || s.URL != "" {
		t.Fatalf("%+v", s)
	}
	m.Stop()
	m.Stop()
}

// A provider that was replaced must not overwrite the new provider's status.
type chatty struct {
	mu      sync.Mutex
	report  func(Status)
	started chan struct{}
}

func (c *chatty) Run(ctx context.Context, report func(Status)) {
	c.mu.Lock()
	c.report = report
	c.mu.Unlock()
	close(c.started)
	<-ctx.Done()
}

func TestStaleProviderCannotReport(t *testing.T) {
	first := &chatty{started: make(chan struct{})}
	n := 0
	m := NewManager("o", func(Config, string) Provider {
		n++
		if n == 1 {
			return first
		}
		return &chatty{started: make(chan struct{})}
	}, nil)
	defer m.Stop()
	m.Apply(Config{Provider: ProviderCloudflare, Mode: ModeQuick})
	<-first.started
	m.Apply(Config{Provider: ProviderCloudflare, Mode: ModeQuick})
	first.mu.Lock()
	first.report(Status{State: StateOnline, URL: "https://stale"})
	first.mu.Unlock()
	if s := m.Status(); s.URL == "https://stale" {
		t.Fatalf("stale report applied: %+v", s)
	}
}
