package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestDriverCheckRunsReferenceDriver(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "dummy")
	build := exec.Command("go", "build", "-o", bin, "github.com/Vinggui/iaut/drivers/dummy")
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build dummy: %v: %s", err, output)
	}
	var out, errOut bytes.Buffer
	if err := run([]string{"-driver", bin, "-device", "dummy-1", "-io", "switch", "-value", "on"}, &out, &errOut); err != nil {
		t.Fatalf("check failed: %v: %s", err, errOut.String())
	}
	if !strings.Contains(out.String(), "checks passed") {
		t.Fatalf("missing success message: %s", out.String())
	}
	out.Reset()
	errOut.Reset()
	err := run([]string{"-driver", bin, "-device", "dummy-1", "-io", "missing", "-value", "on"}, &out, &errOut)
	if err == nil || !strings.Contains(err.Error(), "test output") || out.Len() != 0 {
		t.Fatalf("expected missing-output failure: output=%q error=%v", out.String(), err)
	}
}

func TestDriverCheckRequiresExplicitValue(t *testing.T) {
	var out, errOut bytes.Buffer
	if err := run([]string{"-driver", "unused", "-device", "lamp", "-io", "power"}, &out, &errOut); err == nil {
		t.Fatal("missing value accepted")
	}
	if !strings.Contains(errOut.String(), "real command") {
		t.Fatal("missing safety warning")
	}
}

func TestDriverCheckRejectsInvalidConfigBeforeLaunching(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	for _, invalid := range []string{`{"key":42}`, `{"key":null}`} {
		if err := os.WriteFile(path, []byte(invalid), 0o600); err != nil {
			t.Fatal(err)
		}
		var out, errOut bytes.Buffer
		err := run([]string{"-driver", "unused", "-device", "lamp", "-io", "power", "-value", "on", "-config", path}, &out, &errOut)
		if err == nil || !strings.Contains(err.Error(), "string") {
			t.Fatalf("invalid config %s: %v", invalid, err)
		}
	}
}
