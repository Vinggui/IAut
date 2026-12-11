package api

import (
	"context"
	"strings"
	"testing"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
	"github.com/Vinggui/iaut/internal/supervisor"
	"google.golang.org/grpc"
)

type serviceClient struct {
	driverv1.DriverClient
	request *driverv1.ChatRequest
}

func (c *serviceClient) DiscoverServices(context.Context, *driverv1.DiscoverServicesRequest, ...grpc.CallOption) (*driverv1.DiscoverServicesResponse, error) {
	return &driverv1.DiscoverServicesResponse{Services: []*driverv1.Service{{Id: "assistant", Name: "Assistant", Kind: "chat"}}}, nil
}

func (c *serviceClient) Chat(_ context.Context, req *driverv1.ChatRequest, _ ...grpc.CallOption) (*driverv1.ChatResponse, error) {
	c.request = req
	return &driverv1.ChatResponse{Reply: "private reply"}, nil
}

type serviceDrivers struct{ client driverv1.DriverClient }

func (d serviceDrivers) Statuses() []supervisor.Status {
	return []supervisor.Status{{ID: "test", State: supervisor.StateReady, Manifest: &driverv1.Manifest{
		Capabilities: []driverv1.Capability{driverv1.Capability_CAPABILITY_SERVICES},
	}}}
}
func (d serviceDrivers) Client(id string) (driverv1.DriverClient, bool) {
	return d.client, id == "test"
}

func TestServicesApprovalPermissionsAndPrivateChat(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	client := &serviceClient{}
	srv := New(st, auth.New(st, auth.Config{}), serviceDrivers{client}).SetDevices(&fakeHub{devs: map[string]devices.Device{}})
	t.Cleanup(srv.Stop)
	e := testEnv(t, srv)
	admin := e.adminToken()
	user := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "viewer", "password": "password1", "role": "user"})
	token := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "viewer", "password": "password1"})["token"].(string)
	path := "/api/v1/services/test/assistant/chat"
	e.expect(403, "GET", "/api/v1/service-discoveries", token, nil)
	e.expect(404, "POST", path, admin, map[string]string{"message": "secret prompt"})
	e.expect(204, "POST", "/api/v1/service-discoveries/test/assistant", admin, nil)
	e.expect(409, "POST", "/api/v1/service-discoveries/test/assistant", admin, nil)
	_, _, noServices := e.do("GET", "/api/v1/services", token, nil)
	if strings.Contains(string(noServices), "assistant") {
		t.Fatal("service visible without a grant")
	}
	e.expect(404, "POST", path, token, map[string]string{"message": "secret prompt"})
	grantPath := "/api/v1/users/" + user["id"].(string) + "/grants"
	e.expect(200, "PUT", grantPath, admin, []map[string]string{{"scope": "device", "scopeId": "test/assistant", "level": "control"}})
	e.expect(404, "POST", path, token, map[string]string{"message": "secret prompt"})
	e.expect(200, "PUT", grantPath, admin, []map[string]string{{"scope": "service", "scopeId": "test/assistant", "level": "read"}})
	_, _, readServices := e.do("GET", "/api/v1/services", token, nil)
	if !strings.Contains(string(readServices), `"canControl":false`) {
		t.Fatal("read grant should expose a read-only service")
	}
	e.expect(403, "POST", path, token, map[string]string{"message": "secret prompt"})
	e.expect(200, "PUT", grantPath, admin, []map[string]string{{"scope": "service", "scopeId": "test/assistant", "level": "control"}})
	guest := e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "guest", "password": "password1", "role": "guest"})
	guestToken := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "guest", "password": "password1"})["token"].(string)
	e.expect(200, "PUT", "/api/v1/users/"+guest["id"].(string)+"/grants", admin, []map[string]string{{"scope": "service", "scopeId": "test/assistant", "level": "control"}})
	e.expect(403, "POST", path, guestToken, map[string]string{"message": "secret prompt"})
	e.expect(400, "POST", path, token, map[string]string{"message": strings.Repeat("x", 4001)})
	if client.request != nil {
		t.Fatal("unauthorized or invalid chat reached driver")
	}
	got := e.expect(200, "POST", path, token, map[string]string{"message": "secret prompt"})
	if got["reply"] != "private reply" || client.request.GetServiceId() != "assistant" || client.request.GetUser() == "" {
		t.Fatal("unexpected chat response or request")
	}
	_, _, audit := e.do("GET", "/api/v1/audit", admin, nil)
	if strings.Contains(string(audit), "secret prompt") || strings.Contains(string(audit), "private reply") {
		t.Fatal("chat contents leaked to audit")
	}
}
