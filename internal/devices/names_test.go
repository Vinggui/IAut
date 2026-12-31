package devices

import (
	"context"
	"errors"
	"testing"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/internal/store"
)

func TestRenameSurvivesDriverUpdatesAndRestarts(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	open := func() *Hub {
		h, err := NewManaged(nil, nil, st, nil)
		if err != nil {
			t.Fatal(err)
		}
		h.devices["d/a"] = convert("d", &driverv1.Device{Id: "a", Name: "Plug 1"})
		h.devices["d/b"] = convert("d", &driverv1.Device{Id: "b", Name: "Plug 2"})
		return h
	}
	h := open()
	if err := h.Rename(ctx, "d/a", "Heater"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("renamed a device that was not added: %v", err)
	}
	for _, key := range []string{"d/a", "d/b"} {
		if err := h.Accept(ctx, key); err != nil {
			t.Fatal(err)
		}
	}
	events, cancel := h.Subscribe()
	defer cancel()
	if err := h.Rename(ctx, "d/a", "Zebra lamp"); err != nil {
		t.Fatal(err)
	}
	if e := <-events; e.Kind != "catalog" {
		t.Fatalf("event: %+v", e)
	}
	check := func(h *Hub, name, original string) {
		t.Helper()
		if d, ok := h.Get("d/a"); !ok || d.Name != name || d.DriverName != original {
			t.Fatalf("got %+v", d)
		}
	}
	check(h, "Zebra lamp", "Plug 1")
	if list := h.List(); list[0].Key != "d/b" || list[1].Name != "Zebra lamp" {
		t.Fatalf("list must use and sort by the shared name: %+v", list)
	}
	h.devices["d/a"] = convert("d", &driverv1.Device{Id: "a", Name: "Plug one"}) // the driver announces it again
	check(h, "Zebra lamp", "Plug one")

	h = open()
	check(h, "Zebra lamp", "Plug 1")
	// The driver's own name is not kept as an alias, so later changes to it still show.
	if err := h.Rename(ctx, "d/a", "Plug 1"); err != nil {
		t.Fatal(err)
	}
	check(h, "Plug 1", "")
	if err := h.Rename(ctx, "d/a", "Heater"); err != nil {
		t.Fatal(err)
	}
	if err := h.Rename(ctx, "d/a", ""); err != nil {
		t.Fatal(err)
	}
	check(h, "Plug 1", "")
	check(open(), "Plug 1", "")
}
