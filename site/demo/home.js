// The made-up home that the demo shows. Nothing here comes from a real installation.
import house from '../house/house.json';

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const inDays = (days) => ago(-days * 1440);

const io = (id, name, type, value, extra = {}) => ({ id, name, type, value, writable: false, ...extra });
/** A writable input; level is the AI security level its driver suggests (1 low, 2 medium, 3 high). */
const input = (id, name, type, value, level = 1, extra = {}) =>
  io(id, name, type, value, { writable: true, aiSecurityLevel: level, aiSuggestedLevel: level, ...extra });
const power = (value, level) => input('power', 'Power', 'toggle', value, level);
const brightness = (value) => input('brightness', 'Brightness', 'slider', value, 1, { ranges: ['1', '100'] });

const device = (key, name, icon, zoneId, ios, extra = {}) => {
  const [driverId, id] = key.split('/');
  return { key, driverId, id, name, icon, zoneId, online: true, canControl: true, aiEnabled: true, hiddenIos: [], ios, ...extra };
};

export function createHome() {
  const user = { id: 'u-demo', name: 'demo', displayName: 'Demo Admin', role: 'admin', disabled: false, primary: true, createdAt: ago(200000) };
  const paired = (id, name, userId, userName, used, current) =>
    ({ id, userId, userName, name, createdAt: ago(60000), expiresAt: inDays(140), lastUsedAt: ago(used), lastIp: '192.0.2.' + (10 + used % 50), ...(current ? { current } : {}) });

  return {
    system: { id: 'demo', name: 'Maple Street', localUrl: 'http://iaut.example:8080', publicUrl: '' },
    user,
    users: [
      user,
      { id: 'u-sam', name: 'sam', displayName: 'Sam', role: 'user', disabled: false, createdAt: ago(150000) },
      { id: 'u-guest', name: 'guest', displayName: 'Weekend guest', role: 'guest', disabled: false, createdAt: ago(9000) },
    ],
    grants: {
      'u-sam': ['living', 'kitchen', 'bedroom'].map((scopeId) => ({ scope: 'zone', scopeId, level: 'control' })),
      'u-guest': [{ scope: 'zone', scopeId: 'living', level: 'read' }],
    },
    zones: house.rooms.map((room) => ({ id: room.zoneId, name: room.name })),
    devices: [
      device('mqtt/living-light', 'Ceiling light', 'light', 'living', [power('on'), brightness('70')]),
      device('mqtt/floor-lamp', 'Floor lamp', 'light', 'living', [power('on'), brightness('45')]),
      device('kasa/tv', 'TV plug', 'tv', 'living', [power('off', 2)]),
      device('mqtt/thermostat', 'Thermostat', 'thermostat', 'living', [
        io('temperature', 'Temperature (°C)', 'double', '20.6'), input('target', 'Target (°C)', 'slider', '21', 1, { ranges: ['16', '26', '0.5'] }),
        io('humidity', 'Humidity (%)', 'int', '46'), io('state', 'State', 'text', 'heating')]),
      device('mqtt/motion', 'Hallway motion', 'directions_walk', 'living', [io('motion', 'Motion', 'toggle', 'off'), io('lux', 'Light (lx)', 'int', '38'), io('battery', 'Battery (%)', 'int', '87')]),
      device('zwave/front-door', 'Front door', 'lock', 'living', [io('state', 'State', 'text', 'locked'), io('door', 'Door (on = open)', 'toggle', 'off'),
        input('lock', 'Lock', 'button', '', 3), input('unlock', 'Unlock', 'button', '', 3), io('battery', 'Battery (%)', 'int', '74')]),
      device('kasa/kitchen-lights', 'Kitchen lights', 'lightbulb', 'kitchen', [power('off'), brightness('80')]),
      device('mqtt/fridge', 'Fridge', 'kitchen', 'kitchen', [input('target', 'Fridge (°C)', 'slider', '4', 2, { ranges: ['2', '8', '1'] }), input('freezer', 'Freezer (°C)', 'slider', '-18', 2, { ranges: ['-24', '-14', '1'] }),
        input('boost', 'Fast cooling', 'toggle', 'off', 2), io('door', 'Door', 'text', 'closed'), io('watts', 'Consumption (W)', 'int', '45')]),
      device('mqtt/coffee', 'Coffee maker', 'coffee', 'kitchen', [power('off', 2), io('watts', 'Consumption (W)', 'int', '0')]),
      device('mqtt/leak', 'Sink leak sensor', 'water_drop', 'kitchen', [io('leak', 'Leak', 'text', 'dry'), io('battery', 'Battery (%)', 'int', '93')]),
      device('mqtt/bedside-lamp', 'Bedside lamp', 'light', 'bedroom', [power('off'), brightness('20')]),
      device('mqtt/bedroom-fan', 'Ceiling fan', 'air', 'bedroom', [power('off'), input('speed', 'Speed', 'slider', '2', 1, { ranges: ['1', '4'] })]),
      device('mqtt/bedroom-ac', 'Air conditioner', 'ac_unit', 'bedroom', [power('off'), input('mode', 'Mode', 'text', 'auto', 1, { ranges: ['auto', 'heat', 'cool'] }), input('target', 'Target (°C)', 'slider', '23', 1, { ranges: ['16', '30', '1'] }), io('action', 'Now', 'text', 'off')]),
      device('kasa/desk-light', 'Desk light', 'desk', 'office', [power('on')]),
      device('systeminfo/server', 'IAut server', 'monitor_heart', 'office', [io('cpu', 'CPU (%)', 'int', '6'), io('memory', 'Memory', 'text', '1.9 of 8 GB'),
        io('disk', 'Disk', 'text', '41 of 234 GB'), io('uptime', 'Uptime', 'text', '18 days')]),
      device('mqtt/garage-door', 'Garage door', 'garage', 'garage', [input('open', 'Open', 'toggle', 'off', 2), io('state', 'State', 'text', 'closed')]),
      device('zwave/garage-light', 'Garage light', 'wb_incandescent', 'garage', [power('off', 2)]),
      device('mqtt/irrigation', 'Irrigation', 'water_drop', 'garden', [input('lawn', 'Lawn', 'toggle', 'off', 2), input('beds', 'Vegetable beds', 'toggle', 'off', 2), io('moisture', 'Soil moisture (%)', 'int', '34')]),
      device('mqtt/porch-light', 'Porch light', 'outdoor_grill', 'garden', [power('off')], { online: false }),
    ],
    discoveries: [
      { name: 'Hallway light strip', options: [{ key: 'mqtt/hall-strip', driverId: 'mqtt', name: 'Hallway light strip', online: true }],
        device: device('mqtt/hall-strip', 'Hallway light strip', 'light', undefined, [power('off'), brightness('60'), input('color', 'Color', 'text', '#ffb951')]) },
      { name: 'Patio plug', options: [{ key: 'kasa/patio', driverId: 'kasa', name: 'Patio plug', online: true }],
        device: device('kasa/patio', 'Patio plug', 'power', undefined, [power('off', 2)]) },
    ],
    services: [],
    drivers: [
      { id: 'mqtt', state: 'ready', restarts: 0, name: 'MQTT', version: '0.1.0', publisher: 'IAUT', configurationMode: 'form' },
      { id: 'zwave', state: 'ready', restarts: 0, name: 'Z-Wave', version: '0.1.0', publisher: 'IAUT', configurationMode: 'form' },
      { id: 'kasa', state: 'ready', restarts: 1, name: 'Kasa switches', version: '0.1.0', publisher: 'IAUT', configurationMode: 'form' },
      { id: 'systeminfo', state: 'ready', restarts: 0, name: 'System info', version: '0.2.0', publisher: 'IAUT' },
    ],
    driverConfigs: {
      mqtt: { mode: 'form', title: 'MQTT (demo)', description: 'Devices connect to the broker that the driver runs. In this demo nothing is listening.', fields: [
        { key: 'username', label: 'Device user name', type: 'text', required: true, value: 'devices' },
        { key: 'password', label: 'Device password', type: 'password', required: false },
        { key: 'discovery', label: 'Add devices that announce themselves', type: 'checkbox', required: false, value: true }] },
      zwave: { mode: 'form', title: 'Z-Wave (demo)', fields: [
        { key: 'url', label: 'Z-Wave JS address', type: 'text', required: true, value: 'ws://127.0.0.1:3000' }] },
      kasa: { mode: 'form', title: 'Kasa switches (demo)', fields: [
        { key: 'interval', label: 'Seconds between checks', type: 'number', required: true, value: 10 },
        { key: 'dimming', label: 'Allow dimming', type: 'checkbox', required: false, value: true }] },
    },
    folders: [{ id: 'f-evening', name: 'Evenings' }, { id: 'f-garden', name: 'Garden' }],
    rules: [
      rule('r-motion', 'Light the way', true, 'f-evening', [
        ['trigger.state', 220, 30, { device: 'mqtt/motion', io: 'motion', op: 'eq', value: 'on' }],
        ['condition.ifelse', 220, 170, { device: 'mqtt/motion', io: 'lux', op: 'lt', value: '50' }],
        ['action.command', 40, 330, { device: 'mqtt/floor-lamp', io: 'power', value: 'on' }],
        ['action.command', 400, 330, { device: 'mqtt/floor-lamp', io: 'power', value: 'off' }],
      ], [['n1', 'n2'], ['n2', 'n3', 'true'], ['n2', 'n4', 'false']]),
      // IAut finishes one branch before the next, so the one that waits comes last.
      rule('r-night', 'Good night', true, 'f-evening', [
        ['trigger.time', 220, 30, { time: '23:00', days: '' }],
        ['action.command', 30, 180, { device: 'mqtt/living-light', io: 'power', value: 'off' }],
        ['action.command', 260, 180, { device: 'kasa/kitchen-lights', io: 'power', value: 'off' }],
        ['action.command', 490, 180, { device: 'mqtt/garage-door', io: 'open', value: 'off' }],
        ['action.delay', 260, 320, { seconds: '600', amount: '10', unit: 'minutes' }],
        ['action.command', 260, 460, { device: 'mqtt/bedside-lamp', io: 'power', value: 'off' }],
      ], [['n1', 'n2'], ['n1', 'n4'], ['n1', 'n3'], ['n3', 'n5'], ['n5', 'n6']]),
      rule('r-water', 'Water the beds when dry', true, 'f-garden', [
        ['trigger.time', 200, 30, { time: '06:30', days: 'mon,wed,fri' }],
        ['condition.state', 200, 170, { device: 'mqtt/irrigation', io: 'moisture', op: 'lt', value: '35' }],
        ['action.command', 200, 310, { device: 'mqtt/irrigation', io: 'beds', value: 'on' }],
        ['action.delay', 200, 450, { seconds: '900', amount: '15', unit: 'minutes' }],
        ['action.command', 200, 590, { device: 'mqtt/irrigation', io: 'beds', value: 'off' }],
      ], [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4'], ['n4', 'n5']]),
      rule('r-garage', 'Garage light follows the door', false, '', [
        ['trigger.state', 200, 30, { device: 'mqtt/garage-door', io: 'open', op: 'eq', value: 'on' }],
        ['action.command', 200, 180, { device: 'zwave/garage-light', io: 'power', value: 'on' }],
      ], [['n1', 'n2']]),
    ],
    house: {
      enabled: true, revision: 1,
      layout: { rooms: house.rooms.map((room) => ({ ...room, scanId: 'scan-house' })), scans: [{ id: 'scan-house', name: 'House', scope: 'house', ...house.placement }] },
    },
    media: [{ id: 'scan-house', name: house.modelName, kind: 'scan', contentType: 'model/gltf-binary', size: 0, createdAt: ago(30000), url: house.model }],
    ai: {
      mode: 'local', autonomy: 'actuate', routeModel: 'light', localConfigured: true, connected: true,
      reasoning: { endpoint: 'http://litellm:4000', heavyExternal: false, managed: true },
      local: { endpoint: 'http://litellm:4000', model: 'light', kind: 'litellm', hasKey: true },
      provider: { name: '', endpoint: '', model: '', hasKey: false },
      messaging: { telegramEnabled: false, hasTelegramToken: false, telegramHistoryExchanges: 200, telegramHistoryHours: 24, transcriptionUrl: '', transcriptionModel: 'whisper-1' },
    },
    models: { default: 'light', houseDefault: 'heavy', automatic: false, models: [{ id: 'light', label: 'Light (simulated)', external: false }, { id: 'heavy', label: 'Heavy (simulated)', external: false }] },
    memoryEnabled: true,
    gpu: gpuHistory(),
    updates: { configured: true, installed: { version: '0.1.0' }, latest: { version: '0.1.0', notes: '' }, available: false, state: 'idle', auto: false, checkedAt: ago(95), checkError: '', last: null },
    remote: { provider: 'none', mode: 'named', hostname: '', hasToken: false, status: { provider: 'none', state: 'off' }, viaTunnel: false },
    paired: [
      paired('p-this', 'This browser', 'u-demo', 'demo', 1, true),
      paired('p-phone', 'Android · Chrome', 'u-demo', 'demo', 42),
      paired('p-sam', 'iPhone · Safari', 'u-sam', 'sam', 310),
    ],
  };
}

function rule(id, name, enabled, folderId, blocks, links) {
  return { id, name, enabled, folderId, updatedAt: Date.now(), graph: {
    nodes: blocks.map(([type, x, y, data], index) => ({ id: 'n' + (index + 1), type, x, y, data })),
    edges: links.map(([from, to, branch]) => ({ from, to, ...(branch ? { branch } : {}) })),
  } };
}

function gpuHistory() {
  const request = (id, trigger, model, minutes, seconds, peak) => {
    const started = Date.now() - minutes * 60000, ended = started + seconds * 1000;
    const samples = Array.from({ length: 40 }, (_, i) => {
      const t = i / 39, load = Math.min(1, t * 6) * (t > 0.92 ? (1 - t) * 12 : 1);
      return { ts: Math.round(started + t * (ended - started)), gpuId: 'gpu-0', name: 'Demo GPU', usedMiB: Math.round(1400 + load * peak + Math.sin(i) * 60), totalMiB: 16384 };
    });
    return { id, source: 'ollama', model, trigger, started, ended, status: 'ok', samplingError: '', sampleCount: samples.length, samples };
  };
  return [request('g3', 'web_chat', 'light', 12, 3, 5200), request('g2', 'rule_editor', 'heavy', 190, 21, 10900), request('g1', 'web_chat', 'light', 1500, 4, 5100)];
}
