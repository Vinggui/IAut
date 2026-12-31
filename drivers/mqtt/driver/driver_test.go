package driver

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/pkg/drivercheck"
	"github.com/Vinggui/iaut/pkg/driversdk"
	paho "github.com/eclipse/paho.mqtt.golang"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	testPassword = "correct horse"
	plugConfig   = `{"name":null,"command_topic":"plug/set","state_topic":"plug/state","unique_id":"p","device":{"identifiers":["plug"],"name":"Plug"}}`
)

func freeAddress(t *testing.T) string {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().String()
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatal("timed out waiting for: " + what)
}

// start serves a driver over its real gRPC socket.
func start(t *testing.T, address, database string) (driverv1.DriverClient, *driverv1.Manifest, *driver) {
	t.Helper()
	d := New().(*driver)
	dir, err := os.MkdirTemp("", "mqtt") // t.TempDir can be too long for a socket path
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "s")
	go func() { _ = driversdk.ServeOn(socket, d) }()
	conn, err := grpc.NewClient("unix:"+socket, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	client := driverv1.NewDriverClient(conn)
	t.Cleanup(func() { _, _ = client.Shutdown(context.Background(), &driverv1.ShutdownRequest{}); conn.Close() })
	r, err := client.Init(t.Context(), &driverv1.InitRequest{DatabasePath: database, Config: map[string]string{"listen": address}}, grpc.WaitForReady(true))
	if err != nil || !r.Ok {
		t.Fatal(err, r.GetError())
	}
	return client, r.Manifest, d
}

func apply(t *testing.T, c driverv1.DriverClient, values map[string]any) string {
	t.Helper()
	v, err := structpb.NewStruct(values)
	if err != nil {
		t.Fatal(err)
	}
	r, err := c.ApplyConfiguration(t.Context(), &driverv1.ApplyConfigurationRequest{Values: v})
	if err != nil {
		t.Fatal(err)
	}
	return r.Error
}

func connect(t *testing.T, address, id, user, password string) (paho.Client, error) {
	t.Helper()
	c := paho.NewClient(paho.NewClientOptions().AddBroker("tcp://" + address).SetClientID(id).SetUsername(user).SetPassword(password).
		SetAutoReconnect(false).SetConnectTimeout(3 * time.Second))
	token := c.Connect()
	token.Wait()
	if token.Error() == nil {
		t.Cleanup(func() { c.Disconnect(0) })
	}
	return c, token.Error()
}

func waitReady(t *testing.T, c driverv1.DriverClient, detail string) {
	t.Helper()
	eventually(t, detail, func() bool {
		h, err := c.Health(t.Context(), &driverv1.HealthRequest{})
		return err == nil && strings.Contains(h.Detail, detail)
	})
}

// plug is a simulated device that answers its commands.
func plug(t *testing.T, address string) paho.Client {
	t.Helper()
	c, err := connect(t, address, "plug", "devices", testPassword)
	if err != nil {
		t.Fatal(err)
	}
	c.Subscribe("plug/set", 0, func(c paho.Client, m paho.Message) { c.Publish("plug/state", 0, true, m.Payload()) }).Wait()
	c.Publish("homeassistant/switch/plug/config", 0, true, plugConfig).Wait()
	c.Publish("plug/state", 0, true, "OFF").Wait()
	return c
}

func plugState(t *testing.T, c driverv1.DriverClient) (id, value string) {
	r, err := c.Discover(t.Context(), &driverv1.DiscoverRequest{})
	if err != nil || len(r.Devices) != 1 {
		return "", ""
	}
	return r.Devices[0].Id, r.Devices[0].Inputs[0].Value
}

func TestBuiltInBroker(t *testing.T) {
	address, database := freeAddress(t), filepath.Join(t.TempDir(), "db")
	c, manifest, d := start(t, address, database)
	waitReady(t, c, "set a password")
	if _, err := connect(t, address, "x", "devices", ""); err == nil {
		t.Fatal("the broker runs without a password")
	}
	for name, values := range map[string]map[string]any{
		"short password": {"device_password": "short"}, "no password": {"device_username": "a"}, "unknown key": {"x": "y"},
		"bad address": {"broker": otherBroker, "broker_url": "http://x"}, "bad prefix": {"device_password": testPassword, "discovery_prefix": "a/#"},
	} {
		if apply(t, c, values) == "" {
			t.Errorf("%s was accepted", name)
		}
	}
	if e := apply(t, c, map[string]any{"broker": builtIn, "device_username": "devices", "device_password": testPassword, "discovery_prefix": "homeassistant", "show_details": false}); e != "" {
		t.Fatal(e)
	}
	waitReady(t, c, "broker is running")
	for name, x := range map[string][3]string{"wrong password": {"x", "devices", "wrong horse"}, "wrong user": {"x", "admin", testPassword}, "no login": {"x", "", ""}, "internal ID": {internalClientID, "devices", testPassword}} {
		if _, err := connect(t, address, x[0], x[1], x[2]); err == nil {
			t.Errorf("%s could connect", name)
		}
	}
	plug(t, address)
	eventually(t, "the plug", func() bool { _, v := plugState(t, c); return v == "off" })
	id, _ := plugState(t, c)
	if err := drivercheck.Check(t.Context(), c, manifest, drivercheck.Command{DeviceID: id, IOID: "switch_plug", Value: "on"}, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	r, err := c.Command(t.Context(), &driverv1.CommandRequest{CommandId: "1", DeviceId: id, IoId: "switch_plug", Value: "off"})
	if err != nil || r.Status != driverv1.CommandResponse_STATUS_DONE {
		t.Fatal(r, err)
	}
	config, err := c.GetConfiguration(t.Context(), &driverv1.GetConfigurationRequest{})
	if err != nil || strings.Contains(config.String(), "horse") || strings.Contains(config.String(), d.settings.DeviceHash) {
		t.Error("the configuration form shows the password")
	}

	// Announcements survive a restart, also when the device does not send them again.
	time.Sleep(retainedSaveDelay / 4)
	if _, err := c.Shutdown(t.Context(), &driverv1.ShutdownRequest{}); err != nil {
		t.Fatal(err)
	}
	again, _, _ := start(t, address, database)
	newID, value := plugState(t, again)
	if newID != id || value != "off" {
		t.Fatalf("after a restart: %q %q, want %q off", newID, value, id)
	}
}

func TestOtherBroker(t *testing.T) {
	address := freeAddress(t)
	host, _, _ := start(t, address, filepath.Join(t.TempDir(), "db"))
	if e := apply(t, host, map[string]any{"device_password": testPassword}); e != "" {
		t.Fatal(e)
	}
	waitReady(t, host, "broker is running")
	plug(t, address)

	c, _, _ := start(t, freeAddress(t), filepath.Join(t.TempDir(), "db"))
	external := map[string]any{"broker": otherBroker, "broker_url": "mqtt://" + address, "broker_username": "devices", "broker_password": "wrong horse"}
	if e := apply(t, c, external); e != "" {
		t.Fatal(e)
	}
	waitReady(t, c, "not connected")
	external["broker_password"] = testPassword
	if e := apply(t, c, external); e != "" {
		t.Fatal(e)
	}
	waitReady(t, c, "connected to the broker")
	eventually(t, "the plug", func() bool { _, v := plugState(t, c); return v == "off" })

	// The broker goes away and returns.
	if e := apply(t, host, map[string]any{"device_password": "another horse"}); e != "" {
		t.Fatal(e)
	}
	waitReady(t, c, "not connected")
	if _, v := plugState(t, c); v != "unavailable" {
		t.Errorf("without a broker the plug is %q", v)
	}
	if e := apply(t, host, map[string]any{"device_password": testPassword}); e != "" {
		t.Fatal(e)
	}
	waitReady(t, c, "connected to the broker")
	eventually(t, "the plug again", func() bool { _, v := plugState(t, c); return v == "off" })
}

func TestIdleConnectionsAreClosedAndFreeTheirSlot(t *testing.T) {
	inner, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	l := &limitedListener{Listener: inner, slots: make(chan struct{}, 1)}
	defer l.Close()
	accepted := make(chan net.Conn, 4)
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			accepted <- c
		}
	}()
	dial := func() net.Conn {
		c, err := net.Dial("tcp", inner.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	defer dial().Close()
	first := <-accepted
	second := dial()
	_ = second.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := second.Read(make([]byte, 1)); err == nil || os.IsTimeout(err) {
		t.Fatal("a connection over the limit stayed open")
	}
	first.Close()
	first.Close()
	defer dial().Close()
	select {
	case <-accepted:
	case <-time.After(5 * time.Second):
		t.Fatal("the slot was not released")
	}
}
