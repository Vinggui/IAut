package driver

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
)

// light collects the controls that the three message formats of MQTT lights share.
type light struct {
	*entity
	power, brightness, temperature, color, effect *control
	scale                                         float64
	kelvin                                        bool
}

func buildLight(e *entity) error {
	o := e.options
	l := &light{entity: e, scale: o.number("brightness_scale", 255), kelvin: o.flag("color_temp_kelvin", false)}
	if l.scale < 1 {
		return errors.New("invalid brightness_scale")
	}
	l.power = e.add("", e.name, kindToggle)
	l.power.level, l.power.readable = levelLow, true
	switch schema := o.text("schema", "basic"); schema {
	case "basic", "":
		return l.basic()
	case "json":
		return l.json()
	case "template":
		return l.template()
	default:
		return fmt.Errorf("unknown light schema %q", schema)
	}
}

func (l *light) addBrightness() {
	l.brightness = l.percentSlider("brightness", l.label("brightness (%)"), levelLow)
}

func (l *light) addTemperature() {
	low, high := l.options.number("min_kelvin", 2000), l.options.number("max_kelvin", 6535)
	if v := l.options.number("max_mireds", 0); v > 0 {
		low = math.Round(1e6 / v)
	}
	if v := l.options.number("min_mireds", 0); v > 0 {
		high = math.Round(1e6 / v)
	}
	if low >= high {
		low, high = 2000, 6535
	}
	c := l.add("color_temp", l.label("color temperature (K)"), kindSlider)
	c.ranges, c.level, c.readable, c.tolerance = []string{formatNumber(low), formatNumber(high), "1"}, levelLow, true, 50
	l.temperature = c
}

func (l *light) addColor() {
	l.color = l.add("color", l.label("color"), kindColor)
	l.color.level, l.color.readable = levelLow, true
}

func (l *light) addEffect() {
	l.effect = l.add("effect", l.label("effect"), kindText)
	l.effect.ranges, l.effect.level, l.effect.readable = l.options.list("effect_list"), levelLow, true
}

// setters connects each control to a function that builds its command.
func (l *light) setters(power func(bool) ([]outgoing, error), brightness, temperature func(float64) ([]outgoing, error),
	color func(rgb [3]int) ([]outgoing, error), effect func(string) ([]outgoing, error)) {
	l.power.set = func(value string) ([]outgoing, error) {
		on, err := parseOnOff(value)
		if err != nil {
			return nil, err
		}
		return power(on)
	}
	if l.brightness != nil && brightness != nil {
		l.brightness.set = func(value string) ([]outgoing, error) {
			f, err := parseRange(value, 0, 100)
			if err != nil {
				return nil, err
			}
			if f == 0 {
				return power(false)
			}
			return brightness(math.Max(1, math.Round(f*l.scale/100)))
		}
	}
	if l.temperature != nil && temperature != nil {
		low, _ := parseNumber(l.temperature.ranges[0])
		high, _ := parseNumber(l.temperature.ranges[1])
		l.temperature.set = func(value string) ([]outgoing, error) {
			f, err := parseRange(value, low, high)
			if err != nil {
				return nil, err
			}
			if !l.kelvin {
				f = math.Floor(1e6 / f)
			}
			return temperature(math.Round(f))
		}
	}
	if l.color != nil && color != nil {
		l.color.set = func(value string) ([]outgoing, error) {
			rgb, err := parseColor(value)
			if err != nil {
				return nil, err
			}
			return color(rgb)
		}
	}
	if l.effect != nil && effect != nil {
		l.effect.set = func(value string) ([]outgoing, error) {
			if err := oneOf(value, l.effect.ranges); err != nil {
				return nil, err
			}
			return effect(value)
		}
	}
}

func (l *light) reportBrightness(p string, m message) {
	// Zero is ignored: lights that are off report their next brightness or nothing.
	if f, ok := parseNumber(p); ok && f > 0 && l.brightness != nil {
		l.engine.update(l.brightness, formatNumber(math.Max(1, math.Min(100, math.Round(f*100/l.scale)))), m)
	}
}

func (l *light) reportTemperature(p string, m message) {
	f, ok := parseNumber(p)
	if !ok || f <= 0 || l.temperature == nil {
		return
	}
	if !l.kelvin {
		f = math.Floor(1e6 / f)
	}
	l.engine.update(l.temperature, formatNumber(math.Round(f)), m)
}

func (l *light) basic() error {
	o := l.options
	send := map[string]func(any, map[string]any) (outgoing, error){}
	for _, name := range []string{"", "brightness_", "color_temp_", "rgb_", "rgbw_", "rgbww_", "hs_", "xy_", "effect_"} {
		template := name + "command_template"
		if name == "" {
			template = ""
		}
		f, err := l.sender(name+"command_topic", template)
		if err != nil {
			return err
		}
		if f != nil {
			send[name] = f
		}
	}
	if send[""] == nil {
		return errMissingCommand(true)
	}
	if send["brightness_"] != nil {
		l.addBrightness()
	}
	if send["color_temp_"] != nil {
		l.addTemperature()
	}
	colorMode := ""
	for _, name := range []string{"rgb_", "rgbw_", "rgbww_", "hs_", "xy_"} {
		if send[name] != nil && colorMode == "" {
			colorMode = name
			l.addColor()
		}
	}
	if send["effect_"] != nil && len(o.list("effect_list")) > 0 {
		l.addEffect()
	}
	on, off := o.text("payload_on", "ON"), o.text("payload_off", "OFF")
	order := o.text("on_command_type", "last")
	// withOn adds the "on" message before or after the others, as the light asks for.
	withOn := func(m outgoing, err error) ([]outgoing, error) {
		if err != nil {
			return nil, err
		}
		if order == "brightness" {
			return []outgoing{m}, nil
		}
		power, err := send[""](on, nil)
		if err != nil {
			return nil, err
		}
		if order == "first" {
			return []outgoing{power, m}, nil
		}
		return []outgoing{m, power}, nil
	}
	l.setters(func(v bool) ([]outgoing, error) {
		if !v {
			return one(send[""](off, nil))
		}
		if order == "brightness" && l.brightness != nil {
			level := l.scale
			if f, ok := parseNumber(l.brightness.value); ok && f > 0 {
				level = math.Max(1, math.Round(f*l.scale/100))
			}
			return one(send["brightness_"](int(level), nil))
		}
		return one(send[""](on, nil))
	}, func(v float64) ([]outgoing, error) { return withOn(send["brightness_"](int(v), nil)) },
		func(v float64) ([]outgoing, error) { return withOn(send["color_temp_"](int(v), nil)) },
		func(rgb [3]int) ([]outgoing, error) {
			switch colorMode {
			case "hs_":
				h, s := rgbToHS(rgb)
				return withOn(send["hs_"](pyString(h)+","+pyString(s), map[string]any{"hue": h, "sat": s}))
			case "xy_":
				x, y := rgbToXY(rgb)
				return withOn(send["xy_"](pyString(x)+","+pyString(y), map[string]any{"x": x, "y": y}))
			}
			value := fmt.Sprintf("%d,%d,%d", rgb[0], rgb[1], rgb[2])
			vars := map[string]any{"red": rgb[0], "green": rgb[1], "blue": rgb[2]}
			if colorMode == "rgbw_" {
				value, vars["white"] = value+",0", 0
			} else if colorMode == "rgbww_" {
				value, vars["cold_white"], vars["warm_white"] = value+",0,0", 0, 0
			}
			return withOn(send[colorMode](value, vars))
		}, func(v string) ([]outgoing, error) { return withOn(send["effect_"](v, nil)) })

	var err error
	stateOn, stateOff := on, off
	if l.power.reports, err = l.listenMessages("state_topic", "state_value_template", nil, true, func(p string, m message) {
		switch p {
		case stateOn:
			l.engine.update(l.power, "on", m)
		case stateOff:
			l.engine.update(l.power, "off", m)
		case payloadNone:
			l.engine.update(l.power, "", m)
		}
	}); err != nil {
		return err
	}
	if l.brightness != nil {
		if l.brightness.reports, err = l.listenMessages("brightness_state_topic", "brightness_value_template", nil, true, l.reportBrightness); err != nil {
			return err
		}
	}
	if l.temperature != nil {
		if l.temperature.reports, err = l.listenMessages("color_temp_state_topic", "color_temp_value_template", nil, true, l.reportTemperature); err != nil {
			return err
		}
	}
	if l.effect != nil {
		if l.effect.reports, err = l.listenMessages("effect_state_topic", "effect_value_template", nil, true, func(p string, m message) {
			l.engine.update(l.effect, p, m)
		}); err != nil {
			return err
		}
	}
	if l.color == nil {
		return nil
	}
	for _, name := range []string{"rgb_", "rgbw_", "rgbww_", "hs_", "xy_"} {
		found, err := l.listenMessages(name+"state_topic", name+"value_template", nil, true, func(p string, m message) {
			n := []float64{}
			for _, part := range strings.Split(p, ",") {
				f, ok := parseNumber(part)
				if !ok {
					return
				}
				n = append(n, f)
			}
			switch {
			case name == "hs_" && len(n) == 2:
				l.engine.update(l.color, formatColor(hsToRGB(n[0], n[1])), m)
			case name == "xy_" && len(n) == 2:
				l.engine.update(l.color, formatColor(xyToRGB(n[0], n[1])), m)
			case len(n) >= 3:
				l.engine.update(l.color, formatColor([3]int{int(n[0]), int(n[1]), int(n[2])}), m)
			}
		})
		if err != nil {
			return err
		}
		l.color.reports = l.color.reports || found
	}
	return nil
}

func (l *light) json() error {
	o := l.options
	send, err := l.sender("command_topic", "")
	if err != nil || send == nil {
		return errors.Join(err, errMissingCommand(send == nil))
	}
	modes := o.list("supported_color_modes")
	if o.flag("brightness", false) || slices.ContainsFunc(modes, func(m string) bool { return m != "onoff" }) {
		l.addBrightness()
	}
	if slices.Contains(modes, "color_temp") {
		l.addTemperature()
	}
	colorMode := ""
	for _, m := range []string{"rgb", "rgbw", "rgbww", "hs", "xy"} {
		if colorMode == "" && slices.Contains(modes, m) {
			colorMode = m
			l.addColor()
		}
	}
	if o.flag("effect", false) && len(o.list("effect_list")) > 0 {
		l.addEffect()
	}
	command := func(values map[string]any) ([]outgoing, error) {
		if values["state"] == nil {
			values["state"] = "ON"
		}
		b, err := json.Marshal(values)
		if err != nil {
			return nil, err
		}
		return one(send(string(b), nil))
	}
	l.setters(func(on bool) ([]outgoing, error) {
		return command(map[string]any{"state": map[bool]string{true: "ON", false: "OFF"}[on]})
	}, func(v float64) ([]outgoing, error) { return command(map[string]any{"brightness": int(v)}) },
		func(v float64) ([]outgoing, error) { return command(map[string]any{"color_temp": int(v)}) },
		func(rgb [3]int) ([]outgoing, error) {
			color := map[string]any{"r": rgb[0], "g": rgb[1], "b": rgb[2]}
			switch colorMode {
			case "rgbw":
				color["w"] = 0
			case "rgbww":
				color["c"], color["w"] = 0, 0
			case "hs":
				h, s := rgbToHS(rgb)
				color = map[string]any{"h": h, "s": s}
			case "xy":
				x, y := rgbToXY(rgb)
				color = map[string]any{"x": x, "y": y}
			}
			return command(map[string]any{"color": color})
		}, func(v string) ([]outgoing, error) { return command(map[string]any{"effect": v}) })

	found, err := l.listenMessages("state_topic", "", nil, true, func(p string, m message) {
		v, _ := parseJSON([]byte(p))
		obj, ok := v.(map[string]any)
		if !ok {
			return
		}
		s := options(obj)
		if v, set := obj["state"]; set {
			switch v {
			case "ON":
				l.engine.update(l.power, "on", m)
			case "OFF":
				l.engine.update(l.power, "off", m)
			case nil:
				l.engine.update(l.power, "", m)
			}
		}
		l.reportBrightness(s.text("brightness", ""), m)
		if mode := s.text("color_mode", ""); mode == "color_temp" || mode == "" {
			l.reportTemperature(s.text("color_temp", ""), m)
		}
		if c := s.object("color"); c != nil && l.color != nil && s.text("color_mode", "") != "color_temp" {
			switch {
			case c.has("r") && c.has("g") && c.has("b"):
				l.engine.update(l.color, formatColor([3]int{int(c.number("r", 0)), int(c.number("g", 0)), int(c.number("b", 0))}), m)
			case c.has("h") && c.has("s"):
				l.engine.update(l.color, formatColor(hsToRGB(c.number("h", 0), c.number("s", 0))), m)
			case c.has("x") && c.has("y"):
				l.engine.update(l.color, formatColor(xyToRGB(c.number("x", 0), c.number("y", 0))), m)
			}
		}
		if l.effect != nil && s.has("effect") {
			l.engine.update(l.effect, s.text("effect", ""), m)
		}
	})
	l.reports(found)
	return err
}

func (l *light) reports(found bool) {
	for _, c := range l.controls {
		c.reports = found
	}
}

func (l *light) template() error {
	o := l.options
	turnOn, err := l.sender("command_topic", "command_on_template")
	if err != nil {
		return err
	}
	turnOff, err := l.sender("command_topic", "command_off_template")
	if err != nil {
		return err
	}
	if turnOn == nil || !o.has("command_on_template") || !o.has("command_off_template") {
		return errors.New("missing command_topic or command templates")
	}
	if o.has("brightness_template") {
		l.addBrightness()
	}
	if o.has("color_temp_template") {
		l.addTemperature()
	}
	if o.has("red_template") && o.has("green_template") && o.has("blue_template") {
		l.addColor()
	}
	if o.has("effect_template") && len(o.list("effect_list")) > 0 {
		l.addEffect()
	}
	on := func(vars map[string]any) ([]outgoing, error) {
		vars["state"] = "on"
		return one(turnOn(nil, vars))
	}
	l.setters(func(v bool) ([]outgoing, error) {
		if v {
			return on(map[string]any{})
		}
		return one(turnOff(nil, map[string]any{"state": "off"}))
	}, func(v float64) ([]outgoing, error) { return on(map[string]any{"brightness": int(v)}) },
		func(v float64) ([]outgoing, error) { return on(map[string]any{"color_temp": int(v)}) },
		func(rgb [3]int) ([]outgoing, error) {
			h, s := rgbToHS(rgb)
			return on(map[string]any{"red": rgb[0], "green": rgb[1], "blue": rgb[2], "hue": h, "sat": s})
		}, func(v string) ([]outgoing, error) { return on(map[string]any{"effect": v}) })

	if !o.has("state_template") {
		return nil
	}
	found, err := l.listenMessages("state_topic", "state_template", nil, true, func(p string, m message) {
		if p == "on" || p == "off" {
			l.engine.update(l.power, p, m)
		} else if p == payloadNone {
			l.engine.update(l.power, "", m)
		}
	})
	if err != nil {
		return err
	}
	l.reports(found)
	if l.brightness != nil {
		if _, err := l.listenMessages("state_topic", "brightness_template", nil, true, l.reportBrightness); err != nil {
			return err
		}
	}
	if l.temperature != nil {
		if _, err := l.listenMessages("state_topic", "color_temp_template", nil, true, l.reportTemperature); err != nil {
			return err
		}
	}
	if l.effect != nil {
		if _, err := l.listenMessages("state_topic", "effect_template", nil, true, func(p string, m message) { l.engine.update(l.effect, p, m) }); err != nil {
			return err
		}
	}
	if l.color != nil {
		var rgb [3]int
		for i, key := range []string{"red_template", "green_template", "blue_template"} {
			if _, err := l.listenMessages("state_topic", key, nil, true, func(p string, m message) {
				if f, ok := parseNumber(p); ok {
					rgb[i] = int(f)
					if i == 2 { // the three run in order for each message
						l.engine.update(l.color, formatColor(rgb), m)
					}
				}
			}); err != nil {
				return err
			}
		}
	}
	return nil
}

func parseColor(value string) ([3]int, error) {
	hex := strings.TrimPrefix(strings.TrimSpace(value), "#")
	n, err := strconv.ParseUint(hex, 16, 32)
	if err != nil || len(hex) != 6 {
		return [3]int{}, errors.New("color must look like #ff8800")
	}
	return [3]int{int(n >> 16), int(n >> 8 & 0xff), int(n & 0xff)}, nil
}

func formatColor(rgb [3]int) string {
	for i := range rgb {
		rgb[i] = min(255, max(0, rgb[i]))
	}
	return fmt.Sprintf("#%02x%02x%02x", rgb[0], rgb[1], rgb[2])
}

func round(f float64, digits int) float64 {
	scale := math.Pow10(digits)
	return math.Round(f*scale) / scale
}

// rgbToHS gives hue in degrees and saturation in percent.
func rgbToHS(rgb [3]int) (float64, float64) {
	r, g, b := float64(rgb[0])/255, float64(rgb[1])/255, float64(rgb[2])/255
	high, low := math.Max(r, math.Max(g, b)), math.Min(r, math.Min(g, b))
	if high == low {
		return 0, 0
	}
	d := high - low
	var h float64
	switch high {
	case r:
		h = math.Mod((g-b)/d+6, 6)
	case g:
		h = (b-r)/d + 2
	default:
		h = (r-g)/d + 4
	}
	return round(h*60, 3), round(d/high*100, 3)
}

func hsToRGB(h, s float64) [3]int {
	h, s = math.Mod(math.Mod(h, 360)+360, 360)/60, math.Min(100, math.Max(0, s))/100
	x := func(n float64) int {
		k := math.Mod(n+h, 6)
		return int(math.Round(255 * (1 - s*math.Max(0, math.Min(1, math.Min(k, 4-k))))))
	}
	return [3]int{x(5), x(3), x(1)}
}

// The xy conversions use the wide gamut matrices that Home Assistant and Philips Hue use.
func rgbToXY(rgb [3]int) (float64, float64) {
	if rgb == [3]int{} {
		return 0, 0
	}
	linear := func(v int) float64 {
		f := float64(v) / 255
		if f > 0.04045 {
			return math.Pow((f+0.055)/1.055, 2.4)
		}
		return f / 12.92
	}
	r, g, b := linear(rgb[0]), linear(rgb[1]), linear(rgb[2])
	x := r*0.664511 + g*0.154324 + b*0.162028
	y := r*0.283881 + g*0.668433 + b*0.047685
	z := r*0.000088 + g*0.072310 + b*0.986039
	return round(x/(x+y+z), 3), round(y/(x+y+z), 3)
}

func xyToRGB(x, y float64) [3]int {
	if y <= 0 {
		y = 0.00000000001
	}
	cx, cz := x/y, (1-x-y)/y
	rgb := [3]float64{cx*1.656492 - 0.354851 - cz*0.255038, -cx*0.707196 + 1.655397 + cz*0.036152, cx*0.051713 - 0.121364 + cz*1.011530}
	high := 0.0
	for i, v := range rgb {
		if v <= 0.0031308 {
			v *= 12.92
		} else {
			v = 1.055*math.Pow(v, 1/2.4) - 0.055
		}
		rgb[i] = math.Max(0, v)
		high = math.Max(high, rgb[i])
	}
	var out [3]int
	for i, v := range rgb {
		if high > 1 {
			v /= high
		}
		out[i] = int(math.Round(v * 255))
	}
	return out
}
