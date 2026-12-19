package auth

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"strings"
	"time"

	"github.com/Vinggui/iaut/internal/store"
)

const (
	// PairedDeviceTTL is how long a phone keeps remote access without being used; every use renews it.
	PairedDeviceTTL = 180 * 24 * time.Hour
	// PairingCodeTTL is how long a pairing QR code can be scanned.
	PairingCodeTTL = 10 * time.Minute

	pairingPrefix = "iautp_"
	devicePrefix  = "iautd_"
	// touchEvery limits database writes: the expiry is slid forward at most this often per device.
	touchEvery = time.Minute
)

var ErrPairingCode = errors.New("pairing code is invalid or expired, create a new one")

type pairing struct {
	userID  string
	until   time.Time
	handoff bool
}

func randomSecret(prefix string) (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return prefix + base64.RawURLEncoding.EncodeToString(b), nil
}

// NewPairingCode creates a one-time code that lets one of the user's phones become a paired
// device. Creating a new code replaces the user's previous one.
func (s *Service) NewPairingCode(userID string) (string, time.Time, error) {
	return s.newPairingCode(userID, false)
}

// NewHandoffCode keeps route switching from invalidating the QR being shared with another device.
func (s *Service) NewHandoffCode(userID string) (string, time.Time, error) {
	return s.newPairingCode(userID, true)
}

func (s *Service) newPairingCode(userID string, handoff bool) (string, time.Time, error) {
	code, err := randomSecret(pairingPrefix)
	if err != nil {
		return "", time.Time{}, err
	}
	now := s.cfg.Now()
	until := now.Add(PairingCodeTTL)
	s.mu.Lock()
	defer s.mu.Unlock()
	for h, p := range s.codes {
		if p.userID == userID && p.handoff == handoff || !now.Before(p.until) {
			delete(s.codes, h)
		}
	}
	s.codes[HashSecret(code)] = pairing{userID: userID, until: until, handoff: handoff}
	return code, until, nil
}

// CheckPairingCode verifies a routing probe without consuming the invitation.
func (s *Service) CheckPairingCode(ctx context.Context, code string) error {
	s.mu.Lock()
	p, ok := s.codes[HashSecret(code)]
	s.mu.Unlock()
	if !strings.HasPrefix(code, pairingPrefix) || !ok || !s.cfg.Now().Before(p.until) {
		return ErrPairingCode
	}
	u, err := s.st.GetUser(ctx, p.userID)
	if errors.Is(err, store.ErrNotFound) || err == nil && u.Disabled {
		return ErrPairingCode
	}
	return err
}

// RedeemPairingCode consumes a code and returns the new device's key (shown only once).
func (s *Service) RedeemPairingCode(ctx context.Context, code, name, ip string) (string, store.PairedDevice, error) {
	h := HashSecret(code)
	now := s.cfg.Now()
	s.mu.Lock()
	p, ok := s.codes[h]
	delete(s.codes, h)
	s.mu.Unlock()
	if !strings.HasPrefix(code, pairingPrefix) || !ok || !now.Before(p.until) {
		return "", store.PairedDevice{}, ErrPairingCode
	}
	u, err := s.st.GetUser(ctx, p.userID)
	if errors.Is(err, store.ErrNotFound) || err == nil && u.Disabled {
		return "", store.PairedDevice{}, ErrPairingCode
	} else if err != nil {
		return "", store.PairedDevice{}, err
	}
	return s.NewDevice(ctx, u.ID, name, ip)
}

// CreateInitialAdmin enrolls the initial browser in the same transaction as the first admin.
func (s *Service) CreateInitialAdmin(ctx context.Context, name, displayName, passHash, ip string) (store.User, string, error) {
	key, err := randomSecret(devicePrefix)
	if err != nil {
		return store.User{}, "", err
	}
	now := s.cfg.Now()
	u, err := s.st.CreateFirstAdminWithDevice(ctx, name, displayName, passHash, HashSecret(key), ip, now, now.Add(PairedDeviceTTL))
	if err != nil {
		return store.User{}, "", err
	}
	return u, key, nil
}

// NewDevice enrolls a device after an invitation exchange.
func (s *Service) NewDevice(ctx context.Context, userID, name, ip string) (string, store.PairedDevice, error) {
	now := s.cfg.Now()
	key, err := randomSecret(devicePrefix)
	if err != nil {
		return "", store.PairedDevice{}, err
	}
	d, err := s.st.CreatePairedDevice(ctx, userID, name, HashSecret(key), now, now.Add(PairedDeviceTTL))
	if err != nil {
		return "", store.PairedDevice{}, err
	}
	if err := s.st.TouchPairedDevice(ctx, d.ID, ip, now, d.ExpiresAt); err != nil {
		return "", store.PairedDevice{}, err
	}
	d.LastIP = ip
	return key, d, nil
}

// VerifyDevice checks a paired-device key and renews it. It fails with ErrUnauthenticated for
// unknown or expired keys and for disabled owners.
func (s *Service) VerifyDevice(ctx context.Context, key, ip string) (*store.PairedDevice, error) {
	if !strings.HasPrefix(key, devicePrefix) {
		return nil, ErrUnauthenticated
	}
	d, u, err := s.st.PairedDeviceByHash(ctx, HashSecret(key))
	if errors.Is(err, store.ErrNotFound) {
		return nil, ErrUnauthenticated
	} else if err != nil {
		return nil, err
	}
	now := s.cfg.Now()
	if u.Disabled || !now.Before(d.ExpiresAt) {
		return nil, ErrUnauthenticated
	}
	if d.LastUsedAt == nil || now.Sub(*d.LastUsedAt) >= touchEvery || d.LastIP != ip {
		d.ExpiresAt = now.Add(PairedDeviceTTL)
		if err := s.st.TouchPairedDevice(ctx, d.ID, ip, now, d.ExpiresAt); err != nil {
			return nil, err
		}
		d.LastUsedAt, d.LastIP = &now, ip
	}
	return &d, nil
}
