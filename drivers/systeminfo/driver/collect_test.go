package driver

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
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

func gpuValues(t *testing.T, query func(context.Context) ([]gpu, error)) map[string]string {
	t.Helper()
	values, _ := collector{procRoot: t.TempDir(), sysRoot: t.TempDir(), diskPath: "/", cpu: &cpuSampler{}, queryGPU: query}.sample(context.Background())
	return values
}

func TestGPUParsing(t *testing.T) {
	values := gpuValues(t, func(context.Context) ([]gpu, error) {
		return parseGPU([]byte("RTX 3060, 1536, 12288, 6, 38.60, 15.58, 0\nGTX 1070, 512, 8192, 0, N/A, [N/A], NaN\n"))
	})
	for id, want := range map[string]string{
		"gpu_usage":       "RTX 3060: 6%; GTX 1070: 0%",
		"gpu_temperature": "RTX 3060: 38.6 C; GTX 1070: Unavailable",
		"gpu_memory":      "RTX 3060: 1.5 / 12.0 GiB (12.5%); GTX 1070: 0.5 / 8.0 GiB (6.2%)",
		"gpu_power":       "RTX 3060: 15.6 W; GTX 1070: Unavailable",
		"gpu_fan":         "RTX 3060: 0%; GTX 1070: Unavailable",
	} {
		if values[id] != want {
			t.Errorf("%s = %q, want %q", id, values[id], want)
		}
	}
	for _, invalid := range []string{"", "GPU, 50\n", ", 1, 2, 50, 30, 10, 0\n"} {
		if _, err := parseGPU([]byte(invalid)); err == nil {
			t.Errorf("accepted invalid GPU output %q", invalid)
		}
	}
}

func TestGPUCollector(t *testing.T) {
	status, body := http.StatusOK, `{"gpus":[{"gpuId":"a","name":"RTX 3060","usedMiB":1536,"totalMiB":12288,"usagePercent":7,"temperatureC":39,"powerW":15.5,"fanPercent":null}]}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer server.Close()
	query := gpuSource(server.URL)
	values := gpuValues(t, query)
	if values["gpu_usage"] != "RTX 3060: 7%" || values["gpu_power"] != "RTX 3060: 15.5 W" || values["gpu_fan"] != "RTX 3060: Unavailable" {
		t.Fatalf("unexpected collector readings: %v", values)
	}
	// A collector that predates the extra readings still supplies memory.
	body = `{"gpus":[{"gpuId":"a","name":"RTX 3060","usedMiB":1536,"totalMiB":12288}]}`
	values = gpuValues(t, query)
	if values["gpu_memory"] != "RTX 3060: 1.5 / 12.0 GiB (12.5%)" || values["gpu_usage"] != "RTX 3060: Unavailable" {
		t.Fatalf("unexpected readings from older collector: %v", values)
	}
	for _, body = range []string{"nope", `{"gpus":[]}`, `{"gpus":[{"name":""}]}`} {
		if got := gpuValues(t, query)["gpu_usage"]; got != unavailable {
			t.Errorf("collector body %q gave %q", body, got)
		}
	}
	status = http.StatusServiceUnavailable
	if _, err := query(context.Background()); err == nil {
		t.Error("collector failure should be reported")
	}
}

func TestCPUUsage(t *testing.T) {
	path := filepath.Join(t.TempDir(), "stat")
	writeFixture(t, path, "cpu 100 0 100 700 100 0 0 0 50 0\ncpu0 1 1 1 1\n")
	s := &cpuSampler{}
	if _, err := s.usage(context.Background(), path); err == nil {
		t.Fatal("unchanged counters should not give a usage")
	}
	writeFixture(t, path, "cpu 150 0 125 1000 125 0 0 0 90 0\n")
	for range 2 { // the second read has no new ticks and keeps the last value
		if got, err := s.usage(context.Background(), path); err != nil || got != "18.8%" {
			t.Fatalf("usage = %q, %v", got, err)
		}
	}
	writeFixture(t, path, "intr 5\n")
	if _, err := s.usage(context.Background(), path); err == nil {
		t.Fatal("accepted invalid CPU information")
	}
}

func TestUptimeAndDisk(t *testing.T) {
	path := filepath.Join(t.TempDir(), "uptime")
	writeFixture(t, path, "93784.50 1014066.39\n")
	if got, err := readUptime(path); err != nil || got != "1d 2h 3m" {
		t.Fatalf("readUptime = %q, %v", got, err)
	}
	for _, invalid := range []string{"", "NaN 1", "-5 1"} {
		writeFixture(t, path, invalid)
		if _, err := readUptime(path); err == nil {
			t.Errorf("accepted invalid uptime %q", invalid)
		}
	}
	if got, err := readDisk(t.TempDir()); err != nil || !strings.Contains(got, "GiB (") {
		t.Fatalf("readDisk = %q, %v", got, err)
	}
	if _, err := readDisk(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Fatal("missing disk path should be unavailable")
	}
}

func TestSampleMissingSensorsAndGPU(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, filepath.Join(root, "proc", "meminfo"), "MemTotal: 1048576 kB\nMemAvailable: 524288 kB\n")
	c := collector{
		procRoot: filepath.Join(root, "proc"), sysRoot: filepath.Join(root, "sys"),
		diskPath: "/", cpu: &cpuSampler{},
		queryGPU: func(context.Context) ([]gpu, error) { return nil, errors.New("GPU inaccessible") },
	}
	values, problems := c.sample(context.Background())
	if values["memory"] != "0.5 / 1.0 GiB (50.0%)" {
		t.Fatalf("unexpected memory: %q", values["memory"])
	}
	for _, id := range []string{"cpu_temperature", "case_temperature", "cpu_usage", "uptime", "gpu_usage", "gpu_temperature", "gpu_memory", "gpu_power", "gpu_fan"} {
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
		diskPath: "/", cpu: &cpuSampler{},
		queryGPU: func(context.Context) ([]gpu, error) {
			calls++
			if calls < 3 {
				return nil, errors.New("GPU inaccessible")
			}
			return parseGPU([]byte("GPU, 1, 2, 12, 45, 10, 0\n"))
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
