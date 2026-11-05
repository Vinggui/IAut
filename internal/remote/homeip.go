package remote

import (
	"bufio"
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Cloudflare's trace endpoints echo the caller's public address ("ip=..."), one per IP family.
var DefaultTraceURLs = []string{
	"https://1.1.1.1/cdn-cgi/trace",
	"https://[2606:4700:4700::1111]/cdn-cgi/trace",
}

// HomeIP tells whether a request that came through the tunnel was sent from the house itself:
// a device on the home network reaches the internet with the same public IPv4 as the kernel
// (shared NAT) or from the same IPv6 /64. It is what lets a web app served over HTTPS, which
// cannot call the kernel's plain-http LAN address, still pair only while at home.
type HomeIP struct {
	client *http.Client
	urls   []string
	maxAge time.Duration

	mu      sync.Mutex
	addrs   []net.IP
	fetched time.Time
}

func NewHomeIP(urls []string) *HomeIP {
	return &HomeIP{client: &http.Client{Timeout: 4 * time.Second}, urls: urls, maxAge: 5 * time.Minute}
}

// AtHome reports whether ip (as seen by Cloudflare) belongs to this house. The kernel's own public
// addresses are looked up on demand and cached; on a miss a stale cache is refreshed once, in case
// the provider changed the home address.
func (h *HomeIP) AtHome(ctx context.Context, ip string) bool {
	client := net.ParseIP(strings.TrimSpace(ip))
	if client == nil {
		return false
	}
	addrs, age := h.cached()
	if age < 0 || age > h.maxAge {
		addrs = h.refresh(ctx)
	} else if !matches(addrs, client) && age > 30*time.Second {
		addrs = h.refresh(ctx)
	}
	return matches(addrs, client)
}

func (h *HomeIP) cached() ([]net.IP, time.Duration) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.fetched.IsZero() {
		return nil, -1
	}
	return h.addrs, time.Since(h.fetched)
}

func (h *HomeIP) refresh(ctx context.Context) []net.IP {
	var (
		wg  sync.WaitGroup
		mu  sync.Mutex
		out []net.IP
	)
	for _, u := range h.urls {
		wg.Add(1)
		go func(u string) {
			defer wg.Done()
			if ip := h.fetch(ctx, u); ip != nil {
				mu.Lock()
				out = append(out, ip)
				mu.Unlock()
			}
		}(u)
	}
	wg.Wait()
	h.mu.Lock()
	h.addrs, h.fetched = out, time.Now()
	h.mu.Unlock()
	return out
}

func (h *HomeIP) fetch(ctx context.Context, url string) net.IP {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil
	}
	res, err := h.client.Do(req)
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil
	}
	sc := bufio.NewScanner(io.LimitReader(res.Body, 4096))
	for sc.Scan() {
		if v, ok := strings.CutPrefix(sc.Text(), "ip="); ok {
			return net.ParseIP(strings.TrimSpace(v))
		}
	}
	return nil
}

func matches(home []net.IP, client net.IP) bool {
	for _, a := range home {
		if v4 := client.To4(); v4 != nil {
			if a.To4() != nil && a.To4().Equal(v4) {
				return true
			}
			continue
		}
		if a.To4() == nil && a.Mask(net.CIDRMask(64, 128)).Equal(client.Mask(net.CIDRMask(64, 128))) {
			return true
		}
	}
	return false
}
