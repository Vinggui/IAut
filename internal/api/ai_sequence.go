package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
)

const sequenceDeadline = 15 * time.Second

type aiStep struct {
	Kind string `json:"kind"`
	aiAction
	MS int `json:"ms,omitempty"`
}

type sequenceAuthKey struct{}
type sequenceAuth func(context.Context) (*auth.Principal, error)

type sequenceHub interface {
	ReserveSequence(context.Context, []devices.InputTarget, context.CancelCauseFunc) (context.Context, func(), error)
}

type sequenceView struct {
	ID        string `json:"id"`
	Status    string `json:"status"`
	Completed int    `json:"completed"`
	Total     int    `json:"total"`
	Error     string `json:"error,omitempty"`
}

type sequenceJob struct {
	view          sequenceView
	userID, scope string
	started       time.Time
	cancel        context.CancelCauseFunc
}

type sequenceJobs struct {
	mu   sync.Mutex
	wg   sync.WaitGroup
	jobs map[string]*sequenceJob
}

func (s *Server) sequencePrincipal(ctx context.Context, check sequenceAuth, mode string) (*auth.Principal, error) {
	p, err := check(ctx)
	if err != nil {
		return nil, errors.New("device or session authorization was lost")
	}
	cfg, err := s.loadAI(ctx)
	if err != nil {
		return nil, err
	}
	if cfg.Mode == ai.ModeDisabled || cfg.Mode != mode || cfg.Autonomy == ai.AutonomyQuery {
		return nil, errors.New("AI control is no longer enabled")
	}
	return p, nil
}

func (s *Server) sequenceGap(ctx context.Context, p *auth.Principal, a aiAction) (int, error) {
	level, err := s.validateAIAction(ctx, p, a)
	if err != nil {
		return 0, err
	}
	if level != 1 {
		return 0, errors.New("timed sequences require Low AI security on every input")
	}
	d, ok := s.hub.Get(a.Device)
	if ok && d.Online {
		for _, io := range d.IOs {
			if io.ID == a.IO && io.Writable && io.AISequenceMinGap <= 12000 {
				return max(500, int(io.AISequenceMinGap)), nil
			}
		}
	}
	return 0, errors.New("sequence input is unavailable or its minimum delay exceeds the sequence limit")
}

func (s *Server) validateSequence(ctx context.Context, check sequenceAuth, mode string, steps []aiStep) ([]devices.InputTarget, error) {
	if _, ok := s.hub.(sequenceHub); !ok {
		return nil, errors.New("timed sequences are unavailable on this device hub")
	}
	if len(steps) < 3 || len(steps) > 199 || steps[0].Kind != "set" || steps[len(steps)-1].Kind != "set" {
		return nil, errors.New("a sequence must start and end with a write, with a wait in between")
	}
	p, err := s.sequencePrincipal(ctx, check, mode)
	if err != nil {
		return nil, err
	}
	type input struct {
		last, count int
	}
	inputs := map[devices.InputTarget]input{}
	deviceKeys := map[string]bool{}
	targets := []devices.InputTarget{}
	elapsed, writes := 0, 0
	for i, step := range steps {
		switch step.Kind {
		case "wait":
			if step.aiAction != (aiAction{}) || step.MS < 500 || step.MS > 12000 || steps[i-1].Kind != "set" {
				return nil, errors.New("waits must be between writes and at least 500 ms")
			}
			elapsed += step.MS
			if elapsed > 12000 {
				return nil, errors.New("total waits cannot exceed 12 seconds")
			}
		case "set":
			writes++
			if step.MS != 0 || writes > 100 {
				return nil, errors.New("use separate waits and no more than 100 writes")
			}
			gap, err := s.sequenceGap(ctx, p, step.aiAction)
			if err != nil {
				return nil, err
			}
			target := devices.InputTarget{Device: step.Device, IO: step.IO}
			prev, seen := inputs[target]
			if seen {
				if prev.count >= 7 || elapsed-prev.last < gap {
					return nil, errors.New("use at most seven writes per input and respect its minimum delay")
				}
			} else {
				targets = append(targets, target)
				deviceKeys[step.Device] = true
				if len(deviceKeys) > 50 {
					return nil, errors.New("a sequence may target at most 50 devices")
				}
			}
			inputs[target] = input{elapsed, prev.count + 1}
		default:
			return nil, errors.New("only set and wait steps are supported")
		}
	}
	if elapsed == 0 {
		return nil, errors.New("a timed sequence must include a wait")
	}
	return targets, nil
}

func (s *Server) startSequence(ctx context.Context, pending pendingAI) (aiReply, error) {
	check, ok := ctx.Value(sequenceAuthKey{}).(sequenceAuth)
	if !ok {
		return aiReply{}, errors.New("timed sequences require web chat")
	}
	targets, err := s.validateSequence(ctx, check, pending.Mode, pending.Sequence)
	if err != nil {
		return aiReply{}, err
	}
	id, _, err := auth.NewSecret()
	if err != nil {
		return aiReply{}, err
	}
	jobs := &s.aiSequences
	jobs.mu.Lock()
	defer jobs.mu.Unlock()
	select {
	case <-s.done:
		return aiReply{}, errors.New("IAUT is shutting down")
	default:
	}
	now := time.Now()
	active, recent := 0, 0
	for id, job := range jobs.jobs {
		if job.view.Status == "running" {
			active++
			if job.userID == pending.UserID {
				return aiReply{}, errors.New("you already have a running sequence")
			}
		} else if now.Sub(job.started) > 2*time.Minute {
			delete(jobs.jobs, id)
			continue
		}
		if job.userID == pending.UserID && now.Sub(job.started) < time.Minute {
			recent++
		}
	}
	if active >= 2 || recent >= 3 || len(jobs.jobs) >= 128 {
		return aiReply{}, errors.New("sequence limit reached; try again shortly")
	}
	base, cancelDeadline := context.WithTimeout(context.Background(), sequenceDeadline)
	run, cancel := context.WithCancelCause(base)
	run, release, err := s.hub.(sequenceHub).ReserveSequence(run, targets, cancel)
	if err != nil {
		cancelDeadline()
		return aiReply{}, err
	}
	view := sequenceView{ID: id, Status: "running"}
	for _, step := range pending.Sequence {
		if step.Kind == "set" {
			view.Total++
		}
	}
	job := &sequenceJob{view: view, started: now, userID: pending.UserID, scope: pending.Scope, cancel: cancel}
	if jobs.jobs == nil {
		jobs.jobs = make(map[string]*sequenceJob)
	}
	jobs.jobs[id] = job
	jobs.wg.Add(1)
	go func() {
		defer jobs.wg.Done()
		defer cancelDeadline()
		err := s.runSequence(run, check, pending, job)
		release()
		jobs.mu.Lock()
		defer jobs.mu.Unlock()
		cause := context.Cause(run)
		switch {
		case err == nil:
			job.view.Status = "completed"
		case errors.Is(cause, context.DeadlineExceeded):
			job.view.Status, job.view.Error = "failed", "sequence deadline exceeded"
		case cause != nil:
			job.view.Status, job.view.Error = "cancelled", cause.Error()
		default:
			job.view.Status, job.view.Error = "failed", err.Error()
		}
	}()
	return aiReply{Reply: "Device sequence started.", Job: &view}, nil
}

func (s *Server) runSequence(ctx context.Context, check sequenceAuth, pending pendingAI, job *sequenceJob) error {
	last := map[devices.InputTarget]time.Time{}
	for _, step := range pending.Sequence {
		if step.Kind == "wait" {
			timer := time.NewTimer(time.Duration(step.MS) * time.Millisecond)
			select {
			case <-ctx.Done():
				timer.Stop()
				return ctx.Err()
			case <-timer.C:
			}
			continue
		}
		target := devices.InputTarget{Device: step.Device, IO: step.IO}
		err := func() error {
			s.aiPolicyMu.Lock()
			defer s.aiPolicyMu.Unlock()
			if err := ctx.Err(); err != nil {
				return err
			}
			p, err := s.sequencePrincipal(ctx, check, pending.Mode)
			if err != nil {
				return err
			}
			gap, err := s.sequenceGap(ctx, p, step.aiAction)
			if err != nil {
				return err
			}
			if at, ok := last[target]; ok && time.Since(at) < time.Duration(gap)*time.Millisecond {
				return errors.New("input timing requirements changed")
			}
			call, cancel := context.WithTimeout(ctx, 3*time.Second)
			defer cancel()
			s.st.Audit(call, p.User.ID, "ai.sequence.attempt", step.Device, step.IO+"="+step.Value)
			status, err := s.hub.Command(call, step.Device, step.IO, step.Value, p.User.Name)
			if err != nil || status != "done" {
				return fmt.Errorf("write to %s / %s was not confirmed complete; check the device state", step.Device, step.IO)
			}
			last[target] = time.Now()
			s.st.Audit(call, p.User.ID, "ai.sequence.command", step.Device, step.IO+"="+step.Value)
			return nil
		}()
		if err != nil {
			return err
		}
		s.aiSequences.mu.Lock()
		job.view.Completed++
		s.aiSequences.mu.Unlock()
	}
	return nil
}

func (s *Server) sequenceStatus(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	s.aiSequences.mu.Lock()
	job := s.aiSequences.jobs[r.PathValue("id")]
	if job == nil || job.userID != p.User.ID || job.scope != "web:"+p.TokenID {
		s.aiSequences.mu.Unlock()
		fail(w, 404, "sequence not found")
		return
	}
	if r.Method == http.MethodDelete && job.view.Status == "running" {
		job.cancel(errors.New("stopped by user"))
	}
	out := job.view
	s.aiSequences.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	write(w, 200, out)
}

func (s *Server) stopSequences() {
	s.aiSequences.mu.Lock()
	for _, job := range s.aiSequences.jobs {
		if job.view.Status == "running" {
			job.cancel(errors.New("IAUT is shutting down"))
		}
	}
	s.aiSequences.mu.Unlock()
	s.aiSequences.wg.Wait()
}
