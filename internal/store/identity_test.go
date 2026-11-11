package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestSystemIdentitySurvivesReopenAndBackup(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "iaut.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	id, err := st.SystemIdentity(ctx, "")
	if err != nil || len(id) != 64 {
		t.Fatalf("identity: %q %v", id, err)
	}
	backup := filepath.Join(t.TempDir(), "backup.db")
	if err := st.Backup(ctx, backup); err != nil {
		t.Fatal(err)
	}
	st.Close()
	for _, p := range []string{path, backup} {
		s, err := Open(p)
		if err != nil {
			t.Fatal(err)
		}
		got, err := s.SystemIdentity(ctx, "must-not-replace")
		s.Close()
		if err != nil || got != id {
			t.Fatalf("reopened identity: %q %v", got, err)
		}
	}
}

func TestSystemIdentityImportsLegacyID(t *testing.T) {
	s, err := OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	id, err := s.SystemIdentity(context.Background(), "0123456789abcdef")
	if err != nil || id != "0123456789abcdef" {
		t.Fatalf("legacy identity: %q %v", id, err)
	}
}
