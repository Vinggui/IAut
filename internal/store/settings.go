package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
)

// SystemIdentity stores the installation identity in the database, importing an older file ID.
func (s *Store) SystemIdentity(ctx context.Context, legacy string) (string, error) {
	existing, err := s.Setting(ctx, "system.id")
	if err != nil {
		return "", err
	}
	if existing != "" {
		return existing, nil
	}
	id := legacy
	if id == "" {
		b := make([]byte, 32)
		if _, err := rand.Read(b); err != nil {
			return "", err
		}
		id = hex.EncodeToString(b)
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES('system.id',?)
		ON CONFLICT(key) DO NOTHING`, id); err != nil {
		return "", err
	}
	return s.Setting(ctx, "system.id")
}

// Setting returns the stored value for key, or "" when it was never set.
func (s *Store) Setting(ctx context.Context, key string) (string, error) {
	var v string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM settings WHERE key=?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return v, err
}

func (s *Store) SetSetting(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES(?,?)
		ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value)
	return err
}

// CompareAndSetSetting updates an existing setting only if its value has not changed.
// An empty expected value also matches a missing setting.
func (s *Store) CompareAndSetSetting(ctx context.Context, key, expected, value string) (bool, error) {
	var res sql.Result
	var err error
	if expected == "" {
		res, err = s.db.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES(?,?)
			ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value=''`, key, value)
	} else {
		res, err = s.db.ExecContext(ctx, `UPDATE settings SET value=? WHERE key=? AND value=?`, value, key, expected)
	}
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// ClaimRecoveryStart prevents a persistent recovery flag from rearming on restart.
func (s *Store) ClaimRecoveryStart(ctx context.Context) (bool, error) {
	res, err := s.db.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES('device_recovery.flag','active')
		ON CONFLICT(key) DO UPDATE SET value='active' WHERE value<>'active'`)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// InitSetting seeds an installation default without replacing saved settings.
func (s *Store) InitSetting(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES(?,?)
		ON CONFLICT(key) DO NOTHING`, key, value)
	return err
}
