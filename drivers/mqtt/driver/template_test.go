package driver

import (
	"strings"
	"testing"
)

func TestTemplatesRenderLikeHomeAssistant(t *testing.T) {
	for _, x := range []struct{ source, payload, want string }{
		{`{{ value_json.state }}`, `{"state":"ON"}`, "ON"},
		{`{{ value_json["contact"] }}`, `{"contact":false}`, "False"},
		{`{{ value_json.t }}`, `{"t":21.0}`, "21.0"},
		{`{{ value_json.t }}`, `{"t":null}`, "None"},
		{`{{ value_json.missing }}`, `{"t":1}`, ""},
		{`{{ value_json.a.b.c }}`, `{"a":{"b":{"c":12}}}`, "12"},
		{`{{ value_json.big }}`, `{"big":1700000000123}`, "1700000000123"},
		{`{% set values = {None:None,'idle':'idle','heat':'heating'} %}{{ values[value_json["s"]] }}`, `{"s":"heat"}`, "heating"},
		{`{% if "r" in value_json and value_json["r"] %} {% if value_json["p"] > 0 %} closing {% else %} opening {% endif %} {% else %} stopped {% endif %}`, `{"r":true,"p":5}`, "closing"},
		{`{{ {'off':0, 'low':1}[value_json["f"]] | default('None') }}`, `{"f":"zz"}`, "None"},
		{`{{ value_json["a"] | default('',True) | string | truncate(254, True, '', 0) }}`, `{"a":null}`, ""},
		{`{"p":{{ value_json['u'].get('progress', 'null') }},"b":{{ (value_json['u'].get('state') == 'updating')|lower }}}`, `{"u":{"state":"idle"}}`, `{"p":null,"b":false}`},
		{`{{ value_json.d | tojson }}`, `{"d":{"a":[1,2.5,true,null]}}`, `{"a":[1,2.5,true,null]}`},
		{`{{ value | int / 10 }}`, "215", "21.5"},
		{`{{ (value | float * 1.8 + 32) | round(1) }}`, "20", "68.0"},
		{`{{ '%0.1f' | format(value_json.t | float) }}`, `{"t":3.14159}`, "3.1"},
		{`{{ value.split(',')[1] }}`, "a,b,c", "b"},
		{`{{ value | regex_replace('^(.)x', '\\1-') }}`, "axb", "a-b"},
		{`{{ value | float(7) }}`, "zz", "7"},
		{`{{ value_json.x | is_defined }}`, `{"x":3}`, "3"},
		{`{{ iif(value == 'a', 'yes', 'no') }}`, "a", "yes"},
		{`{% for i in range(3) %}{{ i }}{% endfor %}`, "", "012"},
		{`{{ now().strftime('%Y') | length }}`, "", "4"},
	} {
		tpl, err := compileTemplate(x.source)
		if err != nil {
			t.Errorf("%s: %v", x.source, err)
			continue
		}
		if got, err := tpl.renderValue(x.payload, nil); err != nil || got != x.want {
			t.Errorf("%s\n got %q, %v\nwant %q", x.source, got, err, x.want)
		}
	}
}

func TestTemplatesAreContained(t *testing.T) {
	for _, source := range []string{
		`{% include "/etc/passwd" %}`, `{% import "/etc/passwd" as x %}`, `{% extends "/etc/passwd" %}`,
		`{{ '%.2f' % value }}`, `{{ `, strings.Repeat("x", maxTemplate+1),
		`{{ range(100000000) | list | length }}`, `{{ value | float }}`, `{{ value_json.x | is_defined }}`,
	} {
		tpl, err := compileTemplate(source)
		if err == nil {
			_, err = tpl.renderValue(`text`, nil)
		}
		if err == nil {
			t.Errorf("%.60s was accepted", source)
		}
	}
}
