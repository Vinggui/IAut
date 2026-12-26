package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestTelegramSendPhoto(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/bottest/sendPhoto" {
			t.Errorf("unexpected endpoint: %s", r.URL.Path)
		}
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Fatal(err)
		}
		if r.FormValue("chat_id") != "123" {
			t.Error("wrong chat")
		}
		photo, header, err := r.FormFile("photo")
		if err != nil {
			t.Fatal(err)
		}
		defer photo.Close()
		data, err := io.ReadAll(photo)
		if err != nil || string(data) != "test png" || header.Filename != "rule.png" {
			t.Fatalf("photo: %q, %v, %v", data, header, err)
		}
		json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": map[string]int{"message_id": 1}})
	}))
	defer server.Close()
	if err := (Telegram{Token: "test", Base: server.URL}).SendPhoto(context.Background(), 123, []byte("test png")); err != nil {
		t.Fatal(err)
	}
}

func TestTranscribeTimestampedSegments(t *testing.T) {
	reply := `{"text":"lamp by door","segments":[{"start":1,"end":2,"text":"lamp by door"}]}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Error(err)
		}
		if r.FormValue("response_format") != "verbose_json" || r.FormValue("timestamp_granularities[]") != "segment" {
			t.Error("missing timestamp request")
		}
		file, header, err := r.FormFile("file")
		if err != nil {
			t.Error(err)
		} else {
			defer file.Close()
			if header.Filename != "walkthrough.wav" {
				t.Error("wrong audio format")
			}
		}
		w.Write([]byte(reply))
	}))
	defer server.Close()
	segments, err := (Model{}).TranscribeSegments(context.Background(), server.URL, "small", []byte("wave"))
	if err != nil || len(segments) != 1 || segments[0].Start != 1 || segments[0].End != 2 {
		t.Fatalf("segments: %v %v", segments, err)
	}
	reply = `{"text":"lamp by door"}`
	if _, err := (Model{}).TranscribeSegments(context.Background(), server.URL, "small", []byte("wave")); err == nil {
		t.Fatal("silently accepted missing timestamps")
	}
	reply = `{"text":"","segments":[]}`
	if _, err := (Model{}).TranscribeSegments(context.Background(), server.URL, "small", []byte("wave")); err != nil {
		t.Fatalf("silence rejected: %v", err)
	}
}
func TestTelegramSendPhotoRejectsInvalidUpload(t *testing.T) {
	bot := Telegram{Token: "secret-token", Base: "http://127.0.0.1:1"}
	for _, data := range [][]byte{nil, make([]byte, (10<<20)+1)} {
		if err := bot.SendPhoto(context.Background(), 123, data); err == nil {
			t.Fatal("invalid photo accepted")
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "secret-token", http.StatusUnauthorized)
	}))
	defer server.Close()
	bot.Base = server.URL
	if err := bot.SendPhoto(context.Background(), 123, []byte("png")); err == nil || strings.Contains(err.Error(), bot.Token) {
		t.Fatalf("unsafe photo upload error: %v", err)
	}
}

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
