package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// PairedDevice is a phone or app allowed to reach the system through the remote tunnel on behalf
// of one user. Only a hash of its key is stored.
type PairedDevice struct {
	ID         string     `json:"id"`
	UserID     string     `json:"userId"`
	UserName   string     `json:"userName"`
	Name       string     `json:"name"`
	CreatedAt  time.Time  `json:"createdAt"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	LastUsedAt *time.Time `json:"lastUsedAt,omitempty"`
	LastIP     string     `json:"lastIp,omitempty"`
}

const pairedCols = `d.id, d.user_id, u.name, d.name, d.created_at, d.expires_at, d.last_used_at, d.last_ip`

func scanPaired(r interface{ Scan(...any) error }) (PairedDevice, error) {
	var d PairedDevice
	var created, exp int64
	var last sql.NullInt64
	if err := r.Scan(&d.ID, &d.UserID, &d.UserName, &d.Name, &created, &exp, &last, &d.LastIP); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return PairedDevice{}, ErrNotFound
		}
		return PairedDevice{}, err
	}
	d.CreatedAt, d.ExpiresAt, d.LastUsedAt = time.Unix(created, 0).UTC(), time.Unix(exp, 0).UTC(), fromNull(last)
	return d, nil
}

func (s *Store) CreatePairedDevice(ctx context.Context, userID, name, hash string, now, expires time.Time) (PairedDevice, error) {
	id := newID()
	if _, err := s.db.ExecContext(ctx, `INSERT INTO paired_devices(id,user_id,name,hash,created_at,expires_at) VALUES (?,?,?,?,?,?)`,
		id, userID, name, hash, now.Unix(), expires.Unix()); err != nil {
		return PairedDevice{}, err
	}
	return scanPaired(s.db.QueryRowContext(ctx, `SELECT `+pairedCols+` FROM paired_devices d JOIN users u ON u.id=d.user_id WHERE d.id=?`, id))
}

// PairedDeviceByHash returns the device and its owner, whatever their validity; callers check
// expiry and disabled users.
func (s *Store) PairedDeviceByHash(ctx context.Context, hash string) (PairedDevice, User, error) {
	d, err := scanPaired(s.db.QueryRowContext(ctx, `SELECT `+pairedCols+` FROM paired_devices d JOIN users u ON u.id=d.user_id WHERE d.hash=?`, hash))
	if err != nil {
		return PairedDevice{}, User{}, err
	}
	u, err := s.GetUser(ctx, d.UserID)
	return d, u, err
}

// TouchPairedDevice records a use and slides the expiry forward.
func (s *Store) TouchPairedDevice(ctx context.Context, id, ip string, at, expires time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE paired_devices SET last_used_at=?, expires_at=?, last_ip=? WHERE id=?`, at.Unix(), expires.Unix(), ip, id)
	return err
}

// ListPairedDevices lists the devices of one user, or of everybody when userID is empty.
func (s *Store) ListPairedDevices(ctx context.Context, userID string) ([]PairedDevice, error) {
	q, args := `SELECT `+pairedCols+` FROM paired_devices d JOIN users u ON u.id=d.user_id`, []any{}
	if userID != "" {
		q += ` WHERE d.user_id=?`
		args = append(args, userID)
	}
	rows, err := s.db.QueryContext(ctx, q+` ORDER BY d.created_at`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PairedDevice{}
	for rows.Next() {
		d, err := scanPaired(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// DeletePairedDevice removes a device. When userID is non-empty it must belong to that user.
func (s *Store) DeletePairedDevice(ctx context.Context, id, userID string) error {
	q, args := `DELETE FROM paired_devices WHERE id=?`, []any{id}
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

// PurgePairedDevices deletes devices whose key expired before the cutoff.
func (s *Store) PurgePairedDevices(ctx context.Context, before time.Time) (int64, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM paired_devices WHERE expires_at<?`, before.Unix())
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
