package devices

import (
	"context"
	"errors"
	"testing"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"github.com/Vinggui/iaut/internal/store"
)

func TestDiscoveryApprovalDeduplicatesAndPersists(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	h, err := NewManaged(nil, nil, st, nil)
	if err != nil {
		t.Fatal(err)
	}
	makeDevice := func(driver, id, mac, serial string) *Device {
		return convert(driver, &driverv1.Device{
			Id: id, Name: id, Address: mac,
			Identifiers: []*driverv1.DeviceIdentifier{{Type: "serial:acme", Value: serial}},
		})
	}
	h.devices["a/lamp"] = makeDevice("a", "lamp", "AA-BB-CC-DD-EE-01", "A1")
	h.devices["b/light"] = makeDevice("b", "light", "aa:bb:cc:dd:ee:01", "B1")
	h.devices["c/bulb"] = makeDevice("c", "bulb", "", "B1")
	h.devices["z/lamp"] = makeDevice("z", "lamp", "", "")
	if len(h.List()) != 0 {
		t.Fatal("unapproved devices must not appear in the active catalogue")
	}
	if _, ok := h.Get("a/lamp"); ok {
		t.Fatal("unapproved device must not be controllable")
	}
	groups := h.Discoveries()
	if len(groups) != 2 || len(groups[0].Options) != 3 || len(groups[1].Options) != 1 {
		t.Fatalf("unexpected grouped discoveries: %+v", groups)
	}
	if err := h.Accept(context.Background(), "b/light"); err != nil {
		t.Fatal(err)
	}
	if got := h.List(); len(got) != 1 || got[0].Key != "b/light" {
		t.Fatalf("only chosen driver should be active: %+v", got)
	}
	if err := h.Accept(context.Background(), "a/lamp"); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate accepted: %v", err)
	}
	if got := h.Discoveries(); len(got) != 1 || got[0].Options[0].Key != "z/lamp" {
		t.Fatalf("driver-local IDs must not cause matching: %+v", got)
	}
	restarted, err := NewManaged(nil, nil, st, nil)
	if err != nil {
		t.Fatal(err)
	}
	restarted.devices["a/lamp"] = h.devices["a/lamp"]
	restarted.devices["b/light"] = h.devices["b/light"]
	restarted.devices["c/bulb"] = h.devices["c/bulb"]
	if got := restarted.List(); len(got) != 1 || got[0].Key != "b/light" {
		t.Fatalf("approval did not persist: %+v", got)
	}
	delete(restarted.devices, "b/light")
	if got := restarted.Discoveries(); len(got) != 0 {
		t.Fatalf("offline accepted device must still suppress duplicates: %+v", got)
	}
}

func TestDiscoveryIdentifiersRequireScopeAndValidMAC(t *testing.T) {
	for _, id := range []*driverv1.DeviceIdentifier{
		{Type: "id", Value: "lamp"},
		{Type: "serial", Value: "123"},
		{Type: "mac", Value: "192.168.1.1"},
		{Type: "mac", Value: "00:00:00:00:00:00"},
		{Type: "id:", Value: "test"},
	} {
		if got := normalizeIdentifier(id); got != "" {
			t.Fatalf("invalid identifier %v accepted as %q", id, got)
		}
	}
	for _, id := range []*driverv1.DeviceIdentifier{
		{Type: "mac", Value: "AA-BB-CC-DD-EE-FF"},
		{Type: "serial:acme", Value: "123"},
		{Type: "id:matter", Value: "123"},
	} {
		if got := normalizeIdentifier(id); got == "" {
			t.Fatalf("valid identifier %v rejected", id)
		}
	}
}

func TestPendingDeviceDoesNotPublishState(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	h, err := NewManaged(nil, nil, st, nil)
	if err != nil {
		t.Fatal(err)
	}
	h.devices["d/lamp"] = &Device{Key: "d/lamp", DriverID: "d", Online: true, IOs: []IO{{ID: "power"}}}
	if h.setValue("d/lamp", "power", "on") {
		t.Fatal("pending device state must not be published")
	}
	ch, cancel := h.Subscribe()
	defer cancel()
	if err := h.Accept(context.Background(), "d/lamp"); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-ch:
		if event.Kind != "catalog" {
			t.Fatalf("approval must refresh connected clients: %+v", event)
		}
	default:
		t.Fatal("approval did not notify connected clients")
	}
	if !h.setValue("d/lamp", "power", "off") {
		t.Fatal("approved device state should be published")
	}
}

func TestLegacyDriverImportsOnlyItsFirstSnapshot(t *testing.T) {
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.SetSetting(context.Background(), "devices.legacy_pending", "1"); err != nil {
		t.Fatal(err)
	}
	h, err := NewManaged(nil, nil, st, []string{"d"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	driver := &fakeDriver{events: make(chan *driverv1.Event, 2)}
	h.attach(ctx, "d", driver)
	if _, ok := h.Get("d/lamp"); !ok {
		t.Fatal("legacy device was not imported")
	}
	driver.events <- &driverv1.Event{Kind: driverv1.Event_KIND_DEVICE_ADDED, Device: &driverv1.Device{Id: "new", Name: "New"}}
	eventually(t, "new pending device", func() bool { return len(h.Discoveries()) == 1 })
	if _, ok := h.Get("d/new"); ok {
		t.Fatal("new device was automatically approved after import")
	}
}
