// Package store is the kernel's embedded SQLite persistence layer.
//
// It uses the pure-Go modernc.org/sqlite driver so the same binary builds for
// Raspberry Pi (arm/arm64), Ubuntu and WSL without CGO. There is no replication:
// the database is the single local source of truth and is backed up by snapshot.
package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

var (
	ErrNotFound = errors.New("not found")
	ErrConflict = errors.New("already exists")
)

// Store wraps the database handle.
type Store struct {
	db *sql.DB
}

// Open opens (creating if needed) the database at path and applies migrations.
// Use ":memory:" only through OpenMemory so every connection shares one database.
func Open(path string) (*Store, error) {
	dsn := "file:" + path + "?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"
	return open(dsn)
}

// OpenMemory returns an isolated in-memory store, intended for tests.
func OpenMemory() (*Store, error) {
	return open("file:" + newID() + "?mode=memory&cache=shared&_pragma=foreign_keys(1)")
}

func open(dsn string) (*Store, error) {
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// A single connection serialises writers and keeps in-memory databases alive.
	db.SetMaxOpenConns(1)
	s := &Store{db: db}
	if err := s.migrate(context.Background()); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

// Backup writes a consistent snapshot of the database to dest (must not exist).
// It runs online: the kernel keeps serving while it executes.
func (s *Store) Backup(ctx context.Context, dest string) error {
	if strings.ContainsAny(dest, "'\x00") {
		return fmt.Errorf("store: invalid backup path")
	}
	_, err := s.db.ExecContext(ctx, "VACUUM INTO '"+dest+"'")
	return err
}

var migrations = []string{
	`CREATE TABLE users (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		display_name TEXT NOT NULL,
		pass_hash TEXT NOT NULL,
		role TEXT NOT NULL CHECK (role IN ('admin','user','guest')),
		disabled INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL
	);
	CREATE TABLE tokens (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		kind TEXT NOT NULL CHECK (kind IN ('session','device')),
		name TEXT NOT NULL,
		hash TEXT NOT NULL UNIQUE,
		created_at INTEGER NOT NULL,
		expires_at INTEGER,
		last_used_at INTEGER,
		revoked_at INTEGER
	);
	CREATE INDEX tokens_user ON tokens(user_id);
	CREATE TABLE zones (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE
	);
	CREATE TABLE grants (
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		scope TEXT NOT NULL CHECK (scope IN ('zone','device')),
		scope_id TEXT NOT NULL,
		level TEXT NOT NULL CHECK (level IN ('read','control')),
		PRIMARY KEY (user_id, scope, scope_id)
	);
	CREATE TABLE audit (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		ts INTEGER NOT NULL,
		actor TEXT NOT NULL,
		action TEXT NOT NULL,
		target TEXT NOT NULL DEFAULT '',
		detail TEXT NOT NULL DEFAULT ''
	);`,
	`CREATE TABLE device_zones (
		device_key TEXT PRIMARY KEY,
		zone_id TEXT NOT NULL REFERENCES zones(id) ON DELETE CASCADE
	);`,
	`CREATE TABLE rules (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		enabled INTEGER NOT NULL DEFAULT 0,
		graph TEXT NOT NULL,
		created_by TEXT NOT NULL DEFAULT '',
		updated_at INTEGER NOT NULL
	);`,
	`CREATE TABLE settings (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL
	);`,
	`CREATE TABLE paired_devices (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		name TEXT NOT NULL,
		hash TEXT NOT NULL UNIQUE,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL,
		last_used_at INTEGER,
		last_ip TEXT NOT NULL DEFAULT ''
	);
	CREATE INDEX paired_devices_user ON paired_devices(user_id);`,
	`CREATE TABLE input_ai_security (
		device_key TEXT NOT NULL,
		io_id TEXT NOT NULL,
		level INTEGER NOT NULL CHECK(level BETWEEN 1 AND 3),
		PRIMARY KEY(device_key, io_id)
	);`,
	`ALTER TABLE rules ADD COLUMN ai_guarded INTEGER NOT NULL DEFAULT 0;`,
	`INSERT INTO settings(key, value)
		SELECT 'user.primary', u.id FROM audit a JOIN users u ON u.id = a.target AND u.id = a.actor
		WHERE a.action = 'setup' ORDER BY a.id LIMIT 1
		ON CONFLICT(key) DO NOTHING;`,
	`CREATE TABLE grants_new (
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		scope TEXT NOT NULL CHECK (scope IN ('zone','device','device_override')),
		scope_id TEXT NOT NULL,
		level TEXT NOT NULL CHECK (
			(scope IN ('zone','device') AND level IN ('read','control')) OR
			(scope = 'device_override' AND level IN ('read','control','deny'))
		),
		PRIMARY KEY (user_id, scope, scope_id)
	);
	INSERT INTO grants_new SELECT user_id,scope,scope_id,level FROM grants;
	DROP TABLE grants;
	ALTER TABLE grants_new RENAME TO grants;`,
	`CREATE TABLE accepted_devices (device_key TEXT PRIMARY KEY);
	CREATE TABLE accepted_device_identifiers (
		device_key TEXT NOT NULL REFERENCES accepted_devices(device_key) ON DELETE CASCADE,
		identifier TEXT NOT NULL,
		PRIMARY KEY(device_key, identifier)
	);
	CREATE TABLE legacy_device_drivers (driver_id TEXT PRIMARY KEY);
	INSERT INTO settings(key, value)
		SELECT 'devices.legacy_pending', '1'
		WHERE EXISTS (SELECT 1 FROM users);`,
	`CREATE TABLE ai_personalization (
		user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
		enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
		data TEXT NOT NULL DEFAULT '',
		revision INTEGER NOT NULL DEFAULT 0
	);`,
	`CREATE TABLE grants_new (
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		scope TEXT NOT NULL CHECK (scope IN ('zone','device','device_override','service')),
		scope_id TEXT NOT NULL,
		level TEXT NOT NULL CHECK (
			(scope IN ('zone','device','service') AND level IN ('read','control')) OR
			(scope = 'device_override' AND level IN ('read','control','deny'))
		),
		PRIMARY KEY (user_id, scope, scope_id)
	);
	INSERT INTO grants_new SELECT user_id,scope,scope_id,level FROM grants;
	DROP TABLE grants;
	ALTER TABLE grants_new RENAME TO grants;
	CREATE TABLE accepted_services (
		service_key TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		icon TEXT NOT NULL,
		kind TEXT NOT NULL
	);`,
	`CREATE TABLE rule_folders (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE
	);
	ALTER TABLE rules ADD COLUMN folder_id TEXT REFERENCES rule_folders(id) ON DELETE SET NULL;`,
	`CREATE TABLE gpu_requests (
		id TEXT PRIMARY KEY,
		source TEXT NOT NULL,
		model TEXT NOT NULL,
		started INTEGER NOT NULL,
		ended INTEGER NOT NULL DEFAULT 0,
		status TEXT NOT NULL DEFAULT 'running',
		sampling_error TEXT NOT NULL DEFAULT ''
	);
	CREATE INDEX gpu_requests_started ON gpu_requests(started);
	CREATE TABLE gpu_samples (
		request_id TEXT NOT NULL REFERENCES gpu_requests(id) ON DELETE CASCADE,
		ts INTEGER NOT NULL,
		gpu_id TEXT NOT NULL,
		name TEXT NOT NULL,
		used_mib INTEGER NOT NULL,
		total_mib INTEGER NOT NULL,
		PRIMARY KEY(request_id, ts, gpu_id)
	);`,
	`ALTER TABLE gpu_requests ADD COLUMN trigger TEXT NOT NULL DEFAULT '';`,
	`CREATE TABLE hidden_ios (
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		device_key TEXT NOT NULL,
		io_id TEXT NOT NULL,
		PRIMARY KEY(user_id, device_key, io_id)
	);`,
	`CREATE TABLE device_names (
		device_key TEXT PRIMARY KEY,
		name TEXT NOT NULL
	);`,
}

func (s *Store) migrate(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)`); err != nil {
		return err
	}
	var cur int
	if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0) FROM schema_migrations`).Scan(&cur); err != nil {
		return err
	}
	for v := cur; v < len(migrations); v++ {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, migrations[v]); err != nil {
			tx.Rollback()
			return fmt.Errorf("migration %d: %w", v+1, err)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO schema_migrations(version) VALUES (?)`, v+1); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

func newID() string {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func isUnique(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

func unix(t time.Time) int64 { return t.Unix() }

func nullTime(t *time.Time) any {
	if t == nil {
		return nil
	}
	return t.Unix()
}

func fromNull(n sql.NullInt64) *time.Time {
	if !n.Valid {
		return nil
	}
	t := time.Unix(n.Int64, 0).UTC()
	return &t
}
