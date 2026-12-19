package driver

import (
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const unavailable = "Unavailable"

type collector struct {
	procRoot string
	sysRoot  string
	runGPU   func(context.Context) ([]byte, error)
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
	output, err := c.runGPU(ctx)
	if err != nil {
		problems["gpu_usage"], problems["gpu_temperature"] = err, err
		return values, problems
	}
	usage, temperature, err := parseGPU(output)
	if err != nil {
		problems["gpu_usage"], problems["gpu_temperature"] = err, err
		return values, problems
	}
	values["gpu_usage"], values["gpu_temperature"] = usage, temperature
	return values, problems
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

func queryNVIDIA(ctx context.Context) ([]byte, error) {
	path, err := exec.LookPath("nvidia-smi")
	if err != nil {
		path = "/usr/lib/wsl/lib/nvidia-smi"
		if _, statErr := os.Stat(path); statErr != nil {
			return nil, errors.New("nvidia-smi is not available")
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	output, err := exec.CommandContext(ctx, path, "--query-gpu=name,utilization.gpu,temperature.gpu", "--format=csv,noheader,nounits").Output()
	if err != nil {
		return nil, fmt.Errorf("nvidia-smi: %w", err)
	}
	return output, nil
}

func parseGPU(data []byte) (string, string, error) {
	reader := csv.NewReader(strings.NewReader(string(data)))
	reader.TrimLeadingSpace = true
	records, err := reader.ReadAll()
	if err != nil {
		return "", "", fmt.Errorf("parse nvidia-smi output: %w", err)
	}
	if len(records) == 0 {
		return "", "", errors.New("no NVIDIA GPUs found")
	}
	var usage, temperatures []string
	for _, record := range records {
		if len(record) != 3 || strings.TrimSpace(record[0]) == "" {
			return "", "", errors.New("invalid nvidia-smi output")
		}
		name := strings.TrimSpace(record[0])
		format := func(value, unit string, max float64) string {
			number, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
			if err != nil || math.IsNaN(number) || math.IsInf(number, 0) || number < 0 || number > max {
				return name + ": " + unavailable
			}
			return fmt.Sprintf("%s: %g%s", name, number, unit)
		}
		usage = append(usage, format(record[1], "%", 100))
		temperatures = append(temperatures, format(record[2], " C", 200))
	}
	return strings.Join(usage, "; "), strings.Join(temperatures, "; "), nil
}
