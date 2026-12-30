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
	"unicode"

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
		s.workflow.clearTelegramHistory(func(_ string, conversation *telegramConversation) bool {
			return conversation.UserID == p.User.ID
		})
		s.st.Audit(r.Context(), p.User.ID, "telegram.unlink", "", "")
		write(w, 204, nil)
	}))
}

type savedBotBinding struct {
	botBinding
	Generation string `json:"generation"`
}

var telegramPortuguese = map[string]string{
	"Confirm": "Confirmar",
	"Deny":    "Negar",
	"Request %s. Confirm all changes within 2 minutes:": "Pedido %s. Confirme todas as alterações em até 2 minutos:",
	"Unassigned": "Sem zona",
	"Draft preview - see text for full details":                                                          "Prévia do rascunho - veja o texto para todos os detalhes",
	"Request denied. No device commands were sent.":                                                      "Pedido negado. Nenhum comando foi enviado aos dispositivos.",
	"confirmation is invalid or expired":                                                                 "confirmação inválida ou expirada",
	"Device commands completed.":                                                                         "Comandos dos dispositivos concluídos.",
	"Confirmed device commands completed.":                                                               "Comandos confirmados dos dispositivos concluídos.",
	"Approval required. No device commands have been sent.":                                              "É necessária aprovação. Nenhum comando foi enviado aos dispositivos.",
	"Device commands submitted. Some drivers complete asynchronously; verify device state.":              "Comandos enviados. Alguns drivers concluem de forma assíncrona; verifique o estado dos dispositivos.",
	"a device command failed; earlier commands may have completed; inspect device state before retrying": "um comando falhou; comandos anteriores podem ter sido concluídos; verifique os dispositivos antes de tentar novamente",
	"device control permission denied":                                                                   "permissão para controlar o dispositivo negada",
	"device is unavailable":                                                                              "dispositivo indisponível",
	"unknown or read-only device input":                                                                  "entrada desconhecida ou somente leitura",
	"AI control is no longer enabled":                                                                    "o controle por IA não está mais habilitado",
	"AI is busy; try again after the current requests finish":                                            "a IA está ocupada; tente novamente após a conclusão das solicitações atuais",
	"model did not return valid structured JSON":                                                         "o modelo não retornou uma resposta estruturada válida",
	"model did not return a valid chat language":                                                         "o modelo não retornou um idioma válido para a conversa",
	"model reply exceeds workflow limits or is empty":                                                    "a resposta do modelo está vazia ou excede os limites",
	"message is required (max 4000 characters)":                                                          "é necessário enviar uma mensagem (máximo de 4000 caracteres)",
	"device hub is unavailable":                                                                          "o serviço de dispositivos está indisponível",
	"repeated writes to the same input require a timed sequence":                                         "alterações repetidas na mesma entrada exigem uma sequência temporizada",
	"model proposed actions in query-only mode; nothing was executed":                                    "o modelo propôs ações no modo somente consulta; nada foi executado",
	"too many pending confirmations":                                                                     "há confirmações pendentes demais",
	"account is unavailable":                                                                             "conta indisponível",
	"this Telegram connection was revoked; link again":                                                   "esta conexão do Telegram foi revogada; vincule novamente",
	"link code is invalid or expired; create another in IAUT":                                            "código de vínculo inválido ou expirado; crie outro no IAUT",
	"link code has been revoked":                                                                         "o código de vínculo foi revogado",
	"Account linked. Send a question or voice message. Low-security inputs run directly; Medium requires /confirm CODE; High blocks AI control. /unlink removes this connection.": "Conta vinculada. Envie uma pergunta ou mensagem de voz. Entradas de segurança baixa são executadas diretamente; média exige confirmação; alta bloqueia o controle por IA. /unlink remove esta conexão.",
	"Link your account first: create a Telegram link code inside IAUT, then send /link CODE here.":                                                                                "Vincule sua conta primeiro: crie um código do Telegram no IAUT e envie /link CODE aqui.",
	"Account unlinked.":     "Conta desvinculada.",
	"Conversation cleared.": "Conversa apagada.",
	"Ask about devices, or request a change. Low-security inputs run directly. If any input is Medium, confirm or deny the whole action within 2 minutes using the buttons or /confirm CODE and /deny CODE. High-security inputs block the whole action. Admins can request automation drafts; use /save CODE to save disabled, or confirm an eligible rule with /confirm CODE or voice: confirm automation CODE. Conversation context expires after the configured inactivity window; /clear forgets it and cancels pending confirmations. /unlink disconnects your account.": "Pergunte sobre dispositivos ou solicite uma alteração. Entradas de segurança baixa são executadas diretamente. Se alguma for média, confirme ou negue toda a ação em até 2 minutos pelos botões ou com /confirm CODE e /deny CODE; alta bloqueia toda a ação. Administradores podem solicitar rascunhos de automação: use /save CODE para salvar desativado, /confirm CODE para ativar uma regra elegível ou diga confirmar automação CODE. O contexto da conversa expira após o período de inatividade configurado; /clear o apaga e cancela confirmações pendentes. /unlink desconecta sua conta.",
	"voice messages are limited to 2 minutes and 10 MiB":                 "mensagens de voz são limitadas a 2 minutos e 10 MiB",
	"voice input is not configured; send text":                           "entrada de voz não configurada; envie texto",
	"send confirmation commands as text, not audio":                      "envie comandos de confirmação como texto, não por áudio",
	"speak the eight-digit automation confirmation code":                 "diga os oito dígitos do código de confirmação da automação",
	"automation drafting is unavailable for this account or request":     "a criação de rascunhos de automação não está disponível para esta conta ou solicitação",
	"confirmation is only available for the current automation proposal": "a confirmação está disponível apenas para a proposta atual de automação",
	"administrator permission is required":                               "é necessária permissão de administrador",
	"AI control mode must be enabled before activating a rule.":          "o modo de controle por IA deve estar habilitado antes de ativar uma regra.",
	"Automation draft: %s\n":                                             "Rascunho de automação: %s\n",
	"Preview only; nothing is saved or enabled yet.":                     "Apenas uma prévia; nada foi salvo ou ativado ainda.",
	"Cannot activate from chat: ":                                        "Não é possível ativar pelo chat: ",
	"To save disabled for review in the automation editor, send /save %s within 2 minutes. If later enabled manually, it becomes a normal rule with kernel authority.": "Para salvar desativada e revisar no editor de automações, envie /save %s em até 2 minutos. Se ativada manualmente depois, ela será uma regra normal com autoridade do sistema.",
	"To activate within 2 minutes, send /confirm %s or say: confirm automation %s":                                                                                     "Para ativar em até 2 minutos, envie /confirm %s ou diga: confirmar automação %s",
	"Automation activated: ":                               "Automação ativada: ",
	"Automation saved disabled for review in the editor: ": "Automação salva desativada para revisão no editor: ",
}

func telegramText(language, text string) string {
	if language == "pt" || strings.HasPrefix(language, "pt-") {
		if translated, ok := telegramPortuguese[text]; ok {
			return translated
		}
	}
	return text
}

func telegramError(language string, err error) string {
	message := err.Error()
	if (language == "pt" || strings.HasPrefix(language, "pt-")) && strings.HasPrefix(message, "AI control is blocked for ") && strings.HasSuffix(message, "; no commands were sent") {
		target := strings.TrimSuffix(strings.TrimPrefix(message, "AI control is blocked for "), "; no commands were sent")
		return "o controle por IA está bloqueado para " + target + "; nenhum comando foi enviado"
	}
	return telegramText(language, message)
}

func telegramLanguageKey(bot string, chatID int64) string {
	return "telegram.language." + bot + "." + strconv.FormatInt(chatID, 10)
}

func (s *Server) telegramLanguage(ctx context.Context, bot string, m ai.TelegramMessage) string {
	language, err := s.st.Setting(ctx, telegramLanguageKey(bot, m.From.ID))
	if err == nil && validChatLanguage(language) {
		return language
	}
	language = strings.ToLower(strings.Split(m.From.LanguageCode, "-")[0])
	if validChatLanguage(language) {
		return language
	}
	return "en"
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
	if err := t.Call(ctx, "getUpdates", map[string]any{"offset": offset, "timeout": 20, "limit": 10, "allowed_updates": []string{"message", "callback_query"}}, &updates); err != nil {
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
		if callback := update.CallbackQuery; callback != nil {
			if err := t.Call(ctx, "answerCallbackQuery", map[string]any{"callback_query_id": callback.ID}, nil); err != nil {
				return err
			}
			if callback.Message == nil || callback.Message.Chat.Type != "private" || callback.From.Bot || callback.From.ID != callback.Message.Chat.ID ||
				!telegramDecisionCommand.MatchString(callback.Data) {
				continue
			}
			message := *callback.Message
			message.From.ID = callback.From.ID
			message.From.Bot = callback.From.Bot
			message.From.LanguageCode = callback.From.LanguageCode
			message.Text = callback.Data
			message.Voice = nil
			_, code, _ := strings.Cut(callback.Data, " ")
			if !s.telegramPendingCode(scope, message.From.ID, code) {
				if err := t.Send(ctx, message.Chat.ID, "IAUT: "+telegramText(s.telegramLanguage(ctx, scope, message), "confirmation is invalid or expired")); err != nil {
					return err
				}
				continue
			}
			m = &message
		}
		if m == nil || m.Chat.Type != "private" || m.From.Bot || m.From.ID != m.Chat.ID {
			continue
		}
		// Never execute queued stale physical commands after a prolonged outage.
		if time.Now().Unix()-m.Date > 120 {
			continue
		}
		var preview *ruleDraftResponse
		reply, err := s.telegramMessageWithPreview(ctx, scope, current, t, *m, &preview)
		if err != nil {
			reply = "IAUT: " + telegramError(s.telegramLanguage(ctx, scope, *m), err)
		}
		if reply != "" {
			if err := s.sendTelegramReply(ctx, t, scope, *m, reply); err != nil {
				prefix := "telegram:" + scope + ":" + strconv.FormatInt(m.From.ID, 10) + ":"
				s.workflow.clearTelegramHistory(func(candidate string, _ *telegramConversation) bool {
					return strings.HasPrefix(candidate, prefix)
				})
				return err
			}
		}
		if preview != nil {
			image, err := s.telegramRuleDiagram(ctx, s.telegramLanguage(ctx, scope, *m), *preview)
			if err != nil {
				return err
			}
			if err := t.SendPhoto(ctx, m.Chat.ID, image); err != nil {
				return err
			}
		}
	}
	return nil
}

var telegramConfirmCommand = regexp.MustCompile(`^/confirm [0-9]+$`)
var telegramDecisionCommand = regexp.MustCompile(`^/(confirm|deny) [0-9]+$`)

func (s *Server) telegramPendingCode(bot string, chatID int64, code string) bool {
	scopePrefix := "telegram:" + bot + ":" + strconv.FormatInt(chatID, 10) + ":"
	s.workflow.mu.Lock()
	defer s.workflow.mu.Unlock()
	for _, pending := range s.workflow.pending {
		if strings.HasPrefix(pending.Scope, scopePrefix) && pending.TelegramCode == code && time.Now().Before(pending.Until) {
			return true
		}
	}
	return false
}

func (s *Server) sendTelegramReply(ctx context.Context, t ai.Telegram, bot string, m ai.TelegramMessage, reply string) error {
	summary, command, found := strings.Cut(reply, "\n/confirm ")
	command = "/confirm " + command
	if found && telegramConfirmCommand.MatchString(command) {
		code := strings.TrimPrefix(command, "/confirm ")
		if s.telegramPendingCode(bot, m.From.ID, code) {
			if err := t.Send(ctx, m.Chat.ID, summary); err != nil {
				return err
			}
			language := s.telegramLanguage(ctx, bot, m)
			return t.Call(ctx, "sendMessage", map[string]any{
				"chat_id": m.Chat.ID, "text": command,
				"reply_markup": map[string]any{"inline_keyboard": [][]map[string]string{{{"text": telegramText(language, "Confirm"), "callback_data": command}, {"text": telegramText(language, "Deny"), "callback_data": "/deny " + code}}}},
			}, nil)
		}
	}
	return t.Send(ctx, m.Chat.ID, reply)
}

func (s *Server) telegramMessage(ctx context.Context, bot string, cfg ai.Config, t ai.Telegram, m ai.TelegramMessage) (string, error) {
	return s.telegramMessageWithPreview(ctx, bot, cfg, t, m, nil)
}

func (s *Server) telegramMessageWithPreview(ctx context.Context, bot string, cfg ai.Config, t ai.Telegram, m ai.TelegramMessage, preview **ruleDraftResponse) (string, error) {
	trigger := "telegram_text"
	if m.Voice != nil {
		trigger = "telegram_voice"
	}
	ctx = withGPUTrigger(ctx, trigger)
	if m.Chat.Type != "private" || m.From.Bot || m.From.ID != m.Chat.ID {
		return "", nil
	}
	key := "telegram.binding." + bot + "." + strconv.FormatInt(m.From.ID, 10)
	language := s.telegramLanguage(ctx, bot, m)
	text := strings.TrimSpace(m.Text)
	if m.Voice == nil && strings.HasPrefix(text, "/light ") {
		text = strings.TrimSpace(strings.TrimPrefix(text, "/light "))
		ctx = ai.WithLightFallback(ctx)
	} else if m.Voice == nil && strings.HasPrefix(text, "/heavy ") {
		text = strings.TrimSpace(strings.TrimPrefix(text, "/heavy "))
		ctx = ai.WithReasoning(ctx, ai.Reasoning{Tier: "heavy", TierRequested: true})
	}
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
		scopePrefix := "telegram:" + bot + ":" + strconv.FormatInt(m.From.ID, 10) + ":"
		s.workflow.clearTelegramHistory(func(scope string, _ *telegramConversation) bool {
			return strings.HasPrefix(scope, scopePrefix)
		})
		s.st.Audit(ctx, link.UserID, "telegram.link", strconv.FormatInt(m.From.ID, 10), "")
		return telegramText(language, "Account linked. Send a question or voice message. Low-security inputs run directly; Medium requires /confirm CODE; High blocks AI control. /unlink removes this connection."), nil
	}
	raw, err := s.st.Setting(ctx, key)
	if err != nil {
		return "", err
	}
	if raw == "" {
		return telegramText(language, "Link your account first: create a Telegram link code inside IAUT, then send /link CODE here."), nil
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
		scopePrefix := "telegram:" + bot + ":" + strconv.FormatInt(m.From.ID, 10) + ":"
		s.workflow.clearTelegramHistory(func(scope string, _ *telegramConversation) bool {
			return strings.HasPrefix(scope, scopePrefix)
		})
		return telegramText(language, "Account unlinked."), nil
	}
	if text == "/clear" {
		scope := "telegram:" + bot + ":" + strconv.FormatInt(m.From.ID, 10) + ":" + binding.Generation
		s.workflow.clearTelegramHistory(func(candidate string, conversation *telegramConversation) bool {
			return candidate == scope && conversation.UserID == binding.UserID
		})
		s.workflow.mu.Lock()
		for key, pending := range s.workflow.pending {
			if pending.Scope == scope && pending.UserID == binding.UserID {
				delete(s.workflow.pending, key)
			}
		}
		s.workflow.mu.Unlock()
		return telegramText(language, "Conversation cleared."), nil
	}
	if text == "/start" || text == "/help" {
		return telegramText(language, "Ask about devices, or request a change. Low-security inputs run directly. If any input is Medium, confirm or deny the whole action within 2 minutes using the buttons or /confirm CODE and /deny CODE. High-security inputs block the whole action. Admins can request automation drafts; use /save CODE to save disabled, or confirm an eligible rule with /confirm CODE or voice: confirm automation CODE. Conversation context expires after the configured inactivity window; /clear forgets it and cancels pending confirmations. /unlink disconnects your account."), nil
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
		text, err = s.speechModel(cfg).Transcribe(ctx, cfg.Messaging.TranscriptionURL, cfg.Messaging.TranscriptionModel, audio)
		if err != nil {
			return "", err
		}
		if strings.HasPrefix(strings.TrimSpace(text), "/") {
			return "", errors.New("send confirmation commands as text, not audio")
		}
	}
	confirm := ""
	scope := "telegram:" + bot + ":" + strconv.FormatInt(m.From.ID, 10) + ":" + binding.Generation
	if m.Voice == nil && strings.HasPrefix(text, "/deny ") {
		code := strings.TrimSpace(strings.TrimPrefix(text, "/deny "))
		s.workflow.mu.Lock()
		for key, pending := range s.workflow.pending {
			if pending.UserID == binding.UserID && pending.Scope == scope && pending.TelegramCode != "" && pending.TelegramCode == code && time.Now().Before(pending.Until) {
				delete(s.workflow.pending, key)
				s.workflow.mu.Unlock()
				reply := telegramText(language, "Request denied. No device commands were sent.")
				if access, err := s.telegramAccessFingerprint(ctx, binding.UserID); err == nil {
					s.rememberTelegramConversation(ctx, binding.UserID, scope, cfg, access, "The user denied the pending request.", reply)
				}
				return reply, nil
			}
		}
		s.workflow.mu.Unlock()
		return "", errors.New("confirmation is invalid or expired")
	}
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
		s.workflow.mu.Lock()
		for _, pending := range s.workflow.pending {
			if pending.UserID == binding.UserID && pending.Scope == scope && pending.TelegramCode != "" && pending.TelegramCode == confirm {
				confirm = pending.TelegramSecret
				break
			}
		}
		s.workflow.mu.Unlock()
		text = ""
	}
	if m.Voice == nil && strings.HasPrefix(text, "/save ") {
		confirm = strings.TrimSpace(strings.TrimPrefix(text, "/save "))
		text = ""
		ctx = context.WithValue(ctx, saveRuleKey{}, true)
	}
	storedLanguage, err := s.st.Setting(ctx, telegramLanguageKey(bot, m.From.ID))
	if err != nil {
		return "", err
	}
	if validChatLanguage(storedLanguage) || m.From.LanguageCode != "" {
		ctx = context.WithValue(ctx, chatLanguageKey{}, language)
	}
	conversationMessage := strings.TrimSpace(text) != "" && !strings.HasPrefix(strings.TrimSpace(text), "/")
	var access string
	if conversationMessage || confirm != "" {
		access, err = s.telegramAccessFingerprint(ctx, binding.UserID)
		if err != nil {
			return "", errors.New("could not check conversation permissions")
		}
	}
	if confirm == "" && conversationMessage {
		ctx = context.WithValue(ctx, telegramHistoryKey{}, s.workflow.telegramContext(binding.UserID, scope, cfg, access))
	}
	result, err := s.runAI(ctx, binding.UserID, scope, text, confirm)
	if err != nil {
		if errors.Is(err, ai.ErrHeavyUnavailable) {
			return "", fmt.Errorf("%w. To approve light reasoning for this task, resend it as /light <task>. Device approvals remain separate", err)
		}
		if errors.Is(err, ai.ErrReasoningConsent) {
			return "", fmt.Errorf("%w. Use web chat to review and approve external-provider access", err)
		}
		return "", err
	}
	if conversationMessage || confirm != "" {
		message := text
		if confirm != "" {
			message = "The user explicitly confirmed or saved the pending request."
		}
		historyReply := result.Reply
		if result.Confirmation != "" && len(result.Actions) != 0 {
			actions, _ := json.Marshal(result.Actions)
			historyReply += "\nPending device proposal (not executed): " + string(actions)
		}
		if result.RuleDraft != nil {
			draftLanguage := language
			if validChatLanguage(result.Language) {
				draftLanguage = result.Language
			}
			historyReply += "\n" + describeRuleDraft(draftLanguage, *result.RuleDraft)
		}
		s.rememberTelegramConversation(ctx, binding.UserID, scope, cfg, access, message, historyReply)
	}
	if validChatLanguage(result.Language) {
		language = result.Language
		_ = s.st.SetSetting(ctx, telegramLanguageKey(bot, m.From.ID), language)
	}
	reply := result.Reply
	if len(result.Actions) > 0 && result.Confirmation == "" {
		first, rest, found := strings.Cut(reply, "\n")
		reply = telegramText(language, first)
		if found {
			reply += "\n" + rest
		}
	}
	for _, prefix := range []string{"Automation activated: ", "Automation saved disabled for review in the editor: "} {
		if strings.HasPrefix(reply, prefix) {
			reply = telegramText(language, prefix) + strings.TrimPrefix(reply, prefix)
			break
		}
	}
	if result.RuleDraft != nil {
		if preview != nil {
			*preview = result.RuleDraft
		}
		reply += "\n\n" + describeRuleDraft(language, *result.RuleDraft)
		if result.RuleBlocked != "" {
			reply += "\n" + telegramText(language, "Cannot activate from chat: ") + telegramText(language, result.RuleBlocked)
		}
		reply += "\n" + fmt.Sprintf(telegramText(language, "To save disabled for review in the automation editor, send /save %s within 2 minutes. If later enabled manually, it becomes a normal rule with kernel authority."), result.SaveConfirmation)
	}
	if result.Confirmation != "" {
		if result.RuleDraft != nil {
			reply += "\n" + fmt.Sprintf(telegramText(language, "To activate within 2 minutes, send /confirm %s or say: confirm automation %s"), result.Confirmation, result.Confirmation)
		} else {
			code, err := s.telegramConfirmationCode(ctx, bot, m.From.ID, binding.UserID, scope, result.Confirmation)
			if err != nil {
				return "", err
			}
			reply, err = s.describeTelegramActions(ctx, code, language, result.Actions)
			if err != nil {
				return "", err
			}
			reply += "\n/confirm " + code
		}
	}
	return reply, nil
}

func (s *Server) telegramConfirmationCode(ctx context.Context, bot string, chatID int64, userID, scope, secret string) (string, error) {
	s.workflow.mu.Lock()
	defer s.workflow.mu.Unlock()
	hash := auth.HashSecret(secret)
	pending, ok := s.workflow.pending[hash]
	if !ok || pending.UserID != userID || pending.Scope != scope {
		return "", errors.New("confirmation is invalid or expired")
	}
	key := "telegram.confirmation." + bot + "." + strconv.FormatInt(chatID, 10)
	raw, err := s.st.Setting(ctx, key)
	if err != nil {
		return "", err
	}
	var number uint64
	if raw != "" {
		number, err = strconv.ParseUint(raw, 10, 64)
		if err != nil || number >= 9999999 {
			return "", errors.New("stored Telegram confirmation number is invalid")
		}
	}
	code := strconv.FormatUint(number+1, 10)
	if err := s.st.SetSetting(ctx, key, code); err != nil {
		return "", err
	}
	pending.TelegramCode, pending.TelegramSecret = code, secret
	s.workflow.pending[hash] = pending
	return code, nil
}

func telegramDisplay(value string) string {
	if value == "" || strings.TrimSpace(value) != value || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return strconv.Quote(value)
	}
	return value
}

func (s *Server) describeTelegramActions(ctx context.Context, code, language string, actions []aiAction) (string, error) {
	zones, err := s.st.DeviceZones(ctx)
	if err != nil {
		return "", err
	}
	zoneNames, err := s.st.ListZones(ctx)
	if err != nil {
		return "", err
	}
	names := make(map[string]string, len(zoneNames))
	for _, zone := range zoneNames {
		names[zone.ID] = zone.Name
	}
	var out strings.Builder
	fmt.Fprintf(&out, telegramText(language, "Request %s. Confirm all changes within 2 minutes:"), code)
	allDevices := s.hub.List()
	for _, action := range actions {
		device, ok := s.hub.Get(action.Device)
		if !ok {
			return "", errors.New("device is unavailable")
		}
		name := device.Name
		if name == "" {
			name = device.Key
		}
		zone := names[zones[device.Key]]
		if zone == "" {
			zone = telegramText(language, "Unassigned")
		}
		driver := device.DriverID
		if driver == "" {
			driver, _, _ = strings.Cut(device.Key, "/")
		}
		for _, other := range allDevices {
			otherDriver := other.DriverID
			if otherDriver == "" {
				otherDriver, _, _ = strings.Cut(other.Key, "/")
			}
			if other.Key != device.Key && other.Name == device.Name && zones[other.Key] == zones[device.Key] && otherDriver == driver {
				name += " (" + device.Key + ")"
				break
			}
		}
		input := action.IO
		for _, io := range device.IOs {
			if io.ID == action.IO && io.Name != "" {
				input = io.Name
				break
			}
		}
		for _, io := range device.IOs {
			otherName := io.Name
			if otherName == "" {
				otherName = io.ID
			}
			if io.ID != action.IO && otherName == input {
				input += " (" + action.IO + ")"
				break
			}
		}
		fmt.Fprintf(&out, "\n%s | %s | %s\n%s: %s", telegramDisplay(name), telegramDisplay(zone), telegramDisplay(driver), telegramDisplay(input), telegramDisplay(action.Value))
	}
	return out.String(), nil
}

func describeRuleDraft(language string, d ruleDraftResponse) string {
	var out strings.Builder
	fmt.Fprintf(&out, telegramText(language, "Automation draft: %s\n"), d.Name)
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
	out.WriteString(telegramText(language, "Preview only; nothing is saved or enabled yet."))
	return out.String()
}
