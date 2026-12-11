// Package auth implements password hashing, opaque tokens, login throttling
// and the permission model on top of the store.
package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/argon2"

	"github.com/Vinggui/iaut/internal/store"
)

var (
	ErrInvalidCredentials = errors.New("invalid credentials")
	ErrLockedOut          = errors.New("too many failed attempts, try again later")
	ErrUnauthenticated    = errors.New("unauthenticated")
	ErrWeakPassword       = errors.New("password must be at least 8 characters")
)

const tokenPrefix = "iaut_"

// HashPassword returns a PHC-style argon2id hash.
func HashPassword(pw string) (string, error) {
	if len(pw) < 8 {
		return "", ErrWeakPassword
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	const m, t, p = 32 * 1024, 2, 2
	key := argon2.IDKey([]byte(pw), salt, t, m, p, 32)
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s", m, t, p,
		base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(key)), nil
}

// VerifyPassword checks pw against a hash made by HashPassword.
func VerifyPassword(pw, hash string) bool {
	parts := strings.Split(hash, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var m, t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		return false
	}
	want, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil {
		return false
	}
	got := argon2.IDKey([]byte(pw), salt, t, m, p, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1
}

// NewSecret creates a random opaque token and the hash that gets stored.
func NewSecret() (secret, hash string, err error) {
	b := make([]byte, 32)
	if _, err = rand.Read(b); err != nil {
		return
	}
	secret = tokenPrefix + base64.RawURLEncoding.EncodeToString(b)
	return secret, HashSecret(secret), nil
}

func HashSecret(secret string) string {
	h := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(h[:])
}

// Config tunes the service; zero values get sane defaults.
type Config struct {
	SessionTTL  time.Duration
	MaxFailures int
	LockFor     time.Duration
	Now         func() time.Time
}

type attempt struct {
	fails int
	until time.Time
}

type Service struct {
	st  *store.Store
	cfg Config
	mu  sync.Mutex
	att map[string]*attempt
	// codes holds pending pairing codes by hash; they are short-lived, so a restart may drop them.
	codes map[string]pairing
}

func New(st *store.Store, cfg Config) *Service {
	if cfg.SessionTTL == 0 {
		cfg.SessionTTL = 24 * time.Hour
	}
	if cfg.MaxFailures == 0 {
		cfg.MaxFailures = 5
	}
	if cfg.LockFor == 0 {
		cfg.LockFor = 5 * time.Minute
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	return &Service{st: st, cfg: cfg, att: map[string]*attempt{}, codes: map[string]pairing{}}
}

// Login verifies credentials and returns a session secret.
func (s *Service) Login(ctx context.Context, name, password string) (string, store.User, error) {
	key := strings.ToLower(name)
	now := s.cfg.Now()
	s.mu.Lock()
	a := s.att[key]
	if a != nil && now.Before(a.until) {
		s.mu.Unlock()
		return "", store.User{}, ErrLockedOut
	}
	s.mu.Unlock()

	u, err := s.st.GetUserByName(ctx, name)
	ok := err == nil && !u.Disabled && VerifyPassword(password, u.PassHash)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return "", store.User{}, err
	}
	if !ok {
		s.mu.Lock()
		if a == nil || !a.until.IsZero() && !now.Before(a.until) {
			a = &attempt{}
			s.att[key] = a
		}
		a.fails++
		if a.fails >= s.cfg.MaxFailures {
			a.until = now.Add(s.cfg.LockFor)
			a.fails = 0
		}
		s.mu.Unlock()
		s.st.Audit(ctx, name, "login.failed", "", "")
		return "", store.User{}, ErrInvalidCredentials
	}
	s.mu.Lock()
	delete(s.att, key)
	s.mu.Unlock()

	secret, hash, err := NewSecret()
	if err != nil {
		return "", store.User{}, err
	}
	exp := now.Add(s.cfg.SessionTTL)
	if _, err := s.st.CreateToken(ctx, u.ID, store.TokenSession, "session", hash, &exp); err != nil {
		return "", store.User{}, err
	}
	s.st.Audit(ctx, u.ID, "login", "", "")
	return secret, u, nil
}

// IssueDeviceToken creates a long-lived token (no expiry) for a phone/app.
func (s *Service) IssueDeviceToken(ctx context.Context, userID, name string) (string, store.Token, error) {
	secret, hash, err := NewSecret()
	if err != nil {
		return "", store.Token{}, err
	}
	t, err := s.st.CreateToken(ctx, userID, store.TokenDevice, name, hash, nil)
	return secret, t, err
}

// Principal is an authenticated caller.
type Principal struct {
	User    store.User
	TokenID string
	Grants  []store.Grant
}

// Authenticate resolves a secret to a principal or ErrUnauthenticated.
func (s *Service) Authenticate(ctx context.Context, secret string) (*Principal, error) {
	if !strings.HasPrefix(secret, tokenPrefix) {
		return nil, ErrUnauthenticated
	}
	tok, u, err := s.st.TokenByHash(ctx, HashSecret(secret))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, ErrUnauthenticated
		}
		return nil, err
	}
	now := s.cfg.Now()
	if tok.RevokedAt != nil || u.Disabled || (tok.ExpiresAt != nil && !now.Before(*tok.ExpiresAt)) {
		return nil, ErrUnauthenticated
	}
	grants, err := s.st.ListGrants(ctx, u.ID)
	if err != nil {
		return nil, err
	}
	s.st.TouchToken(ctx, tok.ID, now)
	return &Principal{User: u, TokenID: tok.ID, Grants: grants}, nil
}

// Logout revokes the principal's current token.
func (s *Service) Logout(ctx context.Context, p *Principal) error {
	return s.st.RevokeToken(ctx, p.TokenID, p.User.ID, s.cfg.Now())
}

// Can reports whether p may act at level on a device. zoneID is the zone the
// device belongs to ("" if none). Admins can do everything, guests are
// read-only, and device overrides take precedence over zone and device grants.
func (p *Principal) Can(deviceID, zoneID string, level store.Level) bool {
	if !level.Valid() {
		return false
	}
	switch p.User.Role {
	case store.RoleAdmin:
		return true
	case store.RoleGuest:
		if level == store.LevelControl {
			return false
		}
	}
	for _, g := range p.Grants {
		if g.Scope == "device_override" && g.ScopeID == deviceID {
			return g.Level == store.LevelControl || (g.Level == store.LevelRead && level == store.LevelRead)
		}
	}
	for _, g := range p.Grants {
		match := (g.Scope == "device" && g.ScopeID == deviceID) ||
			(g.Scope == "zone" && zoneID != "" && g.ScopeID == zoneID)
		if match && (g.Level == store.LevelControl || (g.Level == store.LevelRead && level == store.LevelRead)) {
			return true
		}
	}
	return false
}

func (p *Principal) IsAdmin() bool { return p.User.Role == store.RoleAdmin }

// CanService checks explicitly granted access independently of device and zone grants.
func (p *Principal) CanService(key string, level store.Level) bool {
	if !level.Valid() {
		return false
	}
	if p.User.Role == store.RoleAdmin {
		return true
	}
	if p.User.Role == store.RoleGuest && level == store.LevelControl {
		return false
	}
	for _, g := range p.Grants {
		if g.Scope == "service" && g.ScopeID == key && (g.Level == store.LevelControl || g.Level == level) {
			return true
		}
	}
	return false
}
