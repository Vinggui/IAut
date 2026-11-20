package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
)

type botLink struct {
	UserID     string
	Until      time.Time
	Generation string
	Bot        string
}
type botBinding struct {
	UserID string `json:"userId"`
	ChatID int64  `json:"chatId"`
}

func (s *Server) registerMessaging() {
	s.mux.HandleFunc("POST /api/v1/ai/telegram/link", s.authed(func(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
		cfg, err := s.loadAI(r.Context())
		if err != nil {
			fail(w, 500, "internal error")
			return
		}
		if !cfg.Messaging.TelegramEnabled || cfg.Mode == ai.ModeDisabled {
			fail(w, 409, "enable Telegram and AI first")
			return
		}
		code, hash, err := auth.NewSecret()
		if err != nil {
			fail(w, 500, "internal error")
			return
		}
		gen, err := s.st.Setting(r.Context(), "telegram.generation."+p.User.ID)
		if err != nil {
			fail(w, 500, "internal error")
			return
		}
		s.workflow.mu.Lock()
		if s.botLinks == nil {
			s.botLinks = map[string]botLink{}
		}
		for k, v := range s.botLinks {
			if v.UserID == p.User.ID || time.Now().After(v.Until) {
				delete(s.botLinks, k)
			}
		}
		if len(s.botLinks) >= 1000 {
			s.workflow.mu.Unlock()
			fail(w, 429, "too many pending Telegram links")
			return
		}
		s.botLinks[hash] = botLink{UserID: p.User.ID, Until: time.Now().Add(10 * time.Minute), Generation: gen, Bot: auth.HashSecret(cfg.Messaging.TelegramToken)}
		s.workflow.mu.Unlock()
		w.Header().Set("Cache-Control", "no-store")
		write(w, 201, map[string]string{"command": "/link " + code, "expiresAt": time.Now().Add(10 * time.Minute).UTC().Format(time.RFC3339)})
	}))
	s.mux.HandleFunc("DELETE /api/v1/ai/telegram/link", s.authed(func(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
		s.aiPolicyMu.Lock()
		defer s.aiPolicyMu.Unlock()
		// Generation revokes every existing Telegram binding for this account.
		secret, _, err := auth.NewSecret()
		if err == nil {
			err = s.st.SetSetting(r.Context(), "telegram.generation."+p.User.ID, secret)
		}
		if err != nil {
			fail(w, 500, "internal error")
			return
		}
		s.workflow.mu.Lock()
		for k, v := range s.botLinks {
			if v.UserID == p.User.ID {
				delete(s.botLinks, k)
			}
		}
		for k, v := range s.workflow.pending {
			if v.UserID == p.User.ID && strings.HasPrefix(v.Scope, "telegram:") {
				delete(s.workflow.pending, k)
			}
		}
		s.workflow.mu.Unlock()
		s.st.Audit(r.Context(), p.User.ID, "telegram.unlink", "", "")
		write(w, 204, nil)
	}))
}

type savedBotBinding struct {
	botBinding
	Generation string `json:"generation"`
}

var spokenRuleConfirm = regexp.MustCompile(`(?i)^(?:confirm automation|confirmar automação|confirmar automacao)\s+(.+)$`)

func spokenRuleCode(text string) (string, bool, error) {
	match := spokenRuleConfirm.FindStringSubmatch(strings.TrimSpace(text))
	if match == nil {
		return "", false, nil
	}
	digits := map[string]string{
		"zero": "0", "one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9",
		"um": "1", "dois": "2", "três": "3", "tres": "3", "quatro": "4", "cinco": "5", "seis": "6", "sete": "7", "oito": "8", "nove": "9",
	}
	var code strings.Builder
	parts := strings.FieldsFunc(strings.TrimRight(strings.ToLower(match[1]), ".!? "), func(r rune) bool {
		return r == ' ' || r == ',' || r == '-'
	})
	for _, part := range parts {
		if digit, ok := digits[part]; ok {
			code.WriteString(digit)
			continue
		}
		for _, r := range part {
			if r < '0' || r > '9' {
				return "", true, errors.New("speak the eight-digit automation confirmation code")
			}
			code.WriteRune(r)
		}
	}
	if code.Len() != 8 {
		return "", true, errors.New("speak the eight-digit automation confirmation code")
	}
	return code.String(), true, nil
}

// RunMessaging polls Telegram with outbound requests. Persist-before-handle gives at-most-once
// processing across restarts: a crash can lose a reply, but cannot replay a physical command.
func (s *Server) RunMessaging(ctx context.Context, log *slog.Logger) {
	for ctx.Err() == nil {
		if err := s.pollTelegram(ctx); err != nil && ctx.Err() == nil {
			log.Warn("Telegram workflow paused", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(3 * time.Second):
		}
	}
}

func (s *Server) pollTelegram(ctx context.Context) error {
	cfg, err := s.loadAI(ctx)
	if err != nil {
		return err
	}
	if cfg.Mode == ai.ModeDisabled || !cfg.Messaging.TelegramEnabled {
		return nil
	}
	t := ai.Telegram{Token: cfg.Messaging.TelegramToken}
	return s.pollTelegramWith(ctx, t)
}

func (s *Server) pollTelegramWith(ctx context.Context, t ai.Telegram) error {
	scope := auth.HashSecret(t.Token)
	raw, err := s.st.Setting(ctx, "telegram.offset."+scope)
	if err != nil {
		return err
	}
	offset := int64(0)
	if raw != "" {
		offset, err = strconv.ParseInt(raw, 10, 64)
		if err != nil {
			return errors.New("stored Telegram offset is invalid")
		}
	}
	var updates []ai.TelegramUpdate
	if err := t.Call(ctx, "getUpdates", map[string]any{"offset": offset, "timeout": 20, "limit": 10, "allowed_updates": []string{"message"}}, &updates); err != nil {
		return err
	}
	for _, update := range updates {
		if update.ID < offset {
			continue
		}
		offset = update.ID + 1
		if err := s.st.SetSetting(ctx, "telegram.offset."+scope, strconv.FormatInt(offset, 10)); err != nil {
			return err
		}
		current, err := s.loadAI(ctx)
		if err != nil {
			return err
		}
		if current.Mode == ai.ModeDisabled || !current.Messaging.TelegramEnabled || current.Messaging.TelegramToken != t.Token {
			return nil
		}
		m := update.Message
		if m == nil || m.Chat.Type != "private" || m.From.Bot || m.From.ID != m.Chat.ID {
			continue
		}
		// Never execute queued stale physical commands after a prolonged outage.
		if time.Now().Unix()-m.Date > 120 {
			continue
		}
		reply, err := s.telegramMessage(ctx, scope, current, t, *m)
		if err != nil {
			reply = "IAUT: " + err.Error()
		}
		if reply != "" {
			if err := t.Send(ctx, m.Chat.ID, reply); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Server) telegramMessage(ctx context.Context, bot string, cfg ai.Config, t ai.Telegram, m ai.TelegramMessage) (string, error) {
	if m.Chat.Type != "private" || m.From.Bot || m.From.ID != m.Chat.ID {
		return "", nil
	}
	key := "telegram.binding." + bot + "." + strconv.FormatInt(m.From.ID, 10)
	text := strings.TrimSpace(m.Text)
	if strings.HasPrefix(text, "/link ") {
		hash := auth.HashSecret(strings.TrimSpace(strings.TrimPrefix(text, "/link ")))
		s.workflow.mu.Lock()
		link, ok := s.botLinks[hash]
		delete(s.botLinks, hash)
		s.workflow.mu.Unlock()
		if !ok || link.Bot != bot || !time.Now().Before(link.Until) {
			return "", errors.New("link code is invalid or expired; create another in IAUT")
		}
		s.aiPolicyMu.Lock()
		defer s.aiPolicyMu.Unlock()
		if _, err := s.principalFor(ctx, link.UserID); err != nil {
			return "", errors.New("account is unavailable")
		}
		gen, err := s.st.Setting(ctx, "telegram.generation."+link.UserID)
		if err != nil {
			return "", err
		}
		if gen != link.Generation {
			return "", errors.New("link code has been revoked")
		}
		b, _ := json.Marshal(savedBotBinding{botBinding{link.UserID, m.Chat.ID}, gen})
		if err := s.st.SetSetting(ctx, key, string(b)); err != nil {
			return "", err
		}
		s.st.Audit(ctx, link.UserID, "telegram.link", strconv.FormatInt(m.From.ID, 10), "")
		return "Account linked. Send a question or voice message. Low-security inputs run directly; Medium requires /confirm CODE; High blocks AI control. /unlink removes this connection.", nil
	}
	raw, err := s.st.Setting(ctx, key)
	if err != nil {
		return "", err
	}
	if raw == "" {
		return "Link your account first: create a Telegram link code inside IAUT, then send /link CODE here.", nil
	}
	var binding savedBotBinding
	if err := json.Unmarshal([]byte(raw), &binding); err != nil {
		return "", errors.New("stored bot binding is invalid")
	}
	gen, err := s.st.Setting(ctx, "telegram.generation."+binding.UserID)
	if err != nil {
		return "", err
	}
	if gen != binding.Generation {
		return "", errors.New("this Telegram connection was revoked; link again")
	}
	if _, err := s.principalFor(ctx, binding.UserID); err != nil {
		return "", errors.New("account is unavailable")
	}
	if text == "/unlink" {
		s.aiPolicyMu.Lock()
		defer s.aiPolicyMu.Unlock()
		if err := s.st.SetSetting(ctx, key, ""); err != nil {
			return "", err
		}
		s.st.Audit(ctx, binding.UserID, "telegram.unlink", strconv.FormatInt(m.From.ID, 10), "")
		s.workflow.mu.Lock()
		for k, v := range s.workflow.pending {
			if strings.HasPrefix(v.Scope, "telegram:"+bot+":"+strconv.FormatInt(m.From.ID, 10)+":") {
				delete(s.workflow.pending, k)
			}
		}
		s.workflow.mu.Unlock()
		return "Account unlinked.", nil
	}
	if text == "/start" || text == "/help" {
		return "Ask about devices, or request a change. Low-security inputs run directly. If any input is Medium, confirm the whole action with /confirm CODE within 2 minutes. High-security inputs block the whole action. Admins can request automation drafts; use /save CODE to save disabled, or confirm an eligible rule with /confirm CODE or voice: confirm automation CODE. /unlink disconnects your account. Mention the device explicitly; conversation history is not retained.", nil
	}
	if m.Voice != nil {
		if m.Voice.Size > 10<<20 || m.Voice.Duration > 120 {
			return "", errors.New("voice messages are limited to 2 minutes and 10 MiB")
		}
		if cfg.Messaging.TranscriptionURL == "" {
			return "", errors.New("voice input is not configured; send text")
		}
		audio, err := t.Voice(ctx, m.Voice.FileID)
		if err != nil {
			return "", err
		}
		text, err = ai.Transcribe(ctx, cfg.Messaging.TranscriptionURL, cfg.Messaging.TranscriptionModel, audio)
		if err != nil {
			return "", err
		}
		if strings.HasPrefix(strings.TrimSpace(text), "/") {
			return "", errors.New("send confirmation commands as text, not audio")
		}
	}
	confirm := ""
	scope := "telegram:" + bot + ":" + strconv.FormatInt(m.From.ID, 10) + ":" + binding.Generation
	if m.Voice != nil {
		code, matched, err := spokenRuleCode(text)
		if err != nil {
			return "", err
		}
		if matched {
			confirm = code
			text = ""
			ctx = context.WithValue(ctx, voiceRuleConfirmKey{}, true)
		}
	}
	if strings.HasPrefix(text, "/confirm ") {
		confirm = strings.TrimSpace(strings.TrimPrefix(text, "/confirm "))
		text = ""
	}
	if m.Voice == nil && strings.HasPrefix(text, "/save ") {
		confirm = strings.TrimSpace(strings.TrimPrefix(text, "/save "))
		text = ""
		ctx = context.WithValue(ctx, saveRuleKey{}, true)
	}
	result, err := s.runAI(ctx, binding.UserID, scope, text, confirm)
	if err != nil {
		return "", err
	}
	reply := result.Reply
	if result.RuleDraft != nil {
		reply += "\n\n" + describeRuleDraft(*result.RuleDraft)
		if result.RuleBlocked != "" {
			reply += "\nCannot activate from chat: " + result.RuleBlocked
		}
		reply += "\nTo save disabled for review in the automation editor, send /save " + result.SaveConfirmation + " within 2 minutes. If later enabled manually, it becomes a normal rule with kernel authority."
	}
	if result.Confirmation != "" {
		if result.RuleDraft != nil {
			reply += "\nTo activate within 2 minutes, send /confirm " + result.Confirmation +
				" or say: confirm automation " + result.Confirmation
		} else {
			b, _ := json.Marshal(result.Actions)
			reply += "\nProposed commands: " + string(b) + "\nTo execute within 2 minutes, send:\n/confirm " + result.Confirmation
		}
	}
	return reply, nil
}

func describeRuleDraft(d ruleDraftResponse) string {
	var out strings.Builder
	fmt.Fprintf(&out, "Automation draft: %s\n", d.Name)
	if d.Graph == nil {
		return out.String()
	}
	for _, n := range d.Graph.Nodes {
		b, _ := json.Marshal(n.Data)
		fmt.Fprintf(&out, "%s — %s %s\n", n.ID, n.Type, b)
	}
	for _, edge := range d.Graph.Edges {
		fmt.Fprintf(&out, "%s → %s", edge.From, edge.To)
		if edge.Branch != "" {
			fmt.Fprintf(&out, " (%s)", edge.Branch)
		}
		out.WriteByte('\n')
	}
	out.WriteString("Preview only; nothing is saved or enabled yet.")
	return out.String()
}
