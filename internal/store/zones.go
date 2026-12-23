package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

type Zone struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (s *Store) CreateZone(ctx context.Context, name string) (Zone, error) {
	z := Zone{ID: newID(), Name: name}
	_, err := s.db.ExecContext(ctx, `INSERT INTO zones(id,name) VALUES (?,?)`, z.ID, z.Name)
	if isUnique(err) {
		return Zone{}, ErrConflict
	}
	return z, err
}

// SaveSettingWithZones atomically creates zones and updates a setting if its value is unchanged.
func (s *Store) SaveSettingWithZones(ctx context.Context, key, expected string, names, existingIDs []string, value func([]Zone) (string, error)) ([]Zone, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var current string
	err = tx.QueryRowContext(ctx, `SELECT value FROM settings WHERE key=?`, key).Scan(&current)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if current != expected {
		return nil, ErrConflict
	}
	for _, id := range existingIDs {
		var found string
		if err := tx.QueryRowContext(ctx, `SELECT id FROM zones WHERE id=?`, id).Scan(&found); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, ErrConflict
			}
			return nil, err
		}
	}
	created := make([]Zone, 0, len(names))
	for _, name := range names {
		z := Zone{ID: newID(), Name: name}
		if _, err := tx.ExecContext(ctx, `INSERT INTO zones(id,name) VALUES (?,?)`, z.ID, z.Name); err != nil {
			if isUnique(err) {
				return nil, ErrConflict
			}
			return nil, err
		}
		created = append(created, z)
	}
	next, err := value(created)
	if err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES(?,?)
		ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, next); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return created, nil
}

func (s *Store) ListZones(ctx context.Context) ([]Zone, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id,name FROM zones ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Zone
	for rows.Next() {
		var z Zone
		if err := rows.Scan(&z.ID, &z.Name); err != nil {
			return nil, err
		}
		out = append(out, z)
	}
	return out, rows.Err()
}

func (s *Store) GetZone(ctx context.Context, id string) (Zone, error) {
	var z Zone
	err := s.db.QueryRowContext(ctx, `SELECT id,name FROM zones WHERE id=?`, id).Scan(&z.ID, &z.Name)
	if errors.Is(err, sql.ErrNoRows) {
		return Zone{}, ErrNotFound
	}
	return z, err
}

func (s *Store) RenameZone(ctx context.Context, id, name string) (Zone, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE zones SET name=? WHERE id=?`, name, id)
	if isUnique(err) {
		return Zone{}, ErrConflict
	}
	if err != nil {
		return Zone{}, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return Zone{}, err
	} else if n == 0 {
		return Zone{}, ErrNotFound
	}
	return Zone{ID: id, Name: name}, nil
}

func (s *Store) DeleteZone(ctx context.Context, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM grants WHERE scope='zone' AND scope_id=?`, id); err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM zones WHERE id=?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

type Level string

const (
	LevelRead    Level = "read"
	LevelControl Level = "control"
	LevelDeny    Level = "deny"
)

func (l Level) Valid() bool { return l == LevelRead || l == LevelControl }

// Grant gives access to a zone, device or service, or overrides access to a device.
type Grant struct {
	Scope   string `json:"scope"` // "zone", "device", "device_override", or "service"
	ScopeID string `json:"scopeId"`
	Level   Level  `json:"level"`
}

// SetGrants replaces all grants of a user.
func (s *Store) SetGrants(ctx context.Context, userID string, grants []Grant) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM grants WHERE user_id=?`, userID); err != nil {
		return err
	}
	for _, g := range grants {
		if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO grants(user_id,scope,scope_id,level) VALUES (?,?,?,?)`,
			userID, g.Scope, g.ScopeID, string(g.Level)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) ListGrants(ctx context.Context, userID string) ([]Grant, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT scope,scope_id,level FROM grants WHERE user_id=? ORDER BY scope,scope_id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Grant
	for rows.Next() {
		var g Grant
		var l string
		if err := rows.Scan(&g.Scope, &g.ScopeID, &l); err != nil {
			return nil, err
		}
		g.Level = Level(l)
		out = append(out, g)
	}
	return out, rows.Err()
}

type AuditEntry struct {
	ID     int64     `json:"id"`
	Time   time.Time `json:"time"`
	Actor  string    `json:"actor"`
	Action string    `json:"action"`
	Target string    `json:"target"`
	Detail string    `json:"detail"`
}

func (s *Store) Audit(ctx context.Context, actor, action, target, detail string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO audit(ts,actor,action,target,detail) VALUES (?,?,?,?,?)`,
		time.Now().Unix(), actor, action, target, detail)
	return err
}

// ListAudit returns the most recent entries first.
func (s *Store) ListAudit(ctx context.Context, limit int) ([]AuditEntry, error) {
	if limit <= 0 || limit > 1000 {
		limit = 100
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id,ts,actor,action,target,detail FROM audit ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []AuditEntry
	for rows.Next() {
		var e AuditEntry
		var ts int64
		if err := rows.Scan(&e.ID, &ts, &e.Actor, &e.Action, &e.Target, &e.Detail); err != nil {
			return nil, err
		}
		e.Time = time.Unix(ts, 0).UTC()
		out = append(out, e)
	}
	return out, rows.Err()
}

// SetDeviceZone places a device (key "driver/device") in a zone; zoneID "" removes it from any zone.
func (s *Store) SetDeviceZone(ctx context.Context, deviceKey, zoneID string) error {
	if zoneID == "" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM device_zones WHERE device_key=?`, deviceKey)
		return err
	}
	if _, err := s.GetZone(ctx, zoneID); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO device_zones(device_key,zone_id) VALUES (?,?)
		ON CONFLICT(device_key) DO UPDATE SET zone_id=excluded.zone_id`, deviceKey, zoneID)
	return err
}

// DeviceZones maps device keys to zone ids.
func (s *Store) DeviceZones(ctx context.Context) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT device_key,zone_id FROM device_zones`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var k, z string
		if err := rows.Scan(&k, &z); err != nil {
			return nil, err
		}
		out[k] = z
	}
	return out, rows.Err()
}
