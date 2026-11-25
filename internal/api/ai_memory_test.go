package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/store"
)

func TestAIMemorySharedAcrossChannelsAndControlledPerAccount(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	var prompt string
	content := `{"reply":"Ready","language":"en","actions":[],"personalization":{"name":"Sam","responseStyle":"concise","topic":"lighting"}}`
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			return
		}
		prompt = request.Messages[0].Content
		_ = json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": content}})
	}))
	defer model.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	e := testEnv(t, s)
	admin := e.adminToken()
	userID := e.expect(200, "GET", "/api/v1/me", admin, nil)["user"].(map[string]any)["id"].(string)
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{"mode": "local", "autonomy": "query", "local": map[string]string{"endpoint": model.URL, "model": "test"}, "messaging": map[string]any{"telegramEnabled": true, "telegramToken": "test"}})
	e.expect(401, "GET", "/api/v1/me/ai-memory", "", nil)
	if state := e.expect(200, "GET", "/api/v1/me/ai-memory", admin, nil); state["enabled"] != true || len(state) != 1 {
		t.Fatalf("unexpected memory state: %v", state)
	}
	response := e.expect(200, "POST", "/api/v1/ai/chat", admin, map[string]string{"message": "Call me Sam and keep replies concise"})
	if response["personalization"] != nil || response["reply"] != "Ready" {
		t.Fatalf("memory exposed in response: %v", response)
	}
	memory, err := st.GetAIMemory(ctx, userID)
	if err != nil || !strings.Contains(memory.Data, `"name":"Sam"`) || !strings.Contains(memory.Data, `"topicHoursUtc"`) {
		t.Fatalf("preferences not learned: %+v %v", memory, err)
	}
	bot := auth.HashSecret("test")
	binding, _ := json.Marshal(savedBotBinding{botBinding: botBinding{UserID: userID, ChatID: 123}})
	if err := st.SetSetting(ctx, "telegram.binding."+bot+".123", string(binding)); err != nil {
		t.Fatal(err)
	}
	cfg, _ := s.loadAI(ctx)
	content = `{"reply":"Ready","language":"en","actions":[],"personalization":{"tone":"casual","topic":"climate"}}`
	if _, err := s.telegramMessage(ctx, bot, cfg, ai.Telegram{}, privateMessage("Use a casual tone")); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(prompt, `"name":"Sam"`) || !strings.Contains(prompt, `"responseStyle":"concise"`) {
		t.Fatalf("web preferences missing from Telegram: %s", prompt)
	}
	content = `{"reply":"Ready","language":"en","actions":[]}`
	e.expect(200, "POST", "/api/v1/ai/chat", admin, map[string]string{"message": "hello"})
	if !strings.Contains(prompt, `"tone":"casual"`) {
		t.Fatal("Telegram preferences missing from web chat")
	}
	e.expect(201, "POST", "/api/v1/users", admin, map[string]string{"name": "kid", "password": "password1", "role": "user"})
	kid := e.expect(200, "POST", "/api/v1/auth/login", "", map[string]string{"name": "kid", "password": "password1"})["token"].(string)
	e.expect(200, "POST", "/api/v1/ai/chat", kid, map[string]string{"message": "hello"})
	if strings.Contains(prompt, `"name":"Sam"`) || strings.Contains(prompt, `"tone":"casual"`) {
		t.Fatal("memory leaked between accounts")
	}
	beforeDisable, _ := st.GetAIMemory(ctx, userID)
	e.expect(200, "PUT", "/api/v1/me/ai-memory", admin, map[string]bool{"enabled": false})
	content = `{"reply":"Ready","language":"en","actions":[],"personalization":{"name":"New","topic":"status"}}`
	e.expect(200, "POST", "/api/v1/ai/chat", admin, map[string]string{"message": "call me New"})
	if strings.Contains(prompt, "Personalization profile (JSON):") {
		t.Fatal("disabled profile was sent to the model")
	}
	disabled, _ := st.GetAIMemory(ctx, userID)
	if disabled.Data != beforeDisable.Data || strings.Contains(disabled.Data, `"name":"New"`) {
		t.Fatal("disabled memory changed")
	}
	e.expect(204, "DELETE", "/api/v1/me/ai-memory", admin, nil)
	disabled, _ = st.GetAIMemory(ctx, userID)
	if disabled.Enabled || disabled.Data != "" {
		t.Fatalf("clear did not preserve disabled state: %+v", disabled)
	}
	e.expect(400, "PUT", "/api/v1/me/ai-memory", admin, map[string]any{})
}

func TestAIMemoryClearDuringInference(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	started, release := make(chan struct{}), make(chan struct{})
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		_ = json.NewEncoder(w).Encode(map[string]any{"message": map[string]string{"content": `{"reply":"Ready","actions":[],"personalization":{"name":"Sam","topic":"status"}}`}})
	}))
	defer model.Close()
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	e := testEnv(t, s)
	admin := e.adminToken()
	userID := e.expect(200, "GET", "/api/v1/me", admin, nil)["user"].(map[string]any)["id"].(string)
	e.expect(200, "PUT", "/api/v1/ai/config", admin, map[string]any{"mode": "local", "autonomy": "query", "local": map[string]string{"endpoint": model.URL, "model": "test"}})
	done := make(chan int, 1)
	go func() {
		status, _, _ := e.do("POST", "/api/v1/ai/chat", admin, map[string]string{"message": "Call me Sam"})
		done <- status
	}()
	<-started
	e.expect(204, "DELETE", "/api/v1/me/ai-memory", admin, nil)
	close(release)
	if status := <-done; status != 200 {
		t.Fatalf("chat returned %d", status)
	}
	memory, err := st.GetAIMemory(ctx, userID)
	if err != nil || memory.Data != "" {
		t.Fatalf("in-flight chat restored cleared memory: %+v %v", memory, err)
	}
}

func TestAIMemoryRejectsSensitiveOrUnboundedModelFields(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	user, err := st.CreateUser(ctx, "alice", "Alice", "unused", store.RoleUser)
	if err != nil {
		t.Fatal(err)
	}
	s := New(st, auth.New(st, auth.Config{}), fakeDrivers{})
	memory, _ := s.aiMemoryPrompt(ctx, user.ID)
	s.rememberAIPreferences(ctx, user.ID, "call me Secret and my password is secret", `{"personalization":{"name":"Secret","responseStyle":"secret","topic":"secret","other":"password"}}`, memory)
	got, err := st.GetAIMemory(ctx, user.ID)
	if err != nil || strings.Contains(strings.ToLower(got.Data), "secret") || strings.Contains(strings.ToLower(got.Data), "password") {
		t.Fatalf("sensitive content persisted: %+v %v", got, err)
	}
	if err := st.DeleteUser(ctx, user.ID); err != nil {
		t.Fatal(err)
	}
	got, err = st.GetAIMemory(ctx, user.ID)
	if err != nil || got.Data != "" {
		t.Fatalf("deleted account retained memory: %+v %v", got, err)
	}
}
