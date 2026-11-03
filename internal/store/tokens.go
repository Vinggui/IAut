package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

type TokenKind string

const (
	TokenSession TokenKind = "session"
	TokenDevice  TokenKind = "device"
)

// Token is the stored record of an access token. Only a hash of the secret is
// kept, so a database leak does not expose usable credentials.
type Token struct {
	ID         string     `json:"id"`
	UserID     string     `json:"userId"`
	Kind       TokenKind  `json:"kind"`
	Name       string     `json:"name"`
	CreatedAt  time.Time  `json:"createdAt"`
	ExpiresAt  *time.Time `json:"expiresAt,omitempty"`
	LastUsedAt *time.Time `json:"lastUsedAt,omitempty"`
	RevokedAt  *time.Time `json:"revokedAt,omitempty"`
}

const tokenCols = `id, user_id, kind, name, created_at, expires_at, last_used_at, revoked_at`

func scanToken(r interface{ Scan(...any) error }) (Token, error) {
	var t Token
	var kind string
	var created int64
	var exp, last, rev sql.NullInt64
	if err := r.Scan(&t.ID, &t.UserID, &kind, &t.Name, &created, &exp, &last, &rev); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Token{}, ErrNotFound
		}
		return Token{}, err
	}
	t.Kind, t.CreatedAt = TokenKind(kind), time.Unix(created, 0).UTC()
	t.ExpiresAt, t.LastUsedAt, t.RevokedAt = fromNull(exp), fromNull(last), fromNull(rev)
	return t, nil
}

func (s *Store) CreateToken(ctx context.Context, userID string, kind TokenKind, name, hash string, expires *time.Time) (Token, error) {
	t := Token{ID: newID(), UserID: userID, Kind: kind, Name: name, CreatedAt: time.Now().UTC().Truncate(time.Second), ExpiresAt: expires}
	_, err := s.db.ExecContext(ctx, `INSERT INTO tokens(id,user_id,kind,name,hash,created_at,expires_at) VALUES (?,?,?,?,?,?,?)`,
		t.ID, t.UserID, string(t.Kind), t.Name, hash, unix(t.CreatedAt), nullTime(expires))
	return t, err
}

// TokenByHash returns the token and its owner, whatever their validity; callers
// decide on expiry, revocation and disabled users.
func (s *Store) TokenByHash(ctx context.Context, hash string) (Token, User, error) {
	var t Token
	var u User
	var kind, role string
	var tCreated, uCreated int64
	var exp, last, rev sql.NullInt64
	var dis int
	err := s.db.QueryRowContext(ctx, `SELECT t.id,t.user_id,t.kind,t.name,t.created_at,t.expires_at,t.last_used_at,t.revoked_at,
		u.id,u.name,u.display_name,u.pass_hash,u.role,u.disabled,u.created_at
		FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.hash=?`, hash).
		Scan(&t.ID, &t.UserID, &kind, &t.Name, &tCreated, &exp, &last, &rev,
			&u.ID, &u.Name, &u.DisplayName, &u.PassHash, &role, &dis, &uCreated)
	if errors.Is(err, sql.ErrNoRows) {
		return Token{}, User{}, ErrNotFound
	}
	if err != nil {
		return Token{}, User{}, err
	}
	t.Kind, t.CreatedAt = TokenKind(kind), time.Unix(tCreated, 0).UTC()
	t.ExpiresAt, t.LastUsedAt, t.RevokedAt = fromNull(exp), fromNull(last), fromNull(rev)
	u.Role, u.Disabled, u.CreatedAt = Role(role), dis != 0, time.Unix(uCreated, 0).UTC()
	return t, u, nil
}

func (s *Store) TouchToken(ctx context.Context, id string, at time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE tokens SET last_used_at=? WHERE id=?`, at.Unix(), id)
	return err
}

func (s *Store) ListTokens(ctx context.Context, userID string, kind TokenKind) ([]Token, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+tokenCols+` FROM tokens WHERE user_id=? AND kind=? AND revoked_at IS NULL ORDER BY created_at`, userID, string(kind))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Token
	for rows.Next() {
		t, err := scanToken(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// RevokeToken revokes a token. When userID is non-empty the token must belong
// to that user, so people can only revoke their own tokens.
func (s *Store) RevokeToken(ctx context.Context, id, userID string, at time.Time) error {
	q, args := `UPDATE tokens SET revoked_at=? WHERE id=? AND revoked_at IS NULL`, []any{at.Unix(), id}
	if userID != "" {
		q += ` AND user_id=?`
		args = append(args, userID)
	}
	res, err := s.db.ExecContext(ctx, q, args...)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// PurgeTokens deletes expired or revoked tokens older than the cutoff.
func (s *Store) PurgeTokens(ctx context.Context, before time.Time) (int64, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM tokens WHERE (revoked_at IS NOT NULL AND revoked_at<?) OR (expires_at IS NOT NULL AND expires_at<?)`, before.Unix(), before.Unix())
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
