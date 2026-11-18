package devices

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestOrdinaryCommandPreemptsSequence(t *testing.T) {
	var h Hub
	ctx, cancel := context.WithCancelCause(context.Background())
	target := InputTarget{Device: "d/lamp", IO: "power"}
	run, release, err := h.ReserveSequence(ctx, []InputTarget{target}, cancel)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	finish, err := h.beginCommand(run, target)
	if err != nil {
		t.Fatal(err)
	}
	manual := make(chan func(), 1)
	go func() {
		end, _ := h.beginCommand(context.Background(), target)
		manual <- end
	}()
	select {
	case <-run.Done():
	case <-time.After(time.Second):
		t.Fatal("ordinary command did not stop sequence")
	}
	select {
	case <-manual:
		t.Fatal("ordinary command overtook an in-flight write")
	default:
	}
	finish()
	select {
	case end := <-manual:
		end()
	case <-time.After(time.Second):
		t.Fatal("ordinary command stayed blocked")
	}
	if _, err := h.beginCommand(run, target); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled sequence issued another write: %v", err)
	}
}
