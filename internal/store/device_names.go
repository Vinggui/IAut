package store

import "context"

// DeviceNames maps device keys to the names people gave them, shared by all users.
func (s *Store) DeviceNames(ctx context.Context) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT device_key, name FROM device_names`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var key, name string
		if err := rows.Scan(&key, &name); err != nil {
			return nil, err
		}
		out[key] = name
	}
	return out, rows.Err()
}

// SetDeviceName saves a device's shared name; an empty one goes back to the driver's name.
func (s *Store) SetDeviceName(ctx context.Context, key, name string) error {
	if name == "" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM device_names WHERE device_key=?`, key)
		return err
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO device_names(device_key,name) VALUES (?,?)
		ON CONFLICT(device_key) DO UPDATE SET name=excluded.name`, key, name)
	return err
}
