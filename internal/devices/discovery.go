package devices

import (
	"context"
	"errors"
	"net"
	"sort"
	"strings"
	"unicode"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
)

type DiscoveryOption struct {
	Key      string `json:"key"`
	DriverID string `json:"driverId"`
	Name     string `json:"name"`
	Online   bool   `json:"online"`
}

type Discovery struct {
	Name    string            `json:"name"`
	Options []DiscoveryOption `json:"options"`
}

func normalizeIdentifier(id *driverv1.DeviceIdentifier) string {
	kind := strings.ToLower(strings.TrimSpace(id.GetType()))
	value := strings.ToLower(strings.TrimSpace(id.GetValue()))
	if value == "" || len(value) > 256 || strings.ContainsRune(value, 0) {
		return ""
	}
	if kind == "mac" {
		mac, err := net.ParseMAC(value)
		if err != nil || len(mac) != 6 {
			return ""
		}
		value = mac.String()
		if value == "00:00:00:00:00:00" || value == "ff:ff:ff:ff:ff:ff" {
			return ""
		}
	} else {
		namespace := ""
		if strings.HasPrefix(kind, "serial:") {
			namespace = strings.TrimPrefix(kind, "serial:")
		} else if strings.HasPrefix(kind, "id:") {
			namespace = strings.TrimPrefix(kind, "id:")
		}
		if namespace == "" || len(namespace) > 80 {
			return ""
		}
		for _, r := range namespace {
			if !(unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' || r == '.') {
				return ""
			}
		}
	}
	return kind + "\x00" + value
}

func (h *Hub) isAcceptedLocked(key string) bool {
	_, ok := h.accepted[key]
	return ok
}

// discoveriesLocked groups by transitive, explicitly scoped physical identifiers.
func (h *Hub) discoveriesLocked() []Discovery {
	list := make([]*Device, 0, len(h.devices))
	for _, d := range h.devices {
		list = append(list, d)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Key < list[j].Key })
	parent := make([]int, len(list))
	for i := range parent {
		parent[i] = i
	}
	var root func(int) int
	root = func(i int) int {
		if parent[i] != i {
			parent[i] = root(parent[i])
		}
		return parent[i]
	}
	owner := map[string]int{}
	for i, d := range list {
		for _, id := range d.Identifiers {
			if j, ok := owner[id]; ok {
				parent[root(i)] = root(j)
			} else {
				owner[id] = i
			}
		}
	}
	acceptedIDs := map[string]bool{}
	for _, ids := range h.accepted {
		for _, id := range ids {
			acceptedIDs[id] = true
		}
	}
	groups := map[int][]*Device{}
	for i, d := range list {
		groups[root(i)] = append(groups[root(i)], d)
	}
	out := []Discovery{}
	for _, group := range groups {
		added := false
		for _, d := range group {
			if h.isAcceptedLocked(d.Key) {
				added = true
			}
			for _, id := range d.Identifiers {
				added = added || acceptedIDs[id]
			}
		}
		if added {
			continue
		}
		discovery := Discovery{Name: group[0].Name}
		for _, d := range group {
			discovery.Options = append(discovery.Options, DiscoveryOption{Key: d.Key, DriverID: d.DriverID, Name: d.Name, Online: d.Online})
		}
		out = append(out, discovery)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i].Options[0], out[j].Options[0]
		if a.DriverID != b.DriverID {
			return a.DriverID < b.DriverID
		}
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return a.Key < b.Key
	})
	return out
}

func (h *Hub) Discoveries() []Discovery {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.discoveriesLocked()
}

func (h *Hub) Accept(ctx context.Context, key string) error {
	if h.registry == nil {
		return errors.New("device approval is not configured")
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	d, exists := h.devices[key]
	if !exists {
		return ErrNotFound
	}
	if !d.Online {
		return ErrOffline
	}
	for _, group := range h.discoveriesLocked() {
		found := false
		var identifiers []string
		for _, option := range group.Options {
			found = found || option.Key == key
			identifiers = append(identifiers, h.devices[option.Key].Identifiers...)
		}
		if !found {
			continue
		}
		if err := h.registry.SaveAcceptedDevices(ctx, map[string][]string{key: identifiers}, ""); err != nil {
			return err
		}
		h.accepted[key] = identifiers
		h.publish(Event{Kind: "catalog"})
		return nil
	}
	return ErrConflict
}
