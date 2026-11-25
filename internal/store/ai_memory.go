package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

type AIMemory struct {
	Enabled  bool
	Data     string
	Revision int64
}

func (s *Store) GetAIMemory(ctx context.Context, userID string) (AIMemory, error) {
	memory := AIMemory{Enabled: true}
	err := s.db.QueryRowContext(ctx, `SELECT enabled, data, revision FROM ai_personalization WHERE user_id = ?`, userID).
		Scan(&memory.Enabled, &memory.Data, &memory.Revision)
	if errors.Is(err, sql.ErrNoRows) {
		return memory, nil
	}
	return memory, err
}

func (s *Store) SetAIMemoryEnabled(ctx context.Context, userID string, enabled bool) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO ai_personalization(user_id, enabled, data, revision) VALUES (?, ?, '', 1)
		ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, revision = ai_personalization.revision + 1`, userID, enabled)
	return err
}

func (s *Store) ClearAIMemory(ctx context.Context, userID string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO ai_personalization(user_id, enabled, data, revision) VALUES (?, 1, '', 1)
		ON CONFLICT(user_id) DO UPDATE SET data = '', revision = ai_personalization.revision + 1`, userID)
	return err
}

func (s *Store) UpdateAIMemory(ctx context.Context, userID string, revision int64, data string) (bool, error) {
	if len(data) > 8192 || !json.Valid([]byte(data)) {
		return false, errors.New("invalid AI personalization data")
	}
	var result sql.Result
	var err error
	if revision == 0 {
		result, err = s.db.ExecContext(ctx, `INSERT INTO ai_personalization(user_id, enabled, data, revision)
			VALUES (?, 1, ?, 1) ON CONFLICT(user_id) DO NOTHING`, userID, data)
	} else {
		result, err = s.db.ExecContext(ctx, `UPDATE ai_personalization SET data = ?, revision = revision + 1
			WHERE user_id = ? AND enabled = 1 AND revision = ?`, data, userID, revision)
	}
	if err != nil {
		return false, err
	}
	rows, err := result.RowsAffected()
	return rows == 1, err
}
