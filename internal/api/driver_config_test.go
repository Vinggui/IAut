package api

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
	"github.com/Vinggui/iaut/internal/supervisor"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"
	"google.golang.org/protobuf/types/known/structpb"
)

type configClient struct {
	driverv1.DriverClient
	config *driverv1.Configuration
	err    error
	values map[string]any
}

func (c *configClient) GetConfiguration(context.Context, *driverv1.GetConfigurationRequest, ...grpc.CallOption) (*driverv1.Configuration, error) {
	return c.config, c.err
}

func (c *configClient) ApplyConfiguration(_ context.Context, req *driverv1.ApplyConfigurationRequest, _ ...grpc.CallOption) (*driverv1.ApplyConfigurationResponse, error) {
	c.values = req.GetValues().AsMap()
	return &driverv1.ApplyConfigurationResponse{Ok: true}, nil
}

type configurableDrivers struct{ client driverv1.DriverClient }

func (d configurableDrivers) Statuses() []supervisor.Status {
	return []supervisor.Status{{ID: "test", State: supervisor.StateReady, Manifest: &driverv1.Manifest{
		ConfigurationMode: driverv1.Configuration_MODE_FORM,
	}}}
}

func (d configurableDrivers) Client(id string) (driverv1.DriverClient, bool) {
	return d.client, id == "test"
}

func TestDriverConfigurationFormAuthorizationAndValidation(t *testing.T) {
	client := &configClient{config: &driverv1.Configuration{Mode: driverv1.Configuration_MODE_FORM, Fields: []*driverv1.ConfigurationField{
		{Key: "host", Label: "Host", Type: driverv1.ConfigurationField_TYPE_TEXT, Required: true, Value: structpb.NewStringValue("example")},
		{Key: "enabled", Type: driverv1.ConfigurationField_TYPE_CHECKBOX, Value: structpb.NewBoolValue(false)},
		{Key: "interval", Type: driverv1.ConfigurationField_TYPE_NUMBER},
		{Key: "choice", Type: driverv1.ConfigurationField_TYPE_SELECT, Options: []string{"a", "b"}},
		{Key: "password", Type: driverv1.ConfigurationField_TYPE_PASSWORD},
	}}}
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	e := testEnv(t, New(st, auth.New(st, auth.Config{}), configurableDrivers{client}))
	admin := e.adminToken()
	path := "/api/v1/drivers/test/configuration"
	user := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "user", "password": "password1", "role": "user"})
	if user["id"] == "" {
		t.Fatal("user not created")
	}
	token := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "user", "password": "password1"})["token"].(string)
	e.expect(http.StatusForbidden, "GET", path, token, nil)
	e.expect(http.StatusForbidden, "PUT", path, token, map[string]any{"values": map[string]any{"host": "x"}})
	_, _, list := e.do("GET", "/api/v1/drivers", admin, nil)
	if !strings.Contains(string(list), `"configurationMode":"form"`) {
		t.Fatalf("configuration mode missing: %s", list)
	}
	got := e.expect(http.StatusOK, "GET", path, admin, nil)
	if got["mode"] != "form" || len(got["fields"].([]any)) != 5 {
		t.Fatalf("unexpected form: %v", got)
	}
	for _, values := range []map[string]any{
		{"enabled": true}, {"host": "x", "extra": "x"}, {"host": "x", "enabled": "true"},
		{"host": "x", "choice": "c"}, {"host": "x", "interval": []int{1}},
	} {
		e.expect(http.StatusBadRequest, "PUT", path, admin, map[string]any{"values": values})
	}
	if client.values != nil {
		t.Fatal("invalid values reached driver")
	}
	e.expect(http.StatusOK, "PUT", path, admin, map[string]any{"values": map[string]any{
		"host": "x", "enabled": false, "interval": 1.5, "choice": "b", "password": "",
	}})
	if client.values["host"] != "x" || client.values["enabled"] != false || client.values["interval"] != 1.5 || client.values["choice"] != "b" {
		t.Fatalf("wrong submitted values: %#v", client.values)
	}
	if _, ok := client.values["password"]; ok {
		t.Fatal("blank password must be omitted")
	}
}

func TestDriverConfigurationModesAndSecretProtection(t *testing.T) {
	for _, tc := range []struct {
		name string
		cfg  *driverv1.Configuration
		want string
		bad  bool
	}{
		{"none", &driverv1.Configuration{}, "none", false},
		{"webpage", &driverv1.Configuration{Mode: driverv1.Configuration_MODE_WEBPAGE, WebpageUrl: "https://example.test/config"}, "webpage", false},
		{"script URL", &driverv1.Configuration{Mode: driverv1.Configuration_MODE_WEBPAGE, WebpageUrl: "javascript:alert(1)"}, "", true},
		{"URL credentials", &driverv1.Configuration{Mode: driverv1.Configuration_MODE_WEBPAGE, WebpageUrl: "https://user:pass@example.test/"}, "", true},
		{"invalid local portal port", &driverv1.Configuration{Mode: driverv1.Configuration_MODE_FORM, LocalPortalPort: 65536}, "", true},
		{"secret value", &driverv1.Configuration{Mode: driverv1.Configuration_MODE_FORM, Fields: []*driverv1.ConfigurationField{
			{Key: "secret", Type: driverv1.ConfigurationField_TYPE_PASSWORD, Value: structpb.NewStringValue("secret")},
		}}, "", true},
		{"duplicate fields", &driverv1.Configuration{Mode: driverv1.Configuration_MODE_FORM, Fields: []*driverv1.ConfigurationField{
			{Key: "x", Type: driverv1.ConfigurationField_TYPE_TEXT}, {Key: "x", Type: driverv1.ConfigurationField_TYPE_TEXT},
		}}, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parseDriverConfiguration(tc.cfg)
			if (err != nil) != tc.bad || (!tc.bad && got.Mode != tc.want) {
				t.Fatalf("mode=%q err=%v", got.Mode, err)
			}
		})
	}
	client := &configClient{err: status.Error(codes.Unimplemented, "old driver")}
	s := &Server{drivers: configurableDrivers{client}}
	_, cfg, err := s.driverConfiguration(context.Background(), "test")
	if err != nil || cfg.Mode != "none" {
		t.Fatalf("old driver: %+v %v", cfg, err)
	}
}

func TestLocalPortalOnlyAdvertisedToLocalAdministrators(t *testing.T) {
	client := &configClient{config: &driverv1.Configuration{Mode: driverv1.Configuration_MODE_FORM, LocalPortalPort: 8091}}
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	e := testEnv(t, New(st, auth.New(st, auth.Config{}), configurableDrivers{client}))
	token := e.adminToken()
	for _, tc := range []struct {
		name, remoteAddr, tunnel string
		wantPortal               bool
	}{
		{"loopback", "127.0.0.1:1234", "", true},
		{"private", "192.168.1.20:1234", "", true},
		{"public", "8.8.8.8:1234", "", false},
		{"tunnel", "127.0.0.1:1234", "203.0.113.1", false},
		{"invalid", "invalid", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/v1/drivers/test/configuration", nil)
			req.RemoteAddr = tc.remoteAddr
			req.Header.Set("Authorization", "Bearer "+token)
			if tc.tunnel != "" {
				req.Header.Set("Cf-Connecting-Ip", tc.tunnel)
			}
			rec := httptest.NewRecorder()
			e.h.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"localPortalPort":8091`) != tc.wantPortal {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestDriverConfigurationWriteOnlyLogin(t *testing.T) {
	client := &configClient{config: &driverv1.Configuration{Mode: driverv1.Configuration_MODE_FORM, Fields: []*driverv1.ConfigurationField{
		{Key: "username", Type: driverv1.ConfigurationField_TYPE_TEXT},
		{Key: "password", Type: driverv1.ConfigurationField_TYPE_PASSWORD},
	}}}
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	e := testEnv(t, New(st, auth.New(st, auth.Config{}), configurableDrivers{client}))
	admin := e.adminToken()
	path := "/api/v1/drivers/test/configuration"
	e.expect(http.StatusOK, "PUT", path, admin, map[string]any{"values": map[string]any{
		"username": "user@example.test", "password": "test-secret",
	}})
	if client.values["username"] != "user@example.test" || client.values["password"] != "test-secret" {
		t.Fatal("credentials did not reach driver")
	}
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.Header.Set("Authorization", "Bearer "+admin)
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" ||
		strings.Contains(rec.Body.String(), "user@example.test") || strings.Contains(rec.Body.String(), "test-secret") {
		t.Fatalf("configuration exposed credentials or was cacheable: %d %s", rec.Code, rec.Body.String())
	}
}

type configurationService struct {
	driverv1.UnimplementedDriverServer
	got chan map[string]any
}

func (s *configurationService) GetConfiguration(context.Context, *driverv1.GetConfigurationRequest) (*driverv1.Configuration, error) {
	return &driverv1.Configuration{Mode: driverv1.Configuration_MODE_FORM, Fields: []*driverv1.ConfigurationField{
		{Key: "host", Type: driverv1.ConfigurationField_TYPE_TEXT, Required: true},
	}}, nil
}

func (s *configurationService) ApplyConfiguration(_ context.Context, req *driverv1.ApplyConfigurationRequest) (*driverv1.ApplyConfigurationResponse, error) {
	s.got <- req.GetValues().AsMap()
	return &driverv1.ApplyConfigurationResponse{Ok: true}, nil
}

func TestDriverConfigurationOverGRPC(t *testing.T) {
	listener := bufconn.Listen(1 << 20)
	server := grpc.NewServer()
	driver := &configurationService{got: make(chan map[string]any, 1)}
	driverv1.RegisterDriverServer(server, driver)
	go server.Serve(listener)
	t.Cleanup(server.Stop)
	conn, err := grpc.NewClient("passthrough:///driver", grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return listener.Dial() }))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	e := testEnv(t, New(st, auth.New(st, auth.Config{}), configurableDrivers{driverv1.NewDriverClient(conn)}))
	admin := e.adminToken()
	path := "/api/v1/drivers/test/configuration"
	e.expect(http.StatusOK, "GET", path, admin, nil)
	e.expect(http.StatusOK, "PUT", path, admin, map[string]any{"values": map[string]any{"host": "192.0.2.1"}})
	if values := <-driver.got; values["host"] != "192.0.2.1" {
		t.Fatalf("driver received %v", values)
	}
}
