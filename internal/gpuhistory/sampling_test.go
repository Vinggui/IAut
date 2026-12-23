package gpuhistory

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/store"
)

func TestRecorderPersistsChangingMemoryDuringRequest(t *testing.T) {
	var calls atomic.Int64
	collector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"gpus":[{"gpuId":"gpu0","name":"GPU","usedMiB":%d,"totalMiB":8192}]}`, 128+calls.Add(1))
	}))
	defer collector.Close()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	recorder, err := New(st, collector.URL, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	defer recorder.Close()
	recorder.interval = 5 * time.Millisecond
	time.Sleep(25 * time.Millisecond)
	rows, err := st.ListGPURequests(context.Background(), "")
	if err != nil || len(rows) != 0 || calls.Load() != 0 {
		t.Fatalf("idle recorder queried GPUs or created history: %v %v calls=%d", rows, err, calls.Load())
	}
	done := recorder.Track(WithTrigger(context.Background(), "telegram_voice"), "ollama", "test")
	defer done(nil)
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		rows, err := st.ListGPURequests(context.Background(), "")
		if err != nil || len(rows) != 1 {
			t.Fatalf("requests: %v %v", rows, err)
		}
		r, err := st.GetGPURequest(context.Background(), rows[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		if r.SampleCount >= 3 {
			if r.Trigger != "telegram_voice" {
				t.Fatalf("trigger not persisted: %+v", r)
			}
			if r.Status != "running" || r.Samples[0].UsedMiB == r.Samples[len(r.Samples)-1].UsedMiB {
				t.Fatalf("no changing samples persisted during inference: %+v", r)
			}
			done(nil)
			for time.Now().Before(deadline) {
				r, err = st.GetGPURequest(context.Background(), r.ID)
				if err != nil {
					t.Fatal(err)
				}
				if r.Status != "running" {
					break
				}
				time.Sleep(5 * time.Millisecond)
			}
			if r.Status != "succeeded" {
				t.Fatalf("request recording did not finish: %+v", r)
			}
			count := calls.Load()
			time.Sleep(25 * time.Millisecond)
			after, err := st.GetGPURequest(context.Background(), r.ID)
			if err != nil || calls.Load() != count || after.SampleCount != r.SampleCount {
				t.Fatalf("completed request kept polling or storing samples: calls=%d/%d samples=%d/%d err=%v",
					count, calls.Load(), r.SampleCount, after.SampleCount, err)
			}
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("periodic GPU samples were not persisted while the request was running")
}
