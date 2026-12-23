package store

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func newStore(t *testing.T) *Store {
	t.Helper()
	s, err := OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func TestSaveSettingWithZonesRollsBackOnConflict(t *testing.T) {
	ctx := context.Background()
	st := newStore(t)
	existing, err := st.CreateZone(ctx, "Kitchen")
	if err != nil {
		t.Fatal(err)
	}
	makeValue := func(zones []Zone) (string, error) { return zones[0].ID, nil }
	if _, err := st.SaveSettingWithZones(ctx, "house", "", []string{"Bedroom", "kitchen"}, nil, makeValue); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected duplicate conflict, got %v", err)
	}
	if zones, err := st.ListZones(ctx); err != nil || len(zones) != 1 {
		t.Fatalf("partial zone creation: %v %v", zones, err)
	}
	if _, err := st.SaveSettingWithZones(ctx, "house", "", []string{"Bedroom"}, []string{existing.ID}, makeValue); err != nil {
		t.Fatal(err)
	}
	if _, err := st.SaveSettingWithZones(ctx, "house", "", []string{"Office"}, nil, makeValue); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected stale setting conflict, got %v", err)
	}
	if zones, err := st.ListZones(ctx); err != nil || len(zones) != 2 {
		t.Fatalf("stale save created zones: %v %v", zones, err)
	}
}

func TestAIMemoryIsScopedAndRevocable(t *testing.T) {
	ctx := context.Background()
	st := newStore(t)
	alice, _ := st.CreateUser(ctx, "alice", "Alice", "unused", RoleUser)
	bob, _ := st.CreateUser(ctx, "bob", "Bob", "unused", RoleUser)
	memory, err := st.GetAIMemory(ctx, alice.ID)
	if err != nil || !memory.Enabled || memory.Revision != 0 {
		t.Fatalf("default memory: %+v %v", memory, err)
	}
	saved, err := st.UpdateAIMemory(ctx, alice.ID, memory.Revision, `{"name":"Alice"}`)
	if err != nil || !saved {
		t.Fatalf("save memory: %v %v", saved, err)
	}
	bobMemory, err := st.GetAIMemory(ctx, bob.ID)
	if err != nil || bobMemory.Data != "" {
		t.Fatalf("memory leaked between users: %+v %v", bobMemory, err)
	}
	memory, _ = st.GetAIMemory(ctx, alice.ID)
	if err := st.ClearAIMemory(ctx, alice.ID); err != nil {
		t.Fatal(err)
	}
	if saved, err := st.UpdateAIMemory(ctx, alice.ID, memory.Revision, `{"name":"stale"}`); err != nil || saved {
		t.Fatalf("stale update survived clear: %v %v", saved, err)
	}
	if err := st.SetAIMemoryEnabled(ctx, alice.ID, false); err != nil {
		t.Fatal(err)
	}
	memory, _ = st.GetAIMemory(ctx, alice.ID)
	if memory.Enabled || memory.Data != "" {
		t.Fatalf("memory not disabled or cleared: %+v", memory)
	}
	if saved, err := st.UpdateAIMemory(ctx, alice.ID, memory.Revision, `{"name":"blocked"}`); err != nil || saved {
		t.Fatalf("disabled memory accepted update: %v %v", saved, err)
	}
	if err := st.SetAIMemoryEnabled(ctx, alice.ID, true); err != nil {
		t.Fatal(err)
	}
	if saved, err := st.UpdateAIMemory(ctx, alice.ID, memory.Revision, `{"name":"stale"}`); err != nil || saved {
		t.Fatalf("stale update survived re-enabling: %v %v", saved, err)
	}
}

func TestUserCRUDAndUniqueness(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	u, err := s.CreateUser(ctx, "Alice", "Alice A", "h", RoleUser)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateUser(ctx, "alice", "dup", "h", RoleUser); !errors.Is(err, ErrConflict) {
		t.Fatalf("names are case-insensitive unique, got %v", err)
	}
	got, err := s.GetUserByName(ctx, "ALICE")
	if err != nil || got.ID != u.ID {
		t.Fatalf("lookup: %v %v", got, err)
	}
	name := "Alice B"
	if err := s.UpdateUser(ctx, u.ID, UserUpdate{DisplayName: &name}); err != nil {
		t.Fatal(err)
	}
	got, _ = s.GetUser(ctx, u.ID)
	if got.DisplayName != name {
		t.Fatalf("display name not updated: %q", got.DisplayName)
	}
	if err := s.UpdateUser(ctx, "missing", UserUpdate{DisplayName: &name}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("want ErrNotFound, got %v", err)
	}
	if err := s.DeleteUser(ctx, u.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.GetUser(ctx, u.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("want ErrNotFound, got %v", err)
	}
}

func TestCreateFirstAdminOnlyOnce(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	first, err := s.CreateFirstAdmin(ctx, "root", "Root", "h")
	if err != nil {
		t.Fatal(err)
	}

	if primary, err := s.Setting(ctx, "user.primary"); err != nil || primary != first.ID {
		t.Fatalf("primary account = %q, err = %v", primary, err)
	}
	if _, err := s.CreateFirstAdmin(ctx, "other", "Other", "h"); !errors.Is(err, ErrConflict) {
		t.Fatalf("second first-admin must fail, got %v", err)
	}
	if n, _ := s.CountUsers(ctx); n != 1 {
		t.Fatalf("users = %d", n)
	}
}

func TestInitialAdminAndDeviceRollbackTogether(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	if _, err := s.db.ExecContext(ctx, `CREATE TRIGGER reject_initial_device BEFORE INSERT ON paired_devices BEGIN SELECT RAISE(FAIL, 'device rejected'); END`); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	if _, err := s.CreateFirstAdminWithDevice(ctx, "root", "Root", "hash", "device-hash", "127.0.0.1", now, now.Add(time.Hour)); err == nil {
		t.Fatal("expected device insertion failure")
	}
	if n, err := s.CountUsers(ctx); err != nil || n != 0 {
		t.Fatalf("failed enrollment must not claim system: users=%d err=%v", n, err)
	}
}

func TestTokenLifecycleAndRevocationOnPasswordChange(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	u, _ := s.CreateUser(ctx, "bob", "Bob", "h", RoleUser)
	if _, err := s.CreateToken(ctx, u.ID, TokenDevice, "phone", "hash1", nil); err != nil {
		t.Fatal(err)
	}
	tok, owner, err := s.TokenByHash(ctx, "hash1")
	if err != nil || owner.ID != u.ID || tok.RevokedAt != nil {
		t.Fatalf("lookup: %v %v %v", tok, owner, err)
	}
	pw := "newhash"
	if err := s.UpdateUser(ctx, u.ID, UserUpdate{PassHash: &pw}); err != nil {
		t.Fatal(err)
	}
	tok, _, _ = s.TokenByHash(ctx, "hash1")
	if tok.RevokedAt == nil {
		t.Fatal("password change must revoke tokens")
	}
	if list, _ := s.ListTokens(ctx, u.ID, TokenDevice); len(list) != 0 {
		t.Fatalf("revoked tokens must not be listed: %v", list)
	}
}

func TestRevokeTokenIsScopedToOwner(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	a, _ := s.CreateUser(ctx, "a", "A", "h", RoleUser)
	b, _ := s.CreateUser(ctx, "b", "B", "h", RoleUser)
	tok, _ := s.CreateToken(ctx, a.ID, TokenDevice, "d", "h1", nil)
	if err := s.RevokeToken(ctx, tok.ID, b.ID, time.Now()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another user must not revoke, got %v", err)
	}
	if err := s.RevokeToken(ctx, tok.ID, a.ID, time.Now()); err != nil {
		t.Fatal(err)
	}
}

func TestDisableUserRevokesTokens(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	u, _ := s.CreateUser(ctx, "c", "C", "h", RoleUser)
	s.CreateToken(ctx, u.ID, TokenSession, "s", "h2", nil)
	d := true
	if err := s.UpdateUser(ctx, u.ID, UserUpdate{Disabled: &d}); err != nil {
		t.Fatal(err)
	}
	tok, owner, _ := s.TokenByHash(ctx, "h2")
	if tok.RevokedAt == nil || !owner.Disabled {
		t.Fatalf("token revoked=%v disabled=%v", tok.RevokedAt, owner.Disabled)
	}
}

func TestZonesAndGrants(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	u, _ := s.CreateUser(ctx, "d", "D", "h", RoleUser)
	z, err := s.CreateZone(ctx, "Kitchen")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateZone(ctx, "kitchen"); !errors.Is(err, ErrConflict) {
		t.Fatalf("want ErrConflict, got %v", err)
	}
	if err := s.SetGrants(ctx, u.ID, []Grant{{"zone", z.ID, LevelControl}, {"device", "dev1", LevelRead}}); err != nil {
		t.Fatal(err)
	}
	gs, _ := s.ListGrants(ctx, u.ID)
	if len(gs) != 2 {
		t.Fatalf("grants = %v", gs)
	}
	if err := s.SetDeviceZone(ctx, "dummy/lamp", z.ID); err != nil {
		t.Fatal(err)
	}
	other, err := s.CreateZone(ctx, "Office")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.RenameZone(ctx, z.ID, "office"); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate rename: %v", err)
	}
	if _, err := s.RenameZone(ctx, "missing", "Unused"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing zone: %v", err)
	}
	renamed, err := s.RenameZone(ctx, z.ID, "Dining")
	if err != nil || renamed.ID != z.ID || renamed.Name != "Dining" {
		t.Fatalf("rename: %+v %v", renamed, err)
	}
	if got, err := s.GetZone(ctx, z.ID); err != nil || got != renamed {
		t.Fatalf("persisted zone: %+v %v", got, err)
	}
	mappings, err := s.DeviceZones(ctx)
	if err != nil || mappings["dummy/lamp"] != z.ID {
		t.Fatalf("assignments after rename: %v %v", mappings, err)
	}
	gs, err = s.ListGrants(ctx, u.ID)
	if err != nil || len(gs) != 2 {
		t.Fatalf("grants after rename: %v %v", gs, err)
	}
	if _, err := s.RenameZone(ctx, other.ID, "Office"); err != nil {
		t.Fatalf("same-name rename: %v", err)
	}
	if err := s.DeleteZone(ctx, z.ID); err != nil {
		t.Fatal(err)
	}
	gs, _ = s.ListGrants(ctx, u.ID)
	if len(gs) != 1 || gs[0].Scope != "device" {
		t.Fatalf("deleting a zone must drop its grants: %v", gs)
	}
	if err := s.SetGrants(ctx, u.ID, []Grant{{"zone", "x", "bogus"}}); err == nil {
		t.Fatal("invalid level must be rejected by the schema")
	}
}

func TestAuditNewestFirst(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	s.Audit(ctx, "a", "one", "", "")
	s.Audit(ctx, "a", "two", "", "")
	l, _ := s.ListAudit(ctx, 10)
	if len(l) != 2 || l[0].Action != "two" {
		t.Fatalf("audit = %v", l)
	}
}

func TestPersistenceAndOnlineBackup(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	path := filepath.Join(dir, "iaut.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	s.CreateUser(ctx, "e", "E", "h", RoleAdmin)
	snap := filepath.Join(dir, "snap.db")
	if err := s.Backup(ctx, snap); err != nil {
		t.Fatal(err)
	}
	s.Close()

	for _, p := range []string{path, snap} {
		s2, err := Open(p)
		if err != nil {
			t.Fatal(err)
		}
		if n, _ := s2.CountUsers(ctx); n != 1 {
			t.Fatalf("%s: users = %d", p, n)
		}
		s2.Close()
	}
	if err := os.Remove(snap); err != nil {
		t.Fatal(err)
	}
}

func TestMigrationsAreIdempotent(t *testing.T) {
	dir := t.TempDir()
	for i := 0; i < 2; i++ {
		s, err := Open(filepath.Join(dir, "x.db"))
		if err != nil {
			t.Fatalf("open #%d: %v", i, err)
		}
		s.Close()
	}
}

func TestRuleFoldersPersistAndDeleteOnlyMetadata(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "folders.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	rule, err := s.CreateRule(ctx, Rule{Name: "Lamp", Enabled: true, Graph: []byte(`{"nodes":[]}`), AIGuarded: true})
	if err != nil {
		t.Fatal(err)
	}
	folder, err := s.CreateRuleFolder(ctx, "Lights")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetRuleFolder(ctx, rule.ID, folder.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	got, err := s.GetRule(ctx, rule.ID)
	if err != nil || got.FolderID != folder.ID || !got.Enabled || !got.AIGuarded || got.UpdatedAt != rule.UpdatedAt {
		t.Fatalf("reopened rule: %+v %v", got, err)
	}
	if err := s.DeleteRuleFolder(ctx, folder.ID); err != nil {
		t.Fatal(err)
	}
	got, err = s.GetRule(ctx, rule.ID)
	if err != nil || got.FolderID != "" || !got.Enabled || !got.AIGuarded || got.UpdatedAt != rule.UpdatedAt || string(got.Graph) != string(rule.Graph) {
		t.Fatalf("rule after folder deletion: %+v %v", got, err)
	}
}

func TestRuleFolderMigrationPreservesExistingRules(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY)`); err != nil {
		t.Fatal(err)
	}
	for i, migration := range migrations[:len(migrations)-1] {
		if _, err := db.Exec(migration); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
		if _, err := db.Exec(`INSERT INTO schema_migrations(version) VALUES (?)`, i+1); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`INSERT INTO rules(id,name,enabled,graph,created_by,updated_at,ai_guarded) VALUES ('old','Lamp',1,'{}','owner',42,1)`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	got, err := s.GetRule(ctx, "old")
	if err != nil || got.FolderID != "" || !got.Enabled || !got.AIGuarded || got.UpdatedAt != 42 || string(got.Graph) != "{}" || got.CreatedBy != "owner" {
		t.Fatalf("migrated rule: %+v %v", got, err)
	}
}

func TestDeviceOverrideMigrationPreservesGrants(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY)`); err != nil {
		t.Fatal(err)
	}
	for i, migration := range migrations[:len(migrations)-1] {
		if _, err := db.Exec(migration); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
		if _, err := db.Exec(`INSERT INTO schema_migrations(version) VALUES (?)`, i+1); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`INSERT INTO users(id,name,display_name,pass_hash,role,created_at) VALUES ('u','user','User','h','user',0);
		INSERT INTO grants VALUES ('u','zone','z','control'), ('u','device','d','read');`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	grants, err := s.ListGrants(ctx, "u")
	if err != nil || len(grants) != 2 || grants[0] != (Grant{"device", "d", LevelRead}) || grants[1] != (Grant{"zone", "z", LevelControl}) {
		t.Fatalf("migrated grants: %v %v", grants, err)
	}
	grants = append(grants, Grant{"device_override", "d", LevelDeny})
	if err := s.SetGrants(ctx, "u", grants); err != nil {
		t.Fatal(err)
	}
	if err := s.SetGrants(ctx, "u", []Grant{{"zone", "z", LevelDeny}}); err == nil {
		t.Fatal("zone deny must be rejected")
	}
	got, err := s.ListGrants(ctx, "u")
	if err != nil || len(got) != 3 {
		t.Fatalf("invalid update must leave all grants intact: %v %v", got, err)
	}
}

func TestDeviceZones(t *testing.T) {
	ctx := context.Background()
	st, _ := OpenMemory()
	defer st.Close()
	z, _ := st.CreateZone(ctx, "Kitchen")
	if err := st.SetDeviceZone(ctx, "dummy/lamp", "nope"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown zone: %v", err)
	}
	if err := st.SetDeviceZone(ctx, "dummy/lamp", z.ID); err != nil {
		t.Fatal(err)
	}
	m, _ := st.DeviceZones(ctx)
	if m["dummy/lamp"] != z.ID {
		t.Fatalf("%v", m)
	}
	if err := st.DeleteZone(ctx, z.ID); err != nil {
		t.Fatal(err)
	}
	if m, _ = st.DeviceZones(ctx); len(m) != 0 {
		t.Fatalf("assignments must go with the zone: %v", m)
	}
	_ = st.SetDeviceZone(ctx, "dummy/lamp", "")
}

func TestRulesCRUD(t *testing.T) {
	s, err := OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := context.Background()
	r, err := s.CreateRule(ctx, Rule{Name: "Night", Graph: []byte(`{"nodes":[],"edges":[]}`), CreatedBy: "u1"})
	if err != nil || r.ID == "" {
		t.Fatal(err)
	}
	r.Enabled, r.Name = true, "Night light"
	if err := s.UpdateRule(ctx, r); err != nil {
		t.Fatal(err)
	}
	got, err := s.GetRule(ctx, r.ID)
	if err != nil || !got.Enabled || got.Name != "Night light" || string(got.Graph) != `{"nodes":[],"edges":[]}` {
		t.Fatalf("%+v %v", got, err)
	}
	if l, _ := s.ListRules(ctx); len(l) != 1 {
		t.Fatal("list")
	}
	if err := s.DeleteRule(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteRule(ctx, r.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	if _, err := s.GetRule(ctx, "x"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	if err := s.UpdateRule(ctx, Rule{ID: "x", Name: "n", Graph: []byte("{}")}); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
}

func TestGuardedRulePersistsAcrossReopenAndEdit(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "rules.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}

	rule, err := s.CreateRule(ctx, Rule{Name: "Guarded", Enabled: true, AIGuarded: true, Graph: []byte(`{"nodes":[]}`)})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	got, err := s.GetRule(ctx, rule.ID)
	if err != nil || !got.AIGuarded {
		t.Fatalf("guard missing after reopen: %+v %v", got, err)
	}
	got.Name = "Edited"
	got.AIGuarded = false
	if err := s.UpdateRule(ctx, got); err != nil {
		t.Fatal(err)
	}
	got, err = s.GetRule(ctx, rule.ID)
	if err != nil || !got.AIGuarded {
		t.Fatalf("guard missing after edit: %+v %v", got, err)
	}
}

func TestRuleGuardMigrationPreservesExistingRules(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY); INSERT INTO schema_migrations VALUES (6);`)
	if err != nil {
		t.Fatal(err)
	}
	for _, migration := range migrations[:6] {
		if _, err := db.Exec(migration); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`INSERT INTO rules VALUES ('old', 'Existing', 1, '{}', 'owner', 1);`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	got, err := s.GetRule(context.Background(), "old")
	if err != nil || !got.Enabled || got.AIGuarded {
		t.Fatalf("existing rule changed by migration: %+v %v", got, err)
	}
}

func TestPrimaryAccountMigrationUsesSetupAudit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY); INSERT INTO schema_migrations VALUES (7);`); err != nil {
		t.Fatal(err)
	}
	for _, migration := range migrations[:7] {
		if _, err := db.Exec(migration); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`
			INSERT INTO users VALUES ('secondary', 'secondary', 'Secondary', 'hash', 'admin', 0, 1);
			INSERT INTO users VALUES ('primary', 'primary', 'Primary', 'hash', 'admin', 0, 1);
			INSERT INTO audit (ts, actor, action, target, detail) VALUES (1, 'primary', 'setup', 'primary', '');
		`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		s, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		primary, err := s.Setting(context.Background(), "user.primary")
		s.Close()
		if err != nil || primary != "primary" {
			t.Fatalf("primary after upgrade/reopen: %q, %v", primary, err)
		}
	}
}
