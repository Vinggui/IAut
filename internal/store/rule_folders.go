package store

import "context"

type RuleFolder struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (s *Store) ListRuleFolders(ctx context.Context) ([]RuleFolder, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id,name FROM rule_folders ORDER BY name COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	folders := []RuleFolder{}
	for rows.Next() {
		var folder RuleFolder
		if err := rows.Scan(&folder.ID, &folder.Name); err != nil {
			return nil, err
		}
		folders = append(folders, folder)
	}
	return folders, rows.Err()
}

func (s *Store) CreateRuleFolder(ctx context.Context, name string) (RuleFolder, error) {
	folder := RuleFolder{ID: newID(), Name: name}
	_, err := s.db.ExecContext(ctx, `INSERT INTO rule_folders(id,name) VALUES (?,?)`, folder.ID, folder.Name)
	if isUnique(err) {
		return RuleFolder{}, ErrConflict
	}
	return folder, err
}

func (s *Store) RenameRuleFolder(ctx context.Context, id, name string) (RuleFolder, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE rule_folders SET name=? WHERE id=?`, name, id)
	if isUnique(err) {
		return RuleFolder{}, ErrConflict
	}
	if err := affected(res, err); err != nil {
		return RuleFolder{}, err
	}
	return RuleFolder{ID: id, Name: name}, nil
}

func (s *Store) DeleteRuleFolder(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM rule_folders WHERE id=?`, id)
	return affected(res, err)
}

func (s *Store) SetRuleFolder(ctx context.Context, ruleID, folderID string) error {
	res, err := s.db.ExecContext(ctx, `UPDATE rules SET folder_id=NULLIF(?, '')
		WHERE id=? AND (?='' OR EXISTS (SELECT 1 FROM rule_folders WHERE id=?))`,
		folderID, ruleID, folderID, folderID)
	return affected(res, err)
}
