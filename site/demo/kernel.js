// A small IAut server that runs inside the page. It answers the same addresses as the real one
// (see internal/api) from memory, so the unchanged web app can be tried without a server.
import { createHome } from './home.js';
import { EXAMPLES, commands, draft, question } from './assistant.js';

const json = (status, body) => ({ status, body });
const ok = (body) => json(200, body);
const done = () => json(204, null);
const fail = (status, error) => json(status, { error });
const id = (prefix) => prefix + '-' + Math.random().toString(36).slice(2, 8);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createKernel({ baseUrl }) {
  const home = createHome();
  const streams = new Set();
  const uploads = new Map();
  const pending = new Map();
  const find = (key) => home.devices.find((device) => device.key === key);

  function emit(event) {
    const bytes = new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
    for (const stream of streams) try { stream.enqueue(bytes); } catch { streams.delete(stream); }
  }

  // Devices

  function report(device, ioId, value) {
    const io = device.ios.find((item) => item.id === ioId);
    if (!io || io.value === value) return;
    io.value = value;
    emit({ kind: 'state', device: device.key, io: ioId, value });
    for (const rule of home.rules) {
      if (!rule.enabled) continue;
      for (const node of rule.graph.nodes) {
        if (node.type === 'trigger.state' && node.data.device === device.key && node.data.io === ioId && compare(node.data.op, value, node.data.value)) void run(rule, node);
      }
    }
  }

  /** What a physical device would do after a command. */
  function command(key, ioId, value) {
    const device = find(key), io = device?.ios.find((item) => item.id === ioId);
    if (!device || !io?.writable) return 'device or io not found';
    if (!device.online) return 'device is offline';
    if (io.type === 'button') {
      if (key === 'zwave/front-door') setTimeout(() => {
        // Somebody walks in when it is unlocked, and closes the door to lock it.
        report(device, 'state', ioId === 'lock' ? 'locked' : 'unlocked');
        report(device, 'door', ioId === 'lock' ? 'off' : 'on');
      }, 700);
      return '';
    }
    if (io.type === 'slider' && !Number.isFinite(Number(value))) return 'value must be a number';
    report(device, ioId, String(value));
    if (key === 'mqtt/garage-door') {
      report(device, 'state', value === 'on' ? 'opening' : 'closing');
      setTimeout(() => report(device, 'state', device.ios[0].value === 'on' ? 'open' : 'closed'), 2500);
    }
    if (key === 'mqtt/bedroom-ac') {
      const now = (name) => device.ios.find((item) => item.id === name).value;
      report(device, 'action', now('power') === 'off' ? 'off' : now('mode') === 'heat' ? 'heating' : 'cooling');
    }
    if (key === 'mqtt/fridge' && ioId === 'boost') setTimeout(() => report(device, 'watts', value === 'on' ? '120' : '45'), 400);
    if (key === 'mqtt/coffee') setTimeout(() => report(device, 'watts', value === 'on' ? '1140' : '0'), 400);
    return '';
  }

  const nudge = (key, ioId, change, low, high, digits = 0) => {
    const device = find(key), io = device?.ios.find((item) => item.id === ioId);
    if (io) report(device, ioId, Math.min(high, Math.max(low, Number(io.value) + change)).toFixed(digits));
  };
  setInterval(() => {
    const thermostat = find('mqtt/thermostat');
    if (thermostat) {
      const value = (name) => Number(thermostat.ios.find((io) => io.id === name).value);
      const gap = value('target') - value('temperature');
      report(thermostat, 'temperature', (value('temperature') + (gap > 0.2 ? 0.1 : -0.1)).toFixed(1));
      report(thermostat, 'state', gap > 0.2 ? 'heating' : 'idle');
    }
    nudge('systeminfo/server', 'cpu', Math.round(Math.random() * 6 - 3), 3, 24);
    const garden = find('mqtt/irrigation');
    if (garden?.ios.some((io) => io.writable && io.value === 'on')) nudge('mqtt/irrigation', 'moisture', 1, 0, 80);
  }, 4000);
  setInterval(() => {
    const motion = find('mqtt/motion');
    if (!motion) return;
    report(motion, 'motion', 'on');
    setTimeout(() => report(motion, 'motion', 'off'), 6000);
  }, 45000);

  // Automations

  function compare(op, have, want) {
    const a = parseFloat(have), b = parseFloat(want), numbers = Number.isFinite(a) && Number.isFinite(b);
    switch (op || 'any') {
      case 'any': return true;
      case 'eq': return numbers ? a === b : String(have).toLowerCase() === String(want).toLowerCase();
      case 'ne': return !compare('eq', have, want);
      case 'gt': return numbers && a > b;
      case 'lt': return numbers && a < b;
      default: return false;
    }
  }

  function problem(graph) {
    const nodes = graph?.nodes ?? [];
    if (!nodes.length) return 'a rule needs between 1 and 100 blocks';
    for (const node of nodes) {
      const need = { 'action.command': ['device', 'io'], 'action.ai': ['prompt'] }[node.type]
        ?? (node.type === 'trigger.time' ? ['time'] : node.type === 'action.delay' ? ['seconds'] : ['device', 'io']);
      for (const key of need) if (!node.data[key]) return `block "${node.id}": "${key}" is required`;
      // A button has nothing to send, so the value may be empty.
      if (node.type === 'action.command' && !('value' in node.data)) return `block "${node.id}": "value" is required`;
    }
    if (!nodes.some((node) => node.type.startsWith('trigger.'))) return 'a rule needs at least one trigger';
    if (!nodes.some((node) => node.type.startsWith('action.'))) return 'a rule needs at least one action';
    return '';
  }

  /** Follows the links from a trigger. A trial run only describes what would happen. */
  async function walk(graph, trigger, trial) {
    const steps = [{ node: trigger.id, type: trigger.type, status: 'ok' }];
    const follow = async (from, branch) => {
      for (const edge of graph.edges.filter((item) => item.from === from && (!branch || item.branch === branch))) {
        const node = graph.nodes.find((item) => item.id === edge.to);
        if (!node) continue;
        const step = { node: node.id, type: node.type, status: 'ok' }, data = node.data;
        steps.push(step);
        if (node.type.startsWith('condition.')) {
          const have = find(data.device)?.ios.find((io) => io.id === data.io)?.value;
          if (have === undefined) { Object.assign(step, { status: 'error', detail: 'device or io not found' }); continue; }
          const holds = compare(data.op, have, data.value);
          if (node.type === 'condition.ifelse') {
            step.branch = String(holds);
            step.detail = `${holds} (now ${have})`;
            await follow(node.id, step.branch);
            continue;
          }
          step.detail = holds ? `now ${have}` : `condition false (now ${have})`;
          if (!holds) { step.status = 'skipped'; continue; }
        } else if (node.type === 'action.command') {
          const error = trial ? '' : command(data.device, data.io, data.value);
          if (trial) Object.assign(step, { status: 'skipped', detail: `would set ${data.device}.${data.io}=${data.value}` });
          if (error) { Object.assign(step, { status: 'error', detail: error }); continue; }
        } else if (node.type === 'action.delay') {
          if (trial) Object.assign(step, { status: 'skipped', detail: `would wait ${data.seconds}s` });
          else await wait(Number(data.seconds) * 1000);
        } else if (trial) {
          Object.assign(step, { status: 'skipped', detail: 'would query the configured local AI (read-only)' });
        }
        await follow(node.id);
      }
    };
    await follow(trigger.id);
    return steps;
  }

  const lastRun = new Map();
  async function run(rule, trigger) {
    // A rule cannot start itself again within a second, as in the real kernel.
    if (Date.now() - (lastRun.get(rule.id) ?? 0) < 1000) return;
    lastRun.set(rule.id, Date.now());
    await walk(rule.graph, trigger, false);
  }
  const trial = async (graph) => (await Promise.all(graph.nodes.filter((node) => node.type.startsWith('trigger.')).map((node) => walk(graph, node, true)))).flat();

  let minute = '';
  setInterval(() => {
    const now = new Date(), time = now.toTimeString().slice(0, 5);
    if (time === minute) return;
    minute = time;
    const day = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][now.getDay()];
    for (const rule of home.rules.filter((item) => item.enabled)) {
      for (const node of rule.graph.nodes) {
        if (node.type === 'trigger.time' && node.data.time === time && (!node.data.days || node.data.days.split(',').includes(day))) void run(rule, node);
      }
    }
  }, 5000);

  // Assistant

  const shown = ({ device, io, value }) => ({ device: device.name, io: io.name, value });
  const sentence = (list) => list.map(({ device, io, value }) => `${device.name}: ${io.name.toLowerCase()} ${value === 'press' ? 'pressed' : value}`).join('\n');
  function execute(list) {
    const error = list.map(({ device, io, value }) => command(device.key, io.id, value)).find(Boolean);
    return ok({ reply: error ? `That did not work: ${error}.` : `Done.\n${sentence(list)}`, actions: list.map(shown) });
  }

  /** Why the assistant may not send these commands, or nothing when it may. */
  function refusal(list) {
    if (home.ai.autonomy === 'query') return 'The assistant may only answer questions. An administrator can change this under AI assistant.';
    const high = list.find(({ io }) => io.aiSecurityLevel === 3);
    return high && `${high.device.name} has high AI security, so I can never control it, not even with your confirmation. Use its card instead.`;
  }

  async function chat(body) {
    await wait(500);
    if (home.ai.mode === 'disabled') return fail(422, 'AI is disabled');
    const decision = body.confirmation ?? body.saveConfirmation ?? body.denyConfirmation;
    if (decision) {
      const action = pending.get(decision);
      pending.delete(decision);
      if (body.denyConfirmation) return ok({ reply: 'Request denied.' });
      return action ? action() : fail(422, 'This confirmation has expired.');
    }
    const message = body.message ?? '';
    const rule = draft(home, message);
    if (body.ruleEditor) {
      return rule ? ok({ reply: 'I updated the draft. Test it, then save it yourself.', ruleDraft: { ...rule, preview: await trial(rule.graph) } })
        : ok({ reply: 'In this demo I can only draft simple automations, such as “at 22:30 turn off all lights” or “when there is motion, turn on the floor lamp”.' });
    }
    if (rule) {
      const key = id('save');
      pending.set(key, () => {
        home.rules.push({ id: id('r'), name: rule.name, enabled: false, folderId: '', updatedAt: Date.now(), graph: rule.graph });
        return ok({ reply: 'Saved as a disabled automation. Review it under Automations, then enable it.' });
      });
      return ok({ reply: 'Here is a draft of that automation. Nothing is saved yet.', saveConfirmation: key, ruleDraft: { ...rule, preview: await trial(rule.graph) } });
    }
    const asks = /^\W*(what|which|who|why|how|when|is|are|was|were|does|did|has|have)\b/i.test(message);
    const list = asks ? [] : commands(home, message);
    if (list.length) {
      const refused = refusal(list);
      if (refused) return ok({ reply: refused });
      if (list.every(({ io }) => io.aiSecurityLevel === 1)) return execute(list);
      const key = id('confirm');
      // The settings may have changed since the question, so they are checked again.
      pending.set(key, () => { const now = refusal(list); return now ? ok({ reply: now }) : execute(list); });
      return ok({ reply: 'This needs your confirmation first.', confirmation: key, actions: list.map(shown) });
    }
    return ok({ reply: question(home, message) || `This demo has no language model, only a few prepared answers. ${EXAMPLES}` });
  }

  // Addresses

  async function media(method, path, query, body, contentType) {
    const list = ({ url, blob, ...item }) => item;
    const store = (name, kind, type, blob) => {
      const item = { id: id('scan'), name, kind, contentType: type || 'application/octet-stream', size: blob.size, createdAt: new Date().toISOString(), blob };
      home.media.push(item);
      return list(item);
    };
    if (path[2] === 'uploads') {
      if (method === 'POST') { const key = id('upload'); uploads.set(key, { ...body, parts: [] }); return json(201, { id: key }); }
      const upload = uploads.get(path[3]);
      if (!upload) return fail(404, 'not found');
      if (method === 'DELETE') { uploads.delete(path[3]); return done(); }
      upload.parts.push(body);
      const received = Number(query.get('offset')) + body.size;
      if (received < upload.size) return ok({ received });
      uploads.delete(path[3]);
      return ok({ received, media: store(upload.name, upload.kind, upload.contentType, new Blob(upload.parts)) });
    }
    if (!path[2]) return method === 'GET' ? ok(home.media.map(list)) : json(201, store(query.get('name'), query.get('kind'), contentType, body));
    const item = home.media.find((entry) => entry.id === path[2]);
    if (!item) return fail(404, 'not found');
    if (path[3]) return fail(502, 'The demo cannot transcribe recordings.');
    if (method === 'DELETE') {
      if (home.house.layout.scans?.some((scan) => scan.id === item.id)) return fail(409, 'The saved house still uses this scan.');
      home.media = home.media.filter((entry) => entry !== item);
      return done();
    }
    item.blob ??= await (await fetch(new URL(item.url, baseUrl))).blob();
    return ok(item.blob);
  }

  function saveHouse({ layout, revision }) {
    if (revision !== home.house.revision) return fail(409, 'The house was changed elsewhere.');
    const createdZones = [];
    for (const room of layout.rooms) {
      if (room.zoneId) continue;
      const zone = { id: id('zone'), name: room.name };
      room.zoneId = zone.id;
      home.zones.push(zone);
      createdZones.push(zone);
    }
    Object.assign(home.house, { layout, revision: revision + 1 });
    return ok({ revision: revision + 1, layout, createdZones });
  }

  const routes = {
    'GET system': () => ok(home.system),
    'GET setup': () => ok({ needsSetup: false }),
    'GET me': () => ok({ user: home.user, grants: [] }),
    'GET me/devices': () => ok(home.paired.filter((item) => item.userId === home.user.id)),
    'DELETE me/devices/*': ([, , key]) => { home.paired = home.paired.filter((item) => item.id !== key); return done(); },
    'GET me/ai-memory': () => ok({ enabled: home.memoryEnabled }),
    'PUT me/ai-memory': (_, body) => { home.memoryEnabled = body.enabled; return ok(body); },
    'DELETE me/ai-memory': done,
    'GET paired-devices': () => ok(home.paired),
    'DELETE paired-devices/*': ([, key]) => { home.paired = home.paired.filter((item) => item.id !== key); return done(); },
    'POST connections/invitation': () => json(201, { code: 'demo-invitation-not-valid', expiresAt: new Date(Date.now() + 600000).toISOString(), system: home.system, publicUrl: home.remote.status.url ?? '' }),
    'GET remote': () => ok(home.remote),
    'PUT remote': (_, body) => {
      const on = body.provider !== 'none', hostname = (body.hostname ?? '').replace(/^https?:\/\//, '');
      if (on && body.mode === 'named' && !body.token && !home.remote.hasToken) return fail(400, 'a named tunnel needs its token (from the Cloudflare dashboard)');
      home.remote = { ...home.remote, provider: body.provider, mode: body.mode, hostname, hasToken: !body.clearToken && (!!body.token || home.remote.hasToken),
        status: on ? { provider: body.provider, state: 'starting' } : { provider: 'none', state: 'off' } };
      if (on) setTimeout(() => { home.remote.status = { provider: body.provider, state: 'online', url: 'https://' + (body.mode === 'named' && hostname || 'demo.example.com') }; }, 2500);
      return ok(home.remote);
    },

    'GET devices': () => ok(home.devices),
    'POST devices/*/*/commands': ([, driver, device], body) => {
      const error = command(`${driver}/${device}`, body.io, body.value);
      return error ? fail(409, error) : ok({ status: 'ok' });
    },
    'PUT devices/*/*/zone': ([, driver, device], body) => { find(`${driver}/${device}`).zoneId = body.zoneId || undefined; return done(); },
    'PUT devices/*/*/name': ([, driver, device], body) => {
      const item = find(`${driver}/${device}`), original = item.driverName ?? item.name;
      item.name = body.name || original;
      item.driverName = item.name === original ? undefined : original;
      return done();
    },
    'PATCH devices/*/*/card': ([, driver, device], body) => {
      const item = find(`${driver}/${device}`);
      item.hiddenIos = item.ios.map((io) => io.id).filter((key) => !(body.show[key] ?? !item.hiddenIos.includes(key)));
      return done();
    },
    'PUT devices/*/*/ai-security': ([, driver, device], body) => {
      for (const io of find(`${driver}/${device}`).ios) {
        io.aiOverrideLevel = body.levels[io.id];
        io.aiSecurityLevel = io.aiOverrideLevel ?? io.aiSuggestedLevel;
      }
      return done();
    },
    'GET discoveries': () => ok(home.discoveries.map(({ device, ...item }) => item)),
    'POST discoveries/*/*': ([, driver, device]) => {
      const item = home.discoveries.find((entry) => entry.device.key === `${driver}/${device}`);
      if (!item) return fail(409, 'already added');
      home.discoveries = home.discoveries.filter((entry) => entry !== item);
      home.devices.push(item.device);
      return done();
    },
    'GET services': () => ok(home.services),
    'GET service-discoveries': () => ok([]),
    'GET drivers': () => ok(home.drivers),
    'GET drivers/*/configuration': ([, key]) => ok(home.driverConfigs[key] ?? { mode: 'none' }),
    'PUT drivers/*/configuration': ([, key], body) => {
      for (const field of home.driverConfigs[key].fields) if (field.type !== 'password' && field.key in body.values) field.value = body.values[field.key];
      return ok({ ok: true });
    },

    'GET zones': () => ok(home.zones),
    'POST zones': (_, body) => { const zone = { id: id('zone'), name: body.name }; home.zones.push(zone); return json(201, zone); },
    'PATCH zones/*': ([, key], body) => { const zone = home.zones.find((item) => item.id === key); zone.name = body.name; return ok(zone); },
    'DELETE zones/*': ([, key]) => {
      home.zones = home.zones.filter((item) => item.id !== key);
      for (const device of home.devices) if (device.zoneId === key) device.zoneId = undefined;
      return done();
    },
    'GET house3d': () => ok(home.house.enabled ? home.house : { enabled: false }),
    'PUT house3d': (_, body) => saveHouse(body),
    'PUT house3d/settings': (_, body) => { home.house.enabled = body.enabled; return ok(body); },
    'GET house3d/assets': () => ok({}),

    'GET rules': () => ok(home.rules),
    'POST rules': (_, body) => {
      const error = problem(body.graph);
      if (error) return fail(400, error);
      const rule = { id: id('r'), folderId: '', updatedAt: Date.now(), ...body };
      home.rules.push(rule);
      return json(201, rule);
    },
    'POST rules/dry-run': async (_, body) => { const error = problem(body.graph); return error ? fail(400, error) : ok(await trial(body.graph)); },
    'PUT rules/*': ([, key], body) => {
      const error = problem(body.graph);
      return error ? fail(400, error) : ok(Object.assign(home.rules.find((item) => item.id === key), body, { updatedAt: Date.now() }));
    },
    'PUT rules/*/folder': ([, key], body) => { home.rules.find((item) => item.id === key).folderId = body.folderId; return done(); },
    'DELETE rules/*': ([, key]) => { home.rules = home.rules.filter((item) => item.id !== key); return done(); },
    'GET rule-folders': () => ok(home.folders),
    'POST rule-folders': (_, body) => { const folder = { id: id('f'), name: body.name }; home.folders.push(folder); return json(201, folder); },
    'PATCH rule-folders/*': ([, key], body) => ok(Object.assign(home.folders.find((item) => item.id === key), { name: body.name })),
    'DELETE rule-folders/*': ([, key]) => {
      home.folders = home.folders.filter((item) => item.id !== key);
      for (const rule of home.rules) if (rule.folderId === key) rule.folderId = '';
      return done();
    },

    'GET users': () => ok(home.users),
    'PATCH users/*': ([, key], { password, ...body }) => {
      const user = home.users.find((item) => item.id === key), changed = { ...user, ...body };
      if (!home.users.some((item) => (item.id === key ? changed : item).role === 'admin' && !(item.id === key ? changed : item).disabled)) return fail(409, 'at least one active administrator is required');
      return ok(Object.assign(user, body));
    },
    'GET users/*/grants': ([, key]) => ok(home.grants[key] ?? []),
    'PUT users/*/grants': ([, key], body) => { home.grants[key] = body; return ok(body); },

    'GET ai/status': () => ok({ enabled: home.ai.mode !== 'disabled', connected: home.ai.mode !== 'disabled' }),
    'GET ai/models': () => ok(home.models),
    'GET ai/config': () => ok(home.ai),
    'PUT ai/config': (_, body) => {
      const old = home.ai;
      // Keys are never kept, only whether there is one. An empty key means the saved one stays.
      const hasKey = (clear, key, had) => !clear && (!!key || had);
      const { apiKey: localKey, ...local } = body.local, { apiKey, ...provider } = body.provider, { telegramToken, ...messaging } = body.messaging;
      home.ai = { ...old, mode: body.mode, autonomy: body.autonomy, routeModel: body.routeModel, localConfigured: body.mode === 'local' && !!local.endpoint,
        local: { ...local, hasKey: hasKey(body.clearLocalKey, localKey, old.local.hasKey) },
        provider: { ...provider, hasKey: hasKey(body.clearKey, apiKey, old.provider.hasKey) },
        messaging: { ...old.messaging, ...messaging, hasTelegramToken: hasKey(body.clearTelegramToken, telegramToken, old.messaging.hasTelegramToken) } };
      pending.clear();
      return ok(home.ai);
    },
    'GET ai/agent': () => fail(403, 'not part of the demo'),
    'POST ai/test': () => ok({ connected: true }),
    'POST ai/voice/test': () => fail(502, 'The demo has no speech service.'),
    'POST ai/telegram/link': () => fail(409, 'The demo is not connected to Telegram.'),
    'DELETE ai/telegram/link': done,
    'GET ai/gpu-history': () => ok({ configured: true, requests: home.gpu.map(({ samples, ...item }) => item), nextBefore: '' }),
    'GET ai/gpu-history/*': ([, , key]) => ok(home.gpu.find((item) => item.id === key)),
    'POST ai/chat': (_, body) => chat(body),

    'GET updates': () => ok(home.updates),
    'POST updates/check': () => { home.updates.checkedAt = new Date().toISOString(); return ok(home.updates); },
    'PUT updates/settings': (_, body) => { home.updates.auto = body.auto; return ok(home.updates); },
  };
  const table = Object.entries(routes).map(([key, handler]) => {
    const [method, pattern] = key.split(' ');
    return { method, parts: pattern.split('/'), handler };
  });

  return {
    async handle(method, url, body, contentType) {
      const path = url.pathname.replace(/^.*?\/api\/v1\//, '').split('/').map(decodeURIComponent);
      // A device key may arrive as one encoded part.
      const parts = path.flatMap((part) => part.split('/'));
      try {
        if (parts[0] === 'house3d' && parts[1] === 'media') return await media(method, parts, url.searchParams, body, contentType);
        if (parts[0] === 'house3d' && method === 'POST') return fail(502, 'The demo has no AI model that can study a scan. In IAut, the model you choose draws the rooms from it.');
        const route = table.find((item) => item.method === method && item.parts.length === parts.length && item.parts.every((part, i) => part === '*' || part === parts[i]));
        const answer = route ? await route.handler(parts, body) : fail(404, 'not part of the demo');
        // Callers get their own copy, as over a network.
        return { ...answer, body: answer.body == null ? null : structuredClone(answer.body) };
      } catch (error) {
        console.error('IAut demo:', method, url.pathname, error);
        return fail(404, 'not found');
      }
    },
    events(signal) {
      let own;
      return new ReadableStream({
        start(controller) {
          own = controller;
          streams.add(controller);
          controller.enqueue(new TextEncoder().encode(': connected\n\n'));
          signal?.addEventListener('abort', () => { streams.delete(controller); try { controller.error(new DOMException('Aborted', 'AbortError')); } catch { /* already closed */ } });
        },
        cancel() { streams.delete(own); },
      });
    },
  };
}
