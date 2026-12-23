package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

const GPUHistoryRetention = 30 * 24 * time.Hour

type GPURequest struct {
	ID            string      `json:"id"`
	Source        string      `json:"source"`
	Model         string      `json:"model"`
	Trigger       string      `json:"trigger"`
	Started       int64       `json:"started"`
	Ended         int64       `json:"ended"`
	Status        string      `json:"status"`
	SamplingError string      `json:"samplingError"`
	SampleCount   int         `json:"sampleCount"`
	Samples       []GPUSample `json:"samples,omitempty"`
}

type GPUSample struct {
	TS       int64  `json:"ts"`
	GPUID    string `json:"gpuId"`
	Name     string `json:"name"`
	UsedMiB  int64  `json:"usedMiB"`
	TotalMiB int64  `json:"totalMiB"`
}

func (s *Store) StartGPURequest(ctx context.Context, source, model string) (GPURequest, error) {
	return s.StartTriggeredGPURequest(ctx, source, model, "")
}

func (s *Store) StartTriggeredGPURequest(ctx context.Context, source, model, trigger string) (GPURequest, error) {
	r := GPURequest{ID: newID(), Source: source, Model: model, Trigger: trigger, Started: time.Now().UnixMilli(), Status: "running"}
	_, err := s.db.ExecContext(ctx, `INSERT INTO gpu_requests(id,source,model,trigger,started) VALUES(?,?,?,?,?)`, r.ID, r.Source, r.Model, r.Trigger, r.Started)
	return r, err
}

func (s *Store) AddGPUSamples(ctx context.Context, id string, samples []GPUSample) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, sample := range samples {
		if _, err := tx.ExecContext(ctx, `INSERT INTO gpu_samples(request_id,ts,gpu_id,name,used_mib,total_mib)
			VALUES(?,?,?,?,?,?) ON CONFLICT(request_id,ts,gpu_id) DO NOTHING`,
			id, sample.TS, sample.GPUID, sample.Name, sample.UsedMiB, sample.TotalMiB); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) FinishGPURequest(ctx context.Context, id, status, samplingError string, ended int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE gpu_requests SET ended=?,status=?,sampling_error=? WHERE id=?`, ended, status, samplingError, id)
	return err
}

func (s *Store) PruneGPUHistory(ctx context.Context, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM gpu_requests WHERE started < ?`, now.Add(-GPUHistoryRetention).UnixMilli())
	return err
}

func (s *Store) InterruptGPURequests(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `UPDATE gpu_requests SET status='interrupted',ended=? WHERE status='running'`, time.Now().UnixMilli())
	return err
}

func (s *Store) ListGPURequests(ctx context.Context, before string) ([]GPURequest, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT r.id,r.source,r.model,r.trigger,r.started,r.ended,r.status,r.sampling_error,
		(SELECT COUNT(*) FROM gpu_samples WHERE request_id=r.id)
		FROM gpu_requests r WHERE started>=? AND (?='' OR (r.started,r.id)<(SELECT started,id FROM gpu_requests WHERE id=?))
		ORDER BY started DESC,id DESC LIMIT 100`,
		time.Now().Add(-GPUHistoryRetention).UnixMilli(), before, before)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []GPURequest{}
	for rows.Next() {
		var r GPURequest
		if err := rows.Scan(&r.ID, &r.Source, &r.Model, &r.Trigger, &r.Started, &r.Ended, &r.Status, &r.SamplingError, &r.SampleCount); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) GetGPURequest(ctx context.Context, id string) (GPURequest, error) {
	var r GPURequest
	err := s.db.QueryRowContext(ctx, `SELECT id,source,model,trigger,started,ended,status,sampling_error FROM gpu_requests WHERE id=? AND started>=?`,
		id, time.Now().Add(-GPUHistoryRetention).UnixMilli()).Scan(&r.ID, &r.Source, &r.Model, &r.Trigger, &r.Started, &r.Ended, &r.Status, &r.SamplingError)
	if errors.Is(err, sql.ErrNoRows) {
		return r, ErrNotFound
	}
	if err != nil {
		return r, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT ts,gpu_id,name,used_mib,total_mib FROM gpu_samples WHERE request_id=? ORDER BY ts,gpu_id`, id)
	if err != nil {
		return r, err
	}
	defer rows.Close()
	r.Samples = []GPUSample{}
	for rows.Next() {
		var sample GPUSample
		if err := rows.Scan(&sample.TS, &sample.GPUID, &sample.Name, &sample.UsedMiB, &sample.TotalMiB); err != nil {
			return r, err
		}
		r.Samples = append(r.Samples, sample)
	}
	r.SampleCount = len(r.Samples)
	return r, rows.Err()
}
