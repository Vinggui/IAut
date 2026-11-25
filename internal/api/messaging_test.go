package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image/png"
	"io"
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

func TestTelegramConversationFollowsClarification(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	user, err := st.CreateUser(ctx, "owner", "Owner", "unused", store.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	var prompts []string
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		json.NewDecoder(r.Body).Decode(&request)
		prompts = append(prompts, request.Messages[0].Content)
		response := `{"reply":"Which lamp?","actions":[]}`
		if len(prompts) > 1 {
			response = `{"reply":"I understand the kitchen lamp.","actions":[]}`
		}
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": response}})
	}))
	defer model.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	defer s.Stop()
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyQuery, Local: ai.Endpoint{Endpoint: model.URL, Model: "test"}, Messaging: ai.Messaging{TelegramEnabled: true, TelegramToken: "test"}}
	raw, _ := json.Marshal(cfg)
	if err := st.SetSetting(ctx, aiSettingKey, string(raw)); err != nil {
		t.Fatal(err)
	}
	bot := auth.HashSecret("test")
	binding, _ := json.Marshal(savedBotBinding{botBinding: botBinding{UserID: user.ID, ChatID: 123}})
	if err := st.SetSetting(ctx, "telegram.binding."+bot+".123", string(binding)); err != nil {
		t.Fatal(err)
	}
	if reply, err := s.telegramMessage(ctx, bot, cfg, ai.Telegram{}, privateMessage("Turn on the light")); err != nil || reply != "Which lamp?" {
		t.Fatalf("initial question: %q %v", reply, err)
	}
	if _, err := s.telegramMessage(ctx, bot, cfg, ai.Telegram{}, privateMessage("The kitchen lamp")); err != nil {
		t.Fatal(err)
	}
	if len(prompts) != 2 || !strings.Contains(prompts[1], "Turn on the light") || !strings.Contains(prompts[1], "Which lamp?") {
		t.Fatalf("follow-up lacked the conversation: %v", prompts)
	}
	if reply, err := s.telegramMessage(ctx, bot, cfg, ai.Telegram{}, privateMessage("/clear")); err != nil || reply != "Conversation cleared." {
		t.Fatalf("clear: %q %v", reply, err)
	}
	if _, err := s.telegramMessage(ctx, bot, cfg, ai.Telegram{}, privateMessage("A new question")); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(prompts[2], "Turn on the light") || strings.Contains(prompts[2], "Which lamp?") {
		t.Fatal("cleared history was reused")
	}
}

func TestTelegramConversationRuleClarification(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	user, _ := st.CreateUser(ctx, "owner", "Owner", "unused", store.RoleAdmin)
	var drafts, chats []string
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		json.NewDecoder(r.Body).Decode(&request)
		prompt := request.Messages[0].Content
		response := `{"reply":"Preparing a draft.","ruleRequest":true,"actions":[]}`
		if strings.Contains(prompt, "You create DRAFTS") {
			drafts = append(drafts, prompt)
			response = `{"clarification":"What brightness threshold?"}`
			if len(drafts) > 1 {
				response = `{"name":"Lamp rule","graph":` + draftGraphJSON + `}`
			}
		} else {
			chats = append(chats, prompt)
			if strings.Contains(prompt, `User message (JSON encoded): "Which action was in that draft?"`) {
				response = `{"reply":"It turns on the lamp.","actions":[]}`
			}
		}
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": response}})
	}))
	defer model.Close()
	hub := &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp", Name: "Lamp", Online: true, IOs: []devices.IO{
		{ID: "power", Type: "toggle", Writable: true, AISecurityLevel: 1},
		{ID: "lux", Type: "int", Value: "55", AISecurityLevel: 2},
	}}}}
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub).SetRules(automation.NewEngine(hub, st, nil))
	defer s.Stop()
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyActuate, Local: ai.Endpoint{Endpoint: model.URL, Model: "test"}, Messaging: ai.Messaging{TelegramEnabled: true, TelegramToken: "test"}}
	raw, _ := json.Marshal(cfg)
	st.SetSetting(ctx, aiSettingKey, string(raw))
	bot := auth.HashSecret("test")
	binding, _ := json.Marshal(savedBotBinding{botBinding: botBinding{UserID: user.ID, ChatID: 123}})
	st.SetSetting(ctx, "telegram.binding."+bot+".123", string(binding))
	if reply, err := s.telegramMessage(ctx, bot, cfg, ai.Telegram{}, privateMessage("Create a lamp automation")); err != nil || reply != "What brightness threshold?" {
		t.Fatalf("clarification: %q %v", reply, err)
	}
	if reply, err := s.telegramMessage(ctx, bot, cfg, ai.Telegram{}, privateMessage("40")); err != nil || !strings.Contains(reply, "/save ") {
		t.Fatalf("follow-up draft: %q %v", reply, err)
	}
	if len(drafts) != 2 || !strings.Contains(drafts[1], "Create a lamp automation") || !strings.Contains(drafts[1], "What brightness threshold?") {
		t.Fatalf("draft generator lacked clarification context: %v", drafts)
	}
	if _, err := s.telegramMessage(ctx, bot, cfg, ai.Telegram{}, privateMessage("Which action was in that draft?")); err != nil {
		t.Fatal(err)
	}
	if len(chats) != 3 || !strings.Contains(chats[2], "trigger.state") || !strings.Contains(chats[2], "action.command") ||
		strings.Contains(chats[2], "/confirm ") || strings.Contains(chats[2], "/save ") {
		t.Fatal("draft history lacked its graph or contained a confirmation code")
	}
	if len(hub.sent) != 0 {
		t.Fatal("draft executed device commands")
	}
}

func TestTelegramConversationDropsHistoryAfterPermissionsChange(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	user, _ := st.CreateUser(ctx, "member", "Member", "unused", store.RoleUser)
	if err := st.SetGrants(ctx, user.ID, []store.Grant{{Scope: "device", ScopeID: "d/lamp", Level: store.LevelRead}}); err != nil {
		t.Fatal(err)
	}
	var prompts []string
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		json.NewDecoder(r.Body).Decode(&request)
		prompts = append(prompts, request.Messages[0].Content)
		json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": `{"reply":"The private lamp is on.","actions":[]}`}})
	}))
	defer model.Close()
	hub := &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp", Name: "Private lamp", Online: true}}}
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	defer s.Stop()
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyQuery, Local: ai.Endpoint{Endpoint: model.URL, Model: "test"}, Messaging: ai.Messaging{TelegramEnabled: true, TelegramToken: "test"}}
	raw, _ := json.Marshal(cfg)
	st.SetSetting(ctx, aiSettingKey, string(raw))
	bot := auth.HashSecret("test")
	binding, _ := json.Marshal(savedBotBinding{botBinding: botBinding{UserID: user.ID, ChatID: 123}})
	st.SetSetting(ctx, "telegram.binding."+bot+".123", string(binding))
	if _, err := s.telegramMessage(ctx, bot, cfg, ai.Telegram{}, privateMessage("What is the private lamp status?")); err != nil {
		t.Fatal(err)
	}
	if err := st.SetGrants(ctx, user.ID, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.telegramMessage(ctx, bot, cfg, ai.Telegram{}, privateMessage("What now?")); err != nil {
		t.Fatal(err)
	}
	if len(prompts) != 2 || strings.Contains(prompts[1], "private lamp") || strings.Contains(prompts[1], "Private lamp") {
		t.Fatal("history retained a device after access was revoked")
	}
}

func TestTelegramClearCancelsOnlyCurrentChat(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	user, _ := st.CreateUser(ctx, "owner", "Owner", "unused", store.RoleAdmin)
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	defer s.Stop()
	bot := auth.HashSecret("test")
	binding, _ := json.Marshal(savedBotBinding{botBinding: botBinding{UserID: user.ID, ChatID: 123}})
	st.SetSetting(ctx, "telegram.binding."+bot+".123", string(binding))
	scope := "telegram:" + bot + ":123:"
	other := "telegram:" + bot + ":456:"
	s.workflow.pending = map[string]pendingAI{
		"one": {UserID: user.ID, Scope: scope},
		"two": {UserID: user.ID, Scope: other},
	}
	cfg := ai.Config{Mode: ai.ModeLocal}
	s.workflow.rememberTelegram(user.ID, scope, cfg, "access", "one", "one reply")
	s.workflow.rememberTelegram(user.ID, other, cfg, "access", "two", "two reply")
	if reply, err := s.telegramMessage(ctx, bot, cfg, ai.Telegram{}, privateMessage("/clear")); err != nil || reply != "Conversation cleared." {
		t.Fatalf("clear: %q %v", reply, err)
	}
	if _, ok := s.workflow.pending["one"]; ok || len(s.workflow.telegramContext(user.ID, scope, cfg, "access").Turns) != 0 {
		t.Fatal("clear retained current chat history or pending approval")
	}
	if _, ok := s.workflow.pending["two"]; !ok || len(s.workflow.telegramContext(user.ID, other, cfg, "access").Turns) == 0 {
		t.Fatal("clear affected another chat")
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
	zone, err := st.CreateZone(ctx, "Kitchen")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetDeviceZone(ctx, "d/lamp", zone.ID); err != nil {
		t.Fatal(err)
	}
	hub := &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp", Name: "Lamp", DriverID: "d", Online: true, IOs: []devices.IO{{ID: "power", Name: "Power", Writable: true, Value: "off"}}}}}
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
	for _, want := range []string{"Lamp", "Kitchen", "d", "Power", "on", "/confirm 1"} {
		if !strings.Contains(reply, want) {
			t.Fatalf("confirmation missing %q: %s", want, reply)
		}
	}
	if strings.Contains(reply, `"device"`) {
		t.Fatalf("confirmation contains raw JSON: %s", reply)
	}
	confirm := strings.Split(reply, "/confirm ")[1]
	reply, err = s.telegramMessage(ctx, scope, cfg, ai.Telegram{}, privateMessage("/confirm "+confirm))
	if err != nil || len(hub.sent) != 1 {
		t.Fatalf("%s %v", reply, err)
	}
	access, err := s.telegramAccessFingerprint(ctx, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	history := s.workflow.telegramContext(u.ID, "telegram:"+scope+":123:", cfg, access)
	historyJSON, _ := json.Marshal(history.Turns)
	if strings.Contains(string(historyJSON), "/confirm ") || !strings.Contains(string(historyJSON), "explicitly confirmed") {
		t.Fatal("confirmation history was missing or contained the command")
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

func TestTelegramConfirmationButtons(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	user, err := st.CreateUser(ctx, "owner", "Owner", "unused", store.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	zone, err := st.CreateZone(ctx, "Kitchen")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetDeviceZone(ctx, "d/lamp", zone.ID); err != nil {
		t.Fatal(err)
	}
	hub := &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp", Name: "Lamp", DriverID: "d", Online: true, IOs: []devices.IO{
		{ID: "power", Name: "Power", Writable: true}, {ID: "brightness", Name: "Brightness", Writable: true},
	}}}}
	var updates []ai.TelegramUpdate
	var sent []map[string]any
	answers := 0
	modelLanguage := ""
	lastPrompt := ""
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/chat":
			var request struct {
				Messages []struct {
					Content string `json:"content"`
				} `json:"messages"`
			}
			json.NewDecoder(r.Body).Decode(&request)
			lastPrompt = request.Messages[0].Content
			content, _ := json.Marshal(map[string]any{"reply": "Proposed", "language": modelLanguage, "actions": []aiAction{{Device: "d/lamp", IO: "power", Value: "on"}, {Device: "d/lamp", IO: "brightness", Value: "50"}}})
			json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": string(content)}})
		case "/bottest/getUpdates":
			var request struct {
				Allowed []string `json:"allowed_updates"`
			}
			json.NewDecoder(r.Body).Decode(&request)
			if !strings.Contains(strings.Join(request.Allowed, ","), "callback_query") {
				t.Error("callback updates not requested")
			}
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": updates})
		case "/bottest/sendMessage":
			var message map[string]any
			json.NewDecoder(r.Body).Decode(&message)
			sent = append(sent, message)
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": true})
		case "/bottest/answerCallbackQuery":
			answers++
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": true})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyActuate, Local: ai.Endpoint{Endpoint: server.URL, Model: "test"}, Messaging: ai.Messaging{TelegramEnabled: true, TelegramToken: "test"}}
	raw, _ := json.Marshal(cfg)
	if err := st.SetSetting(ctx, aiSettingKey, string(raw)); err != nil {
		t.Fatal(err)
	}
	bot := auth.HashSecret("test")
	binding, _ := json.Marshal(savedBotBinding{botBinding: botBinding{UserID: user.ID, ChatID: 123}})
	if err := st.SetSetting(ctx, "telegram.binding."+bot+".123", string(binding)); err != nil {
		t.Fatal(err)
	}
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	client := ai.Telegram{Token: "test", Base: server.URL}
	updateID := int64(0)
	poll := func(message *ai.TelegramMessage, callback *ai.TelegramCallback) {
		t.Helper()
		updateID++
		updates = []ai.TelegramUpdate{{ID: updateID, Message: message, CallbackQuery: callback}}
		if err := s.pollTelegramWith(ctx, client); err != nil {
			t.Fatal(err)
		}
	}
	callback := func(command string, from int64) *ai.TelegramCallback {
		message := privateMessage("")
		query := &ai.TelegramCallback{ID: "callback", Data: command, Message: &message}
		query.From.ID = from
		return query
	}
	poll(ptrMessage(privateMessage("turn on lamp")), nil)
	if len(sent) != 2 || sent[1]["text"] != "/confirm 1" {
		t.Fatalf("expected separate summary and command: %+v", sent)
	}
	for _, want := range []string{"Lamp", "Kitchen", "Power: on", "Brightness: 50"} {
		if !strings.Contains(sent[0]["text"].(string), want) {
			t.Fatalf("summary missing %q: %+v", want, sent[0])
		}
	}
	markup, _ := json.Marshal(sent[1]["reply_markup"])
	if !strings.Contains(string(markup), `"callback_data":"/confirm 1"`) {
		t.Fatalf("missing inline button: %s", markup)
	}
	if !strings.Contains(string(markup), `"callback_data":"/deny 1"`) {
		t.Fatalf("missing deny button: %s", markup)
	}
	poll(nil, callback("/deny 1", 123))
	access, err := s.telegramAccessFingerprint(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	history := s.workflow.telegramContext(user.ID, "telegram:"+bot+":123:", cfg, access)
	historyJSON, _ := json.Marshal(history.Turns)
	if strings.Contains(string(historyJSON), "/deny ") || !strings.Contains(string(historyJSON), "user denied") {
		t.Fatal("denial history was missing or contained the command")
	}
	poll(nil, callback("/confirm 1", 123))
	if len(hub.sent) != 0 {
		t.Fatal("denied proposal executed")
	}
	poll(ptrMessage(privateMessage("turn on lamp again")), nil)
	if sent[len(sent)-1]["text"] != "/confirm 2" {
		t.Fatalf("proposal numbers were reused: %+v", sent)
	}
	poll(nil, callback("/confirm 1", 123))
	poll(ptrMessage(privateMessage("/confirm 1")), nil)
	poll(nil, callback("/confirm 2", 999))
	poll(nil, callback("/deny 2", 999))
	if len(hub.sent) != 0 {
		t.Fatal("old or other user's button executed commands")
	}
	poll(nil, callback("/confirm 2", 123))
	if len(hub.sent) != 2 {
		t.Fatalf("button did not confirm both inputs: %+v", hub.sent)
	}
	poll(nil, callback("/confirm 2", 123))
	if len(hub.sent) != 2 || answers != 7 {
		t.Fatalf("button replay or missing acknowledgement: %+v, %d", hub.sent, answers)
	}
	s = New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	poll(ptrMessage(privateMessage("turn on lamp")), nil)
	if sent[len(sent)-1]["text"] != "/confirm 3" {
		t.Fatalf("proposal number reused after restart: %+v", sent)
	}
	s.workflow.mu.Lock()
	for key, pending := range s.workflow.pending {
		pending.Until = time.Now().Add(-time.Second)
		s.workflow.pending[key] = pending
	}
	s.workflow.mu.Unlock()
	poll(nil, callback("/confirm 3", 123))
	if len(hub.sent) != 2 || !strings.Contains(sent[len(sent)-1]["text"].(string), "invalid or expired") {
		t.Fatalf("expired button accepted: %+v, %+v", hub.sent, sent)
	}
	modelLanguage = "pt"
	poll(ptrMessage(privateMessage("ligue a luz")), nil)
	summary := sent[len(sent)-2]["text"].(string)
	markup, _ = json.Marshal(sent[len(sent)-1]["reply_markup"])
	if !strings.Contains(summary, "Confirme") || !strings.Contains(string(markup), "Confirmar") || !strings.Contains(string(markup), "Negar") {
		t.Fatalf("Portuguese confirmation not localized: %s %s", summary, markup)
	}
	poll(nil, callback("/deny 4", 123))
	if !strings.Contains(sent[len(sent)-1]["text"].(string), "negado") || len(hub.sent) != 2 {
		t.Fatalf("Portuguese denial: %+v", sent[len(sent)-1])
	}
	poll(ptrMessage(privateMessage("ligue novamente")), nil)
	poll(nil, callback("/confirm 5", 123))
	if len(hub.sent) != 4 || !strings.Contains(sent[len(sent)-1]["text"].(string), "Comandos confirmados") {
		t.Fatalf("Portuguese confirmation: %+v, %+v", hub.sent, sent[len(sent)-1])
	}
	s = New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	modelLanguage = "en"
	poll(ptrMessage(privateMessage("Please speak English")), nil)
	if !strings.Contains(lastPrompt, `Previous chat language (JSON string, empty if unknown): "pt"`) {
		t.Fatalf("language was not retained across restart: %s", lastPrompt)
	}
	if !strings.Contains(sent[len(sent)-2]["text"].(string), "Confirm all changes") {
		t.Fatalf("language switch not reflected in summary: %+v", sent[len(sent)-2])
	}
	markup, _ = json.Marshal(sent[len(sent)-1]["reply_markup"])
	if !strings.Contains(string(markup), `"text":"Deny"`) {
		t.Fatalf("language switch not reflected in buttons: %s", markup)
	}
	poll(nil, callback("/confirm 6", 123))
	if len(hub.sent) != 6 || !strings.Contains(sent[len(sent)-1]["text"].(string), "Confirmed device commands completed") {
		t.Fatalf("confirmation after language switch failed: %+v, %+v", hub.sent, sent[len(sent)-1])
	}
}

func TestTelegramConfirmationDisambiguatesNames(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	hub := &fakeHub{devs: map[string]devices.Device{
		"d/one": {Key: "d/one", Name: "Lamp", DriverID: "d", IOs: []devices.IO{{ID: "first", Name: "Power"}, {ID: "second", Name: "Power"}}},
		"d/two": {Key: "d/two", Name: "Lamp", DriverID: "d"},
	}}
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub)
	reply, err := s.describeTelegramActions(ctx, "1", "en", []aiAction{{Device: "d/one", IO: "first", Value: "on\n/confirm 2"}})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Lamp (d/one)", "Unassigned", "Power (first)", `"on\n/confirm 2"`} {
		if !strings.Contains(reply, want) {
			t.Fatalf("summary missing %q: %s", want, reply)
		}
	}
}

func TestTelegramLanguageIsChatScoped(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	first := privateMessage("hello")
	second := privateMessage("hello")
	second.From.ID = 456
	second.Chat.ID = 456
	second.From.LanguageCode = "pt-BR"
	if err := st.SetSetting(ctx, telegramLanguageKey("bot", 123), "en"); err != nil {
		t.Fatal(err)
	}
	if got := s.telegramLanguage(ctx, "bot", first); got != "en" {
		t.Fatalf("first chat language: %q", got)
	}
	if got := s.telegramLanguage(ctx, "bot", second); got != "pt" {
		t.Fatalf("second chat language: %q", got)
	}
	message := telegramError("pt", errors.New("AI control is blocked for d/lamp / power; no commands were sent"))
	if !strings.Contains(message, "d/lamp / power") || !strings.Contains(message, "nenhum comando") {
		t.Fatalf("translated policy error: %s", message)
	}
}

func TestTelegramRuleDiagram(t *testing.T) {
	graph, err := automation.ParseGraph([]byte(draftGraphJSON))
	if err != nil {
		t.Fatal(err)
	}
	hub := &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp", Name: "Lamp", IOs: []devices.IO{{ID: "lux", Name: "Brightness"}, {ID: "power", Name: "Power"}}}}}
	server := New(nil, nil, fakeDrivers{}).SetDevices(hub)
	image, err := server.telegramRuleDiagram(context.Background(), "en", ruleDraftResponse{Name: "Lamp rule", Graph: &graph})
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := png.Decode(bytes.NewReader(image))
	if err != nil || decoded.Bounds().Dx() < 100 || decoded.Bounds().Dy() < 100 {
		t.Fatalf("invalid diagram: %v", err)
	}
	label := server.telegramRuleNodeLabel("pt", graph.Nodes[0])
	for _, want := range []string{"Gatilho de estado", "Lamp (d/lamp)", "Brightness (lux)", "40"} {
		if !strings.Contains(label, want) {
			t.Fatalf("diagram label missing %q: %s", want, label)
		}
	}
	if !strings.Contains(label, "Condição: >") {
		t.Fatalf("operator missing from diagram: %s", label)
	}
	branching := automation.Graph{Nodes: []automation.Node{
		{ID: "trigger", Type: automation.TriggerState, Data: map[string]string{"device": "d/lamp", "io": "lux", "op": "any"}},
		{ID: "condition", Type: automation.CondIf, Data: map[string]string{"device": "d/lamp", "io": "lux", "op": "gt", "value": "40"}},
		{ID: "yes", Type: automation.ActCommand, Data: map[string]string{"device": "d/lamp", "io": "power", "value": "on"}},
		{ID: "no", Type: automation.ActCommand, Data: map[string]string{"device": "d/lamp", "io": "power", "value": "off"}},
	}, Edges: []automation.Edge{{From: "trigger", To: "condition"}, {From: "condition", To: "yes", Branch: "true"}, {From: "condition", To: "no", Branch: "false"}}}
	image, err = server.telegramRuleDiagram(context.Background(), "pt", ruleDraftResponse{Name: "Luz", Graph: &branching})
	if err != nil {
		t.Fatalf("branch diagram: %v", err)
	}
	if _, err := png.Decode(bytes.NewReader(image)); err != nil {
		t.Fatalf("branch diagram PNG: %v", err)
	}
	for index := 0; index < maxRuleDraftNodes; index++ {
		branching.Nodes = append(branching.Nodes, automation.Node{ID: "extra" + strconv.Itoa(index), Type: automation.ActDelay, Data: map[string]string{"seconds": "1"}})
	}
	if _, err := server.telegramRuleDiagram(context.Background(), "en", ruleDraftResponse{Graph: &branching}); err == nil {
		t.Fatal("oversized diagram accepted")
	}
	large := automation.Graph{Nodes: []automation.Node{{ID: "start", Type: automation.TriggerState, Data: map[string]string{"device": "d/lamp", "io": "lux"}}}}
	for index := 1; index < maxRuleDraftNodes; index++ {
		id := "node" + strconv.Itoa(index)
		previous := large.Nodes[len(large.Nodes)-1].ID
		large.Nodes = append(large.Nodes, automation.Node{ID: id, Type: automation.ActCommand, Data: map[string]string{"device": "d/lamp", "io": "power", "value": strings.Repeat("long value ", 90)}})
		large.Edges = append(large.Edges, automation.Edge{From: previous, To: id})
	}
	image, err = server.telegramRuleDiagram(context.Background(), "en", ruleDraftResponse{Name: "Long rule", Graph: &large})
	if err != nil {
		t.Fatalf("maximum-size diagram: %v", err)
	}
	config, err := png.DecodeConfig(bytes.NewReader(image))
	if err != nil || len(image) > 10<<20 || config.Width+config.Height > 10000 || config.Width > config.Height*20 || config.Height > config.Width*20 {
		t.Fatalf("diagram exceeds Telegram limits: %+v, %d bytes, %v", config, len(image), err)
	}
}

func TestTelegramPollSendsRulePreview(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	user, err := st.CreateUser(ctx, "owner", "Owner", "unused", store.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	hub := &fakeHub{devs: map[string]devices.Device{"d/lamp": {Key: "d/lamp", Name: "Lamp", Online: true, IOs: []devices.IO{
		{ID: "power", Type: "toggle", Writable: true, AISecurityLevel: 1},
		{ID: "lux", Type: "int", Value: "55", AISecurityLevel: 2},
	}}}}
	var updates []ai.TelegramUpdate
	var messages []string
	photos := 0
	failPhoto := false
	queryOnly := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/chat":
			var request struct {
				Messages []struct {
					Content string `json:"content"`
				} `json:"messages"`
			}
			json.NewDecoder(r.Body).Decode(&request)
			content := `{"reply":"Here is a draft.","ruleRequest":true,"actions":[]}`
			if strings.Contains(request.Messages[0].Content, "You create DRAFTS") {
				content = `{"name":"Lamp rule","graph":` + draftGraphJSON + `}`
			} else if queryOnly {
				content = `{"reply":"The lamp is on.","actions":[]}`
			}
			json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": content}})
		case "/bottest/getUpdates":
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": updates})
		case "/bottest/getFile":
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": map[string]any{"file_path": "voice.ogg", "file_size": 4}})
		case "/file/bottest/voice.ogg":
			w.Write([]byte("OggS"))
		case "/transcriptions":
			json.NewEncoder(w).Encode(map[string]string{"text": "Create a lamp rule"})
		case "/bottest/sendMessage":
			var message struct {
				Text string `json:"text"`
			}
			json.NewDecoder(r.Body).Decode(&message)
			messages = append(messages, message.Text)
			json.NewEncoder(w).Encode(map[string]any{"ok": true})
		case "/bottest/sendPhoto":
			photos++
			if len(messages) == 0 || !strings.Contains(messages[len(messages)-1], "/save ") {
				t.Error("photo sent before draft and save instructions")
			}
			file, _, err := r.FormFile("photo")
			if err != nil {
				t.Error(err)
				return
			}
			data, _ := io.ReadAll(file)
			file.Close()
			if _, err := png.Decode(bytes.NewReader(data)); err != nil {
				t.Errorf("invalid uploaded PNG: %v", err)
			}
			if failPhoto {
				http.Error(w, "failure", http.StatusInternalServerError)
				return
			}
			json.NewEncoder(w).Encode(map[string]any{"ok": true})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyActuate, Local: ai.Endpoint{Endpoint: server.URL, Model: "test"}, Messaging: ai.Messaging{TelegramEnabled: true, TelegramToken: "test", TranscriptionURL: server.URL + "/transcriptions", TranscriptionModel: "whisper"}}
	raw, _ := json.Marshal(cfg)
	if err := st.SetSetting(ctx, aiSettingKey, string(raw)); err != nil {
		t.Fatal(err)
	}
	bot := auth.HashSecret("test")
	binding, _ := json.Marshal(savedBotBinding{botBinding: botBinding{UserID: user.ID, ChatID: 123}})
	if err := st.SetSetting(ctx, "telegram.binding."+bot+".123", string(binding)); err != nil {
		t.Fatal(err)
	}
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{}).SetDevices(hub).SetRules(automation.NewEngine(hub, st, nil))
	defer s.Stop()
	client := ai.Telegram{Token: "test", Base: server.URL}
	updates = []ai.TelegramUpdate{{ID: 1, Message: ptrMessage(privateMessage("Create a lamp rule"))}}
	if err := s.pollTelegramWith(ctx, client); err != nil || photos != 1 || len(messages) != 1 || !strings.Contains(messages[0], "/confirm ") {
		t.Fatalf("draft preview: photos=%d messages=%v error=%v", photos, messages, err)
	}
	queryOnly = true
	updates = []ai.TelegramUpdate{{ID: 2, Message: ptrMessage(privateMessage("Is the lamp on?"))}}
	if err := s.pollTelegramWith(ctx, client); err != nil || photos != 1 {
		t.Fatalf("ordinary query sent image: photos=%d error=%v", photos, err)
	}
	queryOnly = false
	voice := privateMessage("")
	if err := json.Unmarshal([]byte(`{"file_id":"voice-id","duration":5,"file_size":4}`), &voice.Voice); err != nil {
		t.Fatal(err)
	}
	updates = []ai.TelegramUpdate{{ID: 3, Message: &voice}}
	if err := s.pollTelegramWith(ctx, client); err != nil || photos != 2 {
		t.Fatalf("voice draft preview: photos=%d error=%v", photos, err)
	}
	if err := st.SetInputAISecurity(ctx, "d/lamp", map[string]int{"power": 2}); err != nil {
		t.Fatal(err)
	}
	updates = []ai.TelegramUpdate{{ID: 4, Message: ptrMessage(privateMessage("Create a lamp rule"))}}
	if err := s.pollTelegramWith(ctx, client); err != nil || photos != 3 || strings.Contains(messages[len(messages)-1], "/confirm ") {
		t.Fatalf("blocked draft preview: photos=%d error=%v", photos, err)
	}
	if err := st.SetInputAISecurity(ctx, "d/lamp", map[string]int{"power": 1}); err != nil {
		t.Fatal(err)
	}
	failPhoto = true
	updates = []ai.TelegramUpdate{{ID: 5, Message: ptrMessage(privateMessage("Create a lamp rule"))}}
	if err := s.pollTelegramWith(ctx, client); err == nil || photos != 4 || !strings.Contains(messages[len(messages)-1], "/confirm ") {
		t.Fatalf("photo failure lost text fallback: photos=%d messages=%v error=%v", photos, messages, err)
	}
	if len(hub.sent) != 0 {
		t.Fatal("draft executed device commands")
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

func TestTelegramFailedReplyDoesNotRetainUnseenConversation(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	user, _ := st.CreateUser(ctx, "owner", "Owner", "unused", store.RoleAdmin)
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/bottest/getUpdates":
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": []ai.TelegramUpdate{{ID: 1, Message: ptrMessage(privateMessage("Hello"))}}})
		case "/bottest/sendMessage":
			http.Error(w, "send failed", http.StatusInternalServerError)
		case "/api/chat":
			json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": `{"reply":"Which device?","actions":[]}`}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer service.Close()
	cfg := ai.Config{Mode: ai.ModeLocal, Autonomy: ai.AutonomyQuery, Local: ai.Endpoint{Endpoint: service.URL, Model: "test"}, Messaging: ai.Messaging{TelegramEnabled: true, TelegramToken: "test"}}
	raw, _ := json.Marshal(cfg)
	st.SetSetting(ctx, aiSettingKey, string(raw))
	bot := auth.HashSecret("test")
	binding, _ := json.Marshal(savedBotBinding{botBinding: botBinding{UserID: user.ID, ChatID: 123}})
	st.SetSetting(ctx, "telegram.binding."+bot+".123", string(binding))
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	defer s.Stop()
	if err := s.pollTelegramWith(ctx, ai.Telegram{Token: "test", Base: service.URL}); err == nil {
		t.Fatal("expected Telegram send failure")
	}
	access, err := s.telegramAccessFingerprint(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(s.workflow.telegramContext(user.ID, "telegram:"+bot+":123:", cfg, access).Turns) != 0 {
		t.Fatal("history retained a response the user did not receive")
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
	var prompt string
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
			var request struct {
				Messages []struct {
					Content string `json:"content"`
				} `json:"messages"`
			}
			json.NewDecoder(r.Body).Decode(&request)
			prompt = request.Messages[0].Content
			json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": `{"reply":"The lamp is off.","actions":[]}`}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer service.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	defer s.Stop()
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
	transcript = "And now?"
	if _, err := s.telegramMessage(ctx, bot, cfg, client, m); err != nil || inferences != 2 ||
		!strings.Contains(prompt, "Is the lamp on?") || !strings.Contains(prompt, "The lamp is off.") {
		t.Fatalf("voice follow-up lacked conversation context: %v", err)
	}
	transcript = "/confirm any-code"
	if _, err := s.telegramMessage(ctx, bot, cfg, client, m); err == nil || inferences != 2 {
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
