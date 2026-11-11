package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestTelegramAndVoiceTranscription(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/bottest/getFile":
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": map[string]any{"file_path": "voice/test.ogg", "file_size": 4}})
		case "/file/bottest/voice/test.ogg":
			w.Write([]byte("OggS"))
		case "/transcribe":
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Error(err)
			}
			f, _, err := r.FormFile("file")
			if err != nil {
				t.Error(err)
			} else {
				f.Close()
			}
			if r.FormValue("model") != "whisper" {
				t.Error("missing model")
			}
			json.NewEncoder(w).Encode(map[string]string{"text": "Is the light on?"})
		case "/bottest/sendMessage":
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": map[string]int{"message_id": 1}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()
	bot := Telegram{Token: "test", Base: ts.URL}
	audio, err := bot.Voice(context.Background(), "file-id")
	if err != nil || string(audio) != "OggS" {
		t.Fatal(err)
	}
	text, err := Transcribe(context.Background(), ts.URL+"/transcribe", "whisper", audio)
	if err != nil || text != "Is the light on?" {
		t.Fatalf("%s %v", text, err)
	}
	if err := bot.Send(context.Background(), 123, text); err != nil {
		t.Fatal(err)
	}
	if _, err := Transcribe(context.Background(), "", "", audio); err == nil {
		t.Fatal("unconfigured voice accepted")
	}
}

func TestTelegramErrorsDoNotExposeBotToken(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "secret-token", 401) }))
	defer ts.Close()
	err := (Telegram{Token: "secret-token", Base: ts.URL}).Call(context.Background(), "getUpdates", nil, nil)
	if err == nil || err.Error() != "Telegram returned HTTP 401" {
		t.Fatal(err)
	}

}

func TestTelegramLongRepliesKeepConfirmation(t *testing.T) {
	parts := []string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Text string `json:"text"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if len(utf16.Encode([]rune(body.Text))) > 4096 {
			t.Error("Telegram UTF-16 limit exceeded")
		}
		parts = append(parts, body.Text)
		json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}))
	defer server.Close()
	message := strings.Repeat("\U0001f600", 5000) + "\n/confirm one-time"
	if err := (Telegram{Token: "test", Base: server.URL}).Send(context.Background(), 123, message); err != nil {
		t.Fatal(err)
	}
	if len(parts) < 2 || strings.Join(parts, "") != message {
		t.Fatal("reply or confirmation was truncated")
	}
}
