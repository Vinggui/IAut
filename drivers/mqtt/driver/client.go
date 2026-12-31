package driver

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log/slog"
	"net"
	"net/url"
	"slices"
	"sync"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"
)

const (
	internalClientID = "iaut-internal"
	publishTimeout   = 5 * time.Second
	retryDelay       = 5 * time.Second
	subscribeBatch   = 100
)

// link keeps a connection to one broker and feeds the engine.
type link struct {
	engine   *engine
	settings settings
	address  string
	store    *store

	mu     sync.Mutex
	client paho.Client
	detail string

	changed chan struct{} // the wanted subscriptions may differ
	outbox  chan outgoing
	first   chan struct{} // closed when the first subscriptions are in place
	cancel  context.CancelFunc
	done    chan struct{}
}

func startLink(e *engine, s settings, address string, st *store) *link {
	ctx, cancel := context.WithCancel(context.Background())
	l := &link{engine: e, settings: s, address: address, store: st, detail: "starting", changed: make(chan struct{}, 1),
		outbox: make(chan outgoing, 1024), first: make(chan struct{}), cancel: cancel, done: make(chan struct{})}
	e.mu.Lock()
	e.subscriptionsChanged = func() {
		select {
		case l.changed <- struct{}{}:
		default:
		}
	}
	e.request = func(m outgoing) {
		select {
		case l.outbox <- m:
		default:
		}
	}
	e.mu.Unlock()
	go l.run(ctx)
	return l
}

func (l *link) close() {
	l.cancel()
	<-l.done
}

func (l *link) status() (string, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.detail, l.client != nil
}

func (l *link) setStatus(detail string, client paho.Client) {
	l.mu.Lock()
	changed := l.detail != detail
	l.detail, l.client = detail, client
	l.mu.Unlock()
	if changed {
		slog.Info("MQTT: " + detail)
	}
}

func (l *link) run(ctx context.Context) {
	defer close(l.done)
	var b *broker
	defer func() {
		if b != nil {
			b.close()
		}
	}()
	for ctx.Err() == nil {
		if !l.settings.External && b == nil {
			if l.settings.DeviceHash == "" {
				l.setStatus("set a password for your devices under Configure to start the broker", nil)
				<-ctx.Done()
				return
			}
			var err error
			if b, err = startBroker(l.address, l.settings, l.store); err != nil {
				l.setStatus("the broker could not start: "+err.Error(), nil)
				sleep(ctx, retryDelay)
				continue
			}
		}
		err := l.session(ctx, b)
		l.engine.setConnected(false)
		if ctx.Err() != nil {
			return
		}
		l.setStatus("not connected to the broker: "+err.Error(), nil)
		sleep(ctx, retryDelay)
	}
}

func sleep(ctx context.Context, d time.Duration) {
	select {
	case <-ctx.Done():
	case <-time.After(d):
	}
}

// session runs one connection until it ends.
func (l *link) session(ctx context.Context, b *broker) error {
	lost := make(chan error, 1)
	inbox := make(chan message, 1024)
	ended := make(chan struct{})
	defer close(ended)
	o := paho.NewClientOptions().SetAutoReconnect(false).SetConnectRetry(false).SetCleanSession(true).
		SetConnectTimeout(10 * time.Second).SetKeepAlive(30 * time.Second).SetPingTimeout(10 * time.Second).SetWriteTimeout(10 * time.Second).
		SetOrderMatters(true).
		SetConnectionLostHandler(func(_ paho.Client, err error) {
			select {
			case lost <- err:
			default:
			}
		}).
		SetDefaultPublishHandler(func(_ paho.Client, m paho.Message) {
			select {
			case inbox <- message{m.Topic(), string(m.Payload()), m.Retained()}:
			case <-ended:
			}
		})
	if b != nil {
		o.AddBroker("tcp://127.0.0.1:1").SetClientID(internalClientID).
			SetCustomOpenConnectionFn(func(*url.URL, paho.ClientOptions) (net.Conn, error) { return b.connect() })
	} else {
		suffix := make([]byte, 6)
		_, _ = rand.Read(suffix)
		o.AddBroker(brokerURL(l.settings.URL)).SetClientID("iaut-" + hex.EncodeToString(suffix)).
			SetUsername(l.settings.User).SetPassword(l.settings.Password)
	}
	client := paho.NewClient(o)
	defer client.Disconnect(250)
	if err := wait(ctx, client.Connect(), 15*time.Second); err != nil {
		return err
	}
	received := make(chan struct{})
	go func() {
		defer close(received)
		for {
			select {
			case m := <-inbox:
				l.engine.receive(m)
			case <-ended:
				return
			}
		}
	}()
	defer func() { client.Disconnect(250) }()

	l.engine.setConnected(true)
	active := map[string]bool{}
	greeted := false
	var refused error
	for {
		if err := l.subscribe(ctx, client, active, &refused); err != nil {
			return err
		}
		if !greeted {
			greeted = true
			if refused != nil {
				l.setStatus("connected, but "+refused.Error(), client)
			} else if b != nil {
				l.setStatus("the built-in broker is running on "+l.address, client)
			} else {
				l.setStatus("connected to the broker", client)
			}
			// Devices answer this Home Assistant message with their announcements and state.
			if err := wait(ctx, client.Publish(l.settings.Prefix+"/status", 0, false, "online"), publishTimeout); err != nil {
				return err
			}
			select {
			case <-l.first:
			default:
				close(l.first)
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-lost:
			if err == nil {
				err = errors.New("connection lost")
			}
			return err
		case <-l.changed:
			sleep(ctx, 50*time.Millisecond) // announcements come in bursts
		case m := <-l.outbox:
			if err := wait(ctx, client.Publish(m.topic, m.qos, m.retain, m.payload), publishTimeout); err != nil {
				return err
			}
		}
	}
}

// subscribe brings the subscriptions in line with what the engine wants.
func (l *link) subscribe(ctx context.Context, client paho.Client, active map[string]bool, refused *error) error {
	wanted := map[string]bool{}
	var add, remove []string
	for _, filter := range l.engine.wanted() {
		wanted[filter] = true
		if _, ok := active[filter]; !ok {
			add = append(add, filter)
		}
	}
	for filter := range active {
		if !wanted[filter] {
			remove = append(remove, filter)
			delete(active, filter)
		}
	}
	for batch := range slices.Chunk(remove, subscribeBatch) {
		if err := wait(ctx, client.Unsubscribe(batch...), publishTimeout); err != nil {
			return err
		}
	}
	for batch := range slices.Chunk(add, subscribeBatch) {
		filters := map[string]byte{}
		for _, filter := range batch {
			filters[filter] = 0
			active[filter] = true
		}
		token := client.SubscribeMultiple(filters, nil)
		// The results are only safe to read once the broker has answered: until then paho may still be writing them.
		if err := wait(ctx, token, publishTimeout); err != nil {
			return err
		}
		if t, ok := token.(*paho.SubscribeToken); ok {
			for filter, code := range t.Result() {
				if code == 0x80 {
					*refused = errors.New("the broker does not allow reading some topics")
					slog.Warn("the MQTT broker refused a subscription", "topic", filter)
				}
			}
		}
	}
	return nil
}

func (l *link) publish(ctx context.Context, messages []outgoing) error {
	l.mu.Lock()
	client := l.client
	l.mu.Unlock()
	if client == nil || !client.IsConnectionOpen() {
		return errors.New("not connected to the MQTT broker")
	}
	for _, m := range messages {
		if err := wait(ctx, client.Publish(m.topic, m.qos, m.retain, m.payload), publishTimeout); err != nil {
			return errors.New("the MQTT broker did not take the command")
		}
	}
	return nil
}

func wait(ctx context.Context, t paho.Token, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-t.Done():
		return t.Error()
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return errors.New("the broker did not answer in time")
	}
}
