package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

type Role string

const (
	RoleAdmin Role = "admin"
	RoleUser  Role = "user"
	RoleGuest Role = "guest"
)

func (r Role) Valid() bool { return r == RoleAdmin || r == RoleUser || r == RoleGuest }

type User struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	DisplayName string    `json:"displayName"`
	PassHash    string    `json:"-"`
	Role        Role      `json:"role"`
	Disabled    bool      `json:"disabled"`
	CreatedAt   time.Time `json:"createdAt"`
}

const userCols = `id, name, display_name, pass_hash, role, disabled, created_at`

func scanUser(r interface{ Scan(...any) error }) (User, error) {
	var u User
	var role string
	var dis int
	var created int64
	if err := r.Scan(&u.ID, &u.Name, &u.DisplayName, &u.PassHash, &role, &dis, &created); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return User{}, ErrNotFound
		}
		return User{}, err
	}
	u.Role, u.Disabled, u.CreatedAt = Role(role), dis != 0, time.Unix(created, 0).UTC()
	return u, nil
}

func (s *Store) CountUsers(ctx context.Context) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&n)
	return n, err
}

func (s *Store) CreateUser(ctx context.Context, name, displayName, passHash string, role Role) (User, error) {
	u := User{ID: newID(), Name: name, DisplayName: displayName, PassHash: passHash, Role: role, CreatedAt: time.Now().UTC().Truncate(time.Second)}
	_, err := s.db.ExecContext(ctx, `INSERT INTO users(`+userCols+`) VALUES (?,?,?,?,?,0,?)`,
		u.ID, u.Name, u.DisplayName, u.PassHash, string(u.Role), unix(u.CreatedAt))
	if isUnique(err) {
		return User{}, ErrConflict
	}
	return u, err
}

// CreateFirstAdmin creates an admin only if no user exists, atomically. It
// returns ErrConflict when the system is already set up.
func (s *Store) CreateFirstAdmin(ctx context.Context, name, displayName, passHash string) (User, error) {
	return s.createFirstAdmin(ctx, name, displayName, passHash, nil)
}

// CreateFirstAdminWithDevice atomically creates the first admin and its initial device.
func (s *Store) CreateFirstAdminWithDevice(ctx context.Context, name, displayName, passHash, deviceHash, ip string, now, expires time.Time) (User, error) {
	return s.createFirstAdmin(ctx, name, displayName, passHash, &initialDevice{hash: deviceHash, ip: ip, now: now, expires: expires})
}

type initialDevice struct {
	hash, ip     string
	now, expires time.Time
}

func (s *Store) createFirstAdmin(ctx context.Context, name, displayName, passHash string, device *initialDevice) (User, error) {
	u := User{ID: newID(), Name: name, DisplayName: displayName, PassHash: passHash, Role: RoleAdmin, CreatedAt: time.Now().UTC().Truncate(time.Second)}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return User{}, err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `INSERT INTO users(`+userCols+`) SELECT ?,?,?,?,?,0,? WHERE NOT EXISTS (SELECT 1 FROM users)`,
		u.ID, u.Name, u.DisplayName, u.PassHash, string(u.Role), unix(u.CreatedAt))
	if err != nil {
		return User{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return User{}, ErrConflict
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES('user.primary',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, u.ID); err != nil {
		return User{}, err
	}
	if device != nil {
		if _, err := tx.ExecContext(ctx, `INSERT INTO paired_devices(id,user_id,name,hash,created_at,expires_at,last_used_at,last_ip) VALUES (?,?,?,?,?,?,?,?)`,
			newID(), u.ID, "Initial device", device.hash, device.now.Unix(), device.expires.Unix(), device.now.Unix(), device.ip); err != nil {
			return User{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return User{}, err
	}
	return u, nil
}

func (s *Store) GetUser(ctx context.Context, id string) (User, error) {
	return scanUser(s.db.QueryRowContext(ctx, `SELECT `+userCols+` FROM users WHERE id=?`, id))
}

func (s *Store) GetUserByName(ctx context.Context, name string) (User, error) {
	return scanUser(s.db.QueryRowContext(ctx, `SELECT `+userCols+` FROM users WHERE name=?`, name))
}

func (s *Store) ListUsers(ctx context.Context) ([]User, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+userCols+` FROM users ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []User
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// UserUpdate holds optional changes; nil fields are left untouched.
type UserUpdate struct {
	DisplayName *string
	PassHash    *string
	Role        *Role
	Disabled    *bool
}

func (s *Store) UpdateUser(ctx context.Context, id string, up UserUpdate) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	exec := func(q string, args ...any) error {
		res, err := tx.ExecContext(ctx, q, args...)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		return nil
	}
	if up.DisplayName != nil {
		if err := exec(`UPDATE users SET display_name=? WHERE id=?`, *up.DisplayName, id); err != nil {
			return err
		}
	}
	if up.PassHash != nil {
		if err := exec(`UPDATE users SET pass_hash=? WHERE id=?`, *up.PassHash, id); err != nil {
			return err
		}
		// A password change signs the user out everywhere.
		if _, err := tx.ExecContext(ctx, `UPDATE tokens SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL`, time.Now().Unix(), id); err != nil {
			return err
		}
	}
	if up.Role != nil {
		if err := exec(`UPDATE users SET role=? WHERE id=?`, string(*up.Role), id); err != nil {
			return err
		}
	}
	if up.Disabled != nil {
		d := 0
		if *up.Disabled {
			d = 1
			if _, err := tx.ExecContext(ctx, `UPDATE tokens SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL`, time.Now().Unix(), id); err != nil {
				return err
			}
		}
		if err := exec(`UPDATE users SET disabled=? WHERE id=?`, d, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) DeleteUser(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE id=?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// CountActiveAdmins is used to refuse removing or demoting the last admin.
func (s *Store) CountActiveAdmins(ctx context.Context) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM users WHERE role='admin' AND disabled=0`).Scan(&n)
	return n, err
}
