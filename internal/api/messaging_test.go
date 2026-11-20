package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/automation"
	"github.com/Vinggui/iaut/internal/devices"
	"github.com/Vinggui/iaut/internal/store"
)

func privateMessage(text string) ai.TelegramMessage {
	m := ai.TelegramMessage{Text: text, Date: time.Now().Unix()}
	m.From.ID = 123
	m.Chat.ID = 123
	m.Chat.Type = "private"
	return m
}

func TestTelegramVoiceAutomationConfirmation(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	u, _ := st.CreateUser(ctx, "owner", "Owner", "unused", store.RoleAdmin)
	transcript := "When brightness exceeds 40, turn on the lamp"
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/bottest/getFile":
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": map[string]string{"file_path": "voice.ogg"}})
		case "/file/bottest/voice.ogg":
			_, _ = w.Write([]byte("OggS"))
		case "/transcriptions":
			_ = json.NewEncoder(w).Encode(map[string]string{"text": transcript})
		case "/api/chat":
			var req struct {
				Messages []struct {
					Content string `json:"content"`
				} `json:"messages"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			content := `{"reply":"Here is a draft.","ruleRequest":true,"actions":[]}`
			if strings.Contains(req.Messages[0].Content, "You create DRAFTS") {
				content = `{"name":"Lamp rule","graph":` + draftGraphJSON + `}`
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": content}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer service.Close()
	hub := &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp", Online: true, IOs: []devices.IO{
		{ID: "power", Type: "toggle", Writable: true, AISecurityLevel: 1},
		{ID: "lux", Type: "int", Value: "55", AISecurityLevel: 2},
	}}}}
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub).SetRules(automation.NewEngine(hub, st, nil))
	defer s.Stop()
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyActuate, Local: ai.Endpoint{Endpoint: service.URL, Model: "test"}, Messaging: ai.Messaging{TelegramEnabled: true, TelegramToken: "test", TranscriptionURL: service.URL + "/transcriptions", TranscriptionModel: "whisper"}}
	raw, _ := json.Marshal(cfg)
	if err := st.SetSetting(ctx, aiSettingKey, string(raw)); err != nil {
		t.Fatal(err)
	}
	bot := auth.HashSecret("test")
	binding, _ := json.Marshal(savedBotBinding{botBinding: botBinding{UserID: u.ID, ChatID: 123}})
	if err := st.SetSetting(ctx, "telegram.binding."+bot+".123", string(binding)); err != nil {
		t.Fatal(err)
	}
	client := ai.Telegram{Token: "test", Base: service.URL}
	voice := privateMessage("")
	if err := json.Unmarshal([]byte(`{"file_id":"voice-id","duration":5,"file_size":4}`), &voice.Voice); err != nil {
		t.Fatal(err)
	}
	reply, err := s.telegramMessage(ctx, bot, cfg, client, voice)
	if err != nil || !strings.Contains(reply, "trigger.state") || !strings.Contains(reply, "action.command") {
		t.Fatalf("voice draft: %s %v", reply, err)
	}
	code := strings.Fields(strings.Split(reply, "/confirm ")[1])[0]
	if len(code) != 8 {
		t.Fatal("missing confirmation code")
	}
	transcript = "confirm automation 00000000"
	if code != "00000000" {
		if _, err := s.telegramMessage(ctx, bot, cfg, client, voice); err == nil {
			t.Fatal("wrong code accepted")
		}
	}
	transcript = "confirm automation " + strings.Join(strings.Split(code, ""), " ")
	if _, err := s.telegramMessage(ctx, bot, cfg, client, voice); err != nil {
		t.Fatal(err)
	}
	if _, err := s.telegramMessage(ctx, bot, cfg, client, voice); err == nil {
		t.Fatal("voice confirmation replay accepted")
	}
	rules, err := st.ListRules(ctx)
	if err != nil || len(rules) != 1 || !rules[0].AIGuarded || !rules[0].Enabled || len(hub.sent) != 0 {
		t.Fatalf("unexpected activation result: %+v %v", rules, err)
	}
	s.workflow.mu.Lock()
	s.workflow.pending[auth.HashSecret("12345678")] = pendingAI{UserID: u.ID, Scope: "telegram:" + bot + ":123:", Until: time.Now().Add(time.Minute), Mode: cfg.Mode, Actions: []aiAction{{Device: "d/lamp", IO: "power", Value: "on"}}}
	s.workflow.mu.Unlock()
	transcript = "confirm automation 12345678"
	if _, err := s.telegramMessage(ctx, bot, cfg, client, voice); err == nil || len(hub.sent) != 0 {
		t.Fatal("voice confirmed an ordinary device action")
	}
	if err := st.SetInputAISecurity(ctx, "d/lamp", map[string]int{"power": 2}); err != nil {
		t.Fatal(err)
	}
	reply, err = s.telegramMessage(ctx, bot, cfg, client, privateMessage("create a lamp rule"))
	if err != nil || strings.Contains(reply, "/confirm ") || !strings.Contains(reply, "/save ") {
		t.Fatalf("blocked text draft: %s %v", reply, err)
	}
	code = strings.Fields(strings.Split(reply, "/save ")[1])[0]
	if _, err := s.telegramMessage(ctx, bot, cfg, client, privateMessage("/save "+code)); err != nil {
		t.Fatal(err)
	}
	rules, err = st.ListRules(ctx)
	if err != nil || len(rules) != 2 {
		t.Fatalf("saved drafts: %+v %v", rules, err)
	}
	disabled := 0
	for _, rule := range rules {
		if !rule.Enabled && !rule.AIGuarded {
			disabled++
		}
	}
	if disabled != 1 {
		t.Fatalf("ineligible draft was not saved disabled: %+v", rules)
	}
}

func TestSpokenRuleCodes(t *testing.T) {
	for _, transcript := range []string{
		"confirm automation 1 2 3 4 5 6 7 8.",
		"confirm automation one two three four five six seven eight",
		"confirmar automação um, dois, três, quatro, cinco, seis, sete, oito!",
	} {
		code, matched, err := spokenRuleCode(transcript)
		if err != nil || !matched || code != "12345678" {
			t.Fatalf("%q: %q %v %v", transcript, code, matched, err)
		}
	}
	if _, matched, err := spokenRuleCode("confirm automation one two"); !matched || err == nil {
		t.Fatal("incomplete spoken code accepted")
	}
	if _, matched, err := spokenRuleCode("please confirm automation 12345678"); matched || err != nil {
		t.Fatal("non-explicit phrase matched")
	}
}

func TestTelegramLinkQueryConfirmationAndRevocation(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	u, err := st.CreateUser(ctx, "owner", "Owner", "unused", store.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	hub := &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp", Online: true, IOs: []devices.IO{{ID: "power", Writable: true, Value: "off"}}}}}
	response := `{"reply":"Proposed turning on lamp","actions":[{"device":"d/lamp","io":"power","value":"on"}]}`
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": response}})
	}))
	defer model.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyActuate, Local: ai.Endpoint{Endpoint: model.URL, Model: "test"}, Messaging: ai.Messaging{TelegramEnabled: true, TelegramToken: "test"}}
	b, _ := json.Marshal(cfg)
	st.SetSetting(ctx, aiSettingKey, string(b))
	scope := auth.HashSecret("test")
	code, hash, _ := auth.NewSecret()
	s.botLinks = map[string]botLink{hash: {UserID: u.ID, Until: time.Now().Add(time.Minute), Bot: scope}}
	msg := privateMessage("/link " + code)
	group := msg
	group.Chat.Type = "group"
	if r, err := s.telegramMessage(ctx, scope, cfg, ai.Telegram{}, group); err != nil || r != "" {
		t.Fatal("group accepted")
	}
	if _, err := s.telegramMessage(ctx, scope, cfg, ai.Telegram{}, msg); err != nil {
		t.Fatal(err)
	}
	if _, err := s.telegramMessage(ctx, scope, cfg, ai.Telegram{}, msg); err == nil {
		t.Fatal("link replay accepted")
	}
	reply, err := s.telegramMessage(ctx, scope, cfg, ai.Telegram{}, privateMessage("turn on lamp"))
	if err != nil || len(hub.sent) != 0 || !strings.Contains(reply, "/confirm ") {
		t.Fatalf("%s %v", reply, err)
	}
	confirm := strings.Split(reply, "/confirm ")[1]
	reply, err = s.telegramMessage(ctx, scope, cfg, ai.Telegram{}, privateMessage("/confirm "+confirm))
	if err != nil || len(hub.sent) != 1 {
		t.Fatalf("%s %v", reply, err)
	}
	if _, err := s.telegramMessage(ctx, scope, cfg, ai.Telegram{}, privateMessage("/confirm "+confirm)); err == nil {
		t.Fatal("action replay")
	}
	if err := st.SetInputAISecurity(ctx, "d/lamp", map[string]int{"power": 1}); err != nil {
		t.Fatal(err)
	}
	direct, err := s.telegramMessage(ctx, scope, cfg, ai.Telegram{}, privateMessage("turn on lamp"))
	if err != nil || strings.Contains(direct, "/confirm ") || len(hub.sent) != 2 {
		t.Fatalf("Telegram Low: %s %v %v", direct, err, hub.sent)
	}
	if err := st.SetInputAISecurity(ctx, "d/lamp", map[string]int{"power": 3}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.telegramMessage(ctx, scope, cfg, ai.Telegram{}, privateMessage("turn on lamp")); err == nil || len(hub.sent) != 2 {
		t.Fatal("Telegram High executed")
	}
	// A restart keeps account bindings, but not pending confirmations.
	restarted := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	response = `{"reply":"The lamp is off.","actions":[]}`
	if r, err := restarted.telegramMessage(ctx, scope, cfg, ai.Telegram{}, privateMessage("state?")); err != nil || r != "The lamp is off." {
		t.Fatalf("%s %v", r, err)
	}
	st.SetSetting(ctx, "telegram.generation."+u.ID, "revoked")
	if _, err := restarted.telegramMessage(ctx, scope, cfg, ai.Telegram{}, privateMessage("state?")); err == nil {
		t.Fatal("revoked binding accepted")
	}
}

func TestTelegramPollPersistsDeduplicationOffset(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	cfg := ai.Config{Mode: ai.ModeLocal, Messaging: ai.Messaging{TelegramEnabled: true, TelegramToken: "test"}}
	raw, _ := json.Marshal(cfg)
	st.SetSetting(ctx, aiSettingKey, string(raw))
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	sends := 0
	offsets := []int64{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "getUpdates") {
			var body struct {
				Offset int64 `json:"offset"`
			}
			json.NewDecoder(r.Body).Decode(&body)
			offsets = append(offsets, body.Offset)
			stale := privateMessage("old request")
			stale.Date = time.Now().Add(-3 * time.Minute).Unix()
			group := privateMessage("group request")
			group.Chat.Type = "group"
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": []ai.TelegramUpdate{
				{ID: 20, Message: ptrMessage(privateMessage("hello"))},
				{ID: 21, Message: &stale},
				{ID: 22, Message: &group},
			}})
		} else {
			sends++
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": map[string]int{"message_id": 1}})
		}
	}))
	defer server.Close()
	bot := ai.Telegram{Token: "test", Base: server.URL}
	if err := s.pollTelegramWith(ctx, bot); err != nil {
		t.Fatal(err)
	}
	restarted := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	if err := restarted.pollTelegramWith(ctx, bot); err != nil {
		t.Fatal(err)
	}
	if sends != 1 || len(offsets) != 2 || offsets[1] != 23 {
		t.Fatalf("sends=%d offsets=%v", sends, offsets)
	}
	offset, _ := st.Setting(ctx, "telegram.offset."+auth.HashSecret("test"))
	if offset != strconv.Itoa(23) {
		t.Fatal(offset)
	}
}
func ptrMessage(m ai.TelegramMessage) *ai.TelegramMessage { return &m }

func TestTelegramVoiceWorkflow(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	u, err := st.CreateUser(ctx, "owner", "Owner", "unused", store.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	transcript := "Is the lamp on?"
	inferences, downloads := 0, 0
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/bottest/getFile":
			downloads++
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": map[string]string{"file_path": "voice.ogg"}})
		case "/file/bottest/voice.ogg":
			w.Write([]byte("OggS"))
		case "/transcriptions":
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Error(err)
			}
			json.NewEncoder(w).Encode(map[string]string{"text": transcript})
		case "/api/chat":
			inferences++
			json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": `{"reply":"The lamp is off.","actions":[]}`}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer service.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyQuery, Local: ai.Endpoint{Endpoint: service.URL, Model: "test"}, Messaging: ai.Messaging{TelegramEnabled: true, TelegramToken: "test", TranscriptionURL: service.URL + "/transcriptions", TranscriptionModel: "whisper"}}
	raw, _ := json.Marshal(cfg)
	st.SetSetting(ctx, aiSettingKey, string(raw))
	bot := auth.HashSecret("test")
	m := privateMessage("")
	if err := json.Unmarshal([]byte(`{"file_id":"voice-id","duration":5,"file_size":4}`), &m.Voice); err != nil {
		t.Fatal(err)
	}
	client := ai.Telegram{Token: "test", Base: service.URL}
	if _, err := s.telegramMessage(ctx, bot, cfg, client, m); err != nil || downloads != 0 || inferences != 0 {
		t.Fatal("unlinked voice processed")
	}
	binding, _ := json.Marshal(savedBotBinding{botBinding: botBinding{UserID: u.ID, ChatID: 123}})
	st.SetSetting(ctx, "telegram.binding."+bot+".123", string(binding))
	reply, err := s.telegramMessage(ctx, bot, cfg, client, m)
	if err != nil || reply != "The lamp is off." || inferences != 1 || downloads != 1 {
		t.Fatalf("%s %v requests=%d/%d", reply, err, inferences, downloads)
	}
	transcript = "/confirm any-code"
	if _, err := s.telegramMessage(ctx, bot, cfg, client, m); err == nil || inferences != 1 {
		t.Fatal("voice confirmation accepted")
	}
	cfg.Messaging.TranscriptionURL = ""
	if _, err := s.telegramMessage(ctx, bot, cfg, client, m); err == nil {
		t.Fatal("unconfigured voice accepted")
	}
}

func TestTelegramExpiredAndBotBoundLinks(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	for _, link := range []botLink{{Until: time.Now().Add(-time.Minute), Bot: "bot"}, {Until: time.Now().Add(time.Minute), Bot: "other-bot"}} {
		code, hash, _ := auth.NewSecret()
		s.botLinks = map[string]botLink{hash: link}
		if _, err := s.telegramMessage(ctx, "bot", ai.Default(), ai.Telegram{}, privateMessage("/link "+code)); err == nil {
			t.Fatal("invalid link accepted")
		}
	}
}
