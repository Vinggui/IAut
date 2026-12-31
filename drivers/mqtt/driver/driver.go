// Package driver connects MQTT devices to IAUT. It runs a small broker, or uses another
// one, and understands Home Assistant's MQTT discovery format.
package driver

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"strings"
	"sync"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"golang.org/x/crypto/bcrypt"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	defaultListen = "0.0.0.0:1883"
	builtIn       = "Built-in broker"
	otherBroker   = "Another broker"
	settleTime    = time.Second
	startupWait   = 4 * time.Second
)

type driver struct {
	driverv1.UnimplementedDriverServer
	engine *engine

	mu       sync.Mutex
	store    *store
	settings settings
	listen   string
	link     *link
	started  time.Time
}

// New returns an MQTT driver.
func New() driverv1.DriverServer { return &driver{engine: newEngine()} }

func (d *driver) Init(_ context.Context, r *driverv1.InitRequest) (*driverv1.InitResponse, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	fail := func(message string) (*driverv1.InitResponse, error) {
		return &driverv1.InitResponse{Error: message}, nil
	}
	if d.store != nil {
		return fail("driver already initialized")
	}
	d.listen = defaultListen
	for key, value := range r.GetConfig() {
		if key != "listen" {
			return fail("unknown configuration key: " + key)
		}
		if _, port, err := net.SplitHostPort(value); err != nil || port == "" {
			return fail("listen must be an address and port, such as 0.0.0.0:1883")
		}
		d.listen = value
	}
	st, err := openStore(r.GetDatabasePath())
	if err != nil {
		slog.Error("could not open the MQTT driver database", "err", err)
		return fail("could not open the driver database")
	}
	s, err := st.load()
	if err != nil {
		st.db.Close()
		slog.Error("could not read the MQTT settings", "err", err)
		return fail("could not read the saved settings")
	}
	d.store, d.settings, d.started = st, s, time.Now()
	d.engine.reset(s)
	d.link = startLink(d.engine, s, d.listen, st)
	return &driverv1.InitResponse{Ok: true, Manifest: &driverv1.Manifest{
		Name: "MQTT", Version: "0.1.0", ApiVersion: "v1", Publisher: "IAUT",
		Permissions:       []driverv1.Permission{driverv1.Permission_PERMISSION_NETWORK},
		Capabilities:      []driverv1.Capability{driverv1.Capability_CAPABILITY_DISCOVERY, driverv1.Capability_CAPABILITY_BACKUP},
		ConfigurationMode: driverv1.Configuration_MODE_FORM,
	}}, nil
}

func (d *driver) current() *link {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.link
}

func (d *driver) Health(context.Context, *driverv1.HealthRequest) (*driverv1.HealthResponse, error) {
	l := d.current()
	if l == nil {
		return &driverv1.HealthResponse{Status: driverv1.HealthResponse_STATUS_STARTING}, nil
	}
	// Ready also without a broker: IAUT offers Configure only for a ready driver.
	detail, _ := l.status()
	return &driverv1.HealthResponse{Status: driverv1.HealthResponse_STATUS_READY, Detail: detail}, nil
}

// Discover waits shortly after a start, while devices announce themselves.
func (d *driver) Discover(ctx context.Context, _ *driverv1.DiscoverRequest) (*driverv1.DiscoverResponse, error) {
	d.mu.Lock()
	l, deadline := d.link, d.started.Add(startupWait)
	d.mu.Unlock()
	if l == nil {
		return nil, status.Error(codes.FailedPrecondition, "driver is not initialized")
	}
	if time.Now().Before(deadline) {
		wctx, cancel := context.WithDeadline(ctx, deadline)
		defer cancel()
		select {
		case <-l.first:
			for wctx.Err() == nil {
				d.engine.mu.Lock()
				quiet := time.Since(d.engine.activity)
				d.engine.mu.Unlock()
				if quiet >= settleTime {
					break
				}
				sleep(wctx, settleTime-quiet)
			}
		case <-wctx.Done():
		}
	}
	return &driverv1.DiscoverResponse{Devices: d.engine.list()}, nil
}

func (d *driver) Subscribe(_ *driverv1.SubscribeRequest, stream driverv1.Driver_SubscribeServer) error {
	devices, events, cancel := d.engine.stream()
	defer cancel()
	for _, device := range devices {
		if err := stream.Send(&driverv1.Event{Kind: driverv1.Event_KIND_DEVICE_ADDED, Device: device}); err != nil {
			return err
		}
	}
	for {
		select {
		case <-stream.Context().Done():
			return stream.Context().Err()
		case event, ok := <-events:
			if !ok {
				return status.Error(codes.ResourceExhausted, "subscriber is too slow")
			}
			if err := stream.Send(event); err != nil {
				return err
			}
		}
	}
}

func (d *driver) Command(ctx context.Context, r *driverv1.CommandRequest) (*driverv1.CommandResponse, error) {
	response := &driverv1.CommandResponse{CommandId: r.GetCommandId(), Status: driverv1.CommandResponse_STATUS_FAILED}
	l := d.current()
	if l == nil {
		response.Error = "driver is not initialized"
		return response, nil
	}
	c, messages, err := d.engine.command(r.GetDeviceId(), r.GetIoId(), r.GetValue())
	if err == nil {
		err = l.publish(ctx, messages)
	}
	if err != nil {
		response.Error = err.Error()
		return response, nil
	}
	// Publishing only shows that the broker has the command. It is done when the device says so.
	response.Status = driverv1.CommandResponse_STATUS_ACCEPTED
	if d.engine.sent(c, r.GetValue()) {
		response.Status = driverv1.CommandResponse_STATUS_DONE
	}
	return response, nil
}

func (d *driver) GetConfiguration(context.Context, *driverv1.GetConfigurationRequest) (*driverv1.Configuration, error) {
	d.mu.Lock()
	s, l, listen := d.settings, d.link, d.listen
	d.mu.Unlock()
	if l == nil {
		return nil, status.Error(codes.FailedPrecondition, "driver is not initialized")
	}
	detail, _ := l.status()
	_, port, _ := net.SplitHostPort(listen)
	mode := builtIn
	if s.External {
		mode = otherBroker
	}
	password := "At least 8 characters. Leave it empty to keep the current one."
	if s.DeviceHash == "" {
		password = "At least 8 characters. The built-in broker starts once this is set."
	}
	field := func(key, label, description string, t driverv1.ConfigurationField_Type, value any) *driverv1.ConfigurationField {
		f := &driverv1.ConfigurationField{Key: key, Label: label, Description: description, Type: t}
		if t != driverv1.ConfigurationField_TYPE_PASSWORD {
			f.Value, _ = structpb.NewValue(value)
		}
		return f
	}
	text, secret := driverv1.ConfigurationField_TYPE_TEXT, driverv1.ConfigurationField_TYPE_PASSWORD
	broker := field("broker", "Broker", "", driverv1.ConfigurationField_TYPE_SELECT, mode)
	broker.Options, broker.Required = []string{builtIn, otherBroker}, true
	prefix := field("discovery_prefix", "Discovery prefix", "Keep homeassistant unless your devices use another one.", text, s.Prefix)
	prefix.Required = true
	return &driverv1.Configuration{Mode: driverv1.Configuration_MODE_FORM, Title: "MQTT",
		Description: "Status: " + detail + ".\nDevices connect to this computer's address on port " + port + " with the device user name and password.",
		Fields: []*driverv1.ConfigurationField{
			broker,
			field("device_username", "Built-in broker: device user name", "", text, s.DeviceUser),
			field("device_password", "Built-in broker: device password", password, secret, nil),
			field("broker_url", "Another broker: address", "Such as mqtt://192.168.1.10:1883, or mqtts:// for an encrypted connection.", text, s.URL),
			field("broker_username", "Another broker: user name", "", text, s.User),
			field("broker_password", "Another broker: password", "Leave it empty to keep the current one.", secret, nil),
			prefix,
			field("show_details", "Show device settings and diagnostic values", "", driverv1.ConfigurationField_TYPE_CHECKBOX, s.ShowDetails),
		}}, nil
}

func (d *driver) ApplyConfiguration(_ context.Context, r *driverv1.ApplyConfigurationRequest) (*driverv1.ApplyConfigurationResponse, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	fail := func(message string) (*driverv1.ApplyConfigurationResponse, error) {
		return &driverv1.ApplyConfigurationResponse{Error: message}, nil
	}
	if d.link == nil {
		return fail("driver is not initialized")
	}
	next, err := changeSettings(d.settings, r.GetValues().AsMap())
	if err != nil {
		return fail(err.Error())
	}
	if next == d.settings {
		return &driverv1.ApplyConfigurationResponse{Ok: true}, nil
	}
	if err := d.store.save(next); err != nil {
		slog.Error("could not save the MQTT settings", "err", err)
		return fail("could not save the settings")
	}
	d.link.close()
	d.settings = next
	d.engine.reset(next)
	d.link = startLink(d.engine, next, d.listen, d.store)
	return &driverv1.ApplyConfigurationResponse{Ok: true}, nil
}

func changeSettings(s settings, values map[string]any) (settings, error) {
	password := ""
	for key, v := range values {
		text, isText := v.(string)
		flag, isFlag := v.(bool)
		if key == "show_details" && isFlag {
			s.ShowDetails = flag
			continue
		}
		if !isText {
			return s, errors.New("invalid value for " + key)
		}
		switch key {
		case "broker":
			if text != builtIn && text != otherBroker {
				return s, errors.New("unknown broker choice")
			}
			s.External = text == otherBroker
		case "device_username":
			s.DeviceUser = strings.TrimSpace(text)
		case "device_password":
			password = text
		case "broker_url":
			s.URL = strings.TrimSpace(text)
		case "broker_username":
			s.User = text
		case "broker_password":
			if text != "" {
				s.Password = text
			}
		case "discovery_prefix":
			s.Prefix = strings.Trim(strings.TrimSpace(text), "/")
		default:
			return s, errors.New("unknown setting: " + key)
		}
	}
	if password != "" {
		if len(password) < 8 || len(password) > 72 {
			return s, errors.New("the device password must have 8 to 72 characters")
		}
		if s.DeviceHash == "" || bcrypt.CompareHashAndPassword([]byte(s.DeviceHash), []byte(password)) != nil {
			hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
			if err != nil {
				return s, errors.New("could not use this password")
			}
			s.DeviceHash = string(hash)
		}
	}
	if !validTopic(s.Prefix, false) {
		return s, errors.New("invalid discovery prefix")
	}
	if s.External {
		if err := validateBrokerURL(s.URL); err != nil {
			return s, err
		}
		if s.User == "" {
			s.Password = "" // MQTT has no password without a user name
		}
	} else {
		if s.DeviceUser == "" {
			return s, errors.New("enter a user name for your devices")
		}
		if s.DeviceHash == "" {
			return s, errors.New("enter a password for your devices")
		}
	}
	return s, nil
}

func validateBrokerURL(value string) error {
	u, err := url.Parse(value)
	if err != nil || u.Hostname() == "" || u.Scheme != "mqtt" && u.Scheme != "mqtts" {
		return errors.New("enter the broker address like mqtt://192.168.1.10:1883")
	}
	if u.User != nil {
		return errors.New("enter the user name and password in their own fields, not in the address")
	}
	if u.Path != "" && u.Path != "/" || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("the broker address must end after the port")
	}
	return nil
}

// brokerURL adds the default port and the scheme names that the MQTT library expects.
func brokerURL(value string) string {
	u, err := url.Parse(value)
	if err != nil {
		return value
	}
	scheme, port := "tcp", "1883"
	if u.Scheme == "mqtts" {
		scheme, port = "ssl", "8883"
	}
	if u.Port() != "" {
		port = u.Port()
	}
	return fmt.Sprintf("%s://%s", scheme, net.JoinHostPort(u.Hostname(), port))
}

func (d *driver) PrepareBackup(_ context.Context, r *driverv1.PrepareBackupRequest) (*driverv1.PrepareBackupResponse, error) {
	d.mu.Lock()
	st := d.store
	d.mu.Unlock()
	if st == nil {
		return &driverv1.PrepareBackupResponse{Error: "driver is not initialized"}, nil
	}
	if err := st.backup(r.GetTargetDir()); err != nil {
		slog.Error("MQTT backup failed", "err", err)
		return &driverv1.PrepareBackupResponse{Error: "could not back up the MQTT settings"}, nil
	}
	return &driverv1.PrepareBackupResponse{Ok: true}, nil
}

func (d *driver) Shutdown(context.Context, *driverv1.ShutdownRequest) (*driverv1.ShutdownResponse, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.link != nil {
		d.link.close()
		d.link = nil
	}
	if d.store != nil {
		_ = d.store.db.Close()
		d.store = nil
	}
	return &driverv1.ShutdownResponse{Ok: true}, nil
}
