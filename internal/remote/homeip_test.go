package remote

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func traceServer(t *testing.T, ip *atomic.Value, hits *atomic.Int32) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Write([]byte("fl=1\nh=1.1.1.1\nip=" + ip.Load().(string) + "\nts=1\n"))
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func TestHomeIPMatchesIPv4AndIPv6Prefix(t *testing.T) {
	var v4, v6 atomic.Value
	var hits atomic.Int32
	v4.Store("203.0.113.7")
	v6.Store("2001:db8:1:2::10")
	h := NewHomeIP([]string{traceServer(t, &v4, &hits), traceServer(t, &v6, &hits)})
	ctx := context.Background()

	cases := map[string]bool{
		"203.0.113.7":              true,
		"203.0.113.8":              false,
		"2001:db8:1:2:abcd:ef::99": true, // same /64, another (privacy) address
		"2001:db8:1:3::10":         false,
		"not-an-ip":                false,
		"::ffff:203.0.113.7":       true,
	}
	for ip, want := range cases {
		if got := h.AtHome(ctx, ip); got != want {
			t.Errorf("AtHome(%q) = %v, want %v", ip, got, want)
		}
	}
	if hits.Load() > 4 {
		t.Fatalf("expected the cache to avoid repeated lookups, got %d", hits.Load())
	}
}

func TestHomeIPRefreshesStaleCacheOnMiss(t *testing.T) {
	var ip atomic.Value
	var hits atomic.Int32
	ip.Store("198.51.100.1")
	h := NewHomeIP([]string{traceServer(t, &ip, &hits)})
	ctx := context.Background()
	if !h.AtHome(ctx, "198.51.100.1") {
		t.Fatal("first lookup should match")
	}
	ip.Store("198.51.100.2") // the provider gave the house a new address
	h.mu.Lock()
	h.fetched = h.fetched.Add(-time.Minute)
	h.mu.Unlock()
	if !h.AtHome(ctx, "198.51.100.2") {
		t.Fatal("a miss with a stale cache should re-check the home address")
	}
}

func TestHomeIPUnreachableTraceIsNotHome(t *testing.T) {
	h := NewHomeIP([]string{"http://127.0.0.1:1/cdn-cgi/trace"})
	if h.AtHome(context.Background(), "203.0.113.7") {
		t.Fatal("unknown home address must not match")
	}
}
