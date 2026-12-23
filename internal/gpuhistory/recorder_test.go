package gpuhistory

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/store"
)

func TestRecorderSamplesBothGPUsAndSeparatesFailures(t *testing.T) {
	for _, tc := range []struct {
		name    string
		code    int
		body    string
		failure bool
	}{
		{"success", 200, `{"gpus":[{"gpuId":"gpu0","name":"RTX 3060","usedMiB":1024,"totalMiB":12288},{"gpuId":"gpu1","name":"GTX 1070","usedMiB":2048,"totalMiB":8192}]}`, false},
		{"inference-failure", 200, `{"gpus":[{"gpuId":"gpu1","name":"GTX 1070","usedMiB":2048,"totalMiB":8192}]}`, true},
		{"collector-failure", 503, `{}`, false},
		{"invalid-reading", 200, `{"gpus":[{"gpuId":"gpu0","name":"GPU","usedMiB":9000,"totalMiB":8192}]}`, false},
		{"missing-reading", 200, `{"gpus":[{"gpuId":"gpu0","name":"GPU","totalMiB":8192}]}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			collector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.code)
				io.WriteString(w, tc.body)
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
			done := recorder.Track(context.Background(), "whisper", "small")
			var inferenceError error
			if tc.failure {
				inferenceError = errors.New("private inference error body")
			}
			done(inferenceError)
			done(nil)
			var record store.GPURequest
			deadline := time.Now().Add(3 * time.Second)
			for time.Now().Before(deadline) {
				rows, err := st.ListGPURequests(context.Background(), "")
				if err != nil || len(rows) != 1 {
					t.Fatalf("requests: %v %v", rows, err)
				}
				record, err = st.GetGPURequest(context.Background(), rows[0].ID)
				if err != nil {
					t.Fatal(err)
				}
				if record.Status != "running" {
					break
				}
				time.Sleep(5 * time.Millisecond)
			}
			want := "succeeded"
			if tc.failure {
				want = "failed"
			}
			if record.Status != want || record.Ended < record.Started {
				t.Fatalf("incorrect outcome: %+v", record)
			}
			badCollector := tc.code != 200 || tc.name == "invalid-reading" || tc.name == "missing-reading"
			if badCollector {
				if record.SamplingError == "" || len(record.Samples) != 0 {
					t.Fatalf("hidden or fabricated telemetry: %+v", record)
				}
			} else if record.SamplingError != "" || len(record.Samples) == 0 {
				t.Fatalf("missing samples: %+v", record)
			}
			if tc.name == "success" {
				found := map[string]bool{}
				for _, sample := range record.Samples {
					found[sample.GPUID] = true
				}
				if !found["gpu0"] || !found["gpu1"] {
					t.Fatalf("missing GPU: %+v", record)
				}
			}
		})
	}
}
