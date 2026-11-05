// Package remote makes the kernel reachable from outside the home without opening ports: a
// provider keeps an outbound connection to a relay or tunnel service. Providers are pluggable;
// Cloudflare Tunnel is the first. The kernel still authenticates every request, and local access
// keeps working when the provider is down.
package remote

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"time"
)

// SettingKey is where the configuration is stored in the settings table.
const SettingKey = "remote.config"

// Provider ids stored in Config.Provider.
const (
	ProviderNone       = "none"
	ProviderCloudflare = "cloudflare"
)

// Cloudflare modes: a named tunnel (own domain, stable address) or a quick tunnel (random
// trycloudflare.com address that changes on every restart; for trying things out only).
const (
	ModeNamed = "named"
	ModeQuick = "quick"
)

// States reported in Status.State.
const (
	StateOff      = "off"
	StateStarting = "starting"
	StateOnline   = "online"
	StateError    = "error"
)

type Config struct {
	Provider string `json:"provider"`
	Mode     string `json:"mode"`
	Hostname string `json:"hostname"`        // public host of a named tunnel, e.g. home.example.com
	Token    string `json:"token,omitempty"` // named tunnel token; write-only for clients
}

func Default() Config { return Config{Provider: ProviderNone, Mode: ModeNamed} }

func (c *Config) Normalize() {
	c.Provider = strings.TrimSpace(c.Provider)
	if c.Provider == "" {
		c.Provider = ProviderNone
	}
	c.Mode = strings.TrimSpace(c.Mode)
	if c.Mode == "" {
		c.Mode = ModeNamed
	}
	h := strings.ToLower(strings.TrimSpace(c.Hostname))
	h = strings.TrimPrefix(strings.TrimPrefix(h, "https://"), "http://")
	c.Hostname = strings.TrimSuffix(h, "/")
	c.Token = strings.TrimSpace(c.Token)
}

func (c Config) Validate() error {
	switch c.Provider {
	case ProviderNone:
		return nil
	case ProviderCloudflare:
	default:
		return errors.New("unknown provider")
	}
	switch c.Mode {
	case ModeQuick:
		return nil
	case ModeNamed:
	default:
		return errors.New("unknown mode")
	}
	if !validHost(c.Hostname) {
		return errors.New("hostname must be a domain name such as home.example.com")
	}
	if c.Token == "" {
		return errors.New("a tunnel token is required")
	}
	if len(c.Token) > 4096 || strings.ContainsAny(c.Token, " \t\r\n") {
		return errors.New("the tunnel token looks invalid")
	}
	return nil
}

func validHost(h string) bool {
	if len(h) < 3 || len(h) > 253 || !strings.Contains(h, ".") {
		return false
	}
	for _, label := range strings.Split(h, ".") {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, r := range label {
			if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-') {
				return false
			}
		}
	}
	return true
}

type Status struct {
	Provider string    `json:"provider"`
	State    string    `json:"state"`
	URL      string    `json:"url,omitempty"`
	Error    string    `json:"error,omitempty"`
	Since    time.Time `json:"since"`
}

// Provider runs one remote-access connection until ctx ends, reporting progress via report.
// Run should keep retrying on its own; returning ends the connection for good.
type Provider interface {
	Run(ctx context.Context, report func(Status))
}

// Factory builds the provider for a config. Tests swap it for a fake.
type Factory func(c Config, origin string) Provider

// Manager owns the active provider and its last reported status.
type Manager struct {
	log     *slog.Logger
	factory Factory
	origin  string // local URL the tunnel forwards to, e.g. http://127.0.0.1:8080
	now     func() time.Time

	mu     sync.Mutex
	status Status
	cancel context.CancelFunc
	done   chan struct{}
}

func NewManager(origin string, f Factory, log *slog.Logger) *Manager {
	if log == nil {
		log = slog.Default()
	}
	m := &Manager{log: log, factory: f, origin: origin, now: time.Now}
	m.status = Status{Provider: ProviderNone, State: StateOff, Since: m.now()}
	return m
}

// Apply stops the current provider (if any) and starts the one described by c.
func (m *Manager) Apply(c Config) {
	m.Stop()
	m.mu.Lock()
	defer m.mu.Unlock()
	if c.Provider == ProviderNone || c.Provider == "" {
		m.status = Status{Provider: ProviderNone, State: StateOff, Since: m.now()}
		return
	}
	m.status = Status{Provider: c.Provider, State: StateStarting, Since: m.now()}
	p := m.factory(c, m.origin)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	m.cancel, m.done = cancel, done
	go func() {
		defer close(done)
		p.Run(ctx, func(s Status) {
			m.mu.Lock()
			defer m.mu.Unlock()
			if ctx.Err() != nil {
				return // a stopped provider must not overwrite its successor's status
			}
			s.Provider = c.Provider
			if s.State != m.status.State || s.URL != m.status.URL || s.Error != m.status.Error {
				s.Since = m.now()
				m.log.Info("remote access", "provider", s.Provider, "state", s.State, "url", s.URL, "err", s.Error)
				m.status = s
			}
		})
	}()
}

// Stop ends the active provider and waits for it to exit.
func (m *Manager) Stop() {
	m.mu.Lock()
	cancel, done := m.cancel, m.done
	m.cancel, m.done = nil, nil
	if cancel != nil {
		m.status = Status{Provider: ProviderNone, State: StateOff, Since: m.now()}
	}
	m.mu.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
}

func (m *Manager) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.status
}
