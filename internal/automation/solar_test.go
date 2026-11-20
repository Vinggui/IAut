package automation

import (
	"context"
	"fmt"
	"testing"
	"time"
)

func TestSolarEventsAgainstPublishedReference(t *testing.T) {
	// Published sunrise-sunset.org values for these public reference locations.
	tests := []struct {
		name      string
		date      time.Time
		lat, lon  float64
		rise, set string
	}{
		{"Greenwich summer", time.Date(2026, 6, 21, 0, 0, 0, 0, time.UTC), 51.4779, 0, "2026-06-21T03:42:43Z", "2026-06-21T20:20:55Z"},
		{"New York winter", time.Date(2026, 12, 21, 0, 0, 0, 0, time.UTC), 40.7128, -74.0060, "2026-12-21T12:16:31Z", "2026-12-21T21:31:51Z"},
		{"Sydney winter", time.Date(2026, 6, 21, 0, 0, 0, 0, time.UTC), -33.8688, 151.2093, "2026-06-20T20:59:55Z", "2026-06-21T06:53:52Z"},
		{"Greenwich equinox", time.Date(2026, 3, 20, 0, 0, 0, 0, time.UTC), 51.4779, 0, "2026-03-20T06:02:12Z", "2026-03-20T18:12:42Z"},
		{"Reykjavik spring", time.Date(2026, 4, 15, 0, 0, 0, 0, time.UTC), 64.1466, -21.9426, "2026-04-15T05:54:50Z", "2026-04-15T21:00:44Z"},
		{"Tokyo autumn", time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC), 35.6762, 139.6503, "2026-11-19T21:21:46Z", "2026-11-20T07:32:03Z"},
		{"Equator leap day", time.Date(2028, 2, 29, 0, 0, 0, 0, time.UTC), 0, 0, "2028-02-29T06:08:57Z", "2028-02-29T18:15:50Z"},
	}
	for _, tc := range tests {
		for _, event := range []struct {
			rise bool
			want string
		}{{true, tc.rise}, {false, tc.set}} {
			got, ok := solarEvent(tc.date, tc.lat, tc.lon, event.rise)
			want, err := time.Parse(time.RFC3339, event.want)
			if err != nil {
				t.Fatal(err)
			}
			delta := got.Sub(want)
			if delta < 0 {
				delta = -delta
			}
			if !ok || delta > 2*time.Minute {
				t.Errorf("%s rise=%v: got %v, want %v (difference %v)", tc.name, event.rise, got, want, delta)
			}
		}
	}
}

func TestSolarTimeHandlesLocalDateFallbackAndPolarNight(t *testing.T) {
	sydney, err := time.LoadLocation("Australia/Sydney")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 6, 21, 12, 0, 0, 0, sydney)
	data := map[string]string{"time": "sunrise", "latitude": "-33.8688", "longitude": "151.2093"}
	at, fallback, ok := triggerTime(data, now)
	if !ok || fallback || at != "07:00" {
		t.Fatalf("Sydney sunrise: %q fallback=%v ok=%v", at, fallback, ok)
	}
	if at, fallback, ok := triggerTime(map[string]string{"time": "sunset"}, now); !ok || !fallback || at != "18:00" {
		t.Fatalf("fallback: %q %v %v", at, fallback, ok)
	}
	polar := map[string]string{"time": "sunrise", "latitude": "78.2232", "longitude": "15.6469"}
	if _, _, ok := triggerTime(polar, time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)); ok {
		t.Fatal("polar night must not invent a sunrise")
	}
}

func TestSolarTriggerUsesHomeTimeZoneAndWeekday(t *testing.T) {
	h := newFakeHub()
	raw := `{"nodes":[{"id":"t","type":"trigger.time","data":{"time":"sunrise","days":"sun","timezone":"Australia/Sydney","latitude":"-33.8688","longitude":"151.2093"}},{"id":"a","type":"action.command","data":{"device":"d/lamp","io":"power","value":"on"}}],"edges":[{"from":"t","to":"a"}]}`
	e := NewEngine(h, fakeRules{{ID: "solar", Name: "Solar", Enabled: true, Graph: []byte(raw)}}, nil)
	if err := e.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	// This Sunday morning in Sydney is still Saturday in UTC.
	e.onTick(context.Background(), time.Date(2026, 6, 20, 21, 0, 5, 0, time.UTC))
	waitFor(t, func() bool { return len(h.sent()) == 1 })
	e.onTick(context.Background(), time.Date(2026, 6, 20, 21, 0, 30, 0, time.UTC))
	time.Sleep(20 * time.Millisecond)
	if len(h.sent()) != 1 {
		t.Fatal("solar trigger fired twice in the same minute")
	}
}

func TestSolarTimeFollowsDaylightSaving(t *testing.T) {
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	data := map[string]string{"time": "sunrise", "latitude": "40.7128", "longitude": "-74.0060"}
	for _, tc := range []struct {
		day  int
		hour int
		min  int
	}{{7, 6, 20}, {8, 7, 18}} {
		now := time.Date(2026, 3, tc.day, 12, 0, 0, 0, zone)
		at, fallback, ok := triggerTime(data, now)
		got, err := time.Parse("15:04", at)
		if !ok || fallback || err != nil || got.Hour() != tc.hour || got.Minute() < tc.min-2 || got.Minute() > tc.min+2 {
			t.Errorf("March %d sunrise = %q, want around %02d:%02d", tc.day, at, tc.hour, tc.min)
		}
	}
}

func TestSolarGraphValidation(t *testing.T) {
	for _, data := range []string{
		`"time":"sunrise","latitude":"91","longitude":"0"`,
		`"time":"sunset","latitude":"0"`,
		`"time":"sunset","latitude":"NaN","longitude":"0"`,
		`"time":"sunrise","timezone":"invalid/timezone"`,
	} {
		raw := fmt.Sprintf(`{"nodes":[{"id":"t","type":"trigger.time","data":{%s}},{"id":"a","type":"action.delay","data":{"seconds":"1"}}],"edges":[{"from":"t","to":"a"}]}`, data)
		if _, err := ParseGraph([]byte(raw)); err == nil {
			t.Errorf("accepted invalid solar data: %s", data)
		}
	}
}
