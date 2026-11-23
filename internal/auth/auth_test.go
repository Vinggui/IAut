package auth

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/store"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func setup(t *testing.T) (*Service, *store.Store, *clock) {
	t.Helper()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	c := &clock{time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)}
	return New(st, Config{Now: c.now, MaxFailures: 3, LockFor: time.Minute, SessionTTL: time.Hour}), st, c
}

func mkUser(t *testing.T, st *store.Store, name, pw string, role store.Role) store.User {
	t.Helper()
	h, err := HashPassword(pw)
	if err != nil {
		t.Fatal(err)
	}
	u, err := st.CreateUser(context.Background(), name, name, h, role)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func TestPasswordHash(t *testing.T) {
	h, _ := HashPassword("correct horse")
	if !VerifyPassword("correct horse", h) || VerifyPassword("wrong horse!", h) {
		t.Fatal("verify mismatch")
	}
	h2, _ := HashPassword("correct horse")
	if h == h2 {
		t.Fatal("salts must differ")
	}
	if _, err := HashPassword("short"); !errors.Is(err, ErrWeakPassword) {
		t.Fatal("weak password accepted")
	}
	if VerifyPassword("x", "garbage") {
		t.Fatal("garbage hash verified")
	}
}

func TestLoginAuthenticateLogout(t *testing.T) {
	ctx := context.Background()
	s, st, _ := setup(t)
	mkUser(t, st, "ann", "password1", store.RoleUser)
	if _, _, err := s.Login(ctx, "ann", "nope nope"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("got %v", err)
	}
	if _, _, err := s.Login(ctx, "ghost", "password1"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("unknown user must look like bad password, got %v", err)
	}
	sec, _, err := s.Login(ctx, "ANN", "password1")
	if err != nil {
		t.Fatal(err)
	}
	p, err := s.Authenticate(ctx, sec)
	if err != nil || p.User.Name != "ann" {
		t.Fatalf("auth: %v %v", p, err)
	}
	if err := s.Logout(ctx, p); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Authenticate(ctx, sec); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("revoked token accepted: %v", err)
	}
	if _, err := s.Authenticate(ctx, "bogus"); !errors.Is(err, ErrUnauthenticated) {
		t.Fatal("bogus accepted")
	}
}

func TestSessionExpiryAndDeviceTokenNoExpiry(t *testing.T) {
	ctx := context.Background()
	s, st, c := setup(t)
	u := mkUser(t, st, "ben", "password1", store.RoleUser)
	sec, _, _ := s.Login(ctx, "ben", "password1")
	dev, _, _ := s.IssueDeviceToken(ctx, u.ID, "phone")
	c.t = c.t.Add(2 * time.Hour)
	if _, err := s.Authenticate(ctx, sec); !errors.Is(err, ErrUnauthenticated) {
		t.Fatal("expired session accepted")
	}
	if _, err := s.Authenticate(ctx, dev); err != nil {
		t.Fatalf("device token must not expire: %v", err)
	}
}

func TestLockoutAndRecovery(t *testing.T) {
	ctx := context.Background()
	s, st, c := setup(t)
	mkUser(t, st, "cat", "password1", store.RoleUser)
	for i := 0; i < 3; i++ {
		s.Login(ctx, "cat", "badbadbad")
	}
	if _, _, err := s.Login(ctx, "cat", "password1"); !errors.Is(err, ErrLockedOut) {
		t.Fatalf("want lockout even with right password, got %v", err)
	}
	c.t = c.t.Add(2 * time.Minute)
	if _, _, err := s.Login(ctx, "cat", "password1"); err != nil {
		t.Fatalf("lock must expire: %v", err)
	}
}

func TestDisabledUserCannotLoginOrUseTokens(t *testing.T) {
	ctx := context.Background()
	s, st, _ := setup(t)
	u := mkUser(t, st, "dan", "password1", store.RoleUser)
	sec, _, _ := s.Login(ctx, "dan", "password1")
	d := true
	st.UpdateUser(ctx, u.ID, store.UserUpdate{Disabled: &d})
	if _, err := s.Authenticate(ctx, sec); !errors.Is(err, ErrUnauthenticated) {
		t.Fatal("disabled user's token accepted")
	}
	if _, _, err := s.Login(ctx, "dan", "password1"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("disabled user logged in")
	}
}

func TestPermissionMatrix(t *testing.T) {
	r, c := store.LevelRead, store.LevelControl
	grants := []store.Grant{{Scope: "zone", ScopeID: "z1", Level: c}, {Scope: "device", ScopeID: "d9", Level: r}}
	cases := []struct {
		name   string
		role   store.Role
		dev    string
		zone   string
		level  store.Level
		expect bool
	}{
		{"admin anything", store.RoleAdmin, "x", "", c, true},
		{"user zone control", store.RoleUser, "d1", "z1", c, true},
		{"user zone read", store.RoleUser, "d1", "z1", r, true},
		{"user other zone", store.RoleUser, "d1", "z2", r, false},
		{"user device read ok", store.RoleUser, "d9", "z2", r, true},
		{"user device control denied", store.RoleUser, "d9", "z2", c, false},
		{"user no zone no grant", store.RoleUser, "d1", "", r, false},
		{"guest read via zone", store.RoleGuest, "d1", "z1", r, true},
		{"guest never controls", store.RoleGuest, "d1", "z1", c, false},
	}

	for _, tc := range cases {
		p := &Principal{User: store.User{Role: tc.role}, Grants: grants}
		if got := p.Can(tc.dev, tc.zone, tc.level); got != tc.expect {
			t.Errorf("%s: got %v want %v", tc.name, got, tc.expect)
		}
	}
}

func TestDeviceOverridePrecedence(t *testing.T) {
	grants := []store.Grant{
		{Scope: "zone", ScopeID: "z", Level: store.LevelControl},
		{Scope: "device", ScopeID: "d", Level: store.LevelControl},
	}
	cases := []struct {
		name        string
		role        store.Role
		override    store.Level
		read, write bool
	}{
		{"deny", store.RoleUser, store.LevelDeny, false, false},
		{"read narrows control", store.RoleUser, store.LevelRead, true, false},
		{"control", store.RoleUser, store.LevelControl, true, true},
		{"guest control remains read-only", store.RoleGuest, store.LevelControl, true, false},
		{"guest deny", store.RoleGuest, store.LevelDeny, false, false},
		{"admin ignores deny", store.RoleAdmin, store.LevelDeny, true, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gs := append(append([]store.Grant{}, grants...), store.Grant{Scope: "device_override", ScopeID: "d", Level: tc.override})
			p := &Principal{User: store.User{Role: tc.role}, Grants: gs}
			if got := p.Can("d", "z", store.LevelRead); got != tc.read {
				t.Errorf("read = %v, want %v", got, tc.read)
			}
			if got := p.Can("d", "z", store.LevelControl); got != tc.write {
				t.Errorf("control = %v, want %v", got, tc.write)
			}
			if !p.Can("other", "z", store.LevelRead) {
				t.Error("override must not affect other devices")
			}
		})
	}
	p := &Principal{User: store.User{Role: store.RoleUser}, Grants: []store.Grant{{Scope: "device_override", ScopeID: "d", Level: store.LevelControl}}}
	if !p.Can("d", "", store.LevelControl) || p.Can("d", "", store.LevelDeny) {
		t.Fatal("override can grant access without a zone, but deny is not an action level")
	}
}
