package api

import (
	"context"
	"testing"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

func TestGPUHistoryIsAdminOnly(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	defer s.Stop()
	e := testEnv(t, s)
	admin := e.adminToken()
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "other", "password": "password1", "role": "user"})
	user := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "other", "password": "password1"})["token"].(string)
	record, err := st.StartGPURequest(context.Background(), "whisper", "small")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/v1/ai/gpu-history", "/api/v1/ai/gpu-history/" + record.ID} {
		e.expect(401, "GET", path, "", nil)
		e.expect(403, "GET", path, user, nil)
		e.expect(200, "GET", path, admin, nil)
	}
	e.expect(404, "GET", "/api/v1/ai/gpu-history/missing", admin, nil)
}
