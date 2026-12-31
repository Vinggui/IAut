package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
)

// A driver's own page is relayed under an unguessable, short-lived path that is bound to the
// administrator's sign-in. The page always runs in a sandbox with an opaque origin: although it
// shares IAUT's address, it can not read IAUT's storage, where the sign-in is kept. An opaque
// origin sends no cookies, hence the capability in the path.
const (
	driverPagePrefix  = "/api/driver-page/"
	driverPageIdle    = 30 * time.Minute
	driverPageMaxAge  = 12 * time.Hour
	driverPageRecheck = 15 * time.Second
	maxDriverPages    = 64
	maxDriverPageHTML = 4 << 20
	driverPageSandbox = "sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups"
)

// Pages commonly expect storage and cookies, which throw in a sandbox. Give them in-memory ones.
const driverPageShim = `<script>(()=>{const make=()=>{const m=new Map();return{getItem:k=>m.has(String(k))?m.get(String(k)):null,` +
	`setItem:(k,v)=>{m.set(String(k),String(v))},removeItem:k=>{m.delete(String(k))},clear:()=>m.clear(),` +
	`key:i=>[...m.keys()][i]??null,get length(){return m.size}}};` +
	`for(const n of["localStorage","sessionStorage"])Object.defineProperty(window,n,{value:make(),configurable:true});` +
	`let c="";Object.defineProperty(document,"cookie",{get:()=>c,set:v=>{c=String(v).split(";")[0]},configurable:true})})()</script>`

var headTag = regexp.MustCompile(`(?i)<head(\s[^>]*)?>`)

type driverPageSockets interface {
	PageSocket(id string) (string, bool)
}

type driverPage struct {
	driver, token string
	device        *devicePage // set for a device's page, which its driver does not serve
	created, used time.Time
	open          int // live WebSockets keep a page from idling out
}

type driverPages struct {
	mu    sync.Mutex
	pages map[string]*driverPage // by auth.HashSecret of the capability
}

func (d *driverPages) prune(now time.Time) {
	for key, p := range d.pages {
		if now.Sub(p.created) > driverPageMaxAge || (p.open == 0 && now.Sub(p.used) > driverPageIdle) {
			delete(d.pages, key)
		}
	}
}

func (d *driverPages) add(driver, token string, device *devicePage) (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	secret, now := hex.EncodeToString(buf), time.Now()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.prune(now)
	if len(d.pages) >= maxDriverPages {
		return "", errors.New("too many open driver pages")
	}
	if d.pages == nil {
		d.pages = map[string]*driverPage{}
	}
	d.pages[auth.HashSecret(secret)] = &driverPage{driver: driver, token: token, device: device, created: now, used: now}
	return secret, nil
}

func (d *driverPages) get(secret string) (page driverPage, ok bool) {
	now := time.Now()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.prune(now)
	p := d.pages[auth.HashSecret(secret)]
	if p == nil {
		return driverPage{}, false
	}
	p.used = now
	return *p, true
}

func (d *driverPages) hold(secret string, delta int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if p := d.pages[auth.HashSecret(secret)]; p != nil {
		p.open += delta
		p.used = time.Now()
	}
}

func (d *driverPages) remove(secret string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.pages, auth.HashSecret(secret))
}

// openDriverPage gives an administrator a private address for a driver's relayed page.
func (s *Server) openDriverPage(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	id := r.PathValue("id")
	_, cfg, err := s.driverConfiguration(ctx, id)
	if err != nil {
		fail(w, http.StatusBadGateway, err.Error())
		return
	}
	if !cfg.RelayedPage {
		fail(w, http.StatusNotFound, "driver has no page to relay")
		return
	}
	secret, err := s.driverPages.add(id, bearer(r), nil)
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "could not open the driver page")
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "driver.page", id, "")
	write(w, http.StatusCreated, map[string]string{"path": driverPagePrefix + secret + "/"})
}

func (s *Server) driverPageAllowed(ctx context.Context, token string) bool {
	p, err := s.au.Authenticate(ctx, token)
	return err == nil && p.IsAdmin()
}

func (s *Server) serveDriverPage(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Content-Security-Policy", driverPageSandbox)
	h.Set("X-Content-Type-Options", "nosniff")
	secret, _, slash := strings.Cut(strings.TrimPrefix(r.URL.Path, driverPagePrefix), "/")
	page, ok := s.driverPages.get(secret)
	if !ok || !slash {
		http.Error(w, "This page has expired. Open it again from IAUT.", http.StatusNotFound)
		return
	}
	if !s.driverPageAllowed(r.Context(), page.token) {
		s.driverPages.remove(secret)
		http.Error(w, "This page has expired. Open it again from IAUT.", http.StatusNotFound)
		return
	}
	// The sandboxed page's origin is "null". No other site has business here.
	if origin := r.Header.Get("Origin"); origin == "null" {
		h.Set("Access-Control-Allow-Origin", "null")
		h.Set("Access-Control-Allow-Credentials", "true")
		h.Set("Vary", "Origin")
		if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
			h.Set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS")
			if headers := r.Header.Get("Access-Control-Request-Headers"); headers != "" {
				h.Set("Access-Control-Allow-Headers", headers)
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
	} else if origin != "" {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	base := driverPagePrefix + secret
	target := page.device
	if target == nil {
		socket, ok := s.driverPageSocket(page.driver)
		if !ok {
			http.Error(w, "The driver page is unavailable.", http.StatusBadGateway)
			return
		}
		target = &devicePage{scheme: "http", host: "localhost", network: "unix", address: socket}
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	if r.Header.Get("Upgrade") != "" { // may stay open for hours: end it with the sign-in
		s.driverPages.hold(secret, 1)
		defer s.driverPages.hold(secret, -1)
		go func() {
			defer cancel()
			t := time.NewTicker(driverPageRecheck)
			defer t.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-s.done:
					return
				case <-t.C:
					if !s.driverPageAllowed(ctx, page.token) {
						return
					}
				}
			}
		}()
	}
	relayPage(w, r.WithContext(ctx), target, base, page.device != nil)
}

func (s *Server) driverPageSocket(id string) (string, bool) {
	sockets, ok := s.drivers.(driverPageSockets)
	if !ok {
		return "", false
	}
	path, ok := sockets.PageSocket(id)
	if !ok {
		return "", false
	}
	info, err := os.Lstat(path) // never follow a link out of the driver's directory
	return path, err == nil && info.Mode()&os.ModeSocket != 0
}

// relayPage forwards one request. A device's page does not know that it is relayed, so its
// absolute addresses are redirected below base.
func relayPage(w http.ResponseWriter, r *http.Request, target *devicePage, base string, device bool) {
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, target.network, target.address)
		},
		DisableKeepAlives: true, DisableCompression: true, ResponseHeaderTimeout: 2 * time.Minute,
	}
	proxy := &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: -1,
		Rewrite: func(p *httputil.ProxyRequest) {
			p.Out.URL = &url.URL{Scheme: target.scheme, Host: target.host, Path: strings.TrimPrefix(p.In.URL.Path, base),
				RawPath: strings.TrimPrefix(p.In.URL.RawPath, base), RawQuery: p.In.URL.RawQuery}
			p.Out.Host = target.host
			for name := range p.Out.Header { // credentials and network details stay with IAUT
				if strings.HasPrefix(name, "Cf-") {
					p.Out.Header.Del(name)
				}
			}
			for _, name := range []string{"Authorization", "Cookie", DeviceHeader, "Origin", "Referer", "X-Real-Ip", "Cdn-Loop", "True-Client-Ip"} {
				p.Out.Header.Del(name)
			}
			if !device {
				p.Out.Header.Set("X-Forwarded-Prefix", base)
			}
			if strings.Contains(p.In.Header.Get("Accept"), "text/html") {
				p.Out.Header.Del("Accept-Encoding") // HTML is edited below
			}
		},
		ModifyResponse: func(resp *http.Response) error {
			for name := range resp.Header {
				if strings.HasPrefix(name, "Access-Control-") {
					resp.Header.Del(name)
				}
			}
			for _, name := range []string{"Set-Cookie", "Content-Security-Policy", "Content-Security-Policy-Report-Only", "X-Frame-Options",
				"Clear-Site-Data", "Service-Worker-Allowed", "Referrer-Policy", "Strict-Transport-Security", "X-Content-Type-Options",
				"Cross-Origin-Resource-Policy", "Cross-Origin-Opener-Policy", "Cross-Origin-Embedder-Policy", "Alt-Svc"} {
				resp.Header.Del(name)
			}
			if device {
				if u, err := url.Parse(resp.Header.Get("Location")); err == nil && u.Scheme == target.scheme && u.Host == target.host {
					u.Scheme, u.Host = "", ""
					resp.Header.Set("Location", "/"+strings.TrimLeft(u.String(), "/"))
				}
			}
			if location := resp.Header.Get("Location"); strings.HasPrefix(location, "/") && !strings.HasPrefix(location, "//") {
				resp.Header.Set("Location", base+location)
			}
			if device {
				return editPage(resp, func(body []byte) []byte {
					return addToHead(ownLinks.ReplaceAll(body, []byte("${1}"+base+"/${2}")), driverPageShim+target.shim(base))
				})
			}
			return editPage(resp, func(body []byte) []byte { return addToHead(body, driverPageShim) })
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if r.Context().Err() == nil {
				log.Printf("driver page relay: %v", err)
			}
			http.Error(w, "The driver page is unavailable.", http.StatusBadGateway)
		},
	}
	proxy.ServeHTTP(w, r)
}

func editPage(resp *http.Response, edit func([]byte) []byte) error {
	if resp.StatusCode == http.StatusSwitchingProtocols || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/html") ||
		resp.Request.Method == http.MethodHead {
		return nil
	}
	source := io.Reader(resp.Body)
	switch resp.Header.Get("Content-Encoding") {
	case "":
	case "gzip": // small devices often have only a compressed copy
		z, err := gzip.NewReader(resp.Body)
		if err != nil {
			return err
		}
		source = z
		resp.Header.Del("Content-Encoding")
	default:
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(source, maxDriverPageHTML+1))
	resp.Body.Close()
	if err != nil {
		return err
	}
	if len(body) > maxDriverPageHTML {
		return errors.New("driver page is too large")
	}
	body = edit(body)
	resp.Body = io.NopCloser(bytes.NewReader(body))
	resp.ContentLength = int64(len(body))
	resp.Header.Set("Content-Length", strconv.Itoa(len(body)))
	resp.Header.Set("Cache-Control", "no-store")
	resp.Header.Del("Etag")
	resp.Header.Del("Last-Modified")
	return nil
}

func addToHead(body []byte, text string) []byte {
	at := 0
	if head := headTag.FindIndex(body); head != nil {
		at = head[1]
	}
	return bytes.Join([][]byte{body[:at], []byte(text), body[at:]}, nil)
}
