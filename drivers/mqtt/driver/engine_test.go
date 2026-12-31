package driver

import (
	"fmt"
	"strings"
	"testing"
	"time"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
)

type harness struct {
	*testing.T
	e      *engine
	events chan *driverv1.Event
}

func newHarness(t *testing.T) *harness {
	e := newEngine()
	e.reset(defaultSettings())
	e.setConnected(true)
	_, events, cancel := e.stream()
	t.Cleanup(cancel)
	return &harness{t, e, events}
}

func (h *harness) say(topic, payload string)    { h.e.receive(message{topic, payload, false}) }
func (h *harness) retain(topic, payload string) { h.e.receive(message{topic, payload, true}) }

func (h *harness) drain() []string {
	var out []string
	for {
		select {
		case ev := <-h.events:
			out = append(out, strings.TrimSpace(fmt.Sprint(strings.TrimPrefix(ev.Kind.String(), "KIND_"), " ", ev.IoId, " ", ev.Value)))
		default:
			return out
		}
	}
}

func (h *harness) device() *driverv1.Device {
	h.Helper()
	list := h.e.list()
	if len(list) != 1 {
		h.Fatalf("got %d devices: %v", len(list), list)
	}
	return list[0]
}

func (h *harness) value(io string) string {
	h.Helper()
	for _, in := range h.device().Inputs {
		if in.Id == io {
			return in.Value
		}
	}
	h.Fatalf("no input %s in %v", io, h.device())
	return ""
}

// command returns the messages for a command, as "topic payload".
func (h *harness) command(io, value string) string {
	h.Helper()
	_, messages, err := h.e.command(h.device().Id, io, value)
	if err != nil {
		return "error: " + err.Error()
	}
	var out []string
	for _, m := range messages {
		out = append(out, m.topic+" "+m.payload)
	}
	return strings.Join(out, " | ")
}

func (h *harness) expect(got, want string) {
	h.Helper()
	if got != want {
		h.Errorf("got  %s\nwant %s", got, want)
	}
}

func ids(ios []*driverv1.IO) string {
	var out []string
	for _, io := range ios {
		out = append(out, io.Id)
	}
	return strings.Join(out, " ")
}

const z2mDevice = `"device":{"identifiers":["zigbee2mqtt_0x01"],"name":"Desk lamp","manufacturer":"X"},"availability":[{"topic":"zigbee2mqtt/bridge/state","value_template":"{{ value_json.state }}"}]`

// Messages in the shape that Zigbee2MQTT sends.
func TestZigbee2MQTTLight(t *testing.T) {
	h := newHarness(t)
	h.retain("homeassistant/light/0x01/light/config", `{"name":null,"schema":"json","brightness":true,"brightness_scale":254,"supported_color_modes":["xy","color_temp"],"min_mireds":153,"max_mireds":500,"effect":true,"effect_list":["blink","stop"],"command_topic":"zigbee2mqtt/Desk/set","state_topic":"zigbee2mqtt/Desk","unique_id":"u1",`+z2mDevice+`}`)
	h.retain("homeassistant/sensor/0x01/linkquality/config", `{"enabled_by_default":false,"entity_category":"diagnostic","state_topic":"zigbee2mqtt/Desk","value_template":"{{ value_json.linkquality }}","unique_id":"u2",`+z2mDevice+`}`)
	h.retain("homeassistant/sensor/0x01/battery/config", `{"entity_category":"diagnostic","device_class":"battery","unit_of_measurement":"%","state_topic":"zigbee2mqtt/Desk","value_template":"{{ value_json.battery }}","unique_id":"u3",`+z2mDevice+`}`)
	h.retain("homeassistant/select/0x01/power_on/config", `{"entity_category":"config","options":["on","off"],"command_topic":"x","unique_id":"u4",`+z2mDevice+`}`)
	d := h.device()
	h.expect(d.Name+"/"+d.Domain, "Desk lamp/light")
	h.expect(h.value("light_light"), "unavailable")
	h.expect(ids(d.Outputs), "")
	h.retain("zigbee2mqtt/bridge/state", `{"state":"online"}`)
	h.say("zigbee2mqtt/Desk", `{"state":"ON","brightness":127,"color_mode":"color_temp","color_temp":250,"battery":80}`)
	d = h.device()
	h.expect(ids(d.Outputs), "light_light light_light_brightness light_light_color_temp light_light_color light_light_effect")
	h.expect(ids(d.Inputs), "light_light light_light_brightness light_light_color_temp light_light_color light_light_effect sensor_battery")
	h.expect(h.value("light_light")+h.value("light_light_brightness")+"/"+h.value("light_light_color_temp")+"/"+h.value("sensor_battery"), "on50/4000/80")
	h.expect(d.Inputs[1].Name+d.Inputs[5].Name, "Brightness (%)Battery (%)")
	h.expect(h.command("light_light", "off"), `zigbee2mqtt/Desk/set {"state":"OFF"}`)
	h.expect(h.command("light_light_brightness", "50"), `zigbee2mqtt/Desk/set {"brightness":127,"state":"ON"}`)
	h.expect(h.command("light_light_brightness", "0"), `zigbee2mqtt/Desk/set {"state":"OFF"}`)
	h.expect(h.command("light_light_color_temp", "4000"), `zigbee2mqtt/Desk/set {"color_temp":250,"state":"ON"}`)
	h.expect(h.command("light_light_color", "#ff0000"), `zigbee2mqtt/Desk/set {"color":{"x":0.701,"y":0.299},"state":"ON"}`)
	h.expect(h.command("light_light_effect", "blink"), `zigbee2mqtt/Desk/set {"effect":"blink","state":"ON"}`)
	h.expect(h.command("light_light_effect", "nope"), "error: value must be one of: blink, stop")
	h.expect(h.command("light_light", "maybe"), "error: value must be on or off")
	h.expect(h.command("light_light_brightness", "NaN"), "error: value must be a number from 0 to 100")

	h.drain()
	h.say("zigbee2mqtt/Desk", `{"state":"OFF","brightness":127}`)
	h.expect(strings.Join(h.drain(), ","), "STATE light_light off")
	h.say("zigbee2mqtt/Desk", `{"state":"OFF","brightness":127}`)
	h.expect(strings.Join(h.drain(), ","), "")
	// Repeated announcements keep the state; an empty one removes the component.
	h.retain("homeassistant/sensor/0x01/battery/config", `{"entity_category":"diagnostic","device_class":"battery","unit_of_measurement":"%","state_topic":"zigbee2mqtt/Desk","value_template":"{{ value_json.battery }}","unique_id":"u3",`+z2mDevice+`}`)
	h.expect(h.value("sensor_battery"), "80")
	h.say("homeassistant/sensor/0x01/battery/config", "")
	h.expect(ids(h.device().Inputs), "light_light light_light_brightness light_light_color_temp light_light_color light_light_effect")
	h.say("homeassistant/light/0x01/light/config", "")
	if n := len(h.e.list()); n != 0 {
		t.Errorf("%d devices left", n)
	}
	h.expect(strings.Join(h.drain(), ","), "DEVICE_ADDED,DEVICE_REMOVED")
	if len(h.e.wanted()) != len(h.e.discoveryFilters()) {
		t.Errorf("subscriptions left: %v", h.e.wanted())
	}
}

func TestStateMissedWhileUnavailableIsReported(t *testing.T) {
	h := newHarness(t)
	h.retain("homeassistant/binary_sensor/n/motion/config", `{"device_class":"motion","state_topic":"m","availability_topic":"a","device":{"identifiers":"n","name":"Hall"}}`)
	h.retain("a", "online")
	h.retain("m", "OFF")
	h.expect(h.value("binary_sensor_motion"), "off")
	h.drain()
	h.say("a", "offline")
	h.expect(h.value("binary_sensor_motion"), "unavailable")
	h.say("a", "online")
	h.say("m", "ON")
	h.device()
	h.expect(strings.Join(h.drain(), ","), "DEVICE_ADDED,DEVICE_ADDED,STATE binary_sensor_motion on")
	h.e.setConnected(false)
	h.expect(h.value("binary_sensor_motion"), "unavailable")
	h.e.setConnected(true)
	h.expect(h.value("binary_sensor_motion"), "on")
}

func TestStartupStateIsNotAnEvent(t *testing.T) {
	h := newHarness(t)
	h.retain("homeassistant/binary_sensor/door/config", `{"device_class":"door","state_topic":"m","device":{"identifiers":"n","name":"Hall"}}`)
	h.device()
	h.drain()
	h.retain("m", "ON")
	h.expect(h.value("binary_sensor_door"), "on")
	h.expect(strings.Join(h.drain(), ","), "DEVICE_ADDED")
	h.expect(h.device().Inputs[0].Name, "Door (on = open)")
}

func TestButtonPressesRepeat(t *testing.T) {
	h := newHarness(t)
	remote := `"device":{"identifiers":["r"],"name":"Remote"}`
	h.say("homeassistant/device_automation/r/action_single/config", `{"automation_type":"trigger","type":"action","subtype":"single","payload":"single","topic":"z/r/action",`+remote+`}`)
	h.say("z/r/action", "single")
	h.say("z/r/action", "single")
	h.retain("z/r/action", "single")
	h.expect(strings.Join(h.drain(), ","), "DEVICE_ADDED,MOTION action single,MOTION action single")
	h.expect(h.device().Domain, "remote")
	h.say("homeassistant/event/r/btn/config", `{"event_types":["press","hold"],"state_topic":"e",`+remote+`}`)
	h.say("e", `{"event_type":"hold"}`)
	h.say("e", `{"event_type":"hold"}`)
	h.say("e", `{"event_type":"other"}`)
	h.expect(strings.Join(h.drain(), ","), "DEVICE_ADDED,MOTION event_btn hold,MOTION event_btn hold")
}

func TestDeviceDiscoveryWithAbbreviations(t *testing.T) {
	h := newHarness(t)
	h.say("homeassistant/device/abc/config", `{"dev":{"ids":"abc","name":"Heater","cns":[["mac","AA:BB:CC:DD:EE:FF"]]},"o":{"name":"x"},"~":"home/abc","avty_t":"~/up",
		"cmps":{"sw":{"p":"switch","name":"Boost","cmd_t":"~/set","stat_t":"~/state","val_tpl":"{{ value_json.b }}","pl_on":true,"pl_off":false,"uniq_id":"a"},
		"t":{"p":"sensor","dev_cla":"temperature","unit_of_meas":"°C","stat_t":"~/state","val_tpl":"{{ value_json.t }}","uniq_id":"b","sug_dsp_prc":1},"gone":{"p":"sensor"}}}`)
	h.say("home/abc/up", "online")
	h.say("home/abc/state", `{"b":true,"t":21.349999}`)
	d := h.device()
	h.expect(ids(d.Inputs), "switch_sw sensor_t")
	h.expect(h.value("switch_sw")+h.value("sensor_t")+d.Inputs[1].Name, "on21.3Temperature (°C)")
	h.expect(h.command("switch_sw", "off"), "home/abc/set False")
	h.expect(d.Identifiers[0].Type+d.Identifiers[0].Value, "macaa:bb:cc:dd:ee:ff")
	id := d.Id
	h.say("homeassistant/device/abc/config", `{"dev":{"ids":"abc","name":"Heater"},"o":{"name":"x"},"cmps":{"sw":{"p":"switch","cmd_t":"home/abc/set","uniq_id":"a"}}}`)
	h.expect(ids(h.device().Inputs)+h.device().Id, "switch_sw"+id)
	h.say("homeassistant/device/abc/config", "")
	h.expect(fmt.Sprint(len(h.e.list())), "0")
}

func TestClimateCoverFanAndLock(t *testing.T) {
	t.Run("climate", func(t *testing.T) {
		h := newHarness(t)
		h.say("homeassistant/climate/t/climate/config", `{"name":null,"modes":["off","heat"],"mode_command_topic":"c/mode","mode_state_topic":"s","mode_state_template":"{{ value_json.m }}","temperature_command_topic":"c/temp","temperature_state_topic":"s","temperature_state_template":"{{ value_json.set }}","current_temperature_topic":"s","current_temperature_template":"{{ value_json.now }}","min_temp":5,"max_temp":30,"temp_step":0.5,"temperature_unit":"C","preset_modes":["eco"],"preset_mode_command_topic":"c/p","device":{"identifiers":["t"],"name":"Radiator"}}`)
		h.say("s", `{"m":"heat","set":21.5,"now":19}`)
		h.expect(h.value("climate_climate_mode")+h.value("climate_climate_temperature")+"/"+h.value("climate_climate_current_temperature"), "heat21.5/19")
		h.expect(h.command("climate_climate_temperature", "22"), "c/temp 22")
		h.expect(h.command("climate_climate_temperature", "31"), "error: value must be a number from 5 to 30")
		h.expect(h.command("climate_climate_preset_mode", "none"), "c/p none")
		h.expect(h.device().Domain, "climate")
	})
	t.Run("cover", func(t *testing.T) {
		h := newHarness(t)
		h.say("homeassistant/cover/g/config", `{"name":"Garage","device_class":"garage","command_topic":"c","payload_stop":null,"position_topic":"p","set_position_topic":"sp","set_position_template":"{ \"position\": {{ position }} }","position_open":0,"position_closed":100}`)
		h.say("p", "100")
		h.expect(h.value("cover_g")+h.value("cover_g_position"), "closed0")
		h.say("p", "25")
		h.expect(h.value("cover_g")+h.value("cover_g_position"), "open75")
		h.expect(h.command("cover_g_position", "75"), `sp { "position": 75 }`)
		d := h.device()
		h.expect(ids(d.Outputs), "cover_g_position cover_g_open cover_g_close")
		for _, out := range d.Outputs {
			if out.AiSecurityLevel != levelHigh {
				t.Errorf("%s can be used by AI without the high level", out.Id)
			}
		}
	})
	t.Run("fan", func(t *testing.T) {
		h := newHarness(t)
		h.say("homeassistant/fan/f/config", `{"name":"Fan","command_topic":"c","state_topic":"s","percentage_command_topic":"cp","percentage_state_topic":"p","speed_range_max":3,"preset_modes":["auto"],"preset_mode_command_topic":"pm"}`)
		h.say("p", "2")
		h.expect(h.value("fan_f_speed"), "66")
		h.expect(h.command("fan_f_speed", "67")+h.command("fan_f_speed", "0"), "cp 3c OFF")
	})
	t.Run("lock", func(t *testing.T) {
		h := newHarness(t)
		h.say("homeassistant/lock/l/config", `{"name":"Door","command_topic":"c","state_topic":"s"}`)
		h.expect(h.command("lock_l_unlock", "press"), "c UNLOCK")
		h.say("s", "LOCKED")
		h.expect(h.value("lock_l"), "locked")
		h.expect(h.command("lock_l_unlock", "x"), "error: value must be press")
		h.say("homeassistant/lock/l/config", `{"name":"Door","command_topic":"c","state_topic":"s","code_format":"^\\d+$"}`)
		h.expect(ids(h.device().Outputs), "")
	})
}

func TestBasicLightFanOut(t *testing.T) {
	h := newHarness(t)
	h.say("homeassistant/light/b/config", `{"name":"Strip","command_topic":"c","state_topic":"s","brightness_command_topic":"b","brightness_state_topic":"bs","rgb_command_topic":"r","rgb_state_topic":"rs","on_command_type":"first"}`)
	h.expect(h.command("light_b_brightness", "40"), "c ON | b 102")
	h.expect(h.command("light_b_color", "#0a141e"), "c ON | r 10,20,30")
	h.say("rs", "255,0,16")
	h.expect(h.value("light_b_color"), "#ff0010")
}

func TestOptionalStateAndOptimisticCommands(t *testing.T) {
	h := newHarness(t)
	h.say("homeassistant/switch/s/config", `{"name":"Pump","command_topic":"c"}`)
	c, _, err := h.e.command(h.device().Id, "switch_s", "on")
	if err != nil {
		t.Fatal(err)
	}
	if h.e.sent(c, "on") {
		t.Error("a switch that never reports was called confirmed")
	}
	h.expect(h.value("switch_s"), "on")
	h.say("homeassistant/switch/s/config", `{"name":"Pump","command_topic":"c","state_topic":"s"}`)
	h.say("s", "OFF")
	c, _, _ = h.e.command(h.device().Id, "switch_s", "on")
	time.AfterFunc(50*time.Millisecond, func() { h.say("s", "ON") })
	if !h.e.sent(c, "on") {
		t.Error("a reported command was not confirmed")
	}
}

func TestExpiryAndOffDelay(t *testing.T) {
	h := newHarness(t)
	h.say("homeassistant/binary_sensor/m/config", `{"name":"M","state_topic":"s","off_delay":0.05,"expire_after":0.3}`)
	h.expect(h.value("binary_sensor_m"), "unavailable")
	h.say("s", "ON")
	h.expect(h.value("binary_sensor_m"), "on")
	time.Sleep(120 * time.Millisecond)
	h.expect(h.value("binary_sensor_m"), "off")
	time.Sleep(300 * time.Millisecond)
	h.expect(h.value("binary_sensor_m"), "unavailable")
}

func TestBadAnnouncementsAreIgnored(t *testing.T) {
	h := newHarness(t)
	for i, payload := range []string{`{`, `[]`, `{"name":"x"}`, `{"command_topic":"a/#"}`, `{"command_topic":"$SYS/x"}`,
		`{"command_topic":"c","state_topic":"s","value_template":"{% include 'x' %}"}`, `{"command_topic":"c","availability":[3]}`, `null`} {
		h.say(fmt.Sprintf("homeassistant/switch/x%d/config", i), payload)
	}
	h.say("homeassistant/vacuum/x/config", `{"command_topic":"c"}`)
	h.say("homeassistant/device/x/config", `{"device":{"identifiers":["x"]},"components":{"a":7}}`)
	h.expect(fmt.Sprint(len(h.e.list())), "0")
	h.say("homeassistant/switch/ok/config", `{"command_topic":"c","state_topic":"s/+/x"}`)
	h.say("s/1/x", "ON")
	h.expect(h.value("switch_ok"), "on")
}

func TestTasmota(t *testing.T) {
	h := newHarness(t)
	var asked []string
	h.e.request = func(m outgoing) { asked = append(asked, m.topic+" "+m.payload) }
	h.retain("tasmota/discovery/00000049A3BC/config", `{"ip":"192.168.1.9","dn":"Kitchen","fn":["Kitchen",null],"hn":"k","mac":"00000049A3BC","md":"Plug","ty":0,"if":0,"ofln":"Offline","onln":"Online","state":["OFF","ON","TOGGLE","HOLD"],"sw":"15.0","t":"kitchen","ft":"%prefix%/%topic%/","tp":["cmnd","stat","tele"],"rl":[1,0,0,0],"so":{"4":0},"lt_st":0,"ver":1}`)
	h.retain("tasmota/discovery/00000049A3BC/sensors", `{"sn":{"Time":"2026-01-01T00:00:00","ENERGY":{"TotalStartTime":"x","Total":1.2,"Power":5},"DS18B20":{"Id":"0","Temperature":20.1},"TempUnit":"C"},"ver":1}`)
	h.retain("tele/kitchen/LWT", "Online")
	h.say("stat/kitchen/RESULT", `{"POWER":"ON"}`)
	h.say("tele/kitchen/SENSOR", `{"Time":"x","ENERGY":{"Total":2.5,"Power":60},"DS18B20":{"Temperature":20.5}}`)
	d := h.device()
	h.expect(d.Name+"/"+d.Domain+"/"+d.Identifiers[0].Value+d.ConfigurationUrl, "Kitchen/switch/00:00:00:49:a3:bchttp://192.168.1.9:80/")
	h.expect(ids(d.Inputs), "switch_relay1 sensor_ds18b20_temperature sensor_energy_power sensor_energy_total")
	h.expect(h.value("switch_relay1")+h.value("sensor_energy_power")+"/"+h.value("sensor_ds18b20_temperature"), "on60/20.5")
	h.say("stat/kitchen/STATUS10", `{"StatusSNS":{"ENERGY":{"Total":2.5,"Power":61}}}`)
	h.expect(h.value("sensor_energy_power"), "61")
	h.expect(h.command("switch_relay1", "off"), "cmnd/kitchen/POWER1 OFF")
	h.expect(strings.Join(asked[:2], ","), "cmnd/kitchen/STATE ,cmnd/kitchen/STATUS 10")
	h.say("tasmota/discovery/00000049A3BC/config", "")
	h.expect(fmt.Sprint(len(h.e.list())), "0")
}

func TestTasmotaLightAndShutter(t *testing.T) {
	h := newHarness(t)
	h.say("tasmota/discovery/AABBCCDDEEFF/config", `{"dn":"Bulb","fn":["Bulb"],"onln":"Online","ofln":"Offline","state":["OFF","ON"],"t":"b","ft":"%prefix%/%topic%/","tp":["cmnd","stat","tele"],"rl":[2,3,3],"lt_st":5}`)
	h.say("tele/b/LWT", "Online")
	h.say("tele/b/STATE", `{"POWER1":"ON","Dimmer":40,"HSBColor":"120,100,40","CT":250}`)
	h.say("stat/b/RESULT", `{"Shutter1":{"Position":30,"Direction":0}}`)
	h.expect(h.value("light_relay1")+h.value("light_relay1_brightness")+h.value("light_relay1_color")+h.value("light_relay1_color_temp"), "on40#00ff004000")
	h.expect(h.command("light_relay1_brightness", "70"), "cmnd/b/Dimmer 70")
	h.expect(h.command("light_relay1", "on"), "cmnd/b/Dimmer 40")
	h.expect(h.command("light_relay1_color", "#102030"), "cmnd/b/Color2 16,32,48")
	h.expect(h.value("cover_shutter1")+h.value("cover_shutter1_position"), "open30")
	h.expect(h.command("cover_shutter1_close", "press"), "cmnd/b/Backlog ShutterClose1")
}

func TestColorConversions(t *testing.T) {
	for _, rgb := range [][3]int{{255, 0, 0}, {0, 255, 0}, {255, 128, 0}, {10, 200, 90}} {
		h, s := rgbToHS(rgb)
		got := hsToRGB(h, s)
		scale := float64(max(rgb[0], rgb[1], rgb[2])) / 255
		for i := range rgb {
			if d := float64(got[i])*scale - float64(rgb[i]); d > 1.5 || d < -1.5 {
				t.Errorf("%v became %v", rgb, got)
				break
			}
		}
	}
	if got := formatColor(xyToRGB(0.701, 0.299)); got != "#ff0000" {
		t.Errorf("red in xy became %s", got)
	}
}

func TestSettingsPage(t *testing.T) {
	h := newHarness(t)
	announce := func(components string) string {
		return `{"dev":{"ids":"irr","name":"Irrigation","cu":"http://192.168.1.9/"},"o":{"name":"x"},"avty_t":"i/up","cmps":{` + components + `}}`
	}
	// As a controller without zones announces itself.
	h.retain("homeassistant/device/irr/config", announce(`"zone1":{"p":"switch"},"zone2":{"p":"switch"}`))
	d := h.device()
	h.expect(d.Name+"/"+d.Domain+"/"+d.ConfigurationUrl+ids(d.Inputs)+ids(d.Outputs), "Irrigation/device/http://192.168.1.9/")
	h.retain("homeassistant/device/irr/config", announce(`"zone1":{"p":"switch","cmd_t":"i/1"},"zone2":{"p":"switch"}`))
	h.retain("i/up", "online")
	next := h.device()
	h.expect(next.Id+next.Domain+next.ConfigurationUrl+ids(next.Outputs), d.Id+"switchhttp://192.168.1.9/switch_zone1")
	h.retain("homeassistant/device/irr/config", "")
	h.expect(fmt.Sprint(len(h.e.list())), "0")
	for _, u := range []string{"homeassistant://x", "javascript:alert(1)", "http://a:b@192.168.1.9/", "/x", "http://"} {
		h.expect(configurationURL(options{"configuration_url": u}), "")
	}
}
