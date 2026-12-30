package api

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/internal/auth"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"
)

type driverClients interface {
	Client(string) (driverv1.DriverClient, bool)
}

type configurationField struct {
	Key         string   `json:"key"`
	Label       string   `json:"label"`
	Description string   `json:"description,omitempty"`
	Type        string   `json:"type"`
	Required    bool     `json:"required"`
	Value       any      `json:"value,omitempty"`
	Options     []string `json:"options,omitempty"`
}

type driverConfiguration struct {
	Mode            string               `json:"mode"`
	Title           string               `json:"title,omitempty"`
	Description     string               `json:"description,omitempty"`
	Fields          []configurationField `json:"fields,omitempty"`
	WebpageURL      string               `json:"webpageUrl,omitempty"`
	LocalPortalPort uint32               `json:"localPortalPort,omitempty"`
	RelayedPage     bool                 `json:"relayedPage,omitempty"`
}

func configurationMode(mode driverv1.Configuration_Mode) string {
	switch mode {
	case driverv1.Configuration_MODE_FORM:
		return "form"
	case driverv1.Configuration_MODE_WEBPAGE:
		return "webpage"
	default:
		return ""
	}
}

func fieldType(t driverv1.ConfigurationField_Type) string {
	switch t {
	case driverv1.ConfigurationField_TYPE_TEXT:
		return "text"
	case driverv1.ConfigurationField_TYPE_PASSWORD:
		return "password"
	case driverv1.ConfigurationField_TYPE_NUMBER:
		return "number"
	case driverv1.ConfigurationField_TYPE_CHECKBOX:
		return "checkbox"
	case driverv1.ConfigurationField_TYPE_SELECT:
		return "select"
	default:
		return ""
	}
}

func validValue(f configurationField, value any) bool {
	switch f.Type {
	case "text", "password", "select":
		v, ok := value.(string)
		if !ok || len(v) > 4096 {
			return false
		}
		if f.Type == "select" {
			for _, option := range f.Options {
				if option == v {
					return true
				}
			}
			return false
		}
		return true
	case "number":
		v, ok := value.(float64)
		return ok && !math.IsNaN(v) && !math.IsInf(v, 0)
	case "checkbox":
		_, ok := value.(bool)
		return ok
	default:
		return false
	}
}

func parseDriverConfiguration(in *driverv1.Configuration) (driverConfiguration, error) {
	out := driverConfiguration{Mode: configurationMode(in.GetMode()), Title: in.GetTitle(), Description: in.GetDescription()}
	if len(out.Title) > 256 || len(out.Description) > 4096 || len(in.GetFields()) > 50 {
		return out, errors.New("configuration exceeds limits")
	}
	if in.GetLocalPortalPort() > 65535 {
		return out, errors.New("invalid local portal port")
	}
	out.LocalPortalPort = in.GetLocalPortalPort()
	out.RelayedPage = in.GetRelayedPage()
	switch in.GetMode() {
	case driverv1.Configuration_MODE_UNSPECIFIED, driverv1.Configuration_MODE_NONE:
		out.Mode = "none"
		return out, nil
	case driverv1.Configuration_MODE_WEBPAGE:
		u, err := url.Parse(in.GetWebpageUrl())
		if err != nil || len(in.GetWebpageUrl()) > 4096 || u.Hostname() == "" || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") {
			return out, errors.New("invalid driver webpage URL")
		}
		out.WebpageURL = u.String()
		return out, nil
	case driverv1.Configuration_MODE_FORM:
	default:
		return out, errors.New("unknown configuration mode")
	}
	seen := map[string]bool{}
	for _, field := range in.GetFields() {
		f := configurationField{Key: field.GetKey(), Label: field.GetLabel(), Description: field.GetDescription(),
			Type: fieldType(field.GetType()), Required: field.GetRequired(), Options: field.GetOptions()}
		if f.Key == "" || len(f.Key) > 128 || !utf8.ValidString(f.Key) || seen[f.Key] || f.Type == "" ||
			len(f.Label) > 256 || len(f.Description) > 4096 || len(f.Options) > 100 {
			return out, errors.New("invalid configuration field")
		}
		seen[f.Key] = true
		for _, option := range f.Options {
			if len(option) > 4096 {
				return out, errors.New("configuration option exceeds limits")
			}
		}
		if f.Type == "select" && len(f.Options) == 0 {
			return out, errors.New("select field needs options")
		}
		if v := field.GetValue(); v != nil {
			if f.Type == "password" || !validValue(f, v.AsInterface()) {
				return out, errors.New("invalid configuration field value")
			}
			f.Value = v.AsInterface()
		}
		out.Fields = append(out.Fields, f)
	}
	return out, nil
}

func (s *Server) driverConfiguration(ctx context.Context, id string) (driverv1.DriverClient, driverConfiguration, error) {
	clients, ok := s.drivers.(driverClients)
	if !ok {
		return nil, driverConfiguration{}, errors.New("driver is unavailable")
	}
	client, ok := clients.Client(id)
	if !ok {
		return nil, driverConfiguration{}, errors.New("driver is unavailable")
	}
	response, err := client.GetConfiguration(ctx, &driverv1.GetConfigurationRequest{})
	if status.Code(err) == codes.Unimplemented {
		return client, driverConfiguration{Mode: "none"}, nil
	}
	if err != nil {
		return nil, driverConfiguration{}, errors.New("driver configuration is unavailable")
	}
	cfg, err := parseDriverConfiguration(response)
	return client, cfg, err
}

func (s *Server) getDriverConfiguration(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	_, cfg, err := s.driverConfiguration(ctx, r.PathValue("id"))
	if err != nil {
		fail(w, http.StatusBadGateway, err.Error())
		return
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	ip := net.ParseIP(host)
	if err != nil || ip == nil || (!ip.IsPrivate() && !ip.IsLoopback()) || viaTunnel(r) {
		cfg.LocalPortalPort = 0
	}
	write(w, http.StatusOK, cfg)
}

func (s *Server) putDriverConfiguration(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	w.Header().Set("Cache-Control", "no-store")
	var body struct {
		Values map[string]any `json:"values"`
	}
	if !decode(w, r, &body) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	client, cfg, err := s.driverConfiguration(ctx, r.PathValue("id"))
	if err != nil {
		fail(w, http.StatusBadGateway, err.Error())
		return
	}
	if cfg.Mode != "form" || body.Values == nil {
		fail(w, http.StatusBadRequest, "driver does not accept a configuration form")
		return
	}
	fields := make(map[string]configurationField, len(cfg.Fields))
	for _, f := range cfg.Fields {
		fields[f.Key] = f
	}
	for key, value := range body.Values {
		f, ok := fields[key]
		if !ok || !validValue(f, value) {
			fail(w, http.StatusBadRequest, "invalid configuration value")
			return
		}
		if f.Type == "password" && value == "" {
			delete(body.Values, key)
		}
	}
	for _, f := range cfg.Fields {
		value, ok := body.Values[f.Key]
		// Passwords omitted on edits are left unchanged by the driver.
		if f.Required && f.Type != "password" && (!ok || value == "") {
			fail(w, http.StatusBadRequest, fmt.Sprintf("required configuration field missing: %s", f.Key))
			return
		}
	}
	values, err := structpb.NewStruct(body.Values)
	if err != nil {
		fail(w, http.StatusBadRequest, "invalid configuration values")
		return
	}
	result, err := client.ApplyConfiguration(ctx, &driverv1.ApplyConfigurationRequest{Values: values})
	if err != nil {
		fail(w, http.StatusBadGateway, "driver could not apply configuration")
		return
	}
	if !result.GetOk() {
		msg := strings.TrimSpace(result.GetError())
		if msg == "" || len(msg) > 1024 {
			msg = "driver rejected configuration"
		}
		fail(w, http.StatusUnprocessableEntity, msg)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "driver.configure", r.PathValue("id"), "")
	write(w, http.StatusOK, map[string]bool{"ok": true})
}
