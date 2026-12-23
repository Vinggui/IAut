package store

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestGPUHistoryRetentionAndRecovery(t *testing.T) {
	st := newStore(t)
	ctx := context.Background()
	old, err := st.StartGPURequest(ctx, "whisper", "small")
	if err != nil {
		t.Fatal(err)
	}
	recent, err := st.StartGPURequest(ctx, "ollama", "test")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddGPUSamples(ctx, old.ID, []GPUSample{{TS: old.Started, GPUID: "gpu", Name: "GPU", UsedMiB: 512, TotalMiB: 8192}}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`UPDATE gpu_requests SET started=? WHERE id=?`, time.Now().Add(-GPUHistoryRetention-time.Hour).UnixMilli(), old.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetGPURequest(ctx, old.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired request exposed: %v", err)
	}
	if err := st.InterruptGPURequests(ctx); err != nil {
		t.Fatal(err)
	}
	record, err := st.GetGPURequest(ctx, recent.ID)
	if err != nil || record.Status != "interrupted" || record.Ended == 0 {
		t.Fatalf("incomplete request not recovered: %+v %v", record, err)
	}
	if err := st.PruneGPUHistory(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM gpu_samples`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("expired GPU samples retained: %d %v", count, err)
	}
	requests, err := st.ListGPURequests(ctx, "")
	if err != nil || len(requests) != 1 || requests[0].ID != recent.ID {
		t.Fatalf("unexpected retained history: %+v %v", requests, err)
	}
}

func TestGPUHistoryPaginationPreservesTiedTimestamps(t *testing.T) {
	st := newStore(t)
	ctx := context.Background()
	for i := 0; i < 102; i++ {
		if _, err := st.StartGPURequest(ctx, "ollama", "test"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.db.Exec(`UPDATE gpu_requests SET started=?`, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	first, err := st.ListGPURequests(ctx, "")
	if err != nil || len(first) != 100 {
		t.Fatalf("first page: %d %v", len(first), err)
	}
	second, err := st.ListGPURequests(ctx, first[99].ID)
	if err != nil || len(second) != 2 {
		t.Fatalf("second page: %d %v", len(second), err)
	}
	seen := map[string]bool{}
	for _, row := range append(first, second...) {
		if seen[row.ID] {
			t.Fatal("duplicate page entry")
		}
		seen[row.ID] = true
	}
}
