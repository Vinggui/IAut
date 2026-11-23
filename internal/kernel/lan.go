package kernel

import (
	"net"
	"os"
	"strconv"
	"strings"
)

// lanURL is separate from the loopback origin used by the tunnel and recovery link.
func lanURL(addr net.Addr) string {
	tcp, ok := addr.(*net.TCPAddr)
	if !ok || tcp.Port == 0 {
		return ""
	}
	return resolveLANURL(tcp, discoverLANIPs)
}

func resolveLANURL(tcp *net.TCPAddr, discover func() ([]net.IP, net.IP)) string {
	if tcp.IP != nil && !tcp.IP.IsUnspecified() {
		if !tcp.IP.IsPrivate() || tcp.IP.IsLoopback() || tcp.Zone != "" {
			return ""
		}
		return "http://" + net.JoinHostPort(tcp.IP.String(), strconv.Itoa(tcp.Port))
	}

	candidates, preferred := discover()
	ip := selectLANIP(candidates, preferred)
	if ip == nil {
		return ""
	}
	return "http://" + net.JoinHostPort(ip.String(), strconv.Itoa(tcp.Port))
}

func discoverLANIPs() ([]net.IP, net.IP) {
	// A container's private interface normally belongs to its isolated network, not the host LAN.
	if _, err := os.Stat("/.dockerenv"); err == nil {
		return nil, nil
	}
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil, nil
	}
	var candidates []net.IP
	for _, iface := range interfaces {
		name := strings.ToLower(iface.Name)
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 ||
			strings.HasPrefix(name, "docker") || strings.HasPrefix(name, "br-") ||
			strings.HasPrefix(name, "veth") || strings.HasPrefix(name, "virbr") ||
			strings.HasPrefix(name, "tun") || strings.HasPrefix(name, "tap") ||
			strings.HasPrefix(name, "wg") || strings.HasPrefix(name, "tailscale") {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			ip, _, err := net.ParseCIDR(addr.String())
			if err == nil && ip.To4() != nil && ip.IsPrivate() {
				candidates = append(candidates, ip.To4())
			}
		}
	}
	var preferred net.IP
	if conn, err := net.Dial("udp4", "192.0.2.1:9"); err == nil {
		preferred = conn.LocalAddr().(*net.UDPAddr).IP
		conn.Close()
	}
	return candidates, preferred
}

func selectLANIP(candidates []net.IP, preferred net.IP) net.IP {
	var only net.IP
	for _, ip := range candidates {
		if ip.Equal(preferred) {
			return ip
		}
		if only != nil && !only.Equal(ip) {
			only = net.IP{}
		} else if only == nil {
			only = ip
		}
	}
	if len(only) == 0 {
		return nil
	}
	return only
}
