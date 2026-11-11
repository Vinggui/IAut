package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestInputSecurityPersistenceAndAtomicReplacement(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "store.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetInputAISecurity(ctx, "driver/device", map[string]int{"power": 1, "lock": 3}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetInputAISecurity(ctx, "driver/device", map[string]int{"power": 9}); err == nil {
		t.Fatal("invalid level accepted")
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	levels, err := st.InputAISecurity(ctx, "driver/device")
	if err != nil || len(levels) != 2 || levels["power"] != 1 || levels["lock"] != 3 {
		t.Fatalf("%v %v", levels, err)
	}
	if err := st.SetInputAISecurity(ctx, "driver/device", map[string]int{}); err != nil {
		t.Fatal(err)
	}
	levels, err = st.InputAISecurity(ctx, "driver/device")
	if err != nil || len(levels) != 0 {
		t.Fatal("reset failed")
	}
}
