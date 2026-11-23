package kernel

import (
	"net"
	"testing"
)

func TestResolveLANURL(t *testing.T) {
	tests := []struct {
		name       string
		listen     string
		candidates []string
		preferred  string
		want       string
	}{
		{"loopback", "127.0.0.1:8080", []string{"192.168.1.5"}, "192.168.1.5", ""},
		{"explicit IPv4", "192.168.1.5:8081", nil, "", "http://192.168.1.5:8081"},
		{"explicit IPv6", "[fd00::5]:8082", nil, "", "http://[fd00::5]:8082"},
		{"public bind", "203.0.113.1:8080", nil, "", ""},
		{"wildcard route", "0.0.0.0:12345", []string{"192.168.1.5", "10.1.0.5"}, "10.1.0.5", "http://10.1.0.5:12345"},
		{"wildcard only candidate", "[::]:12345", []string{"192.168.1.5"}, "", "http://192.168.1.5:12345"},
		{"wildcard ambiguous", "0.0.0.0:8080", []string{"192.168.1.5", "10.1.0.5"}, "", ""},
		{"wildcard unavailable", "0.0.0.0:8080", nil, "", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			addr, err := net.ResolveTCPAddr("tcp", tt.listen)
			if err != nil {
				t.Fatal(err)
			}
			discover := func() ([]net.IP, net.IP) {
				var ips []net.IP
				for _, ip := range tt.candidates {
					ips = append(ips, net.ParseIP(ip))
				}
				return ips, net.ParseIP(tt.preferred)
			}
			if got := resolveLANURL(addr, discover); got != tt.want {
				t.Fatalf("got %q, want %q", got, tt.want)
			}
		})
	}
}
