package api

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/devices"
)

// devicePage is where one relayed page is reached. The address is fixed when the page is opened,
// so a device can not redirect an open page by announcing another address or by changing DNS.
type devicePage struct {
	scheme, host     string // as the device expects them
	network, address string
}

// ownLinks finds links in HTML that start at the root of the device's site.
var ownLinks = regexp.MustCompile(`(?i)(\s(?:src|href|action|formaction|poster)\s*=\s*["']?)/([^/])`)

// devicePageScript redirects what a device's page opens on its own site: B is where the site is
// relayed, D its real host. Pages also build addresses from location.hostname, without a port.
const devicePageScript = `(()=>{const L=location,D=site.host,B=site.base;` +
	`const map=v=>{try{const u=new URL(v,document.baseURI);if(!/^(http|ws)s?:$/.test(u.protocol))return v;` +
	`if(u.host!==L.host&&u.host!==D&&(u.hostname!==L.hostname||u.port))return v;` +
	`u.protocol=(u.protocol[0]==="w"?"ws":"http")+(L.protocol==="https:"?"s:":":");u.port=L.port;u.host=L.host;` +
	`if(!(u.pathname+"/").startsWith(B+"/"))u.pathname=B+u.pathname;return u.href}catch{return v}};` +
	`const F=window.fetch;window.fetch=(i,o)=>F(i instanceof Request?new Request(map(i.url),i):map(i),o);` +
	`const O=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u,...r){return O.call(this,m,map(u),...r)};` +
	`for(const n of["WebSocket","EventSource"])window[n]=new Proxy(window[n],{construct:(T,[u,...r],N)=>Reflect.construct(T,[map(u),...r],N)});` +
	`const S=navigator.sendBeacon;navigator.sendBeacon=(u,d)=>S.call(navigator,map(u),d);` +
	`for(const[T,p]of[[HTMLImageElement,"src"],[HTMLScriptElement,"src"],[HTMLMediaElement,"src"],[HTMLIFrameElement,"src"],[HTMLLinkElement,"href"]]){` +
	`const d=Object.getOwnPropertyDescriptor(T.prototype,p);Object.defineProperty(T.prototype,p,{...d,set(v){d.set.call(this,map(v))}})}` +
	`const fix=(e,a)=>{const v=e&&e.getAttribute(a);if(v&&!v.startsWith("#"))e.setAttribute(a,map(v))};` +
	`addEventListener("click",e=>fix(e.target.closest&&e.target.closest("a[href]"),"href"),true);` +
	`addEventListener("submit",e=>{fix(e.target,"action");fix(e.submitter,"formaction")},true)})()`

func (p *devicePage) shim(base string) string {
	site, _ := json.Marshal(map[string]string{"host": p.host, "base": base}) // escapes < and >
	return "<script>{const site=" + string(site) + ";" + devicePageScript + "}</script>"
}

// settingsPageURL returns the page a device announced, or nil when IAUT would never open it.
func settingsPageURL(d devices.Device) *url.URL {
	u, err := url.Parse(d.ConfigurationURL)
	if err != nil || u.Scheme != "http" && u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
		return nil
	}
	if ip, err := netip.ParseAddr(u.Hostname()); err == nil && !ip.Unmap().IsPrivate() {
		return nil
	}
	return u
}

// openDevicePage gives an administrator a private address for a device's own relayed page.
func (s *Server) openDevicePage(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	w.Header().Set("Cache-Control", "no-store")
	key := r.PathValue("driver") + "/" + r.PathValue("device")
	d, ok := s.hub.Get(key)
	if !ok {
		fail(w, http.StatusNotFound, "device not found")
		return
	}
	u := settingsPageURL(d)
	if u == nil {
		fail(w, http.StatusNotFound, "device has no page to relay")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	ip, err := s.pageAddress(ctx, u.Hostname())
	if err != nil {
		write(w, http.StatusBadGateway, problem{Error: err.Error(), Code: "device_page_address"})
		return
	}
	defaultPort := map[string]string{"http": "80", "https": "443"}[u.Scheme]
	port, host := u.Port(), strings.ToLower(u.Host)
	if port == "" || port == defaultPort {
		port, host = defaultPort, strings.TrimSuffix(host, ":"+defaultPort)
	}
	target := &devicePage{scheme: u.Scheme, host: host, network: "tcp", address: net.JoinHostPort(ip.String(), port)}
	secret, err := s.driverPages.add(d.DriverID, bearer(r), target)
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "could not open the device page")
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "device.page", key, u.Scheme+"://"+u.Host)
	write(w, http.StatusCreated, map[string]string{"path": driverPagePrefix + secret + startPath(u), "address": u.Host})
}

// startPath is the announced path, kept below the relayed site.
func startPath(u *url.URL) string {
	start := u.ResolveReference(&url.URL{Path: u.Path, RawPath: u.RawPath, RawQuery: u.RawQuery, Fragment: u.Fragment, RawFragment: u.RawFragment})
	start.Scheme, start.Host = "", ""
	if strings.Contains(strings.ToLower(start.EscapedPath()), "%2e") { // browsers read it as a dot
		return "/"
	}
	return "/" + strings.TrimLeft(start.String(), "/")
}

var errPageAddress = errors.New("the device's page is not at a usable home network address")

// homeAddress finds the address of a device on the home network. Devices choose the host, so
// IAUT itself, the network of its containers and the internet are refused.
func homeAddress(ctx context.Context, host string) (netip.Addr, error) {
	var found []netip.Addr
	if ip, err := netip.ParseAddr(host); err == nil {
		found = []netip.Addr{ip}
	} else if found, err = net.DefaultResolver.LookupNetIP(ctx, "ip", host); err != nil {
		return netip.Addr{}, errPageAddress
	}
	refused, err := ownNetworks(ctx)
	if err != nil {
		return netip.Addr{}, errPageAddress
	}
	return pickHomeAddress(found, refused)
}

func pickHomeAddress(found []netip.Addr, refused []netip.Prefix) (netip.Addr, error) {
next:
	for _, ip := range found {
		ip = ip.Unmap()
		if !ip.IsPrivate() || ip.Zone() != "" {
			continue
		}
		for _, prefix := range refused {
			if prefix.Contains(ip) {
				continue next
			}
		}
		return ip, nil
	}
	return netip.Addr{}, errPageAddress
}

// ownNetworks lists IAUT's own addresses. Inside a container its networks lead to other
// containers, not to the home, and are listed whole.
func ownNetworks(ctx context.Context) ([]netip.Prefix, error) {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil, err
	}
	_, err = os.Stat("/.dockerenv")
	bridged := err == nil
	if _, err := net.InterfaceByName("docker0"); err == nil {
		bridged = false // the container shares the network of its computer
	}
	var out []netip.Prefix
	for _, a := range addrs {
		prefix, err := netip.ParsePrefix(a.String())
		if err != nil {
			continue
		}
		if !bridged {
			prefix = netip.PrefixFrom(prefix.Addr(), prefix.Addr().BitLen())
		}
		out = append(out, prefix)
	}
	if bridged {
		hosts, _ := net.DefaultResolver.LookupNetIP(ctx, "ip", "host.docker.internal")
		for _, ip := range hosts {
			out = append(out, netip.PrefixFrom(ip.Unmap(), ip.Unmap().BitLen()))
		}
	}
	return out, nil
}
