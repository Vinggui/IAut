package driver

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
	"google.golang.org/grpc"
)

func writeFixture(t *testing.T, path, value string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(value), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestMemory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "meminfo")
	writeFixture(t, path, "MemTotal:       8388608 kB\nMemAvailable:   2097152 kB\n")
	got, err := readMemory(path)
	if err != nil || got != "6.0 / 8.0 GiB (75.0%)" {
		t.Fatalf("readMemory = %q, %v", got, err)
	}
	for _, invalid := range []string{
		"MemTotal: 100 kB\n",
		"MemTotal: 100 kB\nMemAvailable: 101 kB\n",
		"MemTotal: 0 kB\nMemAvailable: 0 kB\n",
		"MemTotal: 100 bytes\nMemAvailable: 50 kB\n",
	} {
		writeFixture(t, path, invalid)
		if _, err := readMemory(path); err == nil {
			t.Errorf("accepted invalid memory information %q", invalid)
		}
	}
}

func TestTemperatureLabelsAndPriority(t *testing.T) {
	root := t.TempDir()
	hw := filepath.Join(root, "class", "hwmon")
	writeFixture(t, filepath.Join(hw, "hwmon0", "name"), "coretemp\n")
	writeFixture(t, filepath.Join(hw, "hwmon0", "temp1_label"), "Core 0\n")
	writeFixture(t, filepath.Join(hw, "hwmon0", "temp1_input"), "40000\n")
	writeFixture(t, filepath.Join(hw, "hwmon0", "temp2_label"), "Package id 0\n")
	writeFixture(t, filepath.Join(hw, "hwmon0", "temp2_input"), "48000\n")
	writeFixture(t, filepath.Join(hw, "hwmon1", "name"), "board\n")
	writeFixture(t, filepath.Join(hw, "hwmon1", "temp1_label"), "System\n")
	writeFixture(t, filepath.Join(hw, "hwmon1", "temp1_input"), "33000\n")
	writeFixture(t, filepath.Join(hw, "hwmon1", "temp2_label"), "unrelated\n")
	writeFixture(t, filepath.Join(hw, "hwmon1", "temp2_input"), "70000\n")
	got := readTemperatures(root)
	if got["cpu_temperature"] != "48.0 C" || got["case_temperature"] != "33.0 C" {
		t.Fatalf("unexpected temperatures: %#v", got)
	}
	writeFixture(t, filepath.Join(hw, "hwmon1", "temp1_input"), "NaN")
	if _, ok := readTemperatures(root)["case_temperature"]; ok {
		t.Fatal("invalid case temperature should be unavailable")
	}
}

func TestGPUParsing(t *testing.T) {
	usage, temp, err := parseGPU([]byte("RTX 3060, 6, 36\nGTX 1070, 0, N/A\n"))
	if err != nil {
		t.Fatal(err)
	}
	if usage != "RTX 3060: 6%; GTX 1070: 0%" || temp != "RTX 3060: 36 C; GTX 1070: Unavailable" {
		t.Fatalf("unexpected GPU readings: %q, %q", usage, temp)
	}
	for _, invalid := range []string{"", "GPU, 50\n", ", 50, 30\n"} {
		if _, _, err := parseGPU([]byte(invalid)); err == nil {
			t.Errorf("accepted invalid GPU output %q", invalid)
		}
	}
	usage, _, err = parseGPU([]byte("GPU, NaN, 30\n"))
	if err != nil || !strings.Contains(usage, unavailable) {
		t.Fatalf("invalid GPU value should be unavailable: %q, %v", usage, err)
	}
}

func TestSampleMissingSensorsAndGPU(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, filepath.Join(root, "proc", "meminfo"), "MemTotal: 1048576 kB\nMemAvailable: 524288 kB\n")
	c := collector{
		procRoot: filepath.Join(root, "proc"), sysRoot: filepath.Join(root, "sys"),
		runGPU: func(context.Context) ([]byte, error) { return nil, errors.New("GPU inaccessible") },
	}
	values, problems := c.sample(context.Background())
	if values["memory"] != "0.5 / 1.0 GiB (50.0%)" {
		t.Fatalf("unexpected memory: %q", values["memory"])
	}
	for _, id := range []string{"cpu_temperature", "case_temperature", "gpu_usage", "gpu_temperature"} {
		if values[id] != unavailable || problems[id] == nil {
			t.Errorf("%s should report unavailable with a reason", id)
		}
	}
}

type testStream struct {
	grpc.ServerStream
	ctx    context.Context
	events chan *driverv1.Event
}

func (s *testStream) Context() context.Context { return s.ctx }
func (s *testStream) Send(event *driverv1.Event) error {
	select {
	case s.events <- event:
		return nil
	case <-s.ctx.Done():
		return s.ctx.Err()
	}
}

func TestDiscoverAndSubscribeRefresh(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, filepath.Join(root, "proc", "meminfo"), "MemTotal: 1048576 kB\nMemAvailable: 524288 kB\n")
	calls := 0
	d := &driver{collector: collector{
		procRoot: filepath.Join(root, "proc"), sysRoot: filepath.Join(root, "sys"),
		runGPU: func(context.Context) ([]byte, error) {
			calls++
			if calls < 3 {
				return nil, errors.New("GPU inaccessible")
			}
			return []byte("GPU, 12, 45\n"), nil
		},
	}, interval: 10 * time.Millisecond}
	discovered, err := d.Discover(context.Background(), &driverv1.DiscoverRequest{})
	if err != nil || len(discovered.Devices) != 1 || len(discovered.Devices[0].Inputs) != len(fields) || len(discovered.Devices[0].Outputs) != 0 {
		t.Fatalf("unexpected discovery: %v, %v", discovered, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	stream := &testStream{ctx: ctx, events: make(chan *driverv1.Event, 32)}
	done := make(chan error, 1)
	go func() { done <- d.Subscribe(&driverv1.SubscribeRequest{}, stream) }()
	seenUnavailable := false
	for {
		select {
		case event := <-stream.events:
			if event.IoId != "gpu_usage" {
				continue
			}
			if event.Value == unavailable {
				seenUnavailable = true
			} else if event.Value == "GPU: 12%" && seenUnavailable {
				cancel()
				<-done
				return
			}
		case <-ctx.Done():
			t.Fatal("did not receive unavailable and recovered GPU readings")
		}
	}
}
