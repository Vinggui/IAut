package store

import (
	"context"
	"database/sql"
)

// InitializeDevices records the drivers whose previously automatic devices need importing.
func (s *Store) InitializeDevices(ctx context.Context, drivers []string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var pending string
	err = tx.QueryRowContext(ctx, `SELECT value FROM settings WHERE key='devices.legacy_pending'`).Scan(&pending)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	if pending == "1" {
		for _, id := range drivers {
			if _, err = tx.ExecContext(ctx, `INSERT OR IGNORE INTO legacy_device_drivers(driver_id) VALUES (?)`, id); err != nil {
				return err
			}
		}
		if _, err = tx.ExecContext(ctx, `DELETE FROM settings WHERE key='devices.legacy_pending'`); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) AcceptedDevices(ctx context.Context) (map[string][]string, map[string]bool, error) {
	accepted := map[string][]string{}
	legacy := map[string]bool{}
	rows, err := s.db.QueryContext(ctx, `SELECT device_key, identifier FROM accepted_devices LEFT JOIN accepted_device_identifiers USING(device_key)`)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var key string
		var identity sql.NullString
		if err := rows.Scan(&key, &identity); err != nil {
			rows.Close()
			return nil, nil, err
		}
		if _, ok := accepted[key]; !ok {
			accepted[key] = nil
		}
		if identity.Valid {
			accepted[key] = append(accepted[key], identity.String)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, nil, err
	}
	rows, err = s.db.QueryContext(ctx, `SELECT driver_id FROM legacy_device_drivers`)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, nil, err
		}
		legacy[id] = true
	}
	return accepted, legacy, rows.Err()
}

// SaveAcceptedDevices atomically persists approvals or a driver's one-time legacy import.
func (s *Store) SaveAcceptedDevices(ctx context.Context, devices map[string][]string, legacyDriver string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for key, identifiers := range devices {
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO accepted_devices(device_key) VALUES (?)`, key); err != nil {
			return err
		}
		for _, identifier := range identifiers {
			if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO accepted_device_identifiers(device_key, identifier) VALUES (?, ?)`, key, identifier); err != nil {
				return err
			}
		}
	}
	if legacyDriver != "" {
		if _, err := tx.ExecContext(ctx, `DELETE FROM legacy_device_drivers WHERE driver_id=?`, legacyDriver); err != nil {
			return err
		}
	}
	return tx.Commit()
}
