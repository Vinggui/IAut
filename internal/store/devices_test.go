package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
)

func TestLegacyDeviceMigrationOnlyAppliesToExistingInstallation(t *testing.T) {
	ctx := context.Background()
	fresh := newStore(t)
	if err := fresh.InitializeDevices(ctx, []string{"new"}); err != nil {
		t.Fatal(err)
	}
	_, legacy, err := fresh.AcceptedDevices(ctx)
	if err != nil || len(legacy) != 0 {
		t.Fatalf("fresh installation should require approvals: %v %v", legacy, err)
	}

	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY)`); err != nil {
		t.Fatal(err)
	}
	foundDeviceMigration := false
	for i, migration := range migrations {
		if strings.Contains(migration, "CREATE TABLE accepted_devices") {
			foundDeviceMigration = true
			break
		}
		if _, err := db.Exec(migration); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`INSERT INTO schema_migrations VALUES (?)`, i+1); err != nil {
			t.Fatal(err)
		}
	}
	if !foundDeviceMigration {
		t.Fatal("accepted devices migration not found")
	}
	if _, err := db.Exec(`INSERT INTO users(id,name,display_name,pass_hash,role,created_at) VALUES ('u','root','Root','h','admin',0)`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	old, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	if err := old.InitializeDevices(ctx, []string{"existing"}); err != nil {
		t.Fatal(err)
	}
	if err := old.InitializeDevices(ctx, []string{"later"}); err != nil {
		t.Fatal(err)
	}
	_, legacy, err = old.AcceptedDevices(ctx)
	if err != nil || !legacy["existing"] || legacy["later"] {
		t.Fatalf("legacy drivers = %v, err = %v", legacy, err)
	}
	if err := old.SaveAcceptedDevices(ctx, map[string][]string{"existing/lamp": {"mac\x00aa"}}, "existing"); err != nil {
		t.Fatal(err)
	}
	accepted, legacy, err := old.AcceptedDevices(ctx)
	if err != nil || len(legacy) != 0 || len(accepted["existing/lamp"]) != 1 {
		t.Fatalf("legacy import = %v, %v, %v", accepted, legacy, err)
	}
}
