package auth

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/store"
)

func TestPairingCodesAreOneTimeShortLivedAndReplaced(t *testing.T) {
	s, st, c := setup(t)
	u := mkUser(t, st, "ana", "password1", store.RoleUser)
	ctx := context.Background()

	old, _, err := s.NewPairingCode(u.ID)
	if err != nil {
		t.Fatal(err)
	}
	code, until, _ := s.NewPairingCode(u.ID)
	if !until.Equal(c.t.Add(PairingCodeTTL)) {
		t.Fatalf("expiry %v", until)
	}
	if _, _, err := s.RedeemPairingCode(ctx, old, "x", ""); !errors.Is(err, ErrPairingCode) {
		t.Fatal("a newer code must replace the older one")
	}
	if _, _, err := s.RedeemPairingCode(ctx, code, "phone", "10.0.0.5"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.RedeemPairingCode(ctx, code, "phone", ""); !errors.Is(err, ErrPairingCode) {
		t.Fatal("codes are single use")
	}

	late, _, _ := s.NewPairingCode(u.ID)
	c.t = c.t.Add(PairingCodeTTL)
	if _, _, err := s.RedeemPairingCode(ctx, late, "phone", ""); !errors.Is(err, ErrPairingCode) {
		t.Fatal("expired code accepted")
	}
	if _, _, err := s.RedeemPairingCode(ctx, "iautp_unknown", "phone", ""); !errors.Is(err, ErrPairingCode) {
		t.Fatal("unknown code accepted")
	}
}

func TestHandoffDoesNotReplaceSharedInvitation(t *testing.T) {
	s, st, c := setup(t)
	u := mkUser(t, st, "ana", "password1", store.RoleUser)
	ctx := context.Background()
	qr, _, err := s.NewPairingCode(u.ID)
	if err != nil {
		t.Fatal(err)
	}
	old, _, err := s.NewHandoffCode(u.ID)
	if err != nil {
		t.Fatal(err)
	}
	handoff, _, err := s.NewHandoffCode(u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !errors.Is(s.CheckPairingCode(ctx, old), ErrPairingCode) {
		t.Fatal("older handoff remains valid")
	}
	for _, code := range []string{qr, handoff} {
		if err := s.CheckPairingCode(ctx, code); err != nil {
			t.Fatal(err)
		}
	}
	c.t = c.t.Add(PairingCodeTTL)
	for _, code := range []string{qr, handoff} {
		if !errors.Is(s.CheckPairingCode(ctx, code), ErrPairingCode) {
			t.Fatal("expired probe authorized")
		}
	}
}

func TestDeviceKeysExpireAfterSixMonthsUnlessUsed(t *testing.T) {
	s, st, c := setup(t)
	u := mkUser(t, st, "ana", "password1", store.RoleUser)
	ctx := context.Background()
	code, _, _ := s.NewPairingCode(u.ID)
	key, d, err := s.RedeemPairingCode(ctx, code, "phone", "10.0.0.5")
	if err != nil {
		t.Fatal(err)
	}
	if !d.ExpiresAt.Equal(c.t.Add(PairedDeviceTTL).Truncate(time.Second)) || d.LastIP != "10.0.0.5" {
		t.Fatalf("new device: %+v", d)
	}

	// Used just before expiry: renewed for another 180 days from that use.
	c.t = c.t.Add(PairedDeviceTTL - time.Hour)
	got, err := s.VerifyDevice(ctx, key, "203.0.113.9")
	if err != nil {
		t.Fatal(err)
	}
	if !got.ExpiresAt.Equal(c.t.Add(PairedDeviceTTL)) || got.LastIP != "203.0.113.9" {
		t.Fatalf("not renewed: %+v", got)
	}
	c.t = c.t.Add(PairedDeviceTTL - time.Hour)
	if _, err := s.VerifyDevice(ctx, key, "203.0.113.9"); err != nil {
		t.Fatal("renewed key rejected", err)
	}

	// Unused for six months: gone.
	c.t = c.t.Add(PairedDeviceTTL)
	if _, err := s.VerifyDevice(ctx, key, "203.0.113.9"); !errors.Is(err, ErrUnauthenticated) {
		t.Fatal("expired key accepted")
	}
}

func TestDeviceKeysStopForDisabledUsersAndForgedKeys(t *testing.T) {
	s, st, _ := setup(t)
	u := mkUser(t, st, "ana", "password1", store.RoleUser)
	ctx := context.Background()
	code, _, _ := s.NewPairingCode(u.ID)
	key, _, _ := s.RedeemPairingCode(ctx, code, "phone", "")
	for _, k := range []string{"", "iaut_session", "iautd_forged", key + "x"} {
		if _, err := s.VerifyDevice(ctx, k, ""); !errors.Is(err, ErrUnauthenticated) {
			t.Fatalf("%q accepted", k)
		}
	}
	dis := true
	if err := st.UpdateUser(ctx, u.ID, store.UserUpdate{Disabled: &dis}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.VerifyDevice(ctx, key, ""); !errors.Is(err, ErrUnauthenticated) {
		t.Fatal("disabled user's device accepted")
	}
	pending, _, _ := s.NewPairingCode(u.ID)
	if _, _, err := s.RedeemPairingCode(ctx, pending, "phone", ""); !errors.Is(err, ErrPairingCode) {
		t.Fatal("disabled user paired a device")
	}
}
