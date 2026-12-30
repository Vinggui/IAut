// Package ai implements optional model inference and messaging integrations.
package ai

import (
	"errors"
	"net/url"
	"strings"
)

// Modes say where the assistant runs. Disabled is the default: AI is never required.
const (
	ModeDisabled   = "disabled"
	ModeLocal      = "local"       // only a model on this network
	ModeLocalProxy = "local_proxy" // legacy: saved settings are read as ModeLocal
	ModeExternal   = "external"    // external provider only
)

// Autonomy says what the assistant may do.
const (
	AutonomyQuery   = "query"   // read device state only
	AutonomyActuate = "actuate" // device commands subject to input security policy
	AutonomyFull    = "full"    // reserved expansion; currently same input policy as actuate
)

const (
	DefaultTelegramHistoryExchanges = 200
	DefaultTelegramHistoryHours     = 24
	MaxTelegramHistoryExchanges     = 200
	MaxTelegramHistoryHours         = 168
)

// Kinds of local endpoint. The empty kind is a native Ollama server.
const (
	KindOllama  = "ollama"
	KindLiteLLM = "litellm" // LiteLLM or another OpenAI-compatible server
)

type Endpoint struct {
	Endpoint string `json:"endpoint"`
	Model    string `json:"model"`
	Kind     string `json:"kind,omitempty"`
	APIKey   string `json:"apiKey,omitempty"` // write-only: never returned to clients
}

type Provider struct {
	Name     string `json:"name"`
	Endpoint string `json:"endpoint"`
	Model    string `json:"model"`
	APIKey   string `json:"apiKey,omitempty"` // write-only: never returned to clients
}

type Config struct {
	Routing *Routing `json:"-"`
	// RouteModel is the default model on a routed endpoint; empty selects light/heavy automatically.
	RouteModel string    `json:"routeModel,omitempty"`
	Mode       string    `json:"mode"`
	Autonomy   string    `json:"autonomy"`
	Local      Endpoint  `json:"local"`
	Provider   Provider  `json:"provider"`
	Messaging  Messaging `json:"messaging"`
}

type Routing struct {
	APIKey        string `json:"-"`
	Endpoint      string `json:"endpoint"`
	HeavyExternal bool   `json:"heavyExternal"`
	Managed       bool   `json:"managed"` // set by the deployment, not by saved settings
}

// ErrProviderKey keeps external AI unavailable until an administrator has entered an API key.
var ErrProviderKey = errors.New("External AI needs an API key")

func (c Config) checkProviderKey() error {
	u, err := url.Parse(c.Provider.Endpoint)
	if c.Provider.APIKey == "" && (err != nil || !localHost(u.Hostname())) {
		return ErrProviderKey
	}
	return nil
}

type Messaging struct {
	TelegramEnabled          bool   `json:"telegramEnabled"`
	TelegramToken            string `json:"telegramToken,omitempty"`
	TelegramHistoryExchanges *int   `json:"telegramHistoryExchanges,omitempty"`
	TelegramHistoryHours     *int   `json:"telegramHistoryHours,omitempty"`
	TranscriptionURL         string `json:"transcriptionUrl"`
	TranscriptionModel       string `json:"transcriptionModel"`
}

func (m Messaging) HistoryExchanges() int {
	if m.TelegramHistoryExchanges != nil {
		return *m.TelegramHistoryExchanges
	}
	return DefaultTelegramHistoryExchanges
}

func (m Messaging) HistoryHours() int {
	if m.TelegramHistoryHours != nil {
		return *m.TelegramHistoryHours
	}
	return DefaultTelegramHistoryHours
}

// Default is the state of a fresh install: no AI.
func Default() Config {
	return Config{Mode: ModeDisabled, Autonomy: AutonomyQuery}
}

func (c Config) UsesLocal() bool    { return c.Mode == ModeLocal || c.Mode == ModeLocalProxy }
func (c Config) UsesProvider() bool { return c.Mode == ModeExternal }

// ApplyRouting uses the deployment's proxy when present, otherwise a saved LiteLLM endpoint.
func (c *Config) ApplyRouting(managed *Routing) {
	c.Routing = managed
	if managed == nil && c.Local.Kind == KindLiteLLM && c.Local.Endpoint != "" {
		c.Routing = &Routing{Endpoint: c.Local.Endpoint, APIKey: c.Local.APIKey}
	}
}

// LocalConfigured reports whether native local AI or a routing endpoint is configured.
// Availability is checked separately before offering the "AI prompt" rule block.
func (c Config) LocalConfigured() bool {
	if c.Routing != nil && c.UsesLocal() {
		return c.Routing.Endpoint != ""
	}
	return c.UsesLocal() && c.Local.Endpoint != ""
}

func (c *Config) Normalize() {
	if c.Mode == ModeLocalProxy {
		c.Mode = ModeLocal
	}
	c.RouteModel = strings.TrimSpace(c.RouteModel)
	c.Local.APIKey = strings.TrimSpace(c.Local.APIKey)
	c.Provider.APIKey = strings.TrimSpace(c.Provider.APIKey)
	c.Local.Endpoint = strings.TrimSpace(c.Local.Endpoint)
	c.Local.Model = strings.TrimSpace(c.Local.Model)
	c.Provider.Name = strings.TrimSpace(c.Provider.Name)
	c.Provider.Endpoint = strings.TrimSpace(c.Provider.Endpoint)
	c.Provider.Model = strings.TrimSpace(c.Provider.Model)
	c.Messaging.TelegramToken = strings.TrimSpace(c.Messaging.TelegramToken)
	c.Messaging.TranscriptionURL = strings.TrimSpace(c.Messaging.TranscriptionURL)
	c.Messaging.TranscriptionModel = strings.TrimSpace(c.Messaging.TranscriptionModel)
}

func (c Config) Validate() error {
	if c.Messaging.HistoryExchanges() < 1 || c.Messaging.HistoryExchanges() > MaxTelegramHistoryExchanges {
		return errors.New("Telegram history exchanges must be between 1 and 200")
	}
	if c.Messaging.HistoryHours() < 1 || c.Messaging.HistoryHours() > MaxTelegramHistoryHours {
		return errors.New("Telegram history hours must be between 1 and 168")
	}
	if len(c.Messaging.TelegramToken) > 256 || len(c.Messaging.TranscriptionModel) > 200 {
		return errors.New("messaging configuration value is too long")
	}
	if c.Messaging.TelegramEnabled && (c.Mode == ModeDisabled || c.Messaging.TelegramToken == "") {
		return errors.New("Telegram requires enabled AI and a bot token")
	}
	if c.Messaging.TranscriptionURL != "" {
		if err := checkURL(c.Messaging.TranscriptionURL); err != nil {
			return errors.New("transcription endpoint: " + err.Error())
		}
	}
	switch c.Mode {
	case ModeDisabled:
		return nil
	case ModeLocal, ModeLocalProxy, ModeExternal:
	default:
		return errors.New("unknown mode")
	}
	switch c.Autonomy {
	case AutonomyQuery, AutonomyActuate, AutonomyFull:
	default:
		return errors.New("unknown autonomy level")
	}
	if c.Local.Kind != "" && c.Local.Kind != KindOllama && c.Local.Kind != KindLiteLLM {
		return errors.New("unknown local endpoint type")
	}
	if c.UsesLocal() {
		endpoint := c.Local.Endpoint
		if c.Routing != nil {
			endpoint = c.Routing.Endpoint
		}
		if err := checkURL(endpoint); err != nil {
			return errors.New("local endpoint: " + err.Error())
		}
	}
	if c.UsesProvider() {
		if err := checkURL(c.Provider.Endpoint); err != nil {
			return errors.New("provider endpoint: " + err.Error())
		}
		if c.Provider.Name == "" {
			return errors.New("provider name is required")
		}
	}
	for _, v := range []string{c.Local.Model, c.Local.APIKey, c.RouteModel, c.Provider.Model, c.Provider.Name, c.Provider.APIKey} {
		if len(v) > 400 {
			return errors.New("a value is too long")
		}
	}
	return nil
}

func checkURL(s string) error {
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("must be an http(s) URL")
	}
	return nil
}
