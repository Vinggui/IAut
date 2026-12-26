package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
)

type houseNarrationChunk struct {
	Segments []ai.TranscriptSegment `json:"segments"`
	Next     int                    `json:"next"`
	Done     bool                   `json:"done"`
}

const houseVideoFormats = "mov,matroska,webm,avi,mpeg,mpegts,ogg,flv,asf"

// Each request processes at most 30 seconds, keeping transcription below proxy timeouts.
func (s *Server) houseNarration(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	var in struct {
		Start int `json:"start"`
	}
	if !decode(w, r, &in) {
		return
	}
	id := r.PathValue("id")
	if !validMediaID(id) || in.Start < 0 || in.Start >= 14400 || in.Start%30 != 0 {
		fail(w, 400, "invalid narration chunk")
		return
	}
	if !s.mediaDir(w) {
		return
	}
	dir := filepath.Join(s.houseMediaDir, id)
	cache := filepath.Join(dir, fmt.Sprintf("narration-%d.json", in.Start))
	s.houseMediaMu.Lock()
	data, err := os.ReadFile(filepath.Join(dir, "metadata.json"))
	var media houseMedia
	if err == nil {
		err = json.Unmarshal(data, &media)
	}
	cached, cacheErr := os.ReadFile(cache)
	s.houseMediaMu.Unlock()
	if err != nil || media.ID != id || media.Kind != "video" {
		fail(w, 404, "house video not found")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if cacheErr == nil {
		var result houseNarrationChunk
		if json.Unmarshal(cached, &result) != nil {
			fail(w, 500, "saved narration metadata is invalid")
			return
		}
		write(w, 200, result)
		return
	}
	if !os.IsNotExist(cacheErr) {
		fail(w, 500, "could not read narration metadata")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	content := filepath.Join(dir, "content")
	probe, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe",
		"-format_whitelist", houseVideoFormats, "-show_entries", "format=duration:stream=codec_type", "-of", "json", content).Output()
	if err != nil {
		slog.Warn("house narration failed", "operation", "probe", "error", err)
		fail(w, 502, "could not inspect video audio; ffprobe must be installed and the video readable")
		return
	}
	var info struct {
		Format struct {
			Duration string `json:"duration"`
		} `json:"format"`
		Streams []struct {
			Type string `json:"codec_type"`
		} `json:"streams"`
	}
	if json.Unmarshal(probe, &info) != nil {
		fail(w, 502, "invalid video audio metadata")
		return
	}
	duration, err := strconv.ParseFloat(info.Format.Duration, 64)
	if err != nil {
		duration, err = housePacketDuration(ctx, content)
	}
	if err != nil || !inRange(duration, 0.01, 14400) {
		fail(w, 400, "video narration requires a finite duration of at most four hours")
		return
	}
	hasAudio := false
	for _, stream := range info.Streams {
		hasAudio = hasAudio || stream.Type == "audio"
	}
	result := houseNarrationChunk{Segments: []ai.TranscriptSegment{}, Next: in.Start + 30,
		Done: !hasAudio || float64(in.Start+30) >= duration}
	if hasAudio && float64(in.Start) < duration {
		cfg, err := s.loadAI(ctx)
		if err != nil {
			fail(w, 500, "could not load transcription settings")
			return
		}
		if cfg.Messaging.TranscriptionURL == "" {
			fail(w, 409, "video contains audio; configure a local Whisper transcription service before processing it")
			return
		}
		select {
		case s.aiSlots <- struct{}{}:
			defer func() { <-s.aiSlots }()
		default:
			fail(w, 429, "AI is busy; try again")
			return
		}
		audio, err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe",
			"-format_whitelist", houseVideoFormats, "-ss", strconv.Itoa(in.Start), "-i", content, "-t", "30", "-map", "0:a:0", "-vn",
			"-ac", "1", "-ar", "16000", "-f", "wav", "pipe:1").Output()
		if err != nil || len(audio) == 0 || len(audio) > 2<<20 {
			fail(w, 502, "could not extract video narration")
			return
		}
		segments, err := s.speechModel(cfg).TranscribeSegments(withGPUTrigger(ctx, "house_proposal"), cfg.Messaging.TranscriptionURL, cfg.Messaging.TranscriptionModel, audio)
		if err != nil {
			slog.Warn("house narration failed", "operation", "transcribe", "error", err)
			fail(w, 502, err.Error())
			return
		}
		limit := math.Min(30, duration-float64(in.Start))
		for _, segment := range segments {
			if !inRange(segment.Start, 0, limit) || !inRange(segment.End, segment.Start, limit+0.1) {
				fail(w, 502, "transcription returned invalid timestamps")
				return
			}
			segment.Start += float64(in.Start)
			segment.End = math.Min(segment.End+float64(in.Start), duration)
			result.Segments = append(result.Segments, segment)
		}
		if !validHouseNarration(result.Segments) {
			fail(w, 502, "transcription returned invalid or oversized narration")
			return
		}
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		fail(w, 500, "could not encode narration metadata")
		return
	}
	s.houseMediaMu.Lock()
	defer s.houseMediaMu.Unlock()
	temp, err := os.CreateTemp(dir, ".narration-")
	if err != nil {
		fail(w, 500, "could not store narration metadata; the video may have been deleted")
		return
	}
	defer os.Remove(temp.Name())
	_, copyErr := temp.ReadFrom(bytes.NewReader(encoded))
	closeErr := temp.Close()
	if copyErr != nil || closeErr != nil || os.Rename(temp.Name(), cache) != nil {
		fail(w, 500, "could not store narration metadata")
		return
	}
	write(w, 200, result)
}

// Streaming WebM recordings often have no duration header; scan timestamps without decoding.
func housePacketDuration(ctx context.Context, content string) (float64, error) {
	cmd := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe",
		"-format_whitelist", houseVideoFormats, "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0", content)
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return 0, err
	}
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	duration := 0.0
	scanner := bufio.NewScanner(pipe)
	for scanner.Scan() {
		fields := strings.Split(scanner.Text(), ",")
		if len(fields) < 2 {
			continue
		}
		start, startErr := strconv.ParseFloat(fields[0], 64)
		length, lengthErr := strconv.ParseFloat(fields[1], 64)
		if startErr == nil && lengthErr == nil && inRange(start, 0, math.MaxFloat64) && inRange(length, 0, math.MaxFloat64) {
			duration = math.Max(duration, start+length)
		}
	}
	scanErr := scanner.Err()
	if scanErr != nil {
		cmd.Process.Kill()
	}
	waitErr := cmd.Wait()
	if scanErr != nil {
		return 0, scanErr
	}
	if waitErr != nil {
		return 0, waitErr
	}
	if duration == 0 {
		return 0, fmt.Errorf("video has no usable packet timestamps")
	}
	return duration, nil
}
