// Stands in for the language model: it recognises a few kinds of requests, so that the chat can be tried
// without any AI service. The safety levels are applied as IAut applies them.
const on = (value) => value === 'on';
const words = (text) => text.toLowerCase().replace(/[^a-z0-9:%. ]+/g, ' ').replace(/\s+/g, ' ').trim();
const plural = (word) => word.replace(/s$/, '');

export const EXAMPLES = 'Try “turn off the living room lights”, “open the garage door”, “unlock the front door”, “what is on?” or “turn off all lights every day at 22:30”.';

const isLight = (device) => /light|lamp/i.test(device.name);
const main = (device) => device.ios.find((io) => io.writable && io.type === 'toggle');

/** Devices that a request names, by their own name, their zone, or as "all lights". */
function matching(home, text) {
  const devices = home.devices.filter((device) => device.online);
  const named = devices.filter((device) => text.includes(device.name.toLowerCase()) || text.includes(plural(device.name.toLowerCase())));
  if (named.length) return named;
  const zone = home.zones.find((item) => text.includes(item.name.toLowerCase()) || text.includes(item.name.toLowerCase().split(' ')[0]));
  if (/\b(lights?|lamps?)\b/.test(text)) return devices.filter((device) => isLight(device) && (!zone || device.zoneId === zone.id));
  return devices.filter((device) => device.name.toLowerCase().split(' ').some((word) => word.length > 3 && new RegExp(`\\b${plural(word)}s?\\b`).test(text)));
}

/** The commands a request asks for. */
export function commands(home, raw) {
  const text = words(raw), found = matching(home, text), list = [];
  const number = text.match(/(\d+(?:\.\d+)?) ?(?:%|percent|degrees|°|c\b|$)/)?.[1];
  const off = /\b(off|close|stop|lock)\b/.test(text) && !/\bunlock\b/.test(text);
  const start = /\b(on|open|start|make|brew|water|unlock)\b/.test(text);
  for (const device of found) {
    const add = (io, value) => list.push({ device, io, value });
    const lock = device.ios.find((io) => io.id === (/\bunlock|open\b/.test(text) ? 'unlock' : 'lock'));
    const slider = device.ios.find((io) => io.type === 'slider' && io.writable);
    if (lock) { if (off || start) add(lock, 'press'); continue; }
    if (number && slider && /\b(set|dim|to|at|brightness)\b/.test(text)) {
      const [low, high] = slider.ranges.map(Number);
      const toggle = main(device);
      if (toggle && !on(toggle.value)) add(toggle, 'on');
      add(slider, String(Math.min(high, Math.max(low, Number(number)))));
      continue;
    }
    if ((off || start) && main(device)) add(main(device), off ? 'off' : 'on');
  }
  return list;
}

export function question(home, raw) {
  const text = words(raw);
  const shown = (device) => `${device.name}: ${device.online ? device.ios.filter((io) => io.value).map((io) => `${io.name.toLowerCase()} ${io.value}`).join(', ') : 'offline'}`;
  if (/\bwhat('?s| is| are)?\b.*\bon\b|which.*\bon\b/.test(text)) {
    const active = home.devices.filter((device) => device.ios.some((io) => io.writable && io.type === 'toggle' && on(io.value)));
    return active.length ? `These are on: ${active.map((device) => device.name).join(', ')}.` : 'Everything is off.';
  }
  const found = /\b(temperature|warm|cold|hot)\b/.test(text) ? home.devices.filter((device) => device.id === 'thermostat')
    : /\b(moisture|soil|garden)\b/.test(text) ? home.devices.filter((device) => device.id === 'irrigation') : matching(home, text);
  return found.length ? found.slice(0, 5).map(shown).join('\n') : '';
}

const DAYS = { weekday: 'mon,tue,wed,thu,fri', weekend: 'sat,sun' };

/** Turns "when …" and "at HH:MM …" into an automation graph. */
export function draft(home, raw) {
  const text = words(raw);
  const time = text.match(/\b(\d{1,2})(?::(\d{2}))? ?(am|pm)?\b(?! ?%)/);
  let trigger;
  if (/\bmotion|someone|movement\b/.test(text)) trigger = { type: 'trigger.state', data: { device: 'mqtt/motion', io: 'motion', op: 'eq', value: 'on' } };
  else if (/\bwhen\b.*\bgarage\b.*\bopen/.test(text)) trigger = { type: 'trigger.state', data: { device: 'mqtt/garage-door', io: 'open', op: 'eq', value: 'on' } };
  else if (/\bat\b|\bevery\b/.test(text) && time && (time[2] || time[3])) {
    const hour = Number(time[1]) % (time[3] ? 12 : 24) + (time[3] === 'pm' ? 12 : 0);
    const days = Object.keys(DAYS).find((name) => text.includes(name));
    trigger = { type: 'trigger.time', data: { time: `${String(hour).padStart(2, '0')}:${time[2] ?? '00'}`, days: days ? DAYS[days] : '' } };
  }
  if (!trigger) return null;
  // What starts the automation must not be read as what it does.
  const rest = text.replace(/\bwhen(ever)?\b.*?(,|\bthen\b|\bturn\b|\bclose\b|\bstart\b|\bset\b)/, '$2').replace(/\b(at|every day at) \d{1,2}(:\d{2})? ?(am|pm)?\b/, '');
  const actions = commands(home, rest).slice(0, 6);
  if (!actions.length) return null;
  const width = 230;
  const graph = {
    nodes: [{ id: 'n1', x: Math.max(30, 30 + (actions.length - 1) * width / 2), y: 30, ...trigger },
      ...actions.map(({ device, io, value }, i) => ({ id: 'n' + (i + 2), type: 'action.command', x: 30 + i * width, y: 190, data: { device: device.key, io: io.id, value } }))],
    edges: actions.map((_, i) => ({ from: 'n1', to: 'n' + (i + 2) })),
  };
  const name = raw.trim().replace(/[.!]+$/, '');
  return { name: (name[0].toUpperCase() + name.slice(1)).slice(0, 60), graph };
}
