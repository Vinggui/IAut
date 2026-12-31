package driver

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"os"
	"sync"
	"syscall"
	"time"

	mqtt "github.com/mochi-mqtt/server/v2"
	"github.com/mochi-mqtt/server/v2/hooks/storage"
	"github.com/mochi-mqtt/server/v2/listeners"
	"github.com/mochi-mqtt/server/v2/packets"
	"golang.org/x/crypto/bcrypt"
)

const (
	maxConnections    = 1000
	maxPacket         = 16 << 20 // Zigbee2MQTT describes all its devices in one message
	loginTimeout      = 10 * time.Second
	retainedSaveDelay = 2 * time.Second
	internalListener  = "iaut"
)

// broker is the built-in MQTT broker. Devices sign in with one shared account; the driver
// itself connects through a private socket pair.
type broker struct {
	server *mqtt.Server
	hook   *brokerHook
}

func startBroker(address string, s settings, st *store) (*broker, error) {
	if s.DeviceUser == "" || s.DeviceHash == "" {
		return nil, errors.New("no device password is set")
	}
	tcp, err := net.Listen("tcp", address)
	if err != nil {
		return nil, err
	}
	capabilities := mqtt.NewDefaultServerCapabilities()
	capabilities.MaximumMessageExpiryInterval = 0 // retained messages stay until replaced
	capabilities.MaximumSessionExpiryInterval = 24 * 60 * 60
	capabilities.MaximumPacketSize = maxPacket
	capabilities.MaximumClients = maxConnections
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError}))
	server := mqtt.New(&mqtt.Options{Capabilities: capabilities, Logger: logger})
	hook := &brokerHook{user: s.DeviceUser, hash: []byte(s.DeviceHash), store: st, changes: map[string][]byte{}, stop: make(chan struct{}), stopped: make(chan struct{})}
	if err := server.AddHook(hook, nil); err != nil {
		tcp.Close()
		return nil, err
	}
	if err := server.AddListener(listeners.NewNet("devices", &limitedListener{Listener: tcp, slots: make(chan struct{}, maxConnections)})); err != nil {
		tcp.Close()
		return nil, err
	}
	go hook.saveLoop()
	b := &broker{server, hook}
	if err := server.Serve(); err != nil {
		b.close()
		return nil, err
	}
	return b, nil
}

// connect opens the driver's own connection.
func (b *broker) connect() (net.Conn, error) {
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM|syscall.SOCK_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	var conns [2]net.Conn
	for i, fd := range fds {
		f := os.NewFile(uintptr(fd), "mqtt")
		conns[i], err = net.FileConn(f) // duplicates the descriptor
		f.Close()
		if err != nil {
			if i == 0 {
				syscall.Close(fds[1])
			} else {
				conns[0].Close()
			}
			return nil, err
		}
	}
	go b.server.EstablishConnection(internalListener, conns[1])
	return conns[0], nil
}

// close stops the broker. The driver's own client must be disconnected first.
func (b *broker) close() {
	_ = b.server.Close()
	close(b.hook.stop)
	<-b.hook.stopped
}

type brokerHook struct {
	mqtt.HookBase
	user  string
	hash  []byte
	store *store

	mu       sync.Mutex
	accepted [sha256.Size]byte // the last password that was right: bcrypt is slow on purpose
	known    bool
	failed   time.Time
	changes  map[string][]byte

	stop, stopped chan struct{}
}

func (h *brokerHook) ID() string { return "iaut" }

func (h *brokerHook) Provides(b byte) bool {
	return bytes.Contains([]byte{mqtt.OnConnectAuthenticate, mqtt.OnACLCheck, mqtt.OnRetainMessage, mqtt.OnRetainedExpired,
		mqtt.StoredRetainedMessages}, []byte{b})
}

func (h *brokerHook) OnConnectAuthenticate(cl *mqtt.Client, pk packets.Packet) bool {
	if cl.Net.Listener == internalListener {
		return true
	}
	// Only the driver's own connection may use its client ID.
	ok := pk.Connect.ClientIdentifier != internalClientID &&
		subtle.ConstantTimeCompare(pk.Connect.Username, []byte(h.user)) == 1 && h.checkPassword(pk.Connect.Password)
	if !ok {
		h.mu.Lock()
		report := time.Since(h.failed) > time.Minute // devices retry every few seconds
		if report {
			h.failed = time.Now()
		}
		h.mu.Unlock()
		if report {
			slog.Warn("an MQTT device was refused: wrong user name or password", "address", cl.Net.Remote)
		}
	}
	return ok
}

func (h *brokerHook) checkPassword(password []byte) bool {
	sum := sha256.Sum256(password)
	h.mu.Lock()
	same := h.known && subtle.ConstantTimeCompare(sum[:], h.accepted[:]) == 1
	h.mu.Unlock()
	if same {
		return true
	}
	if bcrypt.CompareHashAndPassword(h.hash, password) != nil {
		return false
	}
	h.mu.Lock()
	h.accepted, h.known = sum, true
	h.mu.Unlock()
	return true
}

func (h *brokerHook) OnACLCheck(cl *mqtt.Client, topic string, write bool) bool {
	return cl.Net.Listener == internalListener || !write || len(topic) > 0 && topic[0] != '$'
}

func (h *brokerHook) OnRetainMessage(_ *mqtt.Client, pk packets.Packet, r int64) {
	var data []byte
	// Messages that expire are not worth keeping across restarts.
	if r != -1 && len(pk.Payload) > 0 && pk.Properties.MessageExpiryInterval == 0 {
		data, _ = json.Marshal(storage.Message{FixedHeader: pk.FixedHeader, TopicName: pk.TopicName, Payload: pk.Payload, Created: pk.Created, Origin: pk.Origin})
	}
	h.changed(pk.TopicName, data)
}

func (h *brokerHook) OnRetainedExpired(topic string) { h.changed(topic, nil) }

func (h *brokerHook) changed(topic string, data []byte) {
	h.mu.Lock()
	h.changes[topic] = data
	h.mu.Unlock()
}

func (h *brokerHook) StoredRetainedMessages() ([]storage.Message, error) {
	rows, err := h.store.retained()
	if err != nil {
		return nil, err
	}
	out := make([]storage.Message, 0, len(rows))
	for _, row := range rows {
		var m storage.Message
		if err := m.UnmarshalBinary(row); err != nil || m.TopicName == "" {
			continue
		}
		out = append(out, m)
	}
	return out, nil
}

// saveLoop writes retained messages in batches, to spare the disk.
func (h *brokerHook) saveLoop() {
	defer close(h.stopped)
	tick := time.NewTicker(retainedSaveDelay)
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			h.saveChanges()
		case <-h.stop:
			h.saveChanges()
			return
		}
	}
}

func (h *brokerHook) saveChanges() {
	h.mu.Lock()
	changes := h.changes
	h.changes = map[string][]byte{}
	h.mu.Unlock()
	if len(changes) == 0 {
		return
	}
	if err := h.store.saveRetained(changes); err != nil {
		slog.Error("could not save retained MQTT messages", "err", err)
		h.mu.Lock()
		for topic, data := range changes { // try again, unless there is a newer one
			if _, newer := h.changes[topic]; !newer {
				h.changes[topic] = data
			}
		}
		h.mu.Unlock()
	}
}

// limitedListener bounds the number of connections and the time to sign in.
type limitedListener struct {
	net.Listener
	slots chan struct{}
}

func (l *limitedListener) Accept() (net.Conn, error) {
	for {
		conn, err := l.Listener.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return nil, err
			}
			time.Sleep(100 * time.Millisecond) // such as too many open files; keep serving
			continue
		}
		select {
		case l.slots <- struct{}{}:
			// The broker replaces this deadline when it has read the CONNECT packet.
			_ = conn.SetDeadline(time.Now().Add(loginTimeout))
			return &limitedConn{Conn: conn, release: sync.OnceFunc(func() { <-l.slots })}, nil
		default:
			conn.Close()
		}
	}
}

type limitedConn struct {
	net.Conn
	release func()
}

func (c *limitedConn) Close() error {
	c.release()
	return c.Conn.Close()
}
