package remote

import (
	"bufio"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

var quickURL = regexp.MustCompile(`https://[a-z0-9-]+\.trycloudflare\.com`)

// Cloudflare runs cloudflared as a supervised child process, restarting it with backoff.
type Cloudflare struct {
	Bin    string // cloudflared binary; "" means "cloudflared" from PATH
	Config Config
	Origin string
	// Backoff limits; zero values use the defaults (1s .. 1min).
	MinBackoff, MaxBackoff time.Duration
	// ExtraEnv is appended to the child environment (tests use it to drive a fake binary).
	ExtraEnv []string
}

// NewCloudflareFactory returns a Factory that runs the given cloudflared binary.
func NewCloudflareFactory(bin string) Factory {
	return func(c Config, origin string) Provider {
		return &Cloudflare{Bin: bin, Config: c, Origin: origin}
	}
}

func (cf *Cloudflare) args() []string {
	if cf.Config.Mode == ModeQuick {
		return []string{"tunnel", "--no-autoupdate", "--url", cf.Origin}
	}
	// The named tunnel's public hostname -> origin mapping lives in the Cloudflare dashboard.
	return []string{"tunnel", "--no-autoupdate", "run"}
}

func (cf *Cloudflare) Run(ctx context.Context, report func(Status)) {
	bin := cf.Bin
	if bin == "" {
		bin = "cloudflared"
	}
	minB, maxB := cf.MinBackoff, cf.MaxBackoff
	if minB == 0 {
		minB = time.Second
	}
	if maxB == 0 {
		maxB = time.Minute
	}
	backoff := minB
	for ctx.Err() == nil {
		path, err := exec.LookPath(bin)
		if err != nil {
			report(Status{State: StateError, Error: "cloudflared is not installed (see the README, Remote access)"})
		} else {
			started := time.Now()
			msg := cf.once(ctx, path, report)
			if ctx.Err() != nil {
				return
			}
			if time.Since(started) > 2*time.Minute {
				backoff = minB
			}
			report(Status{State: StateError, Error: msg})
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, maxB)
	}
}

// once runs cloudflared until it exits and returns why it stopped.
func (cf *Cloudflare) once(ctx context.Context, path string, report func(Status)) string {
	cmd := exec.CommandContext(ctx, path, cf.args()...)
	cmd.Env = append(os.Environ(), cf.ExtraEnv...)
	if cf.Config.Mode != ModeQuick {
		// Passed through the environment so the token is not visible in the process list.
		cmd.Env = append(cmd.Env, "TUNNEL_TOKEN="+cf.Config.Token)
	}
	cmd.Cancel = func() error { return cmd.Process.Signal(os.Interrupt) }
	cmd.WaitDelay = 5 * time.Second
	out, err := cmd.StderrPipe()
	if err != nil {
		return err.Error()
	}
	cmd.Stdout = cmd.Stderr
	if err := cmd.Start(); err != nil {
		return "cannot start cloudflared: " + err.Error()
	}
	report(Status{State: StateStarting})
	last := cf.watch(out, report)
	err = cmd.Wait()
	switch {
	case last != "":
		return last
	case err != nil:
		return "cloudflared stopped: " + err.Error()
	default:
		return "cloudflared stopped"
	}
}

// watch follows cloudflared's log, reporting the public URL and connection state. It returns
// the last error line, which explains a failure better than the exit code does.
func (cf *Cloudflare) watch(r io.Reader, report func(Status)) string {
	url := ""
	if cf.Config.Mode == ModeNamed {
		url = "https://" + cf.Config.Hostname
	}
	lastErr := ""
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		line := sc.Text()
		if u := quickURL.FindString(line); u != "" && cf.Config.Mode == ModeQuick {
			url = u
		}
		switch {
		case strings.Contains(line, "Registered tunnel connection"):
			report(Status{State: StateOnline, URL: url})
		case strings.Contains(line, " ERR ") || strings.HasPrefix(line, "ERR "):
			lastErr = cleanLog(line)
		}
	}
	if err := sc.Err(); err != nil && !errors.Is(err, os.ErrClosed) && lastErr == "" {
		lastErr = err.Error()
	}
	return lastErr
}

// cleanLog strips cloudflared's timestamp and level so the UI shows only the message.
func cleanLog(line string) string {
	if i := strings.Index(line, "ERR "); i >= 0 {
		line = line[i+4:]
	}
	line = strings.TrimSpace(line)
	if len(line) > 300 {
		line = line[:300] + "…"
	}
	return line
}
