package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// Rule is an automation: a JSON graph of trigger, condition and action nodes. The graph is opaque to the store.
type Rule struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Enabled   bool            `json:"enabled"`
	Graph     json.RawMessage `json:"graph"`
	CreatedBy string          `json:"createdBy,omitempty"`
	UpdatedAt int64           `json:"updatedAt"`
	AIGuarded bool            `json:"aiGuarded,omitempty"`
	FolderID  string          `json:"folderId,omitempty"`
}

const ruleCols = `id,name,enabled,graph,created_by,updated_at,ai_guarded`
const ruleSelectCols = ruleCols + `,COALESCE(folder_id,'')`

func (s *Store) ListRules(ctx context.Context) ([]Rule, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+ruleSelectCols+` FROM rules ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Rule{}
	for rows.Next() {
		r, err := scanRule(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) GetRule(ctx context.Context, id string) (Rule, error) {
	r, err := scanRule(s.db.QueryRowContext(ctx, `SELECT `+ruleSelectCols+` FROM rules WHERE id=?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Rule{}, ErrNotFound
	}
	return r, err
}

type scanner interface{ Scan(...any) error }

func scanRule(sc scanner) (Rule, error) {
	var r Rule
	var g string
	var en, guarded int
	if err := sc.Scan(&r.ID, &r.Name, &en, &g, &r.CreatedBy, &r.UpdatedAt, &guarded, &r.FolderID); err != nil {
		return Rule{}, err
	}
	r.Enabled = en != 0
	r.AIGuarded = guarded != 0
	r.Graph = json.RawMessage(g)
	return r, nil
}

func (s *Store) CreateRule(ctx context.Context, r Rule) (Rule, error) {
	r.ID = newID()
	r.UpdatedAt = time.Now().Unix()
	_, err := s.db.ExecContext(ctx, `INSERT INTO rules(`+ruleCols+`) VALUES (?,?,?,?,?,?,?)`,
		r.ID, r.Name, boolInt(r.Enabled), string(r.Graph), r.CreatedBy, r.UpdatedAt, boolInt(r.AIGuarded))
	return r, err
}

func (s *Store) UpdateRule(ctx context.Context, r Rule) error {
	r.UpdatedAt = time.Now().Unix()
	res, err := s.db.ExecContext(ctx, `UPDATE rules SET name=?,enabled=?,graph=?,updated_at=? WHERE id=?`,
		r.Name, boolInt(r.Enabled), string(r.Graph), r.UpdatedAt, r.ID)
	return affected(res, err)
}

func (s *Store) DeleteRule(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM rules WHERE id=?`, id)
	return affected(res, err)
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func affected(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}
