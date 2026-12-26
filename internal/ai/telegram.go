package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
)

type Telegram struct {
	Token  string
	Base   string
	Client *http.Client
}
type TelegramMessage struct {
	ID   int64  `json:"message_id"`
	Date int64  `json:"date"`
	Text string `json:"text"`
	Chat struct {
		ID   int64  `json:"id"`
		Type string `json:"type"`
	} `json:"chat"`
	From struct {
		ID           int64  `json:"id"`
		Bot          bool   `json:"is_bot"`
		LanguageCode string `json:"language_code"`
	} `json:"from"`
	Voice *struct {
		FileID   string `json:"file_id"`
		Size     int64  `json:"file_size"`
		Duration int    `json:"duration"`
	} `json:"voice"`
}
type TelegramUpdate struct {
	ID            int64             `json:"update_id"`
	Message       *TelegramMessage  `json:"message"`
	CallbackQuery *TelegramCallback `json:"callback_query"`
}
type TelegramCallback struct {
	ID   string `json:"id"`
	Data string `json:"data"`
	From struct {
		ID           int64  `json:"id"`
		Bot          bool   `json:"is_bot"`
		LanguageCode string `json:"language_code"`
	} `json:"from"`
	Message *TelegramMessage `json:"message"`
}

func (t Telegram) base() string {
	if t.Base != "" {
		return t.Base
	}
	return "https://api.telegram.org"
}
func (t Telegram) client() *http.Client {
	if t.Client != nil {
		return t.Client
	}
	return &http.Client{Timeout: 35 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
}
func (t Telegram) Call(ctx context.Context, method string, in, out any) error {
	b, err := json.Marshal(in)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", t.base()+"/bot"+t.Token+"/"+method, bytes.NewReader(b))
	if err != nil {
		return errors.New("invalid Telegram configuration")
	}
	req.Header.Set("Content-Type", "application/json")
	return t.do(req, out)
}
func (t Telegram) do(req *http.Request, out any) error {
	res, err := t.client().Do(req)
	if err != nil {
		return errors.New("Telegram request failed or timed out")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("Telegram returned HTTP %d", res.StatusCode)
	}
	var envelope struct {
		OK     bool            `json:"ok"`
		Result json.RawMessage `json:"result"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&envelope); err != nil {
		return errors.New("invalid Telegram response")
	}
	if !envelope.OK {
		return errors.New("Telegram rejected the request")
	}
	if out != nil {
		return json.Unmarshal(envelope.Result, out)
	}
	return nil
}
func (t Telegram) SendPhoto(ctx context.Context, chatID int64, photo []byte) error {
	if len(photo) == 0 || len(photo) > 10<<20 {
		return errors.New("Telegram photo is empty or exceeds 10 MiB")
	}
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	if err := form.WriteField("chat_id", strconv.FormatInt(chatID, 10)); err != nil {
		return err
	}
	file, err := form.CreateFormFile("photo", "rule.png")
	if err != nil {
		return err
	}
	if _, err := file.Write(photo); err != nil {
		return err
	}
	if err := form.Close(); err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, t.base()+"/bot"+t.Token+"/sendPhoto", &body)
	if err != nil {
		return errors.New("invalid Telegram configuration")
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	return t.do(req, nil)
}
func (t Telegram) Send(ctx context.Context, chatID int64, text string) error {
	runes := []rune(text)
	for len(runes) > 0 {
		units, end := 0, 0
		for end < len(runes) {
			size := utf16.RuneLen(runes[end])
			if units+size > 3900 {
				break
			}
			units += size
			end++
		}
		if err := t.Call(ctx, "sendMessage", map[string]any{"chat_id": chatID, "text": string(runes[:end])}, nil); err != nil {
			return err
		}
		runes = runes[end:]
	}
	return nil
}
func (t Telegram) Voice(ctx context.Context, fileID string) ([]byte, error) {
	var file struct {
		Path string `json:"file_path"`
		Size int64  `json:"file_size"`
	}
	if err := t.Call(ctx, "getFile", map[string]string{"file_id": fileID}, &file); err != nil {
		return nil, err
	}
	if file.Size > 10<<20 || file.Path == "" || strings.Contains(file.Path, "..") || strings.HasPrefix(file.Path, "/") {
		return nil, errors.New("voice file is too large or invalid")
	}
	req, err := http.NewRequestWithContext(ctx, "GET", t.base()+"/file/bot"+t.Token+"/"+file.Path, nil)
	if err != nil {
		return nil, errors.New("invalid voice download path")
	}
	res, err := t.client().Do(req)
	if err != nil {
		return nil, errors.New("voice download failed")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("voice download returned HTTP %d", res.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, (10<<20)+1))
	if err != nil {
		return nil, err
	}
	if len(b) > 10<<20 {
		return nil, errors.New("voice file exceeds 10 MiB")
	}
	return b, nil
}

// CheckTranscription uses the service's model listing without uploading audio.
func CheckTranscription(ctx context.Context, endpoint, model string) error {
	return (Model{}).CheckTranscription(ctx, endpoint, model)
}

func (m Model) CheckTranscription(ctx context.Context, endpoint, model string) error {
	if strings.TrimSpace(endpoint) == "" || strings.TrimSpace(model) == "" {
		return errors.New("save a transcription endpoint and model first")
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil {
		return errors.New("invalid transcription endpoint")
	}
	if !strings.HasSuffix(u.Path, "/audio/transcriptions") || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("health check requires an endpoint ending in /audio/transcriptions without query parameters")
	}
	u.Path = strings.TrimSuffix(u.Path, "/audio/transcriptions")
	u.RawPath = ""
	return m.Check(ctx, Config{Mode: ModeExternal, Provider: Provider{Endpoint: u.String(), Model: model, APIKey: m.TranscriptionKey}})
}

// Transcribe calls an administrator-configured local OpenAI-compatible transcription service.
func Transcribe(ctx context.Context, endpoint, model string, audio []byte) (string, error) {
	return (Model{}).Transcribe(ctx, endpoint, model, audio)
}

func (m Model) Transcribe(ctx context.Context, endpoint, model string, audio []byte) (text string, err error) {
	out, err := m.transcribeAudio(ctx, endpoint, model, "voice.ogg", audio, false)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(out.Text) == "" || len(out.Text) > 4000 {
		return "", errors.New("transcription was empty or exceeds 4000 characters")
	}
	return out.Text, nil
}

type TranscriptSegment struct {
	Start float64 `json:"start"`
	End   float64 `json:"end"`
	Text  string  `json:"text"`
}

type transcriptResponse struct {
	Text     string              `json:"text"`
	Segments []TranscriptSegment `json:"segments"`
}

func (m Model) TranscribeSegments(ctx context.Context, endpoint, model string, audio []byte) ([]TranscriptSegment, error) {
	out, err := m.transcribeAudio(ctx, endpoint, model, "walkthrough.wav", audio, true)
	if err != nil {
		return nil, err
	}
	if len(out.Segments) == 0 && strings.TrimSpace(out.Text) != "" {
		return nil, errors.New("transcription service did not return timestamped segments")
	}
	return out.Segments, nil
}

func (m Model) transcribeAudio(ctx context.Context, endpoint, model, filename string, audio []byte, timestamps bool) (out transcriptResponse, err error) {
	if endpoint == "" {
		return out, errors.New("voice input is not configured; send text or configure a local transcription endpoint")
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return out, errors.New("invalid transcription endpoint")
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", path.Base(filename))
	if err != nil {
		return out, err
	}
	if _, err := part.Write(audio); err != nil {
		return out, err
	}
	if err := writer.WriteField("model", model); err != nil {
		return out, err
	}
	if timestamps {
		if err := writer.WriteField("response_format", "verbose_json"); err != nil {
			return out, err
		}
		if err := writer.WriteField("timestamp_granularities[]", "segment"); err != nil {
			return out, err
		}
	}
	if err := writer.Close(); err != nil {
		return out, err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", endpoint, &body)
	if err != nil {
		return out, err
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	if m.TranscriptionKey != "" {
		req.Header.Set("Authorization", "Bearer "+m.TranscriptionKey)
	}
	finish := m.observe(ctx, "whisper", model)
	defer func() { finish(err) }()
	client := &http.Client{Timeout: 90 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return out, errors.New("transcription service is unreachable or timed out")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return out, fmt.Errorf("transcription returned HTTP %d", res.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&out); err != nil {
		return out, errors.New("invalid transcription response")
	}
	return out, nil
}
