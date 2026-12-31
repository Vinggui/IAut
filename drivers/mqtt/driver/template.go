package driver

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/ncruces/go-strftime"
	"github.com/nikolalohinski/gonja/v2/builtins"
	"github.com/nikolalohinski/gonja/v2/config"
	"github.com/nikolalohinski/gonja/v2/exec"
	"github.com/nikolalohinski/gonja/v2/loaders"
	"github.com/nikolalohinski/gonja/v2/parser"
)

const (
	maxTemplate = 32 << 10
	maxRange    = 1000
)

// Discovery messages carry Jinja2 templates. They come from devices on the broker, so
// they can only use the values given to them: no files, includes or other templates.
var templateEnvironment = newTemplateEnvironment()

// A string literal followed by % is Python formatting, which the engine would silently
// evaluate as a modulo.
var stringModulo = regexp.MustCompile(`('[^'{}]*%[^'{}]*'|"[^"{}]*%[^"{}]*")\s*%[^}]`)

type template struct{ tpl *exec.Template }

type noLoader struct{ source []byte }

func (l noLoader) Read(path string) (io.Reader, error) {
	if path != "template" {
		return nil, errors.New("templates cannot load other templates")
	}
	return bytes.NewReader(l.source), nil
}
func (l noLoader) Resolve(path string) (string, error)    { return path, nil }
func (l noLoader) Inherit(string) (loaders.Loader, error) { return l, nil }

func compileTemplate(source string) (tpl *template, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("invalid template: %v", r)
		}
	}()
	source = strings.TrimSpace(source)
	if len(source) > maxTemplate {
		return nil, errors.New("template is too long")
	}
	if stringModulo.MatchString(source) {
		return nil, errors.New("the % string operator is not supported in templates")
	}
	t, err := exec.NewTemplate("template", config.New(), noLoader{[]byte(source)}, templateEnvironment)
	if err != nil {
		return nil, err
	}
	return &template{t}, nil
}

func (t *template) render(vars map[string]any) (out string, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("template failed: %v", r)
		}
	}()
	if out, err = t.tpl.ExecuteToString(exec.NewContext(vars)); err != nil {
		reason, _, _ := strings.Cut(err.Error(), "\n") // a stack trace follows
		return "", errors.New(reason)
	}
	return strings.TrimSpace(out), nil
}

// renderValue renders a value template; a nil template passes the payload through.
func (t *template) renderValue(payload string, extra map[string]any) (string, error) {
	if t == nil {
		return payload, nil
	}
	vars := map[string]any{"value": payload, "this": map[string]any{}}
	if v, err := parseJSON([]byte(payload)); err == nil {
		vars["value_json"] = v
	}
	for k, v := range extra {
		vars[k] = v
	}
	return t.render(vars)
}

// renderCommand renders a command template; a nil template sends the value itself.
func (t *template) renderCommand(value any, extra map[string]any) (string, error) {
	if t == nil {
		return pyString(value), nil
	}
	vars := map[string]any{"value": value, "this": map[string]any{}}
	for k, v := range extra {
		vars[k] = v
	}
	return t.render(vars)
}

// parseJSON keeps integers and decimals apart, as Python does.
func parseJSON(data []byte) (any, error) {
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	var v any
	if err := d.Decode(&v); err != nil {
		return nil, err
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, errors.New("unexpected data after JSON value")
	}
	return pythonNumbers(v), nil
}

func pythonNumbers(v any) any {
	switch v := v.(type) {
	case json.Number:
		if i, err := strconv.Atoi(v.String()); err == nil {
			return i
		}
		f, err := v.Float64()
		if err != nil {
			return v.String()
		}
		return f
	case []any:
		for i := range v {
			v[i] = pythonNumbers(v[i])
		}
	case map[string]any:
		for k := range v {
			v[k] = pythonNumbers(v[k])
		}
	}
	return v
}

// pyString is Python's str(), which Home Assistant applies to payload options.
func pyString(v any) string {
	switch v := v.(type) {
	case nil:
		return "None"
	case string:
		return v
	case bool:
		if v {
			return "True"
		}
		return "False"
	case int:
		return strconv.Itoa(v)
	case float64:
		s := strconv.FormatFloat(v, 'g', -1, 64)
		if math.Abs(v) >= 1e-4 && math.Abs(v) < 1e16 || v == 0 {
			s = strconv.FormatFloat(v, 'f', -1, 64)
			if !strings.Contains(s, ".") {
				s += ".0"
			}
		}
		return s
	default:
		b, _ := json.Marshal(v)
		return string(b)
	}
}

func newTemplateEnvironment() *exec.Environment {
	structures := map[string]parser.ControlStructureParser{}
	for _, name := range []string{"filter", "for", "if", "macro", "raw", "set", "with", "do", "break", "continue"} {
		if p, ok := builtins.ControlStructures.Get(name); ok {
			structures[name] = p
		}
	}
	filters := exec.NewFilterSet(map[string]exec.FilterFunction{}).Update(builtins.Filters)
	filters.Update(exec.NewFilterSet(map[string]exec.FilterFunction{
		"float":            filterFloat,
		"int":              filterInt,
		"bool":             filterBool,
		"iif":              filterIif,
		"is_defined":       filterIsDefined,
		"to_json":          filterToJSON,
		"tojson":           filterToJSON,
		"from_json":        filterFromJSON,
		"multiply":         filterMultiply,
		"regex_replace":    filterRegexReplace,
		"regex_match":      filterRegex(true),
		"regex_search":     filterRegex(false),
		"regex_findall":    filterRegexFindall,
		"timestamp_custom": filterTimestampCustom,
		"is_number":        filterIsNumber,
	}))
	functions := exec.EmptyContext().Update(builtins.GlobalVariables)
	for _, name := range []string{"dict", "namespace"} {
		if f, ok := builtins.GlobalFunctions.Get(name); ok {
			functions.Set(name, f)
		}
	}
	functions.Set("range", templateRange)
	functions.Set("now", func(*exec.Evaluator, *exec.VarArgs) *exec.Value { return timeValue(time.Now()) })
	functions.Set("utcnow", func(*exec.Evaluator, *exec.VarArgs) *exec.Value { return timeValue(time.Now().UTC()) })
	for name, f := range map[string]exec.FilterFunction{
		"float": filterFloat, "int": filterInt, "bool": filterBool, "iif": filterIif, "is_number": filterIsNumber} {
		functions.Set(name, func(e *exec.Evaluator, p *exec.VarArgs) *exec.Value {
			if len(p.Args) == 0 {
				return exec.AsValue(errors.New("missing argument"))
			}
			return f(e, p.Args[0], &exec.VarArgs{Args: p.Args[1:], KwArgs: p.KwArgs})
		})
	}
	return &exec.Environment{Filters: filters, Tests: builtins.Tests, Context: functions,
		ControlStructures: exec.NewControlStructureSet(structures), Methods: builtins.Methods}
}

func timeValue(t time.Time) *exec.Value {
	return exec.AsValue(map[string]any{
		"strftime": func(_ *exec.Evaluator, p *exec.VarArgs) *exec.Value {
			if len(p.Args) != 1 || len(p.Args[0].String()) > 256 {
				return exec.AsValue(errors.New("strftime needs a format"))
			}
			return exec.AsValue(strftime.Format(p.Args[0].String(), t))
		},
		"isoformat": func(*exec.Evaluator, *exec.VarArgs) *exec.Value { return exec.AsValue(t.Format(time.RFC3339)) },
		"timestamp": func(*exec.Evaluator, *exec.VarArgs) *exec.Value {
			return exec.AsValue(float64(t.UnixMicro()) / 1e6)
		},
		"year": t.Year(), "month": int(t.Month()), "day": t.Day(), "hour": t.Hour(), "minute": t.Minute(), "second": t.Second(),
	})
}

func templateRange(_ *exec.Evaluator, p *exec.VarArgs) *exec.Value {
	n := make([]int, 0, 3)
	for _, a := range p.Args {
		if !a.IsInteger() {
			return exec.AsValue(errors.New("range needs whole numbers"))
		}
		n = append(n, a.Integer())
	}
	start, stop, step := 0, 0, 1
	switch len(n) {
	case 1:
		stop = n[0]
	case 2:
		start, stop = n[0], n[1]
	case 3:
		start, stop, step = n[0], n[1], n[2]
	default:
		return exec.AsValue(errors.New("range needs one to three numbers"))
	}
	if step == 0 {
		return exec.AsValue(errors.New("range step cannot be 0"))
	}
	out := []int{}
	for i := start; step > 0 && i < stop || step < 0 && i > stop; i += step {
		if len(out) == maxRange {
			return exec.AsValue(errors.New("range is too long"))
		}
		out = append(out, i)
	}
	return exec.AsValue(out)
}

func argument(p *exec.VarArgs, i int, name string) (*exec.Value, bool) {
	if i < len(p.Args) {
		return p.Args[i], true
	}
	v, ok := p.KwArgs[name]
	return v, ok
}

func toFloat(v *exec.Value) (float64, bool) {
	switch {
	case v.IsError() || v.IsNil():
		return 0, false
	case v.IsBool():
		if v.IsTrue() {
			return 1, true
		}
		return 0, true
	case v.IsInteger():
		return float64(v.Integer()), true
	case v.IsFloat():
		return v.Float(), true
	case v.IsString():
		return parseNumber(v.String())
	}
	return 0, false
}

// parseNumber accepts finite decimal numbers only.
func parseNumber(s string) (float64, bool) {
	f, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	return f, err == nil && !math.IsNaN(f) && !math.IsInf(f, 0)
}

func filterFloat(_ *exec.Evaluator, in *exec.Value, p *exec.VarArgs) *exec.Value {
	if f, ok := toFloat(in); ok {
		return exec.AsValue(f)
	}
	if d, ok := argument(p, 0, "default"); ok {
		return d
	}
	return exec.AsValue(fmt.Errorf("%q is not a number", in.String()))
}

func filterInt(_ *exec.Evaluator, in *exec.Value, p *exec.VarArgs) *exec.Value {
	if base, ok := argument(p, 1, "base"); ok && in.IsString() && base.IsInteger() && base.Integer() != 10 {
		if i, err := strconv.ParseInt(strings.TrimPrefix(strings.ToLower(in.String()), "0x"), base.Integer(), 64); err == nil {
			return exec.AsValue(int(i))
		}
	} else if f, ok := toFloat(in); ok && math.Abs(f) < 1<<62 {
		return exec.AsValue(int(f))
	}
	if d, ok := argument(p, 0, "default"); ok {
		return d
	}
	return exec.AsValue(fmt.Errorf("%q is not a whole number", in.String()))
}

func filterIsNumber(_ *exec.Evaluator, in *exec.Value, _ *exec.VarArgs) *exec.Value {
	_, ok := toFloat(in)
	return exec.AsValue(ok && !in.IsBool())
}

func filterBool(_ *exec.Evaluator, in *exec.Value, p *exec.VarArgs) *exec.Value {
	if f, ok := toFloat(in); ok {
		return exec.AsValue(f != 0)
	}
	switch strings.ToLower(in.String()) {
	case "true", "yes", "on", "enable":
		return exec.AsValue(true)
	case "false", "no", "off", "disable":
		return exec.AsValue(false)
	}
	if d, ok := argument(p, 0, "default"); ok {
		return d
	}
	return exec.AsValue(fmt.Errorf("%q is not a boolean", in.String()))
}

func filterIif(_ *exec.Evaluator, in *exec.Value, p *exec.VarArgs) *exec.Value {
	if in.IsNil() {
		if v, ok := argument(p, 2, "if_none"); ok {
			return v
		}
	}
	if in.IsTrue() {
		if v, ok := argument(p, 0, "if_true"); ok {
			return v
		}
		return exec.AsValue(true)
	}
	if v, ok := argument(p, 1, "if_false"); ok {
		return v
	}
	return exec.AsValue(false)
}

func filterIsDefined(_ *exec.Evaluator, in *exec.Value, _ *exec.VarArgs) *exec.Value {
	if in.IsUndefined() {
		return exec.AsValue(errors.New("value is not defined"))
	}
	return in
}

func filterToJSON(_ *exec.Evaluator, in *exec.Value, _ *exec.VarArgs) *exec.Value {
	if in.IsError() {
		return in
	}
	simple := in.ToGoSimpleType(false)
	if err, failed := simple.(error); failed {
		return exec.AsValue(err)
	}
	b, err := json.Marshal(simple)
	if err != nil {
		return exec.AsValue(errors.New("value cannot be written as JSON"))
	}
	return exec.AsSafeValue(string(b))
}

func filterFromJSON(_ *exec.Evaluator, in *exec.Value, p *exec.VarArgs) *exec.Value {
	v, err := parseJSON([]byte(in.String()))
	if err != nil {
		if d, ok := argument(p, 0, "default"); ok {
			return d
		}
		return exec.AsValue(errors.New("value is not JSON"))
	}
	return exec.AsValue(v)
}

func filterMultiply(_ *exec.Evaluator, in *exec.Value, p *exec.VarArgs) *exec.Value {
	a, ok := toFloat(in)
	if by, found := argument(p, 0, "amount"); ok && found {
		if b, ok := toFloat(by); ok {
			return exec.AsValue(a * b)
		}
	}
	if d, ok := argument(p, 1, "default"); ok {
		return d
	}
	return exec.AsValue(errors.New("multiply needs numbers"))
}

func compileArgument(p *exec.VarArgs, name string) (*regexp.Regexp, error) {
	v, ok := argument(p, 0, name)
	if !ok {
		return nil, errors.New("missing regular expression")
	}
	return regexp.Compile(v.String())
}

func filterRegexReplace(_ *exec.Evaluator, in *exec.Value, p *exec.VarArgs) *exec.Value {
	re, err := compileArgument(p, "find")
	if err != nil {
		return exec.AsValue(err)
	}
	with := ""
	if v, ok := argument(p, 1, "replace"); ok {
		// Python writes groups as \1, Go as ${1}.
		with = regexp.MustCompile(`\\(\d+)`).ReplaceAllString(strings.ReplaceAll(v.String(), "$", "$$"), "$${$1}")
	}
	return exec.AsValue(re.ReplaceAllString(in.String(), with))
}

func filterRegex(anchored bool) exec.FilterFunction {
	return func(_ *exec.Evaluator, in *exec.Value, p *exec.VarArgs) *exec.Value {
		re, err := compileArgument(p, "find")
		if err != nil {
			return exec.AsValue(err)
		}
		loc := re.FindStringIndex(in.String())
		return exec.AsValue(loc != nil && (!anchored || loc[0] == 0))
	}
}

func filterRegexFindall(_ *exec.Evaluator, in *exec.Value, p *exec.VarArgs) *exec.Value {
	re, err := compileArgument(p, "find")
	if err != nil {
		return exec.AsValue(err)
	}
	out := []any{}
	for _, m := range re.FindAllStringSubmatch(in.String(), maxRange) {
		switch len(m) {
		case 1:
			out = append(out, m[0])
		case 2:
			out = append(out, m[1])
		default:
			out = append(out, m[1:])
		}
	}
	return exec.AsValue(out)
}

func filterTimestampCustom(_ *exec.Evaluator, in *exec.Value, p *exec.VarArgs) *exec.Value {
	f, ok := toFloat(in)
	if !ok {
		return exec.AsValue(errors.New("timestamp_custom needs a timestamp"))
	}
	format := "%Y-%m-%d %H:%M:%S"
	if v, ok := argument(p, 0, "format_string"); ok {
		format = v.String()
	}
	t := time.UnixMicro(int64(f * 1e6))
	if v, ok := argument(p, 1, "local"); ok && !v.IsTrue() {
		t = t.UTC()
	}
	return exec.AsValue(strftime.Format(format, t))
}
