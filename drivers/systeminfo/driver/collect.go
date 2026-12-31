package driver

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const unavailable = "Unavailable"

type collector struct {
	procRoot string
	sysRoot  string
	diskPath string
	cpu      *cpuSampler
	queryGPU func(context.Context) ([]gpu, error)
}

func (c collector) sample(ctx context.Context) (map[string]string, map[string]error) {
	values := make(map[string]string, len(fields))
	problems := make(map[string]error)
	for _, field := range fields {
		values[field.id] = unavailable
	}
	memory, err := readMemory(filepath.Join(c.procRoot, "meminfo"))
	if err != nil {
		problems["memory"] = err
	} else {
		values["memory"] = memory
	}
	temps := readTemperatures(c.sysRoot)
	for _, id := range []string{"cpu_temperature", "case_temperature"} {
		if value, ok := temps[id]; ok {
			values[id] = value
		} else {
			problems[id] = errors.New("no readable matching thermal sensor")
		}
	}
	record := func(id, value string, err error) {
		if err != nil {
			problems[id] = err
			return
		}
		values[id] = value
	}
	usage, err := c.cpu.usage(ctx, filepath.Join(c.procRoot, "stat"))
	record("cpu_usage", usage, err)
	uptime, err := readUptime(filepath.Join(c.procRoot, "uptime"))
	record("uptime", uptime, err)
	disk, err := readDisk(c.diskPath)
	record("disk", disk, err)
	gpus, err := c.queryGPU(ctx)
	if err == nil && len(gpus) == 0 {
		err = errors.New("no NVIDIA GPUs found")
	}
	for id, format := range gpuReadings {
		if err != nil {
			problems[id] = err
			continue
		}
		parts := make([]string, 0, len(gpus))
		for _, g := range gpus {
			parts = append(parts, g.Name+": "+format(g))
		}
		values[id] = strings.Join(parts, "; ")
	}
	return values, problems
}

// cpuSampler turns the kernel's cumulative CPU counters into usage since the previous sample.
type cpuSampler struct {
	mu          sync.Mutex
	total, idle uint64
	last        string
}

// firstCPUWait is how long the first sample waits, because usage needs two readings.
const firstCPUWait = 250 * time.Millisecond

func (s *cpuSampler) usage(ctx context.Context, path string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.total == 0 {
		total, idle, err := readCPU(path)
		if err != nil {
			return "", err
		}
		s.total, s.idle = total, idle
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(firstCPUWait):
		}
	}
	total, idle, err := readCPU(path)
	if err != nil {
		return "", err
	}
	if total > s.total && idle >= s.idle && idle-s.idle <= total-s.total {
		busy := (total - s.total) - (idle - s.idle)
		s.last = fmt.Sprintf("%.1f%%", float64(busy)*100/float64(total-s.total))
	}
	s.total, s.idle = total, idle
	if s.last == "" {
		return "", errors.New("CPU counters have not advanced yet")
	}
	return s.last, nil
}

func readCPU(path string) (total, idle uint64, err error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0, 0, fmt.Errorf("read CPU information: %w", err)
	}
	line, _, _ := strings.Cut(string(data), "\n")
	parts := strings.Fields(line)
	if len(parts) < 5 || parts[0] != "cpu" {
		return 0, 0, errors.New("invalid CPU information")
	}
	// user nice system idle iowait irq softirq steal; guest time is already in user.
	for i, part := range parts[1:min(len(parts), 9)] {
		value, err := strconv.ParseUint(part, 10, 64)
		if err != nil {
			return 0, 0, fmt.Errorf("invalid CPU information: %w", err)
		}
		total += value
		if i == 3 || i == 4 {
			idle += value
		}
	}
	return total, idle, nil
}

// readUptime reports whole minutes so that it does not change on every sample.
func readUptime(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("read uptime: %w", err)
	}
	parts := strings.Fields(string(data))
	if len(parts) == 0 {
		return "", errors.New("invalid uptime")
	}
	seconds, err := strconv.ParseFloat(parts[0], 64)
	if err != nil || math.IsNaN(seconds) || seconds < 0 || seconds > 1e10 {
		return "", errors.New("invalid uptime")
	}
	minutes := int64(seconds) / 60
	return fmt.Sprintf("%dd %dh %dm", minutes/1440, minutes/60%24, minutes%60), nil
}

func readDisk(path string) (string, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return "", fmt.Errorf("read disk space: %w", err)
	}
	size := float64(st.Bsize)
	total, used, available := float64(st.Blocks)*size, float64(st.Blocks-st.Bfree)*size, float64(st.Bavail)*size
	if total <= 0 || used+available <= 0 {
		return "", errors.New("disk size is not available")
	}
	const gib = 1 << 30
	return fmt.Sprintf("%.1f / %.1f GiB (%.1f%%)", used/gib, total/gib, used*100/(used+available)), nil
}

func readMemory(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("read memory information: %w", err)
	}
	var total, available uint64
	var haveTotal, haveAvailable bool
	for _, line := range strings.Split(string(data), "\n") {
		parts := strings.Fields(line)
		if len(parts) == 0 || (parts[0] != "MemTotal:" && parts[0] != "MemAvailable:") {
			continue
		}
		if len(parts) != 3 || parts[2] != "kB" {
			return "", fmt.Errorf("invalid %s in memory information", parts[0])
		}
		value, err := strconv.ParseUint(parts[1], 10, 64)
		if err != nil {
			return "", fmt.Errorf("invalid %s in memory information: %w", parts[0], err)
		}
		if parts[0] == "MemTotal:" {
			total, haveTotal = value, true
		} else {
			available, haveAvailable = value, true
		}
	}
	if !haveTotal || !haveAvailable || total == 0 || available > total {
		return "", errors.New("memory total or available value is missing or invalid")
	}
	used := total - available
	return fmt.Sprintf("%.1f / %.1f GiB (%.1f%%)", float64(used)/(1024*1024), float64(total)/(1024*1024), float64(used)*100/float64(total)), nil
}

type temperature struct {
	value string
	score int
}

func readTemperatures(root string) map[string]string {
	best := map[string]temperature{}
	consider := func(path, name, label string) {
		id, score := classifyTemperature(name, label)
		if score == 0 || score <= best[id].score {
			return
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return
		}
		milli, err := strconv.ParseFloat(strings.TrimSpace(string(data)), 64)
		if err != nil || math.IsNaN(milli) || math.IsInf(milli, 0) || milli < -40000 || milli > 200000 {
			return
		}
		best[id] = temperature{value: fmt.Sprintf("%.1f C", milli/1000), score: score}
	}
	hwmon, _ := filepath.Glob(filepath.Join(root, "class", "hwmon", "hwmon*", "temp*_input"))
	for _, path := range hwmon {
		name, _ := os.ReadFile(filepath.Join(filepath.Dir(path), "name"))
		label, _ := os.ReadFile(strings.TrimSuffix(path, "_input") + "_label")
		consider(path, string(name), string(label))
	}
	zones, _ := filepath.Glob(filepath.Join(root, "class", "thermal", "thermal_zone*", "temp"))
	for _, path := range zones {
		name, _ := os.ReadFile(filepath.Join(filepath.Dir(path), "type"))
		consider(path, string(name), "")
	}
	result := make(map[string]string, len(best))
	for id, reading := range best {
		result[id] = reading.value
	}
	return result
}

func classifyTemperature(name, label string) (string, int) {
	name = strings.ToLower(strings.TrimSpace(name))
	label = strings.ToLower(strings.TrimSpace(label))
	for _, word := range []string{"ambient", "chassis", "case", "system"} {
		if strings.Contains(label, word) || strings.Contains(name, word) {
			return "case_temperature", 2
		}
	}
	if strings.Contains(label, "package") || label == "tdie" || label == "tctl" ||
		strings.Contains(label, "cpu") || strings.Contains(name, "x86_pkg_temp") || strings.Contains(name, "cpu") {
		return "cpu_temperature", 3
	}
	if strings.Contains(name, "coretemp") || strings.Contains(name, "k10temp") || strings.Contains(name, "zenpower") {
		return "cpu_temperature", 1
	}
	return "", 0
}

// gpu holds one NVIDIA GPU's readings; nil means the GPU does not report that value.
type gpu struct {
	Name        string   `json:"name"`
	UsedMiB     *float64 `json:"usedMiB"`
	TotalMiB    *float64 `json:"totalMiB"`
	Usage       *float64 `json:"usagePercent"`
	Temperature *float64 `json:"temperatureC"`
	Power       *float64 `json:"powerW"`
	Fan         *float64 `json:"fanPercent"`
}

var gpuReadings = map[string]func(gpu) string{
	"gpu_usage":       func(g gpu) string { return reading(g.Usage, "%", 100) },
	"gpu_temperature": func(g gpu) string { return reading(g.Temperature, " C", 200) },
	"gpu_power":       func(g gpu) string { return reading(g.Power, " W", 5000) },
	"gpu_fan":         func(g gpu) string { return reading(g.Fan, "%", 200) },
	"gpu_memory": func(g gpu) string {
		if g.UsedMiB == nil || g.TotalMiB == nil || !(*g.UsedMiB >= 0 && *g.TotalMiB > 0 && *g.UsedMiB <= *g.TotalMiB) {
			return unavailable
		}
		return fmt.Sprintf("%.1f / %.1f GiB (%.1f%%)", *g.UsedMiB/1024, *g.TotalMiB/1024, *g.UsedMiB*100 / *g.TotalMiB)
	},
}

func reading(value *float64, unit string, max float64) string {
	if value == nil || !(*value >= 0 && *value <= max) {
		return unavailable
	}
	return strconv.FormatFloat(math.Round(*value*10)/10, 'f', -1, 64) + unit
}

// gpuSource reads the GPU metrics collector when its URL is configured, for containers
// that have no GPU access of their own, and otherwise runs nvidia-smi directly.
func gpuSource(url string) func(context.Context) ([]gpu, error) {
	if url == "" {
		return queryNVIDIA
	}
	client := &http.Client{Timeout: 3 * time.Second}
	return func(ctx context.Context) ([]gpu, error) { return queryCollector(ctx, client, url) }
}

func queryCollector(ctx context.Context, client *http.Client, url string) ([]gpu, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, errors.New("GPU metrics collector URL is invalid")
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, errors.New("GPU metrics collector is unreachable or timed out")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GPU metrics collector returned HTTP %d", res.StatusCode)
	}
	var data struct {
		GPUs []gpu `json:"gpus"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&data); err != nil {
		return nil, errors.New("GPU metrics collector returned invalid JSON")
	}
	for _, g := range data.GPUs {
		if strings.TrimSpace(g.Name) == "" {
			return nil, errors.New("GPU metrics collector returned a GPU without a name")
		}
	}
	return data.GPUs, nil
}

func queryNVIDIA(ctx context.Context) ([]gpu, error) {
	path, err := exec.LookPath("nvidia-smi")
	if err != nil {
		path = "/usr/lib/wsl/lib/nvidia-smi"
		if _, statErr := os.Stat(path); statErr != nil {
			return nil, errors.New("nvidia-smi is not available")
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	output, err := exec.CommandContext(ctx, path,
		"--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw,fan.speed",
		"--format=csv,noheader,nounits").Output()
	if err != nil {
		return nil, fmt.Errorf("nvidia-smi: %w", err)
	}
	return parseGPU(output)
}

func parseGPU(data []byte) ([]gpu, error) {
	reader := csv.NewReader(strings.NewReader(string(data)))
	reader.TrimLeadingSpace = true
	records, err := reader.ReadAll()
	if err != nil {
		return nil, fmt.Errorf("parse nvidia-smi output: %w", err)
	}
	if len(records) == 0 {
		return nil, errors.New("no NVIDIA GPUs found")
	}
	gpus := make([]gpu, 0, len(records))
	for _, record := range records {
		if len(record) != 7 || strings.TrimSpace(record[0]) == "" {
			return nil, errors.New("invalid nvidia-smi output")
		}
		number := func(i int) *float64 {
			value, err := strconv.ParseFloat(strings.TrimSpace(record[i]), 64)
			if err != nil || math.IsNaN(value) || math.IsInf(value, 0) {
				return nil
			}
			return &value
		}
		gpus = append(gpus, gpu{Name: strings.TrimSpace(record[0]), UsedMiB: number(1), TotalMiB: number(2),
			Usage: number(3), Temperature: number(4), Power: number(5), Fan: number(6)})
	}
	return gpus, nil
}
