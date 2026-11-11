package store

import "context"

func (s *Store) InputAISecurity(ctx context.Context, device string) (map[string]int, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT io_id, level FROM input_ai_security WHERE device_key=?`, device)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var id string
		var level int
		if err := rows.Scan(&id, &level); err != nil {
			return nil, err
		}
		out[id] = level
	}
	return out, rows.Err()
}

// SetInputAISecurity atomically replaces overrides; omitted inputs follow their driver.
func (s *Store) SetInputAISecurity(ctx context.Context, device string, levels map[string]int) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM input_ai_security WHERE device_key=?`, device); err != nil {
		return err
	}
	for id, level := range levels {
		if _, err := tx.ExecContext(ctx, `INSERT INTO input_ai_security(device_key,io_id,level) VALUES (?,?,?)`, device, id, level); err != nil {
			return err
		}
	}
	return tx.Commit()
}
