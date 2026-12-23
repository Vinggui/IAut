// Package gpuhistory records device-wide VRAM snapshots around local inference.
package gpuhistory

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/Vinggui/iaut/internal/store"
)

type Recorder struct {
	st       *store.Store
	endpoint string
	log      *slog.Logger
	client   *http.Client
	interval time.Duration
	ctx      context.Context
	cancel   context.CancelFunc
	mu       sync.Mutex
	closed   bool
	wg       sync.WaitGroup
}

const SampleInterval = 250 * time.Millisecond

type triggerKey struct{}

func WithTrigger(ctx context.Context, trigger string) context.Context {
	switch trigger {
	case "web_chat", "telegram_text", "telegram_voice", "automation", "house_proposal", "rule_editor", "connection_test":
		return context.WithValue(ctx, triggerKey{}, trigger)
	default:
		return ctx
	}
}

func Trigger(ctx context.Context) string {
	trigger, _ := ctx.Value(triggerKey{}).(string)
	return trigger
}

func New(st *store.Store, endpoint string, log *slog.Logger) (*Recorder, error) {
	if endpoint != "" {
		u, err := url.Parse(endpoint)
		if err != nil || u.Host == "" || u.Scheme != "http" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
			return nil, errors.New("GPU metrics URL must be an internal HTTP endpoint without credentials or query parameters")
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	m := &Recorder{st: st, endpoint: endpoint, log: log, ctx: ctx, cancel: cancel, interval: SampleInterval,
		client: &http.Client{Timeout: 2 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}}
	if err := st.InterruptGPURequests(ctx); err != nil {
		cancel()
		return nil, err
	}
	if err := st.PruneGPUHistory(ctx, time.Now()); err != nil {
		cancel()
		return nil, err
	}
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				if err := st.PruneGPUHistory(ctx, now); err != nil {
					log.Error("GPU history retention failed", "err", err)
				}
			}
		}
	}()
	return m, nil
}

func (m *Recorder) Configured() bool { return m != nil && m.endpoint != "" }

func (m *Recorder) Close() {
	m.mu.Lock()
	m.closed = true
	m.cancel()
	m.mu.Unlock()
	m.wg.Wait()
}

type outcome struct {
	status string
	ended  int64
}

// Track never stores prompts, audio, user identities, endpoint URLs, or inference error bodies.
func (m *Recorder) Track(ctx context.Context, source, model string) func(error) {
	if !m.Configured() {
		return func(error) {}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return func(error) {}
	}
	r, err := m.st.StartTriggeredGPURequest(ctx, source, model, Trigger(ctx))
	if err != nil {
		m.log.Error("GPU history request could not be saved", "err", err)
		return func(error) {}
	}
	done := make(chan outcome, 1)
	m.wg.Add(1)
	go m.record(r.ID, done)
	var once sync.Once
	return func(err error) {
		once.Do(func() {
			status := "succeeded"
			if err != nil {
				status = "failed"
			}
			done <- outcome{status, time.Now().UnixMilli()}
		})
	}
}

func (m *Recorder) record(id string, done <-chan outcome) {
	defer m.wg.Done()
	samplingError := ""
	sample := func() {
		if err := m.sample(m.ctx, id); err != nil {
			if m.ctx.Err() != nil {
				return
			}
			if samplingError == "" {
				m.log.Warn("GPU memory sampling unavailable", "request", id, "err", err)
			}
			samplingError = "Some GPU memory samples could not be recorded. Check the GPU metrics collector and IAut logs."
		}
	}
	sample()
	ticker := time.NewTicker(m.interval)
	defer ticker.Stop()
	result := outcome{"interrupted", time.Now().UnixMilli()}
loop:
	for {
		select {
		case <-m.ctx.Done():
			result.ended = time.Now().UnixMilli()
			break loop
		case result = <-done:
			sample()
			break loop
		case <-ticker.C:
			sample()
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := m.st.FinishGPURequest(ctx, id, result.status, samplingError, result.ended); err != nil {
		m.log.Error("GPU request outcome could not be saved", "request", id, "err", err)
	}
}

func (m *Recorder) sample(ctx context.Context, id string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.endpoint, nil)
	if err != nil {
		return err
	}
	res, err := m.client.Do(req)
	if err != nil {
		return errors.New("GPU metrics collector is unreachable or timed out")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("GPU metrics collector returned HTTP %d", res.StatusCode)
	}
	var data struct {
		GPUs []struct {
			GPUID    string `json:"gpuId"`
			Name     string `json:"name"`
			UsedMiB  *int64 `json:"usedMiB"`
			TotalMiB *int64 `json:"totalMiB"`
		} `json:"gpus"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&data); err != nil {
		return errors.New("GPU metrics collector returned invalid JSON")
	}
	if len(data.GPUs) == 0 || len(data.GPUs) > 32 {
		return errors.New("GPU metrics collector returned no GPUs or too many GPUs")
	}
	now := time.Now().UnixMilli()
	seen := map[string]bool{}
	samples := make([]store.GPUSample, 0, len(data.GPUs))
	for _, s := range data.GPUs {
		if s.GPUID == "" || len(s.GPUID) > 128 || s.Name == "" || len(s.Name) > 128 ||
			s.UsedMiB == nil || s.TotalMiB == nil || *s.UsedMiB < 0 || *s.TotalMiB <= 0 || *s.UsedMiB > *s.TotalMiB || seen[s.GPUID] {
			return errors.New("GPU metrics collector returned invalid memory readings")
		}
		seen[s.GPUID] = true
		samples = append(samples, store.GPUSample{TS: now, GPUID: s.GPUID, Name: s.Name, UsedMiB: *s.UsedMiB, TotalMiB: *s.TotalMiB})
	}
	return m.st.AddGPUSamples(ctx, id, samples)
}
