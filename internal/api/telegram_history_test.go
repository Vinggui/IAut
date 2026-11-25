package api

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/Vinggui/iaut/internal/ai"
)

func TestTelegramHistoryLimitsAndIsolation(t *testing.T) {
	workflow := &aiWorkflow{}
	defer workflow.clearTelegramHistory(func(string, *telegramConversation) bool { return true })
	exchanges := 6
	cfg := ai.Config{Mode: ai.ModeLocal, Local: ai.Endpoint{Endpoint: "http://model.test", Model: "test"}, Messaging: ai.Messaging{TelegramHistoryExchanges: &exchanges}}
	for index := 0; index < 8; index++ {
		workflow.rememberTelegram("alice", "telegram:bot:1:gen", cfg, "access", strings.Repeat("é", 1200), "answer")
	}
	history := workflow.telegramContext("alice", "telegram:bot:1:gen", cfg, "access")
	if len(history.Turns) != exchanges*2 || len(history.Turns[0].Text) > telegramHistoryTextBytes ||
		!utf8.ValidString(history.Turns[0].Text) || !strings.HasSuffix(history.Turns[0].Text, " [truncated]") {
		t.Fatalf("unbounded or invalid history: %+v", history)
	}
	if len(workflow.telegramContext("alice", "telegram:bot:2:gen", cfg, "access").Turns) != 0 ||
		len(workflow.telegramContext("alice", "telegram:other:1:gen", cfg, "access").Turns) != 0 ||
		len(workflow.telegramContext("alice", "telegram:bot:1:new", cfg, "access").Turns) != 0 {
		t.Fatal("conversation leaked across users or chats")
	}
	changed := cfg
	changed.Mode = ai.ModeExternal
	if history.Fingerprint == telegramConfigFingerprint(changed) {
		t.Fatal("conversation crossed AI configurations")
	}
	workflow.mu.Lock()
	conversation := workflow.telegramHistory["telegram:bot:1:gen"]
	conversation.Until = time.Now().Add(-time.Second)
	conversation.Timer.Reset(time.Millisecond)
	workflow.mu.Unlock()
	deadline := time.After(time.Second)
	ticker := time.NewTicker(time.Millisecond)
	defer ticker.Stop()
	for {
		workflow.mu.Lock()
		_, exists := workflow.telegramHistory["telegram:bot:1:gen"]
		workflow.mu.Unlock()
		if !exists {
			break
		}
		select {
		case <-deadline:
			t.Fatal("expired conversation remained in memory")
		case <-ticker.C:
		}
	}
	workflow.rememberTelegram("alice", "telegram:bot:1:gen", cfg, "access", "private", "private reply")
	if len(workflow.telegramContext("bob", "telegram:bot:1:gen", cfg, "access").Turns) != 0 {
		t.Fatal("history leaked to a different linked account")
	}
	workflow.rememberTelegram("alice", "telegram:bot:1:gen", cfg, "access", "private", "private reply")
	if len(workflow.telegramContext("alice", "telegram:bot:1:gen", cfg, "changed").Turns) != 0 {
		t.Fatal("history survived changed permissions")
	}
	workflow.rememberTelegram("alice", "telegram:bot:1:gen", cfg, "access", "private", "private reply")
	if len(workflow.telegramContext("alice", "telegram:bot:1:gen", changed, "access").Turns) != 0 {
		t.Fatal("history survived an AI configuration change")
	}
}

func TestTelegramHistoryBoundsChatCount(t *testing.T) {
	workflow := &aiWorkflow{}
	defer workflow.clearTelegramHistory(func(string, *telegramConversation) bool { return true })
	cfg := ai.Config{Mode: ai.ModeLocal}
	for index := 0; index < telegramHistoryChats+1; index++ {
		workflow.rememberTelegram("alice", fmt.Sprintf("telegram:bot:%d:gen", index), cfg, "access", "hello", "hi")
	}
	workflow.mu.Lock()
	count := len(workflow.telegramHistory)
	_, oldest := workflow.telegramHistory["telegram:bot:0:gen"]
	workflow.mu.Unlock()
	if count != telegramHistoryChats || oldest {
		t.Fatalf("history cap failed: %d conversations, oldest present=%v", count, oldest)
	}
}

func TestTelegramHistoryUsesConfiguredWindow(t *testing.T) {
	workflow := &aiWorkflow{}
	defer workflow.clearTelegramHistory(func(string, *telegramConversation) bool { return true })
	exchanges, hours := 200, 24
	cfg := ai.Config{Mode: ai.ModeLocal, Messaging: ai.Messaging{TelegramHistoryExchanges: &exchanges, TelegramHistoryHours: &hours}}
	before := time.Now()
	for index := 0; index < 201; index++ {
		workflow.rememberTelegram("alice", "telegram:bot:1:gen", cfg, "access", fmt.Sprintf("message %d", index), "reply")
	}
	history := workflow.telegramContext("alice", "telegram:bot:1:gen", cfg, "access")
	if len(history.Turns) != 400 || history.Turns[0].Text != "message 1" {
		t.Fatalf("expected the latest 200 exchanges, got %d turns", len(history.Turns))
	}
	workflow.mu.Lock()
	until := workflow.telegramHistory["telegram:bot:1:gen"].Until
	workflow.mu.Unlock()
	if until.Before(before.Add(24*time.Hour)) || until.After(time.Now().Add(24*time.Hour+time.Second)) {
		t.Fatalf("unexpected retention deadline: %s", until)
	}
}

func TestTelegramHistoryCapsPromptSize(t *testing.T) {
	workflow := &aiWorkflow{}
	defer workflow.clearTelegramHistory(func(string, *telegramConversation) bool { return true })
	cfg := ai.Config{Mode: ai.ModeLocal}
	for index := 0; index < 100; index++ {
		workflow.rememberTelegram("alice", "telegram:bot:1:gen", cfg, "access", strings.Repeat("\x01", 2000), "reply")
	}
	history := workflow.telegramContext("alice", "telegram:bot:1:gen", cfg, "access")
	raw, err := json.Marshal(history.Turns)
	if err != nil || len(raw) > telegramHistoryMaxBytes || len(history.Turns)%2 != 0 || len(history.Turns) == 0 {
		t.Fatalf("history exceeded size limit or split an exchange: %d bytes, %d turns, %v", len(raw), len(history.Turns), err)
	}
}

func TestTelegramHistoryConcurrentAccess(t *testing.T) {
	workflow := &aiWorkflow{}
	defer workflow.clearTelegramHistory(func(string, *telegramConversation) bool { return true })
	cfg := ai.Config{Mode: ai.ModeLocal}
	var workers sync.WaitGroup
	for index := 0; index < 12; index++ {
		workers.Add(1)
		go func(index int) {
			defer workers.Done()
			scope := fmt.Sprintf("telegram:bot:%d:gen", index%3)
			for turn := 0; turn < 30; turn++ {
				workflow.rememberTelegram("alice", scope, cfg, "access", "hello", "hi")
				workflow.telegramContext("alice", scope, cfg, "access")
				if turn%5 == 0 {
					workflow.clearTelegramHistory(func(candidate string, _ *telegramConversation) bool { return candidate == scope })
				}
			}
		}(index)
	}
	workers.Wait()
}
