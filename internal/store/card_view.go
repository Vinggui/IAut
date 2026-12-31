package store

import "context"

// HiddenIOs maps device keys to the inputs and outputs a user keeps off the main device cards.
// Only hidden ones are stored, so whatever a driver adds later is shown.
func (s *Store) HiddenIOs(ctx context.Context, userID string) (map[string][]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT device_key, io_id FROM hidden_ios WHERE user_id=? ORDER BY device_key, io_id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]string{}
	for rows.Next() {
		var device, id string
		if err := rows.Scan(&device, &id); err != nil {
			return nil, err
		}
		out[device] = append(out[device], id)
	}
	return out, rows.Err()
}

// ShowIOs atomically shows (true) or hides (false) the given inputs and outputs for one user; others keep their setting.
func (s *Store) ShowIOs(ctx context.Context, userID, device string, show map[string]bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for id, visible := range show {
		query := `INSERT INTO hidden_ios(user_id,device_key,io_id) VALUES (?,?,?) ON CONFLICT DO NOTHING`
		if visible {
			query = `DELETE FROM hidden_ios WHERE user_id=? AND device_key=? AND io_id=?`
		}
		if _, err := tx.ExecContext(ctx, query, userID, device, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}
