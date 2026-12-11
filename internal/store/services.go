package store

import "context"

type Service struct {
	Key  string `json:"key"`
	Name string `json:"name"`
	Icon string `json:"icon"`
	Kind string `json:"kind"`
}

func (s *Store) AcceptedServices(ctx context.Context) ([]Service, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT service_key, name, icon, kind FROM accepted_services ORDER BY service_key`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Service{}
	for rows.Next() {
		var service Service
		if err := rows.Scan(&service.Key, &service.Name, &service.Icon, &service.Kind); err != nil {
			return nil, err
		}
		out = append(out, service)
	}
	return out, rows.Err()
}

func (s *Store) AcceptService(ctx context.Context, service Service) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO accepted_services(service_key,name,icon,kind) VALUES (?,?,?,?)`, service.Key, service.Name, service.Icon, service.Kind)
	if isUnique(err) {
		return ErrConflict
	}
	return err
}
