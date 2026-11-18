package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
)

type sequenceTestHub struct {
	*fakeHub
	reservations devices.Hub
	writes       chan timedWrite
}

func TestSequenceFiftyLowSecurityDevices(t *testing.T) {
	e, fake, s := newHubEnv(t)
	token := e.adminToken()
	hub := &sequenceTestHub{fakeHub: fake, writes: make(chan timedWrite, 100)}
	s.hub = hub
	e.expect(200, "PUT", "/api/v1/ai/config", token, map[string]any{"mode": "local", "autonomy": "actuate", "local": map[string]string{"endpoint": "http://127.0.0.1:11434", "model": "test"}})
	check := sequenceAuth(func(ctx context.Context) (*auth.Principal, error) {
		return s.au.Authenticate(ctx, token)
	})
	steps := []aiStep{}
	for i := 0; i < 51; i++ {
		key := fmt.Sprintf("d/device-%d", i)
		fake.devs[key] = devices.Device{Key: key, Domain: "fan", Online: true, IOs: []devices.IO{
			{ID: "speed", Type: "slider", Writable: true, AISecurityLevel: 1},
		}}
		if i < 50 {
			steps = append(steps, aiStep{Kind: "set", aiAction: aiAction{Device: key, IO: "speed", Value: "25"}})
		}
	}
	steps = append(steps, aiStep{Kind: "wait", MS: 500})
	for i := 0; i < 50; i++ {
		steps = append(steps, aiStep{Kind: "set", aiAction: aiAction{Device: fmt.Sprintf("d/device-%d", i), IO: "speed", Value: "50"}})
	}
	ctx := context.WithValue(context.Background(), sequenceAuthKey{}, check)
	targets, err := s.validateSequence(ctx, check, "local", steps)
	if err != nil || len(targets) != 50 {
		t.Fatalf("50 non-light devices without opt-in: %d %v", len(targets), err)
	}
	tooMany := append([]aiStep(nil), steps[:51]...)
	tooMany = append(tooMany, aiStep{Kind: "set", aiAction: aiAction{Device: "d/device-50", IO: "speed", Value: "25"}})
	if _, err := s.validateSequence(ctx, check, "local", tooMany); err == nil {
		t.Fatal("51 devices accepted")
	}
	e.expect(204, "PUT", "/api/v1/devices/d/device-0/ai-security", token, map[string]any{"levels": map[string]int{"speed": 2}})
	if _, err := s.validateSequence(ctx, check, "local", steps); err == nil {
		t.Fatal("Medium override accepted")
	}
	e.expect(204, "PUT", "/api/v1/devices/d/device-0/ai-security", token, map[string]any{"levels": map[string]int{}})
	p, err := check(ctx)
	if err != nil {
		t.Fatal(err)
	}
	reply, err := s.startSequence(ctx, pendingAI{UserID: p.User.ID, Scope: "web:" + p.TokenID, Mode: "local", Sequence: steps})
	if err != nil {
		t.Fatal(err)
	}
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		out := e.expect(200, "GET", "/api/v1/ai/sequences/"+reply.Job.ID, token, nil)
		if out["status"] != "running" {
			if out["status"] != "completed" || out["completed"] != float64(100) || len(hub.writes) != 100 {
				t.Fatalf("100-write outcome: %v", out)
			}
			return
		}
	}
	t.Fatal("50-device sequence did not finish")
}

type timedWrite struct {
	value string
	at    time.Time
}

func (h *sequenceTestHub) ReserveSequence(ctx context.Context, targets []devices.InputTarget, cancel context.CancelCauseFunc) (context.Context, func(), error) {
	return h.reservations.ReserveSequence(ctx, targets, cancel)
}

func (h *sequenceTestHub) Command(ctx context.Context, _, _, value, _ string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	h.writes <- timedWrite{value, time.Now()}
	return "done", nil
}

func TestChatTimedLightingSequence(t *testing.T) {
	e, fake, s := newHubEnv(t)
	d := fake.devs["d/lamp"]
	d.Domain = "light"
	d.IOs[0].AISequenceMinGap, d.IOs[0].AISecurityLevel = 500, 1
	fake.devs[d.Key] = d
	hub := &sequenceTestHub{fakeHub: fake, writes: make(chan timedWrite, 12)}
	s.hub = hub
	admin := e.adminToken()
	var delay atomic.Int32
	delay.Store(500)
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		on := aiAction{Device: "d/lamp", IO: "power", Value: "on"}
		off := aiAction{Device: "d/lamp", IO: "power", Value: "off"}
		raw, _ := json.Marshal(aiReply{Reply: "Proposed sequence.", Sequence: []aiStep{
			{Kind: "set", aiAction: on}, {Kind: "wait", MS: int(delay.Load())}, {Kind: "set", aiAction: off},
		}})
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": string(raw)}})
	}))
	defer model.Close()
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{"mode": "local", "autonomy": "actuate", "local": map[string]string{"endpoint": model.URL, "model": "test"}})
	chat := "/api/v1/ai/chat"
	message := map[string]string{"message": "turn lamp on, wait, then off"}
	delay.Store(499)
	e.expect(422, "POST", chat, admin, message)
	delay.Store(500)
	propose := func() map[string]string {
		t.Helper()
		out := e.expect(200, "POST", chat, admin, message)
		if len(out["sequence"].([]any)) != 3 || len(hub.writes) != 0 {
			t.Fatalf("expected a preview without writes: %v", out)
		}
		return map[string]string{"confirmation": out["confirmation"].(string)}
	}
	start := func(confirm map[string]string) string {
		t.Helper()
		out := e.expect(200, "POST", chat, admin, confirm)
		job := out["job"].(map[string]any)
		return "/api/v1/ai/sequences/" + job["id"].(string)
	}
	write := func() timedWrite {
		t.Helper()
		select {
		case w := <-hub.writes:
			return w
		case <-time.After(5 * time.Second):
			t.Fatal("no device write")
			return timedWrite{}
		}
	}
	finish := func(path, status string, completed float64) {
		t.Helper()
		for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
			job := e.expect(200, "GET", path, admin, nil)
			if job["status"] != "running" {
				if job["status"] != status || job["completed"] != completed {
					t.Fatalf("unexpected final status: %v", job)
				}
				return
			}
		}
		t.Fatal("job did not finish")
	}

	confirm := propose()
	path := start(confirm)
	first, second := write(), write()
	if first.value != "on" || second.value != "off" || second.at.Sub(first.at) < 500*time.Millisecond {
		t.Fatalf("incorrect write order or delay: %v, %v", first, second)
	}
	finish(path, "completed", 2)
	e.expect(422, "POST", chat, admin, confirm)
	otherSession := e.login("root")
	e.expect(404, "DELETE", path, otherSession, nil)

	delay.Store(8000)
	path = start(propose())
	if first := write(); first.value != "on" {
		t.Fatal(first)
	}
	e.expect(200, "DELETE", path, admin, nil)
	finish(path, "cancelled", 1)

	delay.Store(1200)
	path = start(propose())
	if first := write(); first.value != "on" {
		t.Fatal(first)
	}
	e.expect(204, "PUT", "/api/v1/devices/d/lamp/ai-security", admin, map[string]any{"levels": map[string]int{"power": 3}})
	finish(path, "failed", 1)
	e.expect(204, "PUT", "/api/v1/devices/d/lamp/ai-security", admin, map[string]any{"levels": map[string]int{}})

	confirm = propose()
	e.expect(204, "PUT", "/api/v1/devices/d/lamp/ai-security", admin, map[string]any{"levels": map[string]int{"power": 3}})
	e.expect(422, "POST", chat, admin, confirm)
	e.expect(422, "POST", chat, admin, message)
	if len(hub.writes) != 0 {
		t.Fatal("blocked sequence issued commands")
	}
}
