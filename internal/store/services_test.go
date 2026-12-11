package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func TestServiceApprovalPersists(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "test.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	service := Service{Key: "driver/service", Name: "Service", Icon: "chat", Kind: "chat"}
	if err := st.AcceptService(ctx, service); err != nil {
		t.Fatal(err)
	}
	if err := st.AcceptService(ctx, service); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate approval: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	services, err := st.AcceptedServices(ctx)
	if err != nil || len(services) != 1 || services[0] != service {
		t.Fatalf("services=%v error=%v", services, err)
	}
}
