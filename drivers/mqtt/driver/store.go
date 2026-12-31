package driver

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

// settings are what an administrator can change under Drivers → Configure.
type settings struct {
	External bool `json:"external"`
	// Built-in broker: the account devices use. Only a hash of the password is kept.
	DeviceUser string `json:"device_user"`
	DeviceHash string `json:"device_hash"`
	// Other broker.
	URL      string `json:"url"`
	User     string `json:"user"`
	Password string `json:"password"`

	Prefix      string `json:"prefix"`
	ShowDetails bool   `json:"show_details"`
}

func defaultSettings() settings { return settings{DeviceUser: "devices", Prefix: "homeassistant"} }

// store is the driver's own database: its settings and the broker's retained messages.
type store struct{ db *sql.DB }

func openStore(path string) (*store, error) {
	if path == "" {
		return nil, errors.New("IAUT did not provide a driver database")
	}
	db, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS mqtt_settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS mqtt_retained (topic TEXT PRIMARY KEY, message TEXT NOT NULL)`); err != nil {
		db.Close()
		return nil, err
	}
	return &store{db}, nil
}

func (s *store) load() (settings, error) {
	out := defaultSettings()
	var value string
	err := s.db.QueryRow("SELECT value FROM mqtt_settings WHERE id = 1").Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal([]byte(value), &out)
}

func (s *store) save(v settings) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	_, err = s.db.Exec("INSERT INTO mqtt_settings (id, value) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET value = excluded.value", string(b))
	return err
}

func (s *store) retained() ([][]byte, error) {
	rows, err := s.db.Query("SELECT message FROM mqtt_retained")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out [][]byte
	for rows.Next() {
		var b []byte
		if err := rows.Scan(&b); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// saveRetained stores changed messages; an empty one is deleted.
func (s *store) saveRetained(changes map[string][]byte) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for topic, message := range changes {
		if message == nil {
			_, err = tx.Exec("DELETE FROM mqtt_retained WHERE topic = ?", topic)
		} else {
			_, err = tx.Exec("INSERT INTO mqtt_retained (topic, message) VALUES (?, ?) ON CONFLICT (topic) DO UPDATE SET message = excluded.message", topic, message)
		}
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

// backup writes a consistent copy that can replace driver.sqlite3.
func (s *store) backup(dir string) error {
	path := filepath.Join(dir, "driver.sqlite3")
	if _, err := os.Lstat(path); err == nil {
		return errors.New("backup file already exists")
	}
	if _, err := s.db.Exec("VACUUM INTO ?", path); err != nil {
		return fmt.Errorf("could not copy the driver database: %w", err)
	}
	return os.Chmod(path, 0o600)
}
