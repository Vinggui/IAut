package devices

import (
	"context"
	"errors"
)

type InputTarget struct{ Device, IO string }

type sequenceKey struct{}
type reservation struct{ cancel context.CancelCauseFunc }
type commandState struct {
	sequence *reservation
	step     chan struct{}
	ordinary int
}

// ReserveSequence claims all targets together. Ordinary writes preempt a sequence
// and wait only for an in-flight write on their own target, never for a timer.
func (h *Hub) ReserveSequence(ctx context.Context, targets []InputTarget, cancel context.CancelCauseFunc) (context.Context, func(), error) {
	h.commandsMu.Lock()
	defer h.commandsMu.Unlock()
	for _, target := range targets {
		if h.commands[target] != nil {
			return nil, nil, errors.New("a sequence target is already busy")
		}
	}
	if h.commands == nil {
		h.commands = make(map[InputTarget]*commandState)
	}
	r := &reservation{cancel: cancel}
	for _, target := range targets {
		h.commands[target] = &commandState{sequence: r}
	}
	return context.WithValue(ctx, sequenceKey{}, r), func() {
		h.commandsMu.Lock()
		defer h.commandsMu.Unlock()
		for _, target := range targets {
			state := h.commands[target]
			state.sequence = nil
			if state.ordinary == 0 {
				delete(h.commands, target)
			}
		}
	}, nil
}

func (h *Hub) beginCommand(ctx context.Context, target InputTarget) (func(), error) {
	h.commandsMu.Lock()
	if err := ctx.Err(); err != nil {
		h.commandsMu.Unlock()
		return nil, err
	}
	state := h.commands[target]
	if r, _ := ctx.Value(sequenceKey{}).(*reservation); r != nil {
		if state == nil || state.sequence != r || state.step != nil {
			h.commandsMu.Unlock()
			return nil, errors.New("sequence no longer owns this target")
		}
		state.step = make(chan struct{})
		h.commandsMu.Unlock()
		return func() {
			h.commandsMu.Lock()
			close(state.step)
			state.step = nil
			h.commandsMu.Unlock()
		}, nil
	}
	if state == nil {
		if h.commands == nil {
			h.commands = make(map[InputTarget]*commandState)
		}
		state = &commandState{}
		h.commands[target] = state
	}
	state.ordinary++
	if state.sequence != nil {
		state.sequence.cancel(errors.New("stopped by another device command"))
	}
	step := state.step
	h.commandsMu.Unlock()
	end := func() {
		h.commandsMu.Lock()
		state.ordinary--
		if state.ordinary == 0 && state.sequence == nil {
			delete(h.commands, target)
		}
		h.commandsMu.Unlock()
	}
	if step != nil {
		select {
		case <-ctx.Done():
			end()
			return nil, ctx.Err()
		case <-step:
		}
	}
	return end, nil
}
