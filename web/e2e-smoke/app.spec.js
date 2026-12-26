const { test, expect } = require('@playwright/test');

// Frontend flows against a mocked kernel API. A live-kernel run lives in the Go e2e job.

const admin = { id: 'u1', name: 'root', displayName: 'Root', role: 'admin', disabled: false, primary: true, createdAt: '2025-01-01T00:00:00Z' };
const kid = { id: 'u2', name: 'kid', displayName: 'Kid', role: 'user', disabled: false, createdAt: '2025-01-02T00:00:00Z' };

const APP_ORIGIN = process.env.IAUT_TEST_ORIGIN || 'http://127.0.0.1:4300';
const HOME = 'http://home.test:8080';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, x-iaut-device', 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS' };

function samplePDF(pageCount) {
  const kids = Array.from({ length: pageCount }, (_, index) => `${3 + index * 2} 0 R`).join(' ');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pageCount} /Kids [${kids}] >>`];
  for (let index = 0; index < pageCount; index++) {
    const stream = `${index % 2 ? '0 0 1' : '1 0 0'} rg 20 20 160 160 re f\n`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${4 + index * 2} 0 R /Resources << >> >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`);
  }
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

/**
 * Minimal in-memory kernel. Options: setup (needs first-run), delay (ms) for every response, user.
 * standalone: the app origin is NOT a kernel (like `npm start` or the future app); the kernel lives at HOME.
 */
async function mockKernel(page, { setup = false, delay = 0, user = admin, standalone = false, gated = false, strictBootstrap = false, tunnel = false, recovery = false, liveAssets = false } = {}) {
  const state = { setup, currentUser: user, meStatus: 200, users: [admin, kid], zones: [{ id: 'z1', name: 'Kitchen' }], logins: 0, putGrants: null,
    grants: [{ scope: 'device', scopeId: 'd1', level: 'read' }], grantsSaveStatus: 200,
    houseEnabled: true, houseRevision: 0, houseLayout: { rooms: [] }, houseMedia: [], houseMediaBytes: new Map(), houseUploadsStarted: 0, houseUploadGate: null, houseUploadStatus: 201, houseProposals: [], houseProposal: null, houseProposalError: '', houseProposalGate: null, houseRevisit: [], assetMetadata: [], assetDownloads: [], assetFailure: false,
    services: [], devices: [
      { key: 'dummy/lamp', driverId: 'dummy', id: 'lamp', name: 'Desk lamp', online: true, zoneId: 'z1', canControl: true, ios: [
        { id: 'switch', name: 'Power', type: 'toggle', value: 'off', writable: true },
        { id: 'level', name: 'Brightness', type: 'slider', value: '10', ranges: ['0', '100'], writable: true },
        { id: 'lux', name: 'Light', type: 'int', value: '42', writable: false }] },
      { key: 'dummy/fan', driverId: 'dummy', id: 'fan', name: 'Fan', online: false, canControl: true, ios: [{ id: 'power', type: 'toggle', value: 'off', writable: true }] },
    ],
    ai: { mode: 'disabled', autonomy: 'query', local: { endpoint: '', model: '' }, provider: { name: '', endpoint: '', model: '', hasKey: false }, localConfigured: false, connected: false },
    aiSaved: [], chats: [], chatRequests: [], aiError: '', aiReply: { reply: 'The lamp is off.', actions: [] }, aiConfirms: [], aiConfirmError: '', aiDenials: [], aiDenyError: '', aiRuleSaves: [], telegramLinks: 0, telegramUnlinks: 0, memoryEnabled: true, memoryClears: 0,
    gpuHistory: { configured: true, requests: [], nextBefore: '' }, gpuError: false,
    aiSecuritySaved: [], aiSecurityError: '', aiStatusRequests: 0, aiChatDelay: 0, aiJob: null, voiceTests: [], voiceError: '',
    remote: { provider: 'none', mode: 'named', hostname: '', hasToken: false, status: { provider: 'none', state: 'off' }, viaTunnel: false },
    remoteSaved: [], remoteNext: null,
    pairCode: 'iautp_good', deviceHeaders: [], pairRequests: [], selfPairings: 0, handoffs: 0, probes: 0,
    myDevices: [
      { id: 'pd1', userId: 'u1', userName: 'root', name: 'iPhone · Safari', createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-07-01T00:00:00Z', lastUsedAt: '2026-01-02T00:00:00Z', current: true },
      { id: 'pd2', userId: 'u1', userName: 'root', name: 'Android · Chrome', createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-07-01T00:00:00Z' }],
    pairedDevices: [
      { id: 'pd1', userId: 'u1', userName: 'root', name: 'iPhone · Safari', createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-07-01T00:00:00Z' },
      { id: 'pd3', userId: 'u2', userName: 'kid', name: 'Kid tablet', createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-07-01T00:00:00Z' }],
    rules: [], ruleFolders: [], ruleMoveStatus: 204, saved: [], dry: null, ruleDraft: null, ruleDraftError: '', draftRequests: [],
    commands: [], commandStarted: [], commandActive: 0, commandMaxActive: 0, commandStatus: 200, commandDelay: 0, devicesStatus: 200, renameStatus: 200, events: '', eventsGate: null,
    discoveries: [], discoveryAdds: [], discoveryStatus: 200,
    drivers: [{ id: 'dummy', state: 'ready', restarts: 0, name: 'Dummy', version: '1.0.0' }, { id: 'cam', state: 'broken', restarts: 3, lastError: 'boom' }],
    driverConfigs: {}, driverConfigSaved: [] };
  const send = async (route, status, json) => {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    await route.fulfill({ status, json, headers: cors });
  };
  if (!liveAssets) await page.route('https://dl.polyhaven.org/**', async (route) => {
    state.assetDownloads.push(route.request().url());
    if (state.assetFailure) return route.fulfill({ status: 503, headers: cors });
    if (route.request().url().endsWith('.bin')) {
      const binary = Buffer.alloc(36);
      [-0.3, 0, -0.3, 0.3, 0, -0.3, 0, 1, 0.3].forEach((value, i) => binary.writeFloatLE(value, i * 4));
      return route.fulfill({ status: 200, body: binary, headers: cors });
    }
    return route.fulfill({ status: 200, headers: cors, json: {
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], buffers: [{ uri: 'triangle.bin', byteLength: 36 }],
      bufferViews: [{ buffer: 0, byteLength: 36 }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-0.3, 0, -0.3], max: [0.3, 1, 0.3] }],
    } });
  });
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (standalone && new URL(req.url()).origin === APP_ORIGIN) {
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html></html>' });
    }
    const path = new URL(req.url()).pathname.replace('/api/v1', '');
    const m = req.method();
    const authed = (req.headers()['authorization'] || '') === 'Bearer iaut_token';
    const body = path === '/house3d/media' ? null : req.postDataJSON?.() ?? null;
    const deviceKey = req.headers()['x-iaut-device'];
    if (deviceKey) state.deviceHeaders.push({ path, key: deviceKey });

    if (path === '/connections/probe' && m === 'POST') {
      state.probes++;
      return send(route, body.code === state.pairCode ? 200 : 401, body.code === state.pairCode ? { id: 'sys-home', name: 'Beach House' } : { error: 'invalid invitation' });
    }
    if (path === '/pair' && m === 'POST') {
      state.pairRequests.push(body);
      if (body.code !== state.pairCode) return send(route, 400, { error: 'invalid or expired pairing code' });
      state.pairCode = null;
      return send(route, 201, { key: 'iautd_new', device: { id: 'pd9', userId: 'u1', userName: 'root', name: body.name, createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-07-01T00:00:00Z' },
        system: { id: 'sys-home', name: 'Beach House', localUrl: state.localUrl }, publicUrl: 'https://home.example.com' });
    }
    const bootstrapAccepted = deviceKey === 'test-bootstrap' && (state.setup || recovery && !state.recovered) && !tunnel;
    if (gated && (!deviceKey || strictBootstrap && !bootstrapAccepted && deviceKey !== 'iautd_bootstrapped') && !(authed && !deviceKey)) {
      return send(route, 401, { error: 'invitation required', code: 'device_required', bootstrapAvailable: (state.setup || recovery && !state.recovered) && !tunnel, recoveryAvailable: recovery && !state.recovered && !tunnel });
    }
    if (path === '/system') return send(route, 200, { id: 'sys-home', name: 'Beach House', localUrl: state.localUrl, publicUrl: state.publicUrl });
    if (path === '/connections/invitation' && m === 'POST') {
      state.invitedUser = body.userId;
      state.pairCode = 'iautp_fresh';
      return send(route, 201, { code: state.pairCode, expiresAt: new Date(Date.now() + 600000).toISOString(), system: { id: 'sys-home', name: 'Beach House', localUrl: state.localUrl }, publicUrl: state.remote.status.url || '' });
    }
    if (path === '/connections/handoff' && m === 'POST') {
      state.handoffs++;
      return send(route, 201, { code: 'iautp_handoff', expiresAt: new Date(Date.now() + 600000).toISOString() });
    }
    if (path === '/me/pairing' && m === 'POST') {
      state.selfPairings++;
      return send(route, 201, { code: 'iautp_fresh', expiresAt: new Date(Date.now() + 600000).toISOString(), system: { id: 'sys-home', name: 'Beach House', localUrl: state.localUrl }, publicUrl: 'https://home.example.com' });
    }
    if (path === '/me/devices' && m === 'GET') return send(route, 200, state.myDevices);
    if (path === '/me/ai-memory' && m === 'GET') return send(route, 200, { enabled: state.memoryEnabled });
    if (path === '/me/ai-memory' && m === 'PUT') {
      state.memoryEnabled = body.enabled;
      return send(route, 200, { enabled: state.memoryEnabled });
    }
    if (path === '/me/ai-memory' && m === 'DELETE') {
      state.memoryClears++;
      return send(route, 204, null);
    }
    if (path.startsWith('/me/devices/') && m === 'DELETE') {
      state.myDevices = state.myDevices.filter((d) => d.id !== path.split('/')[3]);
      return send(route, 204, null);
    }
    if (path === '/paired-devices' && m === 'GET') return send(route, 200, state.pairedDevices);
    if (path.startsWith('/paired-devices/') && m === 'DELETE') {
      state.pairedDevices = state.pairedDevices.filter((d) => d.id !== path.split('/')[2]);
      return send(route, 204, null);
    }
    if (path === '/setup' && m === 'GET') return send(route, 200, { needsSetup: state.setup });
    if (path === '/setup' && m === 'POST') {
      state.setup = false;
      return send(route, 201, { user: admin, key: 'iautd_bootstrapped' });
    }
    if (path === '/auth/login') {
      state.logins++;
      if (body.password !== 'password1') return send(route, 401, { error: 'invalid credentials' });
      if (deviceKey === 'test-bootstrap' && recovery) state.recovered = true;
      return send(route, 200, { token: 'iaut_token', user: state.currentUser, ...(deviceKey === 'test-bootstrap' ? { key: 'iautd_bootstrapped' } : {}) });
    }
    if (!authed) return send(route, 401, { error: 'authentication required' });
    if (path === '/me') return state.meStatus === 200 ? send(route, 200, { user: state.currentUser, grants: [] }) : send(route, state.meStatus, { error: 'refresh failed' });
    if (path === '/auth/logout') return send(route, 204, null);
    if (path === '/drivers') return send(route, 200, state.drivers);
    if (path.startsWith('/drivers/') && path.endsWith('/configuration')) {
      if (state.currentUser.role !== 'admin') return send(route, 403, { error: 'admin only' });
      const id = path.split('/')[2];
      if (m === 'GET') return send(route, 200, state.driverConfigs[id]);
      if (m === 'PUT') {
        state.driverConfigSaved.push({ id, values: body.values });
        return send(route, 200, { ok: true });
      }
    }
    if (path === '/devices' && m === 'GET') return state.devicesStatus === 200 ? send(route, 200, state.devices) : send(route, state.devicesStatus, { error: 'device load failed' });
    if (path === '/services' && m === 'GET') return send(route, 200, state.services);
    if (path === '/discoveries' && m === 'GET') {
      if (state.currentUser.role !== 'admin') return send(route, 403, { error: 'admin only' });
      return state.discoveryStatus === 200 ? send(route, 200, state.discoveries) : send(route, state.discoveryStatus, { error: 'discovery failed' });
    }
    if (path.startsWith('/discoveries/') && m === 'POST') {
      if (state.currentUser.role !== 'admin') return send(route, 403, { error: 'admin only' });
      const key = path.slice('/discoveries/'.length);
      const item = state.discoveries.find((d) => d.options.some((o) => o.key === key));
      if (!item) return send(route, 409, { error: 'already added' });
      const option = item.options.find((o) => o.key === key);
      state.discoveryAdds.push(key);
      state.devices.push({ key, driverId: option.driverId, id: key.split('/')[1], name: option.name, online: true, canControl: true, ios: [] });
      state.discoveries = state.discoveries.filter((d) => d !== item);
      return send(route, 204, null);
    }
    if (path.startsWith('/devices/') && path.endsWith('/ai-security') && m === 'PUT') {
      if (state.aiSecurityError) return send(route, 400, { error: state.aiSecurityError });
        if (state.currentUser.role !== 'admin') return send(route, 403, { error: 'admin only' });
      const key = path.slice('/devices/'.length, -'/ai-security'.length);
      state.aiSecuritySaved.push({ key, levels: body.levels });
      state.devices = state.devices.map((d) => d.key !== key ? d : { ...d, ios: d.ios.map((io) => ({
        ...io, aiOverrideLevel: body.levels[io.id], aiSecurityLevel: body.levels[io.id] ?? io.aiSuggestedLevel ?? 2,
      })) });
      return send(route, 204, null);
    }
    if (path === '/events') {
      if (state.eventsGate) await state.eventsGate;
      return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: ': connected\n\n' + state.events });
    }
    if (path.startsWith('/devices/') && path.endsWith('/commands') && m === 'POST') {
      state.commandStarted.push({ path, ...body });
      state.commandActive++;
      state.commandMaxActive = Math.max(state.commandMaxActive, state.commandActive);
      if (state.commandDelay) await new Promise((r) => setTimeout(r, state.commandDelay));
      state.commands.push({ path, ...body });
      state.commandActive--;
      return send(route, state.commandStatus, state.commandStatus === 200 ? { status: 'ok' } : { error: 'driver said no' });
    }
    if (path.startsWith('/devices/') && path.endsWith('/zone') && m === 'PUT') {
      state.zonePut = { path, ...body };
      const key = path.slice('/devices/'.length, -'/zone'.length);
      state.devices = state.devices.map((d) => d.key === key ? { ...d, zoneId: body.zoneId || undefined } : d);
      return send(route, 204, null);
    }
    if (path === '/zones' && m === 'GET') return send(route, 200, state.zones);
    if (path === '/house3d' && m === 'GET') return send(route, 200, state.houseEnabled
      ? { enabled: true, revision: state.houseRevision, layout: state.houseLayout } : { enabled: false });
    if (path === '/house3d/media') {
      if (state.currentUser.role !== 'admin') return send(route, 403, { error: 'admin only' });
      if (m === 'GET') return send(route, 200, state.houseMedia);
      if (m === 'POST') {
        const url = new URL(req.url());
        const bytes = req.postDataBuffer();
        const uploadNumber = ++state.houseUploadsStarted;
        if (state.houseUploadGate) await state.houseUploadGate(uploadNumber);
        if (state.houseUploadStatus !== 201) return send(route, state.houseUploadStatus, { error: 'upload failed' });
        const item = { id: String(state.houseMediaBytes.size + 1), name: url.searchParams.get('name'), kind: url.searchParams.get('kind'),
          contentType: req.headers()['content-type'] || '', size: bytes.length, createdAt: new Date().toISOString() };
        state.houseMedia.push(item);
        state.houseMediaBytes.set(item.id, bytes);
        return send(route, 201, item);
      }
    }
    if (path.startsWith('/house3d/media/') && (m === 'GET' || m === 'DELETE')) {
      if (state.currentUser.role !== 'admin') return send(route, 403, { error: 'admin only' });
      const id = path.slice('/house3d/media/'.length);
      if (!state.houseMediaBytes.has(id)) return send(route, 404, { error: 'not found' });
      if (m === 'GET') return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/octet-stream' }, body: state.houseMediaBytes.get(id) });
      if (m === 'DELETE') {
        state.houseMedia = state.houseMedia.filter((item) => item.id !== id);
        state.houseMediaBytes.delete(id);
        return send(route, 204, null);
      }
    }
    if (path === '/house3d/assets' && m === 'GET') {
      state.assetMetadata.push('catalog');
      if (liveAssets) return send(route, 200, { ArmChair_01: { type: 2, name: 'Arm Chair 01', tags: ['chair'] } });
      return send(route, 200, {
        test_chair: { type: 2, name: 'Wooden Chair', tags: ['chair'] },
        test_kettle: { type: 2, name: 'Kettle', tags: ['kettle', 'kitchen'] },
      });
    }
    if (path.startsWith('/house3d/assets/') && m === 'GET') {
      const id = path.substring('/house3d/assets/'.length);
      state.assetMetadata.push(id);
      if (liveAssets) {
        const { execFileSync } = require('node:child_process');
        const body = execFileSync('curl', ['-fsS', '--max-time', '20', '-H', 'User-Agent: IAut/1.0 (https://github.com/Vinggui/IAut; 3D house)', `https://api.polyhaven.com/files/${id}`], { encoding: 'utf8' });
        return send(route, 200, JSON.parse(body));
      }
      const base = 'https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/';
      return send(route, 200, { gltf: { '1k': { gltf: {
        url: `${base}${id}.gltf`, size: 1024, include: { 'triangle.bin': { url: `${base}triangle.bin`, size: 36 } },
      } } } });
    }
    if (path === '/house3d/settings' && m === 'PUT') {
      if (state.currentUser.role !== 'admin') return send(route, 403, { error: 'admin only' });
      state.houseEnabled = body.enabled;
      return send(route, 200, { enabled: state.houseEnabled });
    }
    if (path === '/house3d' && m === 'PUT') {
      if (state.currentUser.role !== 'admin') return send(route, 403, { error: 'admin only' });
      if (!state.houseEnabled || body.revision !== state.houseRevision) return send(route, 409, { error: 'house changed' });
      state.houseRevision++;
      state.houseLayout = body.layout;
      const createdZones = [];
      for (const room of state.houseLayout.rooms) {
        if (!room.zoneId) {
          const zone = { id: 'z' + (state.zones.length + 1), name: room.name };
          state.zones.push(zone);
          createdZones.push(zone);
          room.zoneId = zone.id;
        }
      }
      return send(route, 200, { revision: state.houseRevision, layout: state.houseLayout, createdZones });
    }
    if (path === '/house3d/proposal' && m === 'POST') {
      if (state.currentUser.role !== 'admin') return send(route, 403, { error: 'admin only' });
      if (state.ai.mode === 'external' && !body.externalConsent) return send(route, 403, { error: 'consent required' });
      state.houseProposals.push(body);
      if (state.houseProposalGate) await state.houseProposalGate(body, state.houseProposals.length);
      if (state.houseProposalError) return send(route, 502, { error: state.houseProposalError });
      const layout = structuredClone(state.houseProposal ?? body.layout);
      if (body.stage === 'geometry') {
        for (const room of layout.rooms) room.objects = body.layout.rooms.find((old) => old.id === room.id)?.objects ?? [];
      }
      return send(route, 200, body.reviewFrames ? { layout, revisit: state.houseRevisit } : layout);
    }
    if (/^\/house3d\/media\/[^/]+\/narration$/.test(path) && m === 'POST') {
      if (state.currentUser.role !== 'admin') return send(route, 403, { error: 'admin only' });
      state.houseNarrationRequests ??= [];
      state.houseNarrationRequests.push(body);
      if (state.houseNarrationProxyError) return route.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad gateway</html>' });
      if (state.houseNarrationError) return send(route, 502, { error: state.houseNarrationError });
      return send(route, 200, { segments: state.houseNarration ?? [], next: body.start + 30, done: true });
    }
    if (path === '/zones' && m === 'POST') {
      const z = { id: 'z' + (state.zones.length + 1), name: body.name };
      state.zones.push(z);
      return send(route, 201, z);
    }
    if (path.startsWith('/zones/') && m === 'PATCH') {
      if (state.renameStatus !== 200) return send(route, state.renameStatus, { error: 'rename failed' });
      const z = state.zones.find((item) => item.id === path.slice('/zones/'.length));
      z.name = body.name;
      return send(route, 200, z);
    }
    if (path.startsWith('/zones/') && m === 'DELETE') {
      state.zones = state.zones.filter((item) => item.id !== path.slice('/zones/'.length));
      return send(route, 204, null);
    }
    if (path === '/ai/telegram/link' && m === 'POST') {
      state.telegramLinks++;
      return state.ai.messaging?.telegramEnabled ? send(route, 201, { command: '/link test-once', expiresAt: new Date(Date.now() + 600000).toISOString() }) : send(route, 409, { error: 'enable Telegram and AI first' });
    }
    if (path === '/ai/telegram/link' && m === 'DELETE') {
      state.telegramUnlinks++;
      return send(route, 204, null);
    }
    if (state.currentUser.role !== 'admin' && !['/ai/status', '/ai/chat'].includes(path)) return send(route, 403, { error: 'admin only' });
    if (state.currentUser.role === 'guest' && ['/ai/status', '/ai/chat'].includes(path)) return send(route, 403, { error: 'guests forbidden' });
    if (path === '/users' && m === 'GET') return send(route, 200, state.users);
    if (path === '/users' && m === 'POST') {
      const u = { id: 'u' + (state.users.length + 1), name: body.name, displayName: body.displayName || body.name, role: body.role, disabled: false, createdAt: '2025-02-01T00:00:00Z' };
      state.users.push(u);
      return send(route, 201, u);
    }
    if (path === '/users/u2/grants' && m === 'GET') return send(route, 200, state.grants);
    if (path === '/users/u2/grants' && m === 'PUT') {
      if (state.grantsSaveStatus !== 200) return send(route, state.grantsSaveStatus, { error: 'save failed' });
      state.putGrants = body;
      state.grants = body;
      return send(route, 200, body);
    }
    if (path === '/ai/config' && m === 'GET') return send(route, 200, state.ai);
    if (path === '/ai/status') {
      state.aiStatusRequests++;
      return send(route, 200, { enabled: state.ai.mode !== 'disabled', connected: state.ai.mode !== 'disabled' && state.ai.connected, reasoningEnabled: !!state.ai.reasoning && state.twoReasoningModes !== false, ...(state.aiStatusError ? { error: state.aiStatusError } : {}) });
    }
    if (path === '/ai/config' && m === 'PUT') {
      state.aiSaved.push(body);
      if (body.mode === 'local' && !state.ai.reasoning && !/^https?:\/\//.test(body.local.endpoint)) return send(route, 400, { error: 'local endpoint: must be an http(s) URL' });
      state.ai = { reasoning: state.ai.reasoning, mode: body.mode, autonomy: body.autonomy, local: body.local,
        provider: { name: body.provider.name, endpoint: body.provider.endpoint, model: body.provider.model, hasKey: !!body.provider.apiKey },
        messaging: { telegramEnabled: body.messaging.telegramEnabled, hasTelegramToken: body.clearTelegramToken ? false : !!body.messaging.telegramToken || state.ai.messaging?.hasTelegramToken, transcriptionUrl: body.messaging.transcriptionUrl, transcriptionModel: body.messaging.transcriptionModel, telegramHistoryExchanges: body.messaging.telegramHistoryExchanges, telegramHistoryHours: body.messaging.telegramHistoryHours },
        localConfigured: (body.mode === 'local' || body.mode === 'local_proxy') && (!!state.ai.reasoning || !!body.local.endpoint), connected: false };
      return send(route, 200, state.ai);
    }
    if (path === '/remote' && m === 'GET') {
      // A tunnel that was "starting" comes online on the next poll.
      if (state.remoteNext) { state.remote = { ...state.remote, status: state.remoteNext }; state.remoteNext = null; }
      return send(route, 200, state.remote);
    }
    if (path === '/remote' && m === 'PUT') {
      state.remoteSaved.push(body);
      const token = body.clearToken ? false : !!body.token || state.remote.hasToken;
      const host = (body.hostname || '').replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase();
      if (body.provider === 'cloudflare' && body.mode === 'named' && !token) return send(route, 400, { error: 'a named tunnel needs its token (from the Cloudflare dashboard)' });
      const on = body.provider !== 'none';
      state.remote = { ...state.remote, provider: body.provider, mode: body.mode, hostname: host, hasToken: token,
        status: on ? { provider: body.provider, state: 'starting' } : { provider: 'none', state: 'off' } };
      state.remoteNext = on ? { provider: body.provider, state: 'online', url: body.mode === 'quick' ? 'https://random-words.trycloudflare.com' : 'https://' + host } : null;
      return send(route, 200, state.remote);
    }
    if (path === '/ai/gpu-history') return state.gpuError ? send(route, 503, { error: 'unavailable' }) : send(route, 200, state.gpuHistory);
    if (path.startsWith('/ai/gpu-history/')) {
      const record = state.gpuHistory.requests.find((r) => r.id === path.split('/').pop());
      return record ? send(route, 200, record) : send(route, 404, { error: 'missing' });
    }
    if (path === '/ai/test') { state.ai.connected = true; return send(route, 200, { connected: true }); }
    if (path === '/ai/voice/test') {
      state.voiceTests.push({ ...state.ai.messaging });
      return state.voiceError ? send(route, 502, { error: state.voiceError }) : send(route, 200, { connected: true });
    }
    if (path === '/ai/sequences/job-1') {
      if (m === 'DELETE') state.aiJob = { ...state.aiJob, status: 'cancelled', completed: 1 };
      return send(route, 200, state.aiJob);
    }
    if (path === '/ai/chat') {
      state.chatRequests.push(body);
      if (body.message && state.heavyMissing && !body.allowLightFallback) return send(route, 502, { error: 'Heavy reasoning is unavailable. Confirm using the light model for this task' });
      if (body.message && state.heavyExternal && !body.externalConsent) return send(route, 502, { error: 'Heavy reasoning uses an external provider. Confirm sending this task and its context' });
      if (state.aiChatDelay) await new Promise((resolve) => setTimeout(resolve, state.aiChatDelay));
      if (state.aiError) return send(route, 422, { error: state.aiError });
      if (body.denyConfirmation) {
        state.aiDenials.push(body.denyConfirmation);
        return state.aiDenyError ? send(route, 503, { error: state.aiDenyError }) : send(route, 200, { reply: 'Request denied.' });
      }
      if (body.ruleEditor) {
        state.draftRequests.push(body);
        return state.ruleDraftError
          ? send(route, 502, { error: state.ruleDraftError })
          : send(route, 200, { reply: state.ruleDraft?.clarification || state.ruleDraft?.reply || 'Draft updated.', ruleDraft: state.ruleDraft });
      }
      if (body.saveConfirmation) {
        state.aiRuleSaves.push(body.saveConfirmation);
        return send(route, 200, { reply: 'Automation saved disabled for review in the editor.' });
      }
      if (body.confirmation) {
        state.aiConfirms.push(body.confirmation);
        if (state.aiConfirmError) return send(route, 503, { error: state.aiConfirmError });
        return send(route, 200, state.aiJob ? { reply: 'Lighting sequence started.', job: state.aiJob } : { reply: 'Confirmed device commands completed.' });
      }
      state.chats.push(body.message);
      return send(route, 200, state.aiReply);
    }
    if (path === '/rules' && m === 'GET') return send(route, 200, state.rules);
    if (path === '/rule-folders' && m === 'GET') return send(route, 200, state.ruleFolders);
    if (path === '/rule-folders' && m === 'POST') {
      const folder = { id: 'f' + (state.ruleFolders.length + 1), name: body.name };
      state.ruleFolders.push(folder);
      return send(route, 201, folder);
    }
    if (path.startsWith('/rule-folders/') && m === 'PATCH') {
      const folder = state.ruleFolders.find((f) => f.id === path.split('/')[2]);
      folder.name = body.name;
      return send(route, 200, folder);
    }
    if (path.startsWith('/rule-folders/') && m === 'DELETE') {
      const id = path.split('/')[2];
      state.ruleFolders = state.ruleFolders.filter((f) => f.id !== id);
      state.rules = state.rules.map((r) => r.folderId === id ? { ...r, folderId: '' } : r);
      return send(route, 204, null);
    }
    if (/^\/rules\/[^/]+\/folder$/.test(path) && m === 'PUT') {
      if (state.ruleMoveStatus !== 204) return send(route, state.ruleMoveStatus, { error: 'move failed' });
      const rule = state.rules.find((r) => r.id === path.split('/')[2]);
      rule.folderId = body.folderId;
      return send(route, 204, null);
    }
    if (path === '/rules/draft' && m === 'POST') {
      state.draftRequests.push(body);
      return state.ruleDraftError
        ? send(route, 502, { error: state.ruleDraftError })
        : send(route, 200, state.ruleDraft);
    }
    if (path === '/rules' && m === 'POST') {
      const r = { id: 'r' + (state.rules.length + 1), updatedAt: 1, ...body };
      state.saved.push(body);
      state.rules.push(r);
      return send(route, 201, r);
    }
    if (path === '/rules/dry-run') {
      state.dry = body;
      return send(route, 200, [{ node: 'n1', type: 'trigger.state', status: 'ok' }, { node: 'n2', type: 'action.command', status: 'skipped', detail: 'would set dummy/lamp.switch=on' }]);
    }
    if (path.startsWith('/rules/') && m === 'PUT') {
      const i = state.rules.findIndex((r) => r.id === path.split('/')[2]);
      state.rules[i] = { ...state.rules[i], ...body };
      state.saved.push(body);
      return send(route, 200, state.rules[i]);
    }
    if (path.startsWith('/rules/') && m === 'DELETE') {
      state.rules = state.rules.filter((r) => r.id !== path.split('/')[2]);
      return send(route, 204, null);
    }
    return send(route, 404, { error: 'not found' });
  });
  return state;
}

/** Pretends this browser already signed in to the mocked home system. */
async function seedSession(page) {
  await page.addInitScript(() => {
    localStorage.setItem('iaut.systems', JSON.stringify([{ id: 'sys-home', name: 'Beach House', url: '', token: 'iaut_token' }]));
    localStorage.setItem('iaut.activeSystem', JSON.stringify('sys-home'));
  });
}

/** A second kernel on another origin (needs CORS like the real kernel). */
async function mockRemoteKernel(page, origin, info) {
  await page.route(`${origin}/api/v1/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/api/v1', '');
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (path === '/system') return route.fulfill({ status: 200, headers: cors, json: info });
    if (path === '/setup') return route.fulfill({ status: 200, headers: cors, json: { needsSetup: false } });
    if (path === '/auth/login') return route.fulfill({ status: 200, headers: cors, json: { token: 'garden_token', user: admin } });
    if (!(req.headers()['authorization'] || '').includes('garden_token')) return route.fulfill({ status: 401, headers: cors, json: { error: 'authentication required' } });
    if (path === '/me') return route.fulfill({ status: 200, headers: cors, json: { user: admin, grants: [] } });
    if (path === '/ai/status') return route.fulfill({ status: 200, headers: cors, json: { enabled: true, connected: true } });
    if (path === '/drivers') return route.fulfill({ status: 200, headers: cors, json: [{ id: 'sprinkler', state: 'ready', restarts: 0, name: 'Sprinkler', version: '1.0.0' }] });
    return route.fulfill({ status: 404, headers: cors, json: { error: 'not found' } });
  });
}

/**
 * The home kernel seen through its Cloudflare tunnel: every /api call needs a paired device key.
 * reportedPublicUrl is what /system answers, to simulate the tunnel's domain having changed.
 */
async function mockTunnel(page, origin, { keys = { iautd_ok: 'root' }, reportedPublicUrl = origin, reportedLocalUrl, pair = false } = {}) {
  const seen = [];
  await page.route(`${origin}/api/v1/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const path = new URL(req.url()).pathname.replace('/api/v1', '');
    const key = req.headers()['x-iaut-device'];
    seen.push({ path, key });
    if (path === '/connections/probe' && pair && reportedLocalUrl) {
      return route.fulfill({ status: 200, headers: cors, json: { id: 'sys-home', name: 'Beach House', localUrl: reportedLocalUrl } });
    }
    if (path === '/pair' && req.method() === 'POST') {
      if (!pair) return route.fulfill({ status: 400, headers: cors, json: { error: 'invalid or expired pairing code' } });
      keys.iautd_hosted = 'root';
      return route.fulfill({ status: 200, headers: cors, json: { key: 'iautd_hosted', device: { id: 'd9', userName: 'root', name: 'Device' }, system: { id: 'sys-home', name: 'Beach House', localUrl: reportedLocalUrl }, publicUrl: reportedPublicUrl } });
    }
    if (!keys[key]) return route.fulfill({ status: 401, headers: cors, json: { error: 'this device is not paired for remote access', code: 'device_required' } });
    if (path === '/connections/handoff') return route.fulfill({ status: 201, headers: cors, json: { code: 'iautp_handoff', expiresAt: new Date(Date.now() + 600000).toISOString() } });
    if (path === '/system') return route.fulfill({ status: 200, headers: cors, json: { id: 'sys-home', name: 'Beach House', publicUrl: reportedPublicUrl, localUrl: reportedLocalUrl } });
    if (path === '/setup') return route.fulfill({ status: 200, headers: cors, json: { needsSetup: false } });
    if (!(req.headers()['authorization'] || '').includes('tun_token')) return route.fulfill({ status: 401, headers: cors, json: { error: 'authentication required' } });
    if (path === '/me') return route.fulfill({ status: 200, headers: cors, json: { user: admin, grants: [] } });
    if (path === '/drivers') return route.fulfill({ status: 200, headers: cors, json: [{ id: 'gate', state: 'ready', restarts: 0, name: 'Gate', version: '1.0.0' }] });
    if (path === '/events') return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: ': connected\n\n' });
    if (path === '/devices') return route.fulfill({ status: 200, headers: cors, json: [] });
    if (path === '/zones') return route.fulfill({ status: 200, headers: cors, json: [] });
    return route.fulfill({ status: 404, headers: cors, json: { error: 'not found' } });
  });
  return seen;
}

/** A standalone app that knows the home system with a home address (unreachable here) and a public one. */
async function seedRemotePhone(page, publicUrl, { deviceKeys } = {}) {
  await page.addInitScript(({ url, publicUrl, deviceKeys }) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('iaut.systems', JSON.stringify([{ id: 'sys-home', name: 'Beach House', url, publicUrl, token: 'tun_token', deviceKeys, userName: 'root' }]));
    localStorage.setItem('iaut.activeSystem', JSON.stringify('sys-home'));
  }, { url: HOME, publicUrl, deviceKeys });
}

/** On phones the sidebar is a drawer behind the menu button. */
async function openSidebar(page) {
  const menu = page.locator('button.show-xs-only');
  if ((await menu.isVisible()) && !(await page.getByTestId('switch-environment').isVisible())) await menu.click();
}

async function toDrivers(page) {
  await openSidebar(page);
  await page.locator('a[href="/drivers"]').first().click();
  // On phones the drawer closes itself after a pick; let it finish before anything reopens it.
  if (await page.locator('button.show-xs-only').isVisible()) await expect(page.locator('mat-sidenav')).toBeHidden();
}

async function login(page, name = 'root', password = 'password1') {
  await page.goto('/login');
  await page.getByTestId('login-name').fill(name);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
  // Wait for the sign-in to finish so later navigations see the stored session.
  await expect(page.getByTestId('login-submit')).toHaveCount(0, { timeout: 8000 }).catch(() => {});
}

test('drivers: configure a driver form and open an independent driver page', async ({ page }) => {
  const state = await mockKernel(page);
  state.drivers.push(
    { id: 'form', name: 'Form driver', state: 'ready', restarts: 0, configurationMode: 'form' },
    { id: 'page', name: 'Page driver', state: 'ready', restarts: 0, configurationMode: 'webpage' },
  );
  state.driverConfigs.form = { mode: 'form', title: 'Settings', localPortalPort: 8091, fields: [
    { key: 'host', label: 'Host', type: 'text', required: true, value: 'old' },
    { key: 'password', label: 'Password', type: 'password', required: false },
    { key: 'enabled', label: 'Enabled', type: 'checkbox', required: false, value: false },
    { key: 'interval', label: 'Interval', type: 'number', required: false, value: 10 },
    { key: 'choice', label: 'Choice', type: 'select', required: true, options: ['one', 'two'], value: 'one' },
  ] };
  state.driverConfigs.page = { mode: 'webpage', webpageUrl: 'https://driver.example/config' };
  await login(page);
  await page.goto('/drivers');
  await expect(page.getByTestId('configure-dummy')).toHaveCount(0);
  await page.getByTestId('configure-form').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('driver-portal')).toHaveAttribute('href', 'http://127.0.0.1:8091/');
  await expect(dialog.getByTestId('driver-portal')).toHaveAttribute('rel', 'noopener noreferrer');
  await dialog.getByLabel('Host').fill('new-host');
  await dialog.getByLabel('Enabled').check();
  await dialog.getByLabel('Interval').fill('2.5');
  await dialog.getByLabel('Choice').selectOption('two');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.driverConfigSaved).toEqual([{ id: 'form', values: { host: 'new-host', enabled: true, interval: 2.5, choice: 'two' } }]);
  await page.getByTestId('configure-page').click();
  await expect(dialog.getByTestId('driver-portal')).toHaveCount(0);
  await expect(dialog).toContainText('hosted by the driver');
  await page.context().route('https://driver.example/**', (route) => route.fulfill({ status: 200, body: 'Driver page' }));
  const popupPromise = page.waitForEvent('popup');
  await dialog.getByRole('button', { name: 'Open driver page' }).click();
  const popup = await popupPromise;
  await popup.waitForURL('https://driver.example/config');
  expect(await popup.evaluate(() => window.opener)).toBeNull();
  await popup.close();
});

test('drivers: configuration is hidden from non-admins', async ({ page }) => {
  const state = await mockKernel(page, { user: kid });
  state.drivers.push({ id: 'form', state: 'ready', restarts: 0, configurationMode: 'form' });
  await login(page, 'kid');
  await page.goto('/drivers');
  await expect(page.getByTestId('drivers-list')).toBeVisible();
  await expect(page.getByTestId('configure-form')).toHaveCount(0);
});

test('drivers: portal uses the selected local kernel host', async ({ page }) => {
  const state = await mockKernel(page, { standalone: true });
  state.drivers.push({ id: 'zwave', state: 'ready', restarts: 0, configurationMode: 'form' });
  state.driverConfigs.zwave = { mode: 'form', localPortalPort: 8091, fields: [] };
  await page.addInitScript((home) => {
    localStorage.setItem('iaut.systems', JSON.stringify([{ id: 'sys-home', name: 'Beach House', url: home, token: 'iaut_token' }]));
    localStorage.setItem('iaut.activeSystem', JSON.stringify('sys-home'));
  }, HOME);
  await page.goto('/drivers');
  await page.getByTestId('configure-zwave').click();
  await expect(page.getByTestId('driver-portal')).toHaveAttribute('href', 'http://home.test:8091/');
});

test('header: user badge is centered in the toolbar and opens its menu', async ({ page }, info) => {
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/devices');
  if (info.project.name === 'phone') {
    await expect(page.locator('app-avatar-button')).toBeHidden();
    return;
  }
  const toolbar = page.locator('mat-toolbar-row');
  const button = page.locator('app-avatar-button button');
  const badge = button.locator('.circleStyle');
  await expect(badge).toBeVisible();
  const barBox = await toolbar.boundingBox();
  const buttonBox = await button.boundingBox();
  const badgeBox = await badge.boundingBox();
  expect(Math.abs((badgeBox.y + badgeBox.height / 2) - (barBox.y + barBox.height / 2))).toBeLessThan(1);
  expect(Math.abs((badgeBox.x + badgeBox.width / 2) - (buttonBox.x + buttonBox.width / 2))).toBeLessThan(1);
  await button.click();
  await expect(page.getByRole('menuitem', { name: /Logout/ })).toBeVisible();
});

test('devices: discover, filter drivers and confirm an addition', async ({ page }) => {
  const state = await mockKernel(page);
  state.discoveries = [
    { name: 'Lamp', options: [{ key: 'alpha/lamp', driverId: 'alpha', name: 'Lamp', online: true }, { key: 'beta/light', driverId: 'beta', name: 'Light', online: true }] },
    { name: 'Sensor', options: [{ key: 'beta/sensor', driverId: 'beta', name: 'Sensor', online: true }] },
  ];
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('discover-devices').click();
  await expect(page.getByTestId('discovery-device')).toHaveCount(2);
  await expect(page.getByTestId('discovery-device').first()).toContainText('alpha');
  await expect(page.getByTestId('discovery-device').first()).toContainText('beta');
  await page.getByTestId('discovery-filter').selectOption('alpha');
  await expect(page.getByTestId('discovery-device')).toHaveCount(1);
  await page.getByTestId('discovery-add-beta/light').click();
  await expect(page.getByRole('dialog').last()).toContainText('Light');
  await page.getByRole('dialog').last().getByRole('button', { name: 'Cancel' }).click();
  expect(state.discoveryAdds).toEqual([]);
  await page.getByTestId('discovery-add-beta/light').click();
  await page.getByTestId('confirm-ok').click();
  await expect.poll(() => state.discoveryAdds).toEqual(['beta/light']);
  await expect(page.getByTestId('discovery-empty')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).last().click();
  await expect(page.getByTestId('device-beta/light')).toContainText('Light');
});

test('devices: non-admins cannot open discovery', async ({ page }) => {
  await mockKernel(page, { user: kid });
  await seedSession(page);
  await page.goto('/devices');
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  await expect(page.getByTestId('discover-devices')).toHaveCount(0);
});

test('devices: discovery failures can be retried', async ({ page }) => {
  const state = await mockKernel(page);
  state.discoveryStatus = 500;
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('discover-devices').click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  state.discoveryStatus = 200;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('discovery-empty')).toBeVisible();
});

test('sidebar: zones follows devices', async ({ page }) => {
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/devices');
  const menu = page.locator('button.show-xs-only');
  if (await menu.isVisible()) await menu.click();
  const links = await page.locator('mat-nav-list a[href]').evaluateAll((items) => items.map((item) => item.getAttribute('href')));
  expect(links.indexOf('/devices')).toBeGreaterThanOrEqual(0);
  expect(links.indexOf('/zones')).toBe(links.indexOf('/devices') + 1);
});

test('first run shows setup, validates passwords, creates the admin and signs in', async ({ page }) => {
  await mockKernel(page, { setup: true });
  await page.goto('/');
  await expect(page.getByTestId('setup-form')).toBeVisible();
  await page.getByTestId('setup-name').fill('root');
  await page.getByTestId('setup-password').fill('password1');
  await page.getByTestId('setup-confirm').fill('different1');
  await expect(page.getByTestId('setup-submit')).toBeDisabled();
  await page.getByTestId('setup-confirm').fill('password1');
  await page.getByTestId('setup-submit').click();
  await expect(page).toHaveURL(/\/devices$/);
});

test('wrong password shows an error, right password lands on drivers', async ({ page }) => {
  await mockKernel(page);
  await login(page, 'root', 'nope-nope');
  await expect(page.getByTestId('login-error')).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByTestId('login-password').fill('password1');
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/devices$/);
  await toDrivers(page);
  await expect(page.getByTestId('drivers-list')).toContainText('Dummy');
  await expect(page.getByTestId('drivers-list')).toContainText('boom');
});

test('session persists across reload and sign out clears it', async ({ page }) => {
  await mockKernel(page);
  await login(page);
  await expect(page).toHaveURL(/\/devices$/);
  await page.reload();
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('iaut.systems'))[0].token)).toBe('iaut_token');
  await page.evaluate(() => {
    const l = JSON.parse(localStorage.getItem('iaut.systems'));
    delete l[0].token;
    localStorage.setItem('iaut.systems', JSON.stringify(l));
  });
  await page.goto('/drivers');
  await expect(page).toHaveURL(/\/login$/);
});

test('slow responses show skeletons and the busy bar instead of a frozen page', async ({ page }) => {
  await mockKernel(page, { delay: 700 });
  await seedSession(page);
  await page.goto('/drivers');
  await expect(page.getByTestId('login-loading').or(page.getByTestId('drivers-loading'))).toBeVisible();
  await expect(page.getByTestId('busy-bar')).toBeVisible();
  await expect(page.getByTestId('drivers-list')).toBeVisible({ timeout: 10000 });
});

test('unreachable kernel shows the offline banner and recovers', async ({ page }) => {
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/drivers');
  await expect(page.getByTestId('drivers-list')).toBeVisible();
  await page.route('**/api/v1/drivers', (r) => r.abort());
  await page.getByTestId('drivers-refresh').click();
  await expect(page.getByTestId('offline-banner')).toBeVisible();
  await page.unroute('**/api/v1/drivers');
  await page.getByTestId('drivers-refresh').click();
  await expect(page.getByTestId('offline-banner')).toHaveCount(0);
});

test('admin manages users: create and edit permissions', async ({ page }) => {
  const state = await mockKernel(page);
  await login(page);
  await page.goto('/users');
  await expect(page.getByTestId('users-list')).toContainText('Kid');
  await page.getByTestId('user-add-toggle').click();
  await page.getByTestId('user-name').fill('guest1');
  await page.getByTestId('user-password').fill('password1');
  await page.getByTestId('user-create').click();
  await expect(page.getByTestId('users-list')).toContainText('guest1');

  await page.locator('mat-card', { hasText: 'Kid' }).getByRole('button', { name: /Permissions/ }).click();
  await page.getByRole('radiogroup', { name: 'Kitchen' }).getByRole('radio', { name: 'Control' }).click();
  await page.getByTestId('grants-save').click();
  await expect(page.getByTestId('grants-save')).toHaveCount(0);
  expect(state.putGrants).toEqual(expect.arrayContaining([
    { scope: 'zone', scopeId: 'z1', level: 'control' },
    { scope: 'device', scopeId: 'd1', level: 'read' }, // device grants survive
  ]));
  expect(state.putGrants).toHaveLength(2);
});

test('users: device overrides persist, inherit and preserve undiscovered grants', async ({ page }) => {
  const state = await mockKernel(page);
  state.grants.push({ scope: 'device_override', scopeId: 'missing/device', level: 'deny' });
  await seedSession(page);
  await page.goto('/users');
  await page.locator('mat-card', { hasText: 'Kid' }).getByRole('button', { name: /Permissions/ }).click();
  await expect(page.getByTestId('device-override-missing/device')).toHaveValue('deny');
  await page.getByTestId('device-override-dummy/lamp').selectOption('read');
  await page.getByTestId('device-override-dummy/fan').selectOption('control');
  state.grantsSaveStatus = 500;
  await page.getByTestId('grants-save').click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByTestId('device-override-dummy/lamp')).toHaveValue('read');
  state.grantsSaveStatus = 200;
  await page.getByTestId('grants-save').click();
  await expect(page.getByTestId('grants-save')).toHaveCount(0);
  expect(state.putGrants).toEqual(expect.arrayContaining([
    { scope: 'device', scopeId: 'd1', level: 'read' },
    { scope: 'device_override', scopeId: 'missing/device', level: 'deny' },
    { scope: 'device_override', scopeId: 'dummy/lamp', level: 'read' },
    { scope: 'device_override', scopeId: 'dummy/fan', level: 'control' },
  ]));
  await page.locator('mat-card', { hasText: 'Kid' }).getByRole('button', { name: /Permissions/ }).click();
  await expect(page.getByTestId('device-override-dummy/lamp')).toHaveValue('read');
  await page.getByTestId('device-override-dummy/lamp').selectOption('inherit');
  await page.getByTestId('device-override-missing/device').selectOption('inherit');
  await page.getByTestId('grants-save').click();
  await expect(page.getByTestId('grants-save')).toHaveCount(0);
  expect(state.putGrants).toEqual([
    { scope: 'device', scopeId: 'd1', level: 'read' },
    { scope: 'device_override', scopeId: 'dummy/fan', level: 'control' },
  ]);
});

test('users: device overrides work without zones and guests remain read-only', async ({ page }) => {
  const state = await mockKernel(page);
  state.users = [admin, { ...kid, role: 'guest' }];
  state.zones = [];
  state.devicesStatus = 500;
  await seedSession(page);
  await page.goto('/users');
  await page.locator('mat-card', { hasText: 'Kid' }).getByRole('button', { name: /Permissions/ }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByTestId('grants-save')).toBeDisabled();
  state.devicesStatus = 200;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('No zones available.')).toBeVisible();
  const selector = page.getByTestId('device-override-dummy/lamp');
  await expect(selector.locator('option[value="control"]')).toHaveJSProperty('disabled', true);
  await selector.selectOption('deny');
  await page.getByTestId('grants-save').click();
  await expect(page.getByTestId('grants-save')).toHaveCount(0);
  expect(state.putGrants).toContainEqual({ scope: 'device_override', scopeId: 'dummy/lamp', level: 'deny' });
});

test('regular users do not see admin navigation and cannot open /users', async ({ page }) => {
  await mockKernel(page, { user: kid });
  await login(page, 'kid');
  await expect(page).toHaveURL(/\/devices$/);
  await expect(page.locator('a[href="/users"]')).toHaveCount(0);
  await page.goto('/users');
  await expect(page).toHaveURL(/\/devices$/);
});

test('additional admins can access automation but cannot delete the primary account', async ({ page }) => {
  const secondAdmin = { ...kid, role: 'admin' };
  const state = await mockKernel(page, { user: secondAdmin });
  state.users = [admin, secondAdmin];
  await login(page, 'kid');
  await expect(page.locator('a[href="/rules"]')).toBeVisible();
  await page.goto('/rules');
  await expect(page.getByTestId('rule-new')).toBeVisible();
  await page.goto('/users');
  const primary = page.locator('mat-card', { hasText: 'Root' });
  await expect(primary).toContainText('Primary account');
  await expect(primary.getByRole('button', { name: /Delete/ })).toBeDisabled();
});

test('an open session refreshes changed admin permissions', async ({ page }) => {
  await page.clock.install();
  const state = await mockKernel(page, { user: kid });
  await login(page, 'kid');
  await expect(page.locator('a[href="/rules"]')).toHaveCount(0);
  state.meStatus = 500;
  await page.clock.fastForward(31000);
  await expect(page.getByTestId('permissions-refresh-error')).toBeVisible();
  state.meStatus = 200;
  state.currentUser = { ...kid, role: 'admin' };
  await page.clock.fastForward(31000);
  await expect(page.getByTestId('permissions-refresh-error')).toHaveCount(0);
  await expect(page.locator('a[href="/rules"]')).toBeVisible();
  await page.goto('/rules');
  await expect(page.getByTestId('rule-new')).toBeVisible();
  state.currentUser = kid;
  await page.clock.fastForward(31000);
  await expect(page.locator('a[href="/rules"]')).toHaveCount(0);
});

test('layout does not overflow on any page', async ({ page }) => {
  await mockKernel(page);
  await login(page);
  for (const p of ['/drivers', '/zones', '/users']) {
    await page.goto(p);
    await expect(page.locator('.page')).toBeVisible();
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, p).toBeLessThanOrEqual(1);
  }
});

/** Standalone app (dev server / future app) that already paired the home system. */
async function seedStandalone(page, { token = true } = {}) {
  await page.addInitScript(({ url, token }) => {
    localStorage.setItem('iaut.systems', JSON.stringify([{ id: 'sys-home', name: 'Beach House', url, token: token ? 'iaut_token' : undefined }]));
    localStorage.setItem('iaut.activeSystem', JSON.stringify('sys-home'));
  }, { url: HOME, token });
}

test('opened through the kernel: shows the system name, no switch button, no picker, tinted sidebar', async ({ page }) => {
  await mockKernel(page);
  await login(page);
  await expect(page).toHaveURL(/\/devices$/);
  await openSidebar(page);
  await expect(page.getByTestId('system-name')).toHaveText('Beach House');
  await expect(page.getByTestId('switch-environment')).toHaveCount(0);
  const bg = await page.evaluate(() => ({
    side: getComputedStyle(document.querySelector('mat-sidenav')).backgroundColor,
    main: getComputedStyle(document.querySelector('mat-sidenav-content')).backgroundColor,
  }));
  expect(bg.side).not.toBe(bg.main);
  await page.goto('/systems');
  await expect(page).toHaveURL(/\/devices$/);
});

test('opened through the kernel with nothing stored: goes straight to its login', async ({ page }) => {
  await mockKernel(page);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByTestId('login-form')).toBeVisible();
});

test('standalone with no systems paired shows the picker', async ({ page }) => {
  await mockKernel(page, { standalone: true });
  await page.goto('/');
  await expect(page).toHaveURL(/\/systems$/);
  await expect(page.getByTestId('systems-empty')).toBeVisible();
});

test('standalone with one paired system opens it directly (no picker)', async ({ page }) => {
  await mockKernel(page, { standalone: true });
  await seedStandalone(page, { token: false });
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByTestId('login-name').fill('root');
  await page.getByTestId('login-password').fill('password1');
  await page.getByTestId('login-submit').click();
  await toDrivers(page);
  await expect(page.getByTestId('drivers-list')).toContainText('Dummy');
  await openSidebar(page);
  await expect(page.getByTestId('system-name')).toHaveText('Beach House');
  await expect(page.getByTestId('switch-environment')).toBeVisible();
});

test('standalone: pair a second system, pick between systems and switch environment', async ({ page }) => {
  await mockKernel(page, { standalone: true });
  await mockRemoteKernel(page, 'http://garden.test:9000', { id: 'sys-garden', name: 'Garden Shed' });
  await seedStandalone(page);
  await page.goto('/drivers');
  await expect(page.getByTestId('drivers-list')).toContainText('Dummy');

  await openSidebar(page);
  await page.getByTestId('switch-environment').click();
  await expect(page).toHaveURL(/\/systems$/);
  await expect(page.getByTestId('system-sys-home')).toContainText('Beach House');

  await page.getByTestId('pair-code').fill('iaut://pair?url=' + encodeURIComponent('http://garden.test:9000'));
  await page.getByTestId('pair-submit').click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByTestId('login-name').fill('root');
  await page.getByTestId('login-password').fill('password1');
  await page.getByTestId('login-submit').click();
  await toDrivers(page);
  await expect(page.getByTestId('drivers-list')).toContainText('Sprinkler');
  await openSidebar(page);
  await expect(page.getByTestId('system-name')).toHaveText('Garden Shed');

  // Switching back: the home system is still signed in, so opening it goes straight to its drivers.
  await page.getByTestId('switch-environment').click();
  await expect(page.getByTestId('systems-list').locator('mat-card')).toHaveCount(2);
  await page.getByTestId('system-sys-home').getByTestId('system-open').click();
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  await openSidebar(page);
  await expect(page.getByTestId('system-name')).toHaveText('Beach House');
});

test('standalone with several systems and none selected: protected pages ask which one', async ({ page }) => {
  await mockKernel(page, { standalone: true });
  await page.addInitScript((url) =>
    localStorage.setItem('iaut.systems', JSON.stringify([
      { id: 'sys-home', name: 'Beach House', url },
      { id: 'sys-garden', name: 'Garden Shed', url: 'http://garden.test:9000' },
    ])), HOME);
  await page.goto('/drivers');
  await expect(page).toHaveURL(/\/systems$/);
  await expect(page.getByTestId('systems-list').locator('mat-card')).toHaveCount(2);
});

test('pairing an unreachable address shows an error', async ({ page }) => {
  await mockKernel(page, { standalone: true });
  await page.route('http://nowhere.test:1/**', (r) => r.abort());
  await page.goto('/systems');
  await page.getByTestId('pair-code').fill('nowhere.test:1');
  await page.getByTestId('pair-submit').click();
  await expect(page.getByTestId('pair-error')).toBeVisible();
});

test('pairing a phone with a one-time code stores its device key and sends it on every call', async ({ page }) => {
  const state = await mockKernel(page, { standalone: true });
  await page.goto('/systems');
  const link = 'iaut://pair?url=' + encodeURIComponent(HOME) + '&public=' + encodeURIComponent('https://home.example.com') + '&sys=sys-home&code=iautp_good';
  await page.getByTestId('pair-code').fill(link);
  await page.getByTestId('pair-submit').click();
  await expect(page).toHaveURL(/\/login$/);
  expect(state.pairRequests).toHaveLength(1);
  expect(state.pairRequests[0].name).toMatch(/·/);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('iaut.systems'))[0]);
  expect(stored).toMatchObject({ id: 'sys-home', url: HOME, publicUrl: 'https://home.example.com', deviceKeys: { root: 'iautd_new' }, userName: 'root' });

  await page.getByTestId('login-name').fill('root');
  await page.getByTestId('login-password').fill('password1');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  expect(state.deviceHeaders.some((h) => h.path === '/auth/login' && h.key === 'iautd_new')).toBe(true);
  expect(state.deviceHeaders.some((h) => h.path === '/devices' && h.key === 'iautd_new')).toBe(true);
});

test('a used or expired pairing code adds the system but explains the phone is not paired', async ({ page }) => {
  const state = await mockKernel(page, { standalone: true });
  state.pairCode = 'iautp_other';
  await page.goto('/systems');
  await page.getByTestId('pair-code').fill('iaut://pair?url=' + encodeURIComponent(HOME) + '&sys=sys-home&code=iautp_used');
  await page.getByTestId('pair-submit').click();
  await expect(page.getByTestId('pair-error')).toContainText('could not be authorized');
  await expect(page.getByTestId('pair-error')).toContainText('invalid or expired pairing code');
  await expect(page.getByTestId('system-sys-home')).toBeVisible();
});

test('away from home: a paired phone uses the public address and learns a changed domain', async ({ page }) => {
  await mockKernel(page, { standalone: true });
  await page.route(`${HOME}/api/v1/**`, (r) => r.abort());
  const seen = await mockTunnel(page, 'https://old.example.com', { reportedPublicUrl: 'https://new.example.com' });
  await seedRemotePhone(page, 'https://old.example.com', { deviceKeys: { root: 'iautd_ok' } });
  await page.goto('/drivers');
  await expect(page.getByTestId('drivers-list')).toContainText('Gate');
  expect(seen.length).toBeGreaterThan(1);
  expect(seen.every((r) => r.key === 'iautd_ok')).toBe(true);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('iaut.systems'))[0].publicUrl)).toBe('https://new.example.com');
});

test('away from home: a paired phone learns a changed LAN address from the tunnel', async ({ page }) => {
  const updated = 'http://192.168.1.25:8080';
  await mockKernel(page, { standalone: true });
  await page.route(`${HOME}/api/v1/**`, (r) => r.abort());
  await page.route(`${updated}/api/v1/**`, (r) => r.abort());
  await mockTunnel(page, 'https://home.example.com', { reportedLocalUrl: updated });
  await seedRemotePhone(page, 'https://home.example.com', { deviceKeys: { root: 'iautd_ok' } });
  await page.goto('/drivers');
  await expect(page.getByTestId('drivers-list')).toContainText('Gate');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('iaut.systems'))[0].url)).toBe(updated);
  await expect(page.getByTestId('open-local')).toBeVisible();
});

test('away from home: a phone that was never paired is told to pair at home', async ({ page }) => {
  await mockKernel(page, { standalone: true });
  await page.route(`${HOME}/api/v1/**`, (r) => r.abort());
  await mockTunnel(page, 'https://home.example.com');
  await seedRemotePhone(page, 'https://home.example.com');
  await page.goto('/drivers');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByTestId('device-required')).toContainText('not paired');
  await expect(page.getByTestId('login-form')).toHaveCount(0);
});

const DIST = process.env.IAUT_TEST_DIST || require('path').resolve(__dirname, '../dist/local-frontend/browser');

/** Serves the built app from an HTTPS origin, like the hosted PWA on Cloudflare Pages or GitHub Pages. */
async function hostApp(page, origin) {
  const fs = require('fs');
  const path = require('path');
  await page.route(`${origin}/**`, (route) => {
    const url = new URL(route.request().url());
    let file = path.join(DIST, path.normalize(decodeURIComponent(url.pathname)));
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      // Static hosts answer unknown paths (including /api/...) with the SPA page, never JSON.
      file = path.join(DIST, 'index.html');
    }
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
    return route.fulfill({ status: 200, contentType: types[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
}

for (const status of [200, 404]) {
  test(`direct access: login module failure (${status}) offers reload and recovers`, async ({ page }) => {
    const origin = 'http://remote.test';
    await hostApp(page, origin);
    await mockKernel(page);
    const pattern = `${origin}/login.component-*.js`;
    await page.route(pattern, (route) => route.fulfill({ status, contentType: 'text/html', body: '<html>stale fallback</html>' }));
    await page.goto(`${origin}/login`);
    await expect(page.getByTestId('page-load-failed')).toContainText('could not load');
    await page.unroute(pattern);
    await page.getByTestId('page-reload').click();
    await expect(page.getByTestId('login-form')).toBeVisible();
    await expect(page.getByTestId('page-load-failed')).toHaveCount(0);
  });
}

test('hosted app (HTTPS): pairs through the tunnel from home and never calls the plain-http address', async ({ page }) => {
  const APP = 'https://app.iaut.test';
  await hostApp(page, APP);
  const homeCalls = [];
  await page.route(`${HOME}/**`, (r) => { homeCalls.push(r.request().url()); return r.abort(); });
  const seen = await mockTunnel(page, 'https://home.example.com', { keys: {}, pair: true });
  await page.goto(`${APP}/systems`);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
  const link = 'iaut://pair?url=' + encodeURIComponent(HOME) + '&public=' + encodeURIComponent('https://home.example.com') + '&sys=sys-home&code=iautp_good';
  await page.getByTestId('pair-code').fill(link);
  await page.getByTestId('pair-submit').click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByTestId('login-form')).toBeVisible();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('iaut.systems'))[0]);
  expect(stored).toMatchObject({ id: 'sys-home', name: 'Beach House', publicUrl: 'https://home.example.com', deviceKeys: { root: 'iautd_hosted' } });
  expect(seen.some((r) => r.path === '/pair')).toBe(true);
  expect(seen.filter((r) => r.path === '/system').at(-1).key).toBe('iautd_hosted');
  expect(homeCalls).toEqual([]);
});

test('hosted app (HTTPS): an invalid invitation is refused with a clear message', async ({ page }) => {
  const APP = 'https://app.iaut.test';
  await hostApp(page, APP);
  await mockTunnel(page, 'https://home.example.com', { keys: {} });
  await page.goto(`${APP}/systems`);
  await page.getByTestId('pair-code').fill('iaut://pair?url=' + encodeURIComponent(HOME) + '&public=' + encodeURIComponent('https://home.example.com') + '&sys=sys-home&code=iautp_good');
  await page.getByTestId('pair-submit').click();
  await expect(page.getByTestId('pair-error')).toContainText('expired');
});

test('hosted app (HTTPS): a system with only a plain-http address explains why it cannot be reached', async ({ page }) => {
  const APP = 'https://app.iaut.test';
  await hostApp(page, APP);
  await page.goto(`${APP}/systems`);
  await page.getByTestId('pair-code').fill('iaut://pair?url=' + encodeURIComponent(HOME) + '&sys=sys-home');
  await page.getByTestId('pair-submit').click();
  await expect(page.getByTestId('pair-error')).toContainText('HTTPS');
});

test('the app is installable: manifest, theme colour and icons', async ({ page, request }) => {
  await mockKernel(page);
  await page.goto('/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', 'manifest.webmanifest');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#15292b');
  const m = await (await request.get('/manifest.webmanifest')).json();
  expect(m).toMatchObject({ short_name: 'IAUT', display: 'standalone', start_url: './' });
  expect(m.theme_color).toBe('#15292b');
  expect(m.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable')).toBe(true);
  expect((await request.get('/' + m.icons[0].src)).status()).toBe(200);
  expect((await request.get('/ngsw-worker.js')).status()).toBe(200);
});

function directConnection(destination, { local = APP_ORIGIN, publicUrl, code = 'iautp_good' } = {}) {
  const q = new URLSearchParams({ url: local, sys: 'sys-home', code });
  if (publicUrl) q.set('public', publicUrl);
  return `${destination}/#connect?${q}`;
}

for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
  test(`direct access: ${host} stays local despite a different saved LAN address`, async ({ page }) => {
    const origin = `http://${host}:4300`;
    await hostApp(page, origin);
    const state = await mockKernel(page);
    await seedSession(page);
    await page.addInitScript(() => {
      localStorage.setItem('iaut.connection', 'iaut://pair?url=http%3A%2F%2Fhome.test%3A8080&sys=sys-home');
    });
    await page.goto(`${origin}/devices`);
    await expect(page.getByTestId('devices-list').first()).toBeVisible();
    await expect(page.getByTestId('open-local')).toHaveCount(0);
    expect(state.handoffs).toBe(0);
    expect(state.probes).toBe(0);
    expect(new URL(page.url()).origin).toBe(origin);
  });
}

test('direct access: loopback does not switch when the server reports a LAN address', async ({ page }) => {
  const state = await mockKernel(page);
  state.localUrl = 'http://192.168.1.25:8080';
  await seedSession(page);
  await page.goto('/devices');
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  await expect(page.getByTestId('open-local')).toHaveCount(0);
  expect(state.handoffs).toBe(0);
  expect(state.probes).toBe(0);
  await page.reload();
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  await expect(page.getByTestId('open-local')).toHaveCount(0);
  expect(state.handoffs).toBe(0);
  expect(state.probes).toBe(0);
});

test('direct access: a standalone app using a loopback kernel does not offer a LAN handoff', async ({ page }) => {
  const state = await mockKernel(page, { standalone: true });
  await page.addInitScript(() => {
    localStorage.setItem('iaut.systems', JSON.stringify([{ id: 'sys-home', name: 'Beach House', url: 'http://localhost:48123', token: 'iaut_token' }]));
    localStorage.setItem('iaut.activeSystem', JSON.stringify('sys-home'));
    localStorage.setItem('iaut.connection', 'iaut://pair?url=http%3A%2F%2Fhome.test%3A8080&sys=sys-home');
  });
  await page.goto('/devices');
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  await expect(page.getByTestId('open-local')).toHaveCount(0);
  expect(state.handoffs).toBe(0);
  expect(state.probes).toBe(0);
});

test('direct access: a bare local address does not expose the login form', async ({ page }) => {
  const state = await mockKernel(page, { gated: true });
  await page.goto('/login');
  await expect(page.getByTestId('device-required')).toBeVisible();
  await expect(page.getByTestId('login-form')).toHaveCount(0);
  expect(state.logins).toBe(0);
});

test('direct access: local QR authorizes the device once, removes the secret and survives reload', async ({ page }) => {
  const state = await mockKernel(page, { gated: true });
  await page.goto(directConnection(APP_ORIGIN));
  await expect(page.getByTestId('login-form')).toBeVisible();
  expect(state.pairRequests).toHaveLength(1);
  expect(state.pairRequests[0]).toMatchObject({ code: 'iautp_good', systemId: 'sys-home' });
  expect(page.url()).not.toContain('iautp_');
  const storage = await page.evaluate(() => JSON.stringify(localStorage));
  expect(storage).not.toContain('iautp_');
  await page.reload();
  await expect(page.getByTestId('login-form')).toBeVisible();
  expect(state.pairRequests).toHaveLength(1);
});

test('direct access: expired invitation keeps login locked', async ({ page }) => {
  await mockKernel(page, { gated: true });
  await page.goto(directConnection(APP_ORIGIN, { code: 'iautp_expired' }));
  await expect(page.getByTestId('connection-error')).toContainText('expired');
  await expect(page.getByTestId('login-form')).toHaveCount(0);
  expect(page.url()).not.toContain('iautp_expired');
});

test('direct access: remote QR falls back remotely when local probing is blocked', async ({ page }) => {
  const remote = 'https://home.example.com';
  await hostApp(page, remote);
  const seen = await mockTunnel(page, remote, { keys: {}, pair: true });
  await page.route(`${HOME}/**`, (r) => r.abort());
  await page.goto(directConnection(remote, { local: HOME, publicUrl: remote }));
  await expect(page.getByTestId('login-form')).toBeVisible();
  await expect(page.getByTestId('open-local')).toBeVisible();
  await expect(page.getByTestId('stay-remote')).toBeVisible();
  expect(seen.filter((r) => r.path === '/pair')).toHaveLength(1);
  expect(page.url()).not.toContain('iautp_');
});

test('direct access: Stay remote hides the offer for this tab, including after reload', async ({ page, context }) => {
  const remote = 'https://home.example.com';
  await hostApp(page, remote);
  await mockTunnel(page, remote, { keys: {}, pair: true });
  await page.route(`${HOME}/**`, (r) => r.abort());
  await page.goto(directConnection(remote, { local: HOME, publicUrl: remote }));
  await expect(page.getByTestId('login-form')).toBeVisible();
  await page.getByTestId('stay-remote').click();
  await expect(page.getByTestId('connection-options')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('login-form')).toBeVisible();
  await expect(page.getByTestId('connection-options')).toHaveCount(0);

  const other = await context.newPage();
  await hostApp(other, remote);
  await mockTunnel(other, remote, { keys: { iautd_hosted: 'root' } });
  await other.route(`${HOME}/**`, (r) => r.abort());
  await other.goto(`${remote}/login`);
  await expect(other.getByTestId('open-local')).toBeVisible();
  await other.close();
});

test('direct access: a paired remote browser can stay remote and sign in', async ({ page }) => {
  const remote = 'https://home.example.com';
  await hostApp(page, remote);
  const state = await mockKernel(page, { gated: true });
  await page.route(`${HOME}/**`, (route) => route.abort());
  await page.goto(directConnection(remote, { local: HOME, publicUrl: remote }));
  await expect(page.getByTestId('login-form')).toBeVisible();
  await page.getByTestId('stay-remote').click();
  await expect(page.getByTestId('connection-options')).toHaveCount(0);
  await page.getByTestId('login-name').fill('root');
  await page.getByTestId('login-password').fill('password1');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  await expect(page.getByTestId('connection-options')).toHaveCount(0);
  expect(state.logins).toBe(1);
  expect(state.deviceHeaders.some((entry) => entry.path === '/auth/login' && entry.key === 'iautd_new')).toBe(true);
});

for (const response of [
  { status: 400, contentType: 'text/plain', body: 'Bad request', message: 'HTTP 400' },
  { status: 502, contentType: 'text/plain', body: 'Bad gateway', message: 'HTTP 502' },
  { status: 200, contentType: 'text/html', body: '<html>not an API response</html>', message: 'invalid response' },
]) {
  test(`direct access: remote login explains an invalid server response (${response.status})`, async ({ page }) => {
    const remote = 'https://home.example.com';
    await hostApp(page, remote);
    await mockKernel(page, { gated: true });
    await page.route(`${HOME}/**`, (route) => route.abort());
    await page.route(`${remote}/api/v1/auth/login`, (route) => route.fulfill(response));
    await page.goto(directConnection(remote, { local: HOME, publicUrl: remote }));
    await expect(page.getByTestId('login-form')).toBeVisible();
    await page.getByTestId('login-name').fill('root');
    await page.getByTestId('login-password').fill('password1');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toContainText(response.message);
  });
}

test('direct access: a failed devices module after login does not report a login failure', async ({ page }) => {
  const remote = 'https://home.example.com';
  await hostApp(page, remote);
  const state = await mockKernel(page, { gated: true });
  await page.route(`${HOME}/**`, (route) => route.abort());
  const pattern = `${remote}/devices.component-*.js`;
  await page.route(pattern, (route) => route.fulfill({ status: 404, body: 'not found' }));
  await page.goto(directConnection(remote, { local: HOME, publicUrl: remote }));
  await expect(page.getByTestId('login-form')).toBeVisible();
  await page.getByTestId('stay-remote').click();
  await page.getByTestId('login-name').fill('root');
  await page.getByTestId('login-password').fill('password1');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('login-error')).toContainText('You signed in');
  await expect(page.getByTestId('page-load-failed')).toBeVisible();
  expect(state.logins).toBe(1);
  await page.unroute(pattern);
  await page.getByTestId('page-reload').click();
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
});

test('direct access: remote invitation refreshes its stale LAN address before offering a local connection', async ({ page }) => {
  const remote = 'https://home.example.com';
  const updated = 'http://192.168.1.25:8080';
  await hostApp(page, remote);
  const seen = await mockTunnel(page, remote, { keys: {}, pair: true, reportedLocalUrl: updated });
  await page.goto(directConnection(remote, { local: HOME, publicUrl: remote }));
  await expect(page.getByTestId('login-form')).toBeVisible();
  await expect(page.getByTestId('open-local')).toBeVisible();
  const saved = await page.evaluate(() => localStorage.getItem('iaut.connection'));
  expect(new URLSearchParams(new URL(saved).hash.slice('#connect?'.length)).get('url')).toBe(updated);
  expect(seen.some((r) => r.path === '/connections/probe')).toBe(true);
});

for (const remote of ['http://remote.test', 'https://home.example.com']) {
  test(`direct access: ${remote} invitation stays remote even when LAN is reachable`, async ({ page }) => {
    await hostApp(page, remote);
    await hostApp(page, HOME);
    const state = await mockKernel(page, { gated: true });
    state.localUrl = HOME;
    const pairOrigins = [];
    const lanRequests = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === '/api/v1/pair') pairOrigins.push(url.origin);
      if (url.origin === HOME && url.pathname.startsWith('/api/')) lanRequests.push(url.pathname);
    });
    await page.goto(directConnection(remote, { local: HOME, publicUrl: remote }));
    await expect(page.getByTestId('login-form')).toBeVisible();
    await expect(page.getByTestId('open-local')).toBeVisible();
    expect(new URL(page.url()).origin).toBe(remote);
    expect(state.pairRequests).toHaveLength(1);
    expect(pairOrigins).toEqual([remote]);
    await page.getByTestId('login-name').fill('root');
    await page.getByTestId('login-password').fill('password1');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('devices-list').first()).toBeVisible();
    expect(new URL(page.url()).origin).toBe(remote);
    await page.reload();
    await expect(page.getByTestId('devices-list').first()).toBeVisible();
    expect(new URL(page.url()).origin).toBe(remote);
    expect(state.handoffs).toBe(0);
    expect(lanRequests).toEqual([]);
  });
}

test('direct access: token enables setup then stores an enrolled device', async ({ page }) => {
  await mockKernel(page, { setup: true, gated: true, strictBootstrap: true });
  await page.goto('/');
  await expect(page.getByTestId('bootstrap-form')).toBeVisible();
  await page.getByTestId('bootstrap-token').fill('bad-token');
  await page.getByTestId('bootstrap-submit').click();
  await expect(page.getByTestId('bootstrap-error')).toBeVisible();
  await expect(page.getByTestId('bootstrap-token')).toBeEmpty();
  await page.getByTestId('bootstrap-token').fill('test-bootstrap');
  await page.getByTestId('bootstrap-submit').click();
  await expect(page.getByTestId('setup-form')).toBeVisible();
  expect(page.url()).not.toContain('test-bootstrap');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('test-bootstrap');
  await page.getByTestId('setup-name').fill('root');
  await page.getByTestId('setup-password').fill('password1');
  await page.getByTestId('setup-confirm').fill('password1');
  await page.getByTestId('setup-submit').click();
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('iaut.systems'))[0]);
  expect(stored.deviceKeys.root).toBe('iautd_bootstrapped');
});

test('direct access: local recovery signs in with an existing account and saves its device', async ({ page }) => {
  const state = await mockKernel(page, { gated: true, strictBootstrap: true, recovery: true });
  await page.addInitScript(() => {
    localStorage.setItem('iaut.systems', JSON.stringify([{ id: 'sys-home', name: 'Beach House', url: '', token: 'iaut_token', userName: 'root', deviceKeys: { root: 'expired-device' } }]));
    localStorage.setItem('iaut.activeSystem', JSON.stringify('sys-home'));
  });
  await page.goto('/');
  await expect(page.getByTestId('device-required')).toContainText('existing account');
  await page.getByTestId('bootstrap-token').fill('test-bootstrap');
  await page.getByTestId('bootstrap-submit').click();
  await expect(page.getByTestId('login-form')).toBeVisible();
  await page.getByTestId('login-name').fill('root');
  await page.getByTestId('login-password').fill('wrong');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('login-error')).toBeVisible();
  expect(state.recovered).not.toBeTruthy();
  await page.getByTestId('login-password').fill('password1');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('iaut.systems'))[0]);
  expect(stored.deviceKeys.root).toBe('iautd_bootstrapped');
  expect(state.recovered).toBe(true);
});

test('direct access: manual local switch uses a one-time handoff before account login', async ({ page }) => {
  const remote = 'https://home.example.com';
  await hostApp(page, remote);
  await hostApp(page, HOME);
  const state = await mockKernel(page, { gated: true });
  state.pairCode = 'iautp_handoff';
  await mockTunnel(page, remote, { keys: {}, pair: true });
  await page.route(`${HOME}/api/v1/connections/probe`, (r) => r.abort());
  await page.goto(directConnection(remote, { local: HOME, publicUrl: remote }));
  await expect(page.getByTestId('login-form')).toBeVisible();
  await page.getByTestId('open-local').click();
  await expect(page).toHaveURL(new RegExp('^' + HOME.replaceAll('.', '\\.') + '/login'));
  await expect(page.getByTestId('login-form')).toBeVisible();
  expect(state.pairRequests).toHaveLength(1);
  expect(state.pairRequests[0].code).toBe('iautp_handoff');
  expect(page.url()).not.toContain('iautd_');
  expect(state.logins).toBe(0);
});

test('direct access: manual local switch refreshes the LAN address in its handoff', async ({ page }) => {
  const remote = 'https://home.example.com';
  const updated = 'http://192.168.1.25:8080';
  await hostApp(page, remote);
  await hostApp(page, updated);
  await mockTunnel(page, remote, { keys: {}, pair: true });
  await page.route(`${remote}/api/v1/connections/handoff`, (route) => route.fulfill({
    status: 201, headers: cors, json: { code: 'iautp_handoff', system: { id: 'sys-home', name: 'Beach House', localUrl: updated } },
  }));
  await page.goto(directConnection(remote, { local: HOME, publicUrl: remote }));
  await expect(page.getByTestId('open-local')).toBeVisible();
  await page.getByTestId('open-local').click();
  await expect.poll(() => new URL(page.url()).origin).toBe(updated);
});

test('direct access: a handoff cannot replace the LAN address with another system identity', async ({ page }) => {
  const remote = 'https://home.example.com';
  const wrong = 'http://192.168.1.99:8080';
  await hostApp(page, remote);
  await hostApp(page, HOME);
  await mockTunnel(page, remote, { keys: {}, pair: true });
  await page.route(`${remote}/api/v1/connections/handoff`, (route) => route.fulfill({
    status: 201, headers: cors, json: { code: 'iautp_handoff', system: { id: 'other', name: 'Other', localUrl: wrong } },
  }));
  await page.goto(directConnection(remote, { local: HOME, publicUrl: remote }));
  await expect(page.getByTestId('open-local')).toBeVisible();
  await page.getByTestId('open-local').click();
  await expect.poll(() => new URL(page.url()).origin).toBe(HOME);
});

for (const tunnel of [false, true]) {
  test(`direct access: a claimed ${tunnel ? 'remote' : 'local'} system requires a connection invitation`, async ({ page }) => {
    await mockKernel(page, { gated: true, strictBootstrap: true, tunnel });
    await page.goto('/');
    await expect(page.getByTestId('device-required')).toBeVisible();
    await expect(page.getByTestId('bootstrap-form')).toHaveCount(0);
    await expect(page.getByTestId('device-required')).toContainText('connection QR or link');
  });
}

test('direct access: a remote unclaimed system does not offer a setup token', async ({ page }) => {
  await mockKernel(page, { setup: true, gated: true, strictBootstrap: true, tunnel: true });
  await page.goto('/');
  await expect(page.getByTestId('device-required')).toBeVisible();
  await expect(page.getByTestId('bootstrap-form')).toHaveCount(0);
});

test('connections: changing invitation account keeps exactly one QR', async ({ page }) => {
  const state = await mockKernel(page);
  state.localUrl = 'http://192.168.1.20:8080';
  await seedSession(page);
  await page.goto('/remote');
  await expect(page.getByTestId('connection-qr').locator('img')).toHaveCount(1);
  await page.getByTestId('connection-user').click();
  await page.getByRole('option', { name: 'Kid', exact: true }).click();
  await expect.poll(() => state.invitedUser).toBe('u2');
  await expect(page.getByTestId('connection-qr').locator('img')).toHaveCount(1);
});

test('connections: remote link contains local fallback and only a temporary fragment token; QR expires', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.clock.install();
  const state = await mockKernel(page);
  state.localUrl = 'http://192.168.1.20:8080';
  await page.addInitScript(() => localStorage.setItem('iaut.localAddress', 'http://192.168.1.10:8080'));
  state.remote = { provider: 'cloudflare', mode: 'named', hostname: 'home.example.com', hasToken: true,
    status: { provider: 'cloudflare', state: 'online', url: 'https://home.example.com' }, viaTunnel: false };
  await seedSession(page);
  await page.goto('/remote');
  await expect(page.getByTestId('connection-qr').locator('img')).toHaveCount(1);
  await page.getByTestId('connection-copy').click();
  const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  expect(link.origin).toBe('https://home.example.com');
  expect(link.search).toBe('');
  const q = new URLSearchParams(link.hash.replace('#connect?', ''));
  expect(q.get('url')).toBe('http://192.168.1.20:8080');
  expect(q.get('sys')).toBe('sys-home');
  expect(q.get('code')).toBe('iautp_fresh');
  await page.clock.fastForward(600001);
  await expect(page.getByTestId('connection-qr')).toHaveCount(0);
  await expect(page.getByText('This code has expired.', { exact: true })).toBeVisible();
});

test('connections: copy works from an insecure LAN address', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP_ORIGIN });
  await hostApp(page, HOME);
  const state = await mockKernel(page);
  state.localUrl = HOME;
  await seedSession(page);
  await page.goto(`${HOME}/remote`);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await expect(page.getByTestId('connection-qr')).toBeVisible();
  await page.getByTestId('connection-copy').click();
  await expect(page.getByText('Link copied', { exact: true })).toBeVisible();
  const reader = await context.newPage();
  await reader.goto(APP_ORIGIN);
  const copied = new URL(await reader.evaluate(() => navigator.clipboard.readText()));
  expect(copied.origin).toBe(HOME);
  const q = new URLSearchParams(copied.hash.replace('#connect?', ''));
  expect(q.get('sys')).toBe('sys-home');
  expect(q.get('code')).toBe('iautp_fresh');
  await reader.close();
});

test('connections: clipboard failure offers the full link for manual copying', async ({ page }) => {
  const state = await mockKernel(page);
  state.localUrl = HOME;
  await seedSession(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.execCommand = () => false;
  });
  await page.goto('/remote');
  await expect(page.getByTestId('connection-qr')).toBeVisible();
  await page.getByTestId('connection-copy').click();
  const input = page.getByTestId('connection-manual-link');
  await expect(input).toBeVisible();
  const link = new URL(await input.inputValue());
  expect(link.origin).toBe(HOME);
  expect(new URLSearchParams(link.hash.replace('#connect?', '')).get('code')).toBe('iautp_fresh');
  await page.getByTestId('connection-generate').click();
  await expect(input).toHaveCount(0);
});

test('connections: invitation fields, hint and QR remain readable without overlaps', async ({ page }, info) => {
  if (info.project.name === 'phone') await page.setViewportSize({ width: 320, height: 800 });
  if (info.project.name === 'tablet') await page.addInitScript(() => localStorage.setItem('iaut.lang', 'pt'));
  const state = await mockKernel(page);
  state.localUrl = 'http://192.168.1.20:8080';
  state.remote = { provider: 'cloudflare', mode: 'named', hostname: 'home.example.com', hasToken: true,
    status: { provider: 'cloudflare', state: 'online', url: `https://${'a'.repeat(60)}.example.com` }, viaTunnel: false };
  await seedSession(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.execCommand = () => false;
  });
  await page.goto('/remote');
  const qr = page.getByTestId('connection-qr');
  await expect(qr).toBeVisible();
  const account = page.getByTestId('connection-user').locator('xpath=ancestor::mat-form-field');
  const address = page.getByTestId('connection-local-address').locator('xpath=ancestor::mat-form-field');
  await expect(account).toHaveClass(/mat-form-field-appearance-outline/);
  await expect(address).toHaveClass(/mat-form-field-appearance-outline/);
  const [accountBox, addressBox, hintBox, qrBox] = await Promise.all([
    account.boundingBox(), address.boundingBox(), address.locator('mat-hint').boundingBox(), qr.boundingBox(),
  ]);
  expect(accountBox.x + accountBox.width <= addressBox.x + 1 || accountBox.y + accountBox.height <= addressBox.y + 1).toBe(true);
  expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(addressBox.y + addressBox.height + 1);
  expect(qrBox.y).toBeGreaterThanOrEqual(Math.max(accountBox.y + accountBox.height, addressBox.y + addressBox.height) - 1);
  const caption = qr.locator('figcaption');
  await expect.poll(() => caption.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByTestId('connection-copy').click();
  const manual = page.getByTestId('connection-manual-link').locator('xpath=ancestor::mat-form-field');
  await expect(manual).toBeVisible();
  const [manualBox, figureBox] = await Promise.all([manual.boundingBox(), qr.boundingBox()]);
  expect(manualBox.x + manualBox.width).toBeLessThanOrEqual(figureBox.x + figureBox.width + 1);
  expect(await caption.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const warning = await page.getByTestId('remote-pair-hint').boundingBox();
  expect(warning.y).toBeGreaterThanOrEqual(figureBox.y + figureBox.height - 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('desktop pages and rule canvas use the available drawer width', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'The wide layout is checked at a desktop viewport.');
  await page.setViewportSize({ width: 1920, height: 1000 });
  const state = await mockKernel(page);
  state.rules = [structuredClone(demoRule)];
  await seedSession(page);
  await page.goto('/rules/r1');
  const content = page.locator('mat-sidenav-content');
  const section = page.locator('.page.editor');
  await expect(page.getByTestId('canvas')).toBeVisible();
  const [contentBox, sectionBox, scrollBox, canvasBox] = await Promise.all([
    content.boundingBox(), section.boundingBox(), page.locator('.canvas-scroll').boundingBox(), page.getByTestId('canvas').boundingBox(),
  ]);
  expect(Math.abs(contentBox.width - sectionBox.width)).toBeLessThanOrEqual(1);
  expect(canvasBox.width).toBeGreaterThanOrEqual(scrollBox.width - 2);
  const head = page.getByTestId('node-n2').locator('.node-head');
  await head.scrollIntoViewIfNeeded();
  const [canvas, initial] = await Promise.all([page.getByTestId('canvas').boundingBox(), head.boundingBox()]);
  await page.mouse.move(initial.x + 20, initial.y + 10);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 900, initial.y + 10, { steps: 8 });
  await page.mouse.up();
  const moved = await page.getByTestId('node-n2').boundingBox();
  expect(moved.x - canvas.x).toBeGreaterThan(640);
  const end = await page.getByTestId('edge').evaluate((edge) => {
    const p = edge.getPointAtLength(edge.getTotalLength());
    const svg = edge.ownerSVGElement.getBoundingClientRect();
    return { x: svg.left + p.x, y: svg.top + p.y, width: svg.width };
  });
  const input = await page.getByTestId('in-n2').boundingBox();
  expect(end.width).toBeGreaterThanOrEqual(canvas.width - 1);
  expect(Math.abs(end.x - (input.x + input.width / 2))).toBeLessThanOrEqual(1);
  expect(Math.abs(end.y - (input.y + input.height / 2))).toBeLessThanOrEqual(1);
});

test('connections: no local QR is offered for a loopback-only server', async ({ page }) => {
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/remote');
  await expect(page.getByTestId('connection-local-unavailable')).toBeVisible();
  await expect(page.getByTestId('connection-qr')).toHaveCount(0);
});

test('my account: no extra QR, manage my paired devices', async ({ page }) => {
  const state = await mockKernel(page, { user: kid });
  await login(page, 'kid');
  await openSidebar(page);
  await page.locator('a[href="/account"]').first().click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByTestId('account-profile')).toContainText('Kid');
  await expect(page.getByTestId('paired-device')).toHaveCount(2);
  await expect(page.getByTestId('paired-current')).toHaveCount(1);

  await expect(page.getByTestId('account-pairing')).toHaveCount(0);
  await expect(page.getByTestId('pairing-qr')).toHaveCount(0);

  await page.getByTestId('paired-remove').nth(1).click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('paired-device')).toHaveCount(1);
  expect(state.myDevices.map((d) => d.id)).toEqual(['pd1']);
});

test('my account: pause and clear AI personalization', async ({ page }) => {
  const state = await mockKernel(page, { user: kid });
  await login(page, 'kid');
  await page.goto('/account');
  const toggle = page.getByTestId('account-memory-toggle').getByRole('switch');
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  expect(state.memoryEnabled).toBe(false);
  await page.getByTestId('account-memory-clear').click();
  await page.getByTestId('confirm-ok').click();
  await expect.poll(() => state.memoryClears).toBe(1);
  await toggle.click();
  await expect(toggle).toBeChecked();
  expect(state.memoryEnabled).toBe(true);
});

test('connections: one invitation QR and admins manage paired devices', async ({ page }) => {
  const state = await mockKernel(page);
  state.localUrl = 'http://192.168.1.20:8080';
  await seedSession(page);
  await page.goto('/remote');
  await expect(page.getByTestId('remote-pair-hint')).toContainText('works once');
  await expect(page.getByTestId('connection-qr').locator('img')).toHaveCount(1);
  await expect(page.getByTestId('remote-devices').getByTestId('paired-device')).toHaveCount(2);
  await expect(page.getByTestId('remote-devices')).toContainText('kid');
  await page.getByTestId('remote-devices').getByTestId('paired-remove').nth(1).click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('remote-devices').getByTestId('paired-device')).toHaveCount(1);
  expect(state.pairedDevices.map((d) => d.id)).toEqual(['pd1']);
});

test('devices page renders generic cards grouped by zone with read-only and offline states', async ({ page }) => {
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/devices');
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  await expect(page.getByTestId('zone-group').first()).toHaveText('Kitchen');
  const lamp = page.getByTestId('device-dummy/lamp');
  await expect(lamp).toContainText('Desk lamp');
  await expect(lamp.getByTestId('io-lux')).toContainText('42');
  await expect(lamp.getByRole('switch')).toBeVisible();
  const fan = page.getByTestId('device-dummy/fan');
  await expect(fan).toContainText('Offline');
  await expect(fan.getByRole('switch')).toHaveCount(0);
});

test('device overview reflects online and offline states', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/devices');
  await expect(page.locator('.device-summary')).toContainText('1 / 2 devices online');
  await expect(page.getByTestId('device-dummy/lamp')).toContainText('Online');
  await expect(page.getByTestId('device-dummy/fan')).toContainText('Offline');

  state.devices[0].online = false;
  await page.reload();
  await expect(page.locator('.device-summary')).toContainText('0 / 2 devices online');
  await expect(page.getByTestId('device-dummy/lamp')).toContainText('Offline');
});

test('collapsed navigation remains accessible by name', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'Phone navigation is a drawer rather than a collapsible sidebar.');
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/devices');
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  await navigation.getByRole('button', { name: 'Collapse navigation' }).click();
  await expect(navigation.getByRole('link', { name: 'Devices', exact: true })).toHaveAttribute('aria-current', 'page');
  await navigation.getByRole('button', { name: 'Expand navigation' }).click();
  await expect(navigation.getByRole('link', { name: 'Devices', exact: true })).toBeVisible();
});

test('toggling a device sends the command, shows pending and reports failures', async ({ page }) => {
  const state = await mockKernel(page);
  state.commandDelay = 500;
  await seedSession(page);
  await page.goto('/devices');
  const sw = page.getByTestId('device-dummy/lamp').getByRole('switch');
  await sw.click();
  await expect(page.getByTestId('device-dummy/lamp').locator('mat-progress-bar')).toBeVisible();
  await expect.poll(() => state.commands.length).toBe(1);
  expect(state.commands[0]).toMatchObject({ path: '/devices/dummy/lamp/commands', io: 'switch', value: 'on' });
  await expect(page.getByTestId('device-dummy/lamp').locator('mat-progress-bar')).toHaveCount(0);

  state.commandStatus = 502;
  await sw.click();
  await expect(page.locator('simple-snack-bar, .mat-mdc-snack-bar-label').first()).toBeVisible();
});

test('slider stays interactive and sends the latest value while dragging', async ({ page }) => {
  const state = await mockKernel(page);
  state.commandDelay = 350;
  await seedSession(page);
  await page.goto('/devices');
  const slider = page.getByTestId('device-dummy/lamp').getByTestId('io-level').getByRole('slider');
  const box = await page.getByTestId('device-dummy/lamp').getByTestId('io-level').locator('mat-slider').boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2, { steps: 4 });
  await expect.poll(() => state.commandStarted.length).toBeGreaterThan(0);
  await expect(slider).toBeEnabled();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 4 });
  await expect.poll(() => state.commandStarted.length).toBeGreaterThan(1);
  const selected = await slider.inputValue();
  await page.mouse.up();
  await expect.poll(() => state.commands.at(-1)?.value).toBe(selected);
  expect(state.commandMaxActive).toBe(1);
});

test('touch dragging sends slider changes before release', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'desktop', 'Touch viewport only');
  const state = await mockKernel(page);
  state.commandDelay = 350;
  await seedSession(page);
  await page.goto('/devices');
  const card = page.getByTestId('device-dummy/lamp');
  const slider = card.getByTestId('io-level').getByRole('slider');
  const box = await card.getByTestId('io-level').locator('mat-slider').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const point = (fraction) => ({ x: box.x + box.width * fraction, y: box.y + box.height / 2 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(0.1)] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(0.4)] });
  await expect.poll(() => state.commandStarted.length).toBeGreaterThan(0);
  await expect(slider).toBeEnabled();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(0.8)] });
  const selected = await slider.inputValue();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => state.commands.at(-1)?.value).toBe(selected);
  expect(state.commandMaxActive).toBe(1);
  await cdp.detach();
});

test('cancelled touch releases the slider to follow device state', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'desktop', 'Touch viewport only');
  const state = await mockKernel(page);
  state.commandDelay = 250;
  let releaseEvents;
  state.eventsGate = new Promise((resolve) => { releaseEvents = resolve; });
  state.events = 'event: state\ndata: {"kind":"state","device":"dummy/lamp","io":"level","value":"20"}\n\n' +
    'event: state\ndata: {"kind":"state","device":"dummy/lamp","io":"lux","value":"99"}\n\n';
  await seedSession(page);
  await page.goto('/devices');
  const card = page.getByTestId('device-dummy/lamp');
  const slider = card.getByTestId('io-level').getByRole('slider');
  const box = await card.getByTestId('io-level').locator('mat-slider').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const point = (fraction) => ({ x: box.x + box.width * fraction, y: box.y + box.height / 2 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(0.1)] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(0.7)] });
  await expect.poll(() => state.commandStarted.length).toBeGreaterThan(0);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect(card.getByTestId('io-level').locator('mat-progress-bar')).toHaveCount(0);
  releaseEvents();
  await expect(card.getByTestId('io-lux')).toContainText('99');
  await expect(slider).toHaveValue('20');
  await cdp.detach();
});

test('slider keeps the dragged value when older device events arrive', async ({ page }) => {
  const state = await mockKernel(page);
  state.commandDelay = 1200;
  let releaseEvents;
  state.eventsGate = new Promise((resolve) => { releaseEvents = resolve; });
  state.events = 'event: state\ndata: {"kind":"state","device":"dummy/lamp","io":"level","value":"20"}\n\n' +
    'event: state\ndata: {"kind":"state","device":"dummy/lamp","io":"lux","value":"99"}\n\n';
  await seedSession(page);
  await page.goto('/devices');
  const card = page.getByTestId('device-dummy/lamp');
  const slider = card.getByTestId('io-level').getByRole('slider');
  const box = await card.getByTestId('io-level').locator('mat-slider').boundingBox();
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 5 });
  await expect.poll(() => state.commandStarted.length).toBeGreaterThan(0);
  const selected = await slider.inputValue();
  releaseEvents();
  await expect(card.getByTestId('io-lux')).toContainText('99');
  await expect(slider).toHaveValue(selected);
  await page.mouse.up();
  await expect.poll(() => state.commands.at(-1)?.value).toBe(selected);
});

test('slider reports failed commands and remains usable', async ({ page }) => {
  const state = await mockKernel(page);
  state.commandStatus = 502;
  await seedSession(page);
  await page.goto('/devices');
  const slider = page.getByTestId('device-dummy/lamp').getByTestId('io-level').getByRole('slider');
  await slider.focus();
  await slider.press('ArrowRight');
  await expect(page.locator('simple-snack-bar, .mat-mdc-snack-bar-label').first()).toBeVisible();
  await expect(slider).toBeEnabled();
  state.commandStatus = 200;
  await slider.focus();
  await slider.press('ArrowRight');
  await expect.poll(() => state.commands.length).toBe(2);
});

test('queued slider changes do not cross system switches', async ({ page }) => {
  const state = await mockKernel(page, { standalone: true });
  state.commandDelay = 2500;
  const gardenCommands = [];
  await page.route('http://garden.test:9000/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (path === '/system') return route.fulfill({ status: 200, headers: cors, json: { id: 'sys-garden', name: 'Garden' } });
    if (path === '/setup') return route.fulfill({ status: 200, headers: cors, json: { needsSetup: false } });
    if (path === '/me') return route.fulfill({ status: 200, headers: cors, json: { user: admin, grants: [] } });
    if (path === '/devices') return route.fulfill({ status: 200, headers: cors, json: state.devices });
    if (path === '/zones') return route.fulfill({ status: 200, headers: cors, json: [] });
    if (path === '/events') return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: ': connected\n\n' });
    if (path.endsWith('/commands')) {
      gardenCommands.push(request.postDataJSON());
      await new Promise((resolve) => setTimeout(resolve, 3500));
      return route.fulfill({ status: 200, headers: cors, json: { status: 'ok' } });
    }
    return route.fulfill({ status: 200, headers: cors, json: {} });
  });
  await page.addInitScript((home) => {
    localStorage.setItem('iaut.systems', JSON.stringify([
      { id: 'sys-home', name: 'Beach House', url: home, token: 'iaut_token' },
      { id: 'sys-garden', name: 'Garden', url: 'http://garden.test:9000', token: 'garden_token' },
    ]));
    localStorage.setItem('iaut.activeSystem', JSON.stringify('sys-home'));
  }, HOME);
  await page.goto('/devices');
  const homeSlider = page.getByTestId('device-dummy/lamp').getByTestId('io-level').getByRole('slider');
  await homeSlider.focus();
  await homeSlider.press('ArrowRight');
  await homeSlider.press('ArrowRight');
  await expect.poll(() => state.commandStarted.length).toBe(1);
  await openSidebar(page);
  await page.getByTestId('switch-environment').click();
  await page.getByTestId('system-sys-garden').getByTestId('system-open').click();
  const gardenSlider = page.getByTestId('device-dummy/lamp').getByTestId('io-level').getByRole('slider');
  await gardenSlider.focus();
  await gardenSlider.press('ArrowRight');
  await expect.poll(() => gardenCommands.length).toBe(1);
  await expect.poll(() => state.commands.length).toBe(1);
  await expect(page.getByTestId('device-dummy/lamp').getByTestId('io-level').locator('mat-progress-bar')).toBeVisible();
  await expect.poll(() => state.commandStarted.length).toBe(1);
  await expect(page.getByTestId('device-dummy/lamp').getByTestId('io-level').locator('mat-progress-bar')).toHaveCount(0, { timeout: 6000 });
  expect(gardenCommands).toHaveLength(1);
});

test('live events update values and read-only users get no controls', async ({ page }) => {
  const state = await mockKernel(page);
  state.events = 'event: state\ndata: {"kind":"state","device":"dummy/lamp","io":"lux","value":"99"}\n\n';
  state.devices[0].canControl = false;
  await seedSession(page);
  await page.goto('/devices');
  await expect(page.getByTestId('device-dummy/lamp').getByTestId('io-lux')).toContainText('99');
  await expect(page.getByTestId('device-dummy/lamp').getByRole('switch')).toHaveCount(0);
  await expect(page.getByTestId('live-indicator')).toBeVisible();
});

test('admin can place a device in a zone', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('device-dummy/fan').getByTestId('zone-select').selectOption('z1');
  await expect.poll(() => state.zonePut).toMatchObject({ path: '/devices/dummy/fan/zone', zoneId: 'z1' });
});

test('house 3d: setup, device controls and the view preference persist', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await expect(page.getByTestId('house3d-scene')).toHaveCount(0);
  expect(state.assetMetadata).toHaveLength(0);
  await page.getByTestId('house3d-setup').click();
  await page.getByRole('button', { name: 'Start from zones' }).click();
  await expect(page.getByTestId('house3d-simple')).toBeDisabled();
  await page.getByTestId('house3d-save').click();
  await expect.poll(() => state.houseRevision).toBe(1);
  expect(state.houseLayout.rooms[0].objects[0].deviceKey).toBe('dummy/lamp');
  await expect(page.getByTestId('house3d-snapshot')).toBeVisible();
  await page.getByTestId('house3d-open-scene').click();
  const canvas = page.getByTestId('house3d-scene').locator('canvas');
  const canvasBox = await canvas.boundingBox();
  await canvas.click({ position: { x: canvasBox.width / 2, y: canvasBox.height / 2 } });
  await expect(page.getByTestId('device-dummy/lamp')).toBeVisible();
  await page.locator('.device-panel').getByRole('button', { name: 'Close' }).click();
  await page.getByText('Devices in this house').click();
  await page.getByRole('button', { name: 'Kitchen · Desk lamp' }).click();
  await page.getByTestId('device-dummy/lamp').getByRole('switch', { name: 'Power' }).click();
  await expect.poll(() => state.commands.length).toBe(1);
  await page.goto('/devices');
  await page.goto('/zones');
  await expect(page.getByTestId('house3d-view')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('house3d-snapshot')).toBeVisible();
});

test('house 3d: renders simple primitives without online assets', async ({ page }) => {
  const state = await mockKernel(page);
  await page.addInitScript(() => {
    window.__houseFetchOptions = [];
    const fetchResource = window.fetch.bind(window);
    window.fetch = (input, options) => {
      if (String(input).startsWith('https://dl.polyhaven.org/')) {
        window.__houseFetchOptions.push({ cache: options?.cache, credentials: options?.credentials, referrerPolicy: options?.referrerPolicy });
      }
      return fetchResource(input, options);
    };
  });
  state.houseLayout = { rooms: [{ id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 4, depth: 4, objects: [
    { id: 'chair1', kind: 'chair', x: 0, z: 0, rotation: 0 },
    { id: 'kettle1', kind: 'other', assetQuery: 'kettle', x: 1, z: 0, rotation: 0 },
  ] }] };
  await seedSession(page);
  await page.goto('/zones');
  expect(state.assetMetadata).toHaveLength(0);
  await page.getByTestId('house3d-view').click();
  await expect(page.getByTestId('house3d-snapshot')).toBeVisible();
  expect(state.assetMetadata).toHaveLength(0);
  await page.getByTestId('house3d-open-scene').click();
  await expect(page.getByTestId('house3d-scene').locator('canvas')).toBeVisible();
  expect(state.assetDownloads).toHaveLength(0);
  expect(state.assetMetadata).toHaveLength(0);
  const options = await page.evaluate(() => window.__houseFetchOptions);
  expect(options).toHaveLength(0);
  await expect(page.getByText('Some furniture assets could not be loaded', { exact: false })).toHaveCount(0);
  await expect(page.getByText('3D assets from Poly Haven, loaded online as needed.')).toHaveCount(0);
});

test('house 3d: works offline with legacy asset queries', async ({ page }) => {
  const state = await mockKernel(page);
  state.assetFailure = true;
  state.houseLayout = { rooms: [{ id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 4, depth: 4, objects: [
    { id: 'chair1', kind: 'chair', x: 0, z: 0, rotation: 0 },
  ] }] };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-open-scene').click();
  await expect(page.getByText('Some furniture assets could not be loaded', { exact: false })).toHaveCount(0);
  expect(state.assetMetadata).toHaveLength(0);
  await expect(page.getByTestId('house3d-scene').locator('canvas')).toBeVisible();
});

test('house 3d: external image proposals require consent and are reviewed before saving', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'external', connected: true, provider: { name: 'Provider', endpoint: 'https://ai.example', model: 'vision', hasKey: true } };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await page.getByRole('button', { name: 'Start from zones' }).click();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('input[type=file]').setInputFiles({ name: 'plan.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect(page.getByText('1 image(s) ready')).toBeVisible();
  await expect(page.getByTestId('house3d-generate')).toBeDisabled();
  expect(state.houseProposals).toHaveLength(0);
  await page.getByTestId('house3d-consent').getByRole('checkbox').check();
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length).toBe(2);
  expect(state.houseProposals.map((request) => request.stage)).toEqual(['geometry', 'objects']);
  expect(state.houseProposals[0].externalConsent).toBe(true);
  expect(state.houseProposals[0].images).toHaveLength(1);
  expect(state.houseRevision).toBe(0);
  await page.getByTestId('house3d-save').click();
  await expect.poll(() => state.houseRevision).toBe(1);
});

test('house 3d: canvas edits move, recolor, delete and undo before saving', async ({ page }, testInfo) => {
  const state = await mockKernel(page);
  state.houseLayout = { rooms: [{ id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 4, depth: 4, objects: [
    { id: 'cube1', kind: 'other', color: '#b7c4b8', width: 1, height: 1, depth: 1, x: 0, z: 0, rotation: 0 },
  ] }] };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await expect(page.locator('.room-editor')).toHaveCount(0);
  await page.getByTestId('house3d-edit-mode').click();
  const canvas = page.getByTestId('house3d-scene').locator('canvas');
  await canvas.scrollIntoViewIfNeeded();
  await expect.poll(() => canvas.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return target?.tagName;
  })).toBe('CANVAS');
  const box = await canvas.boundingBox();
  // Drag the central primitive on its ground plane, not the camera.
  if (testInfo.project.name === 'phone') {
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x + box.width / 2 + 25, y: box.y + box.height / 2 + 15 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
  } else {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 25, box.y + box.height / 2 + 15, { steps: 5 });
    await page.mouse.up();
  }
  await expect(page.getByTestId('house3d-selected-object')).toBeVisible();
  await expect(page.getByTestId('house3d-undo')).toBeEnabled();
  await page.getByTestId('house3d-undo').click();
  await expect(page.getByTestId('house3d-undo')).toBeDisabled();
  await page.getByTestId('house3d-select-next').click();
  await page.getByTestId('house3d-move-right').click();
  await page.getByTestId('house3d-color').evaluate((input) => {
    input.value = '#ff6600';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.getByTestId('house3d-delete-object').click();
  await expect(page.getByTestId('house3d-selected-object')).toHaveCount(0);
  await page.getByTestId('house3d-undo').click();
  expect(state.houseLayout.rooms[0].objects[0].color).toBe('#b7c4b8');
  expect(state.houseRevision).toBe(0);
  await page.getByTestId('house3d-save').click();
  await expect.poll(() => state.houseRevision).toBe(1);
  expect(state.houseLayout.rooms[0].objects[0]).toMatchObject({ color: '#ff6600', x: 0.1, z: 0 });
  expect(state.commands).toHaveLength(0);
});

test('house 3d: narration precedes both passes and only nearby timestamps are included', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.houseNarration = [
    { start: 0, end: 0.8, text: 'This switch controls the lamp' },
    { start: 100, end: 101, text: 'Unrelated room far later' },
  ];
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const video = await sampleHouseVideo(page);
  await page.locator('input[type=file]').setInputFiles({ name: 'narrated.webm', mimeType: 'video/webm', buffer: Buffer.from(video) });
  await expect(page.getByTestId('house3d-media-ready')).toBeVisible();
  state.houseNarrationError = 'Whisper is unreachable';
  await page.getByTestId('house3d-generate').click();
  await expect(page.getByTestId('house3d-error')).toHaveText('Narration pass failed: Whisper is unreachable');
  expect(state.houseProposals).toHaveLength(0);
  state.houseNarrationError = '';
  state.houseNarrationProxyError = true;
  await page.getByTestId('house3d-generate').click();
  await expect(page.getByTestId('house3d-error')).toHaveText('Narration pass failed: The upstream service or connection proxy returned HTTP 502.');
  expect(state.houseProposals).toHaveLength(0);
  state.houseNarrationProxyError = false;
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length).toBe(2);
  expect(state.houseProposals.map((body) => body.stage)).toEqual(['geometry', 'objects']);
  for (const body of state.houseProposals) {
    expect(body.frameTimes).toHaveLength(body.images.length);
    expect(body.narration).toEqual([state.houseNarration[0]]);
  }
  expect(state.houseNarrationRequests).toEqual([{ start: 0 }, { start: 0 }, { start: 0 }]);
  expect(state.commands).toHaveLength(0);
});

test('house 3d: stored media can be selected, reused after reload, and deleted', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const input = page.locator('input[type=file]');
  await input.setInputFiles([
    { name: 'one.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
    { name: 'two.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
  ]);
  await expect(page.getByTestId('house3d-media-ready')).toContainText('one.png');
  await expect(page.getByRole('checkbox', { name: 'two.png' })).toBeChecked();
  await page.getByRole('checkbox', { name: 'two.png' }).uncheck();
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length).toBe(2);
  await expect(page.getByTestId('house3d-generate')).toBeEnabled();
  expect(state.houseProposals[0].images).toHaveLength(1);
  await page.reload();
  await page.getByTestId('house3d-setup').click();
  await expect(page.getByRole('checkbox', { name: 'one.png' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'two.png' })).toBeChecked();
  await page.getByRole('checkbox', { name: 'one.png' }).uncheck();
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length).toBe(4);
  expect(state.houseProposals[2].images).toHaveLength(1);
  await expect(page.getByTestId('house3d-generate')).toBeEnabled();
  await page.getByRole('button', { name: 'Delete two.png' }).click();
  await expect(page.getByRole('checkbox', { name: 'two.png' })).toHaveCount(0);
  expect(state.houseMedia.map((item) => item.name)).toEqual(['one.png']);
});

test('house 3d: PDF pages are retained and analyzed in order after reload', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await page.locator('input[type=file]').setInputFiles({ name: 'floor-plan.pdf', mimeType: 'application/pdf', buffer: samplePDF(7) });
  await expect(page.getByTestId('house3d-media-ready')).toContainText('7 image(s) ready');
  expect(state.houseMedia[0].kind).toBe('pdf');
  await page.reload();
  await page.getByTestId('house3d-setup').click();
  await expect(page.getByRole('checkbox', { name: 'floor-plan.pdf' })).toBeChecked();
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length).toBe(4);
  expect(state.houseProposals.map((request) => request.stage)).toEqual(['geometry', 'objects', 'geometry', 'objects']);
  expect(state.houseProposals.map((request) => request.images.length)).toEqual([6, 6, 2, 2]);
  expect(state.houseProposals[0].walkthrough).toContain('pages 1 through 6');
  expect(state.houseProposals[2].walkthrough).toContain('pages 6 through 7');
  expect(state.houseProposals[0].images[0]).not.toEqual(state.houseProposals[0].images[1]);
});

test('house 3d: malformed and oversized PDFs report errors without analysis', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const input = page.locator('input[type=file]');
  await input.setInputFiles({ name: 'bad.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a PDF') });
  await expect(page.getByTestId('house3d-media-error')).toContainText('Could not read this PDF');
  await page.getByRole('button', { name: 'Delete bad.pdf' }).click();
  await input.setInputFiles({ name: 'too-many.pdf', mimeType: 'application/pdf', buffer: samplePDF(41) });
  await expect(page.getByTestId('house3d-media-error')).toContainText('at most 40 pages');
  expect(state.houseProposals).toHaveLength(0);
});

test('house 3d: upload progress tracks bytes across files and waits for server confirmation', async ({ page }) => {
  const state = await mockKernel(page);
  let releaseFirst, releaseSecond;
  const first = new Promise((resolve) => { releaseFirst = resolve; });
  const second = new Promise((resolve) => { releaseSecond = resolve; });
  state.houseUploadGate = (number) => number === 1 ? first : second;
  await seedSession(page);
  await page.addInitScript(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      const result = send.call(this, body);
      if (body instanceof Blob && body.type === 'image/png') {
        const upload = this.upload;
        const emit = (loaded) => upload.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded, total: body.size }));
        setTimeout(() => emit(Math.ceil(body.size / 2)), 100);
        setTimeout(() => emit(body.size), 500);
      }
      return result;
    };
  });
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    return canvas.toDataURL('image/png').split(',')[1];
  });
  try {
    await page.locator('input[type=file]').setInputFiles([
      { name: 'one.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
      { name: 'two.png', mimeType: 'image/png', buffer: Buffer.concat(Array(3).fill(Buffer.from(png, 'base64'))) },
    ]);
    await expect.poll(() => state.houseUploadsStarted).toBe(1);
    await expect(page.getByTestId('house3d-upload-progress')).toHaveJSProperty('value', 12);
    await expect(page.getByTestId('house3d-upload-progress')).toHaveJSProperty('value', 25);
    expect(state.houseMedia).toHaveLength(0);
    releaseFirst();
    await expect.poll(() => state.houseUploadsStarted).toBe(2);
    await expect(page.getByTestId('house3d-upload-progress')).toHaveJSProperty('value', 62);
    await expect(page.getByTestId('house3d-upload-progress')).toHaveJSProperty('value', 100);
    await expect(page.getByTestId('house3d-media-status')).toContainText('100% sent');
    expect(state.houseMedia).toHaveLength(1);
  } finally {
    releaseFirst();
    releaseSecond();
  }
  await expect(page.getByTestId('house3d-upload-progress')).toHaveCount(0);
  await expect(page.getByTestId('house3d-media-ready')).toContainText('one.png');
  expect(state.houseMedia).toHaveLength(2);
});

test('house 3d: upload failures clear progress and report the error', async ({ page }) => {
  const state = await mockKernel(page);
  state.houseUploadStatus = 500;
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await page.locator('input[type=file]').setInputFiles({ name: 'one.png', mimeType: 'image/png', buffer: Buffer.from('image') });
  await expect(page.getByTestId('house3d-media-error')).toBeVisible();
  await expect(page.getByTestId('house3d-upload-progress')).toHaveCount(0);
  expect(state.houseMedia).toHaveLength(0);
});

test('house 3d: real upload reports bytes before the server responds', async ({ page }) => {
  const http = require('node:http');
  await mockKernel(page);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let received = 0;
  const server = http.createServer((req, res) => {
    req.on('data', (chunk) => { received += chunk.length; });
    req.on('end', async () => {
      await gate;
      res.writeHead(201, { ...cors, 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'real-upload', name: 'large.png', kind: 'image', contentType: 'image/png', size: received, createdAt: new Date().toISOString() }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await page.route(/\/api\/v1\/house3d\/media\?/, (route) => {
    const url = new URL(route.request().url());
    url.port = String(server.address().port);
    return route.continue({ url: url.toString() });
  });
  try {
    await seedSession(page);
    await page.goto('/zones');
    await page.getByTestId('house3d-view').click();
    await page.getByTestId('house3d-setup').click();
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 8;
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const content = Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(2 * 1024 * 1024)]);
    await page.locator('input[type=file]').setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer: content });
    await expect.poll(() => received).toBe(content.length);
    await expect(page.getByTestId('house3d-upload-progress')).toHaveJSProperty('value', 100);
    await expect(page.getByTestId('house3d-media-status')).toContainText('100% sent');
    release();
    await expect(page.getByTestId('house3d-media-ready')).toContainText('large.png');
  } finally {
    release();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('house 3d: a remote 112 MB video uploads in proxy-safe chunks', async ({ page }) => {
  test.setTimeout(120000);
  const http = require('node:http');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const state = await mockKernel(page);
  state.publicUrl = APP_ORIGIN;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'iaut-chunk-test-'));
  const videoPath = path.join(folder, 'walk.mp4');
  fs.writeFileSync(videoPath, '');
  fs.truncateSync(videoPath, 112000000);
  const sizes = [];
  let received = 0;
  let metadata;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    Object.entries(cors).forEach(([key, value]) => res.setHeader(key, value));
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    let size = 0;
    const parts = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (req.method === 'POST') parts.push(chunk);
    });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST') {
        metadata = { ...JSON.parse(Buffer.concat(parts)), id: '1234567890abcdef1234567890abcdef', createdAt: new Date().toISOString() };
        res.writeHead(201);
        res.end(JSON.stringify({ id: metadata.id }));
      } else if (req.method === 'PUT') {
        sizes.push(size);
        if (size > 8 * 1024 * 1024 || Number(url.searchParams.get('offset')) !== received) {
          res.writeHead(413);
          res.end(JSON.stringify({ error: 'invalid chunk' }));
          return;
        }
        received += size;
        const complete = received === metadata.size;
        if (complete) state.houseMedia.push(metadata);
        res.writeHead(complete ? 201 : 200);
        res.end(JSON.stringify({ received, ...(complete ? { media: metadata } : {}) }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await page.route(/\/api\/v1\/house3d\/media\/uploads/, (route) => {
    const url = new URL(route.request().url());
    url.hostname = '127.0.0.1';
    url.port = String(server.address().port);
    return route.continue({ url: url.toString() });
  });
  try {
    await seedSession(page);
    await page.goto('/zones');
    await page.getByTestId('house3d-view').click();
    await page.getByTestId('house3d-setup').click();
    await page.locator('input[type=file]').setInputFiles(videoPath);
    await expect.poll(() => received, { timeout: 90000 }).toBe(112000000);
    await expect(page.getByRole('checkbox', { name: 'walk.mp4' })).toBeChecked();
    await expect(page.getByTestId('house3d-upload-progress')).toHaveCount(0);
    expect(sizes).toHaveLength(14);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(state.houseMedia[0].size).toBe(112000000);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.unlinkSync(videoPath);
    fs.rmdirSync(folder);
  }
});

for (const failSecondChunk of [false, true]) {
  test(`house 3d: public-domain chunk upload ${failSecondChunk ? 'discards failed transfers' : 'completes'}`, async ({ page }) => {
    const origin = 'http://upload.remote.test';
    await hostApp(page, origin);
    const state = await mockKernel(page);
    state.publicUrl = origin;
    const chunks = [];
    let metadata, discarded = false;
    await page.route(/\/api\/v1\/house3d\/media\/uploads/, async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (req.method() === 'POST') {
        metadata = { ...req.postDataJSON(), id: '1234567890abcdef1234567890abcdef', createdAt: new Date().toISOString() };
        return route.fulfill({ status: 201, headers: cors, json: { id: metadata.id } });
      }
      if (req.method() === 'DELETE') {
        discarded = true;
        return route.fulfill({ status: 204, headers: cors });
      }
      const offset = Number(new URL(req.url()).searchParams.get('offset'));
      const bytes = req.postDataBuffer();
      chunks.push({ offset, size: bytes.length });
      if (failSecondChunk && chunks.length === 2) return route.fulfill({ status: 500, headers: cors, json: { error: 'chunk failed' } });
      const received = offset + bytes.length;
      const complete = received === metadata.size;
      if (complete) {
        state.houseMedia.push(metadata);
        state.houseMediaBytes.set(metadata.id, Buffer.alloc(0));
      }
      return route.fulfill({ status: complete ? 201 : 200, headers: cors, json: { received, ...(complete ? { media: metadata } : {}) } });
    });
    await seedSession(page);
    await page.goto(`${origin}/zones`);
    await page.getByTestId('house3d-view').click();
    await page.getByTestId('house3d-setup').click();
    await page.locator('input[type=file]').setInputFiles({ name: 'large.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(9 * 1024 * 1024) });
    if (failSecondChunk) {
      await expect(page.getByTestId('house3d-media-error')).toHaveText('chunk failed');
      expect(discarded).toBe(true);
      expect(state.houseMedia).toHaveLength(0);
    } else {
      await expect(page.getByRole('checkbox', { name: 'large.mp4' })).toBeChecked();
      await expect(page.getByTestId('house3d-media-error')).toBeVisible();
      expect(state.houseMedia).toHaveLength(1);
    }
    expect(chunks).toEqual([{ offset: 0, size: 8 * 1024 * 1024 }, { offset: 8 * 1024 * 1024, size: 1024 * 1024 }]);
    await expect(page.getByTestId('house3d-upload-progress')).toHaveCount(0);
  });
}

for (const origin of [APP_ORIGIN, 'http://192.168.1.10:8080']) {
  test(`house 3d: large local uploads stay in one request (${origin})`, async ({ page }) => {
    if (origin !== APP_ORIGIN) await hostApp(page, origin);
    const state = await mockKernel(page);
    await seedSession(page);
    await page.goto(`${origin}/zones`);
    await page.getByTestId('house3d-view').click();
    await page.getByTestId('house3d-setup').click();
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 8;
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const content = Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(9 * 1024 * 1024)]);
    await page.locator('input[type=file]').setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer: content });
    await expect(page.getByTestId('house3d-media-ready')).toContainText('large.png');
    expect(state.houseUploadsStarted).toBe(1);
    expect(state.houseMedia[0].size).toBe(content.length);
  });
}

test('house 3d: shortcut opens the saved scene from another page', async ({ page }) => {
  const state = await mockKernel(page);
  state.houseLayout = { rooms: [{ id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 4, depth: 4, objects: [] }] };
  state.houseRevision = 1;
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('house3d-shortcut').click();
  await expect(page).toHaveURL(/\/zones$/);
  await expect(page.getByTestId('house3d-scene')).toBeVisible();
  await expect(page.getByTestId('house3d-snapshot')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close 3D house' }).click();
  await expect(page.getByTestId('house3d-snapshot')).toBeVisible();
  await page.getByTestId('house3d-open-scene').click();
  await expect(page.getByTestId('house3d-snapshot')).toHaveCount(0);
});

test('house 3d: analyzes all selected media and resumes after a later file fails', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.houseProposalGate = async (_, count) => { if (count === 3) state.houseProposalError = 'Second image failed'; };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('input[type=file]').setInputFiles([
    { name: 'one.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
    { name: 'two.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
  ]);
  await expect(page.getByTestId('house3d-media-ready')).toContainText('one.png');
  await page.getByTestId('house3d-generate').click();
  await expect(page.getByTestId('house3d-error')).toHaveText('Geometry pass failed: Second image failed');
  expect(state.houseProposals).toHaveLength(3);
  state.houseProposalError = '';
  state.houseProposalGate = null;
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length).toBe(5);
  await expect(page.getByTestId('house3d-generate')).toBeEnabled();
  expect(state.houseMedia).toHaveLength(2);
});

test('house 3d: processes a selected photo and video in one proposal', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const video = await sampleHouseVideo(page);
  await page.locator('input[type=file]').setInputFiles([
    { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
    { name: 'walk.webm', mimeType: 'video/webm', buffer: Buffer.from(video) },
  ]);
  await expect(page.getByTestId('house3d-media-ready')).toContainText('photo.png');
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length, { timeout: 20000 }).toBe(4);
  await expect(page.getByTestId('house3d-generate')).toBeEnabled();
  expect(state.houseProposals[0].images).toHaveLength(1);
  expect(state.houseProposals[0].reviewFrames).toBe(false);
  expect(state.houseProposals[2].reviewFrames).toBe(true);
});

test('house 3d: cancelling setup stops a camera granted afterward', async ({ page }) => {
  await mockKernel(page);
  await seedSession(page);
  await page.addInitScript(() => {
    window.__stoppedHouseTracks = 0;
    navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => {
      window.__grantHouseCamera = () => resolve({ getTracks: () => [{ stop: () => window.__stoppedHouseTracks++ }] });
    });
  });
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await page.getByRole('button', { name: 'Record video' }).click();
  await expect.poll(() => page.evaluate(() => typeof window.__grantHouseCamera)).toBe('function');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.evaluate(() => window.__grantHouseCamera());
  await expect.poll(() => page.evaluate(() => window.__stoppedHouseTracks)).toBe(1);
});

async function sampleHouseVideo(page, withEdges = false) {
  return page.evaluate(async (withEdges) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const stream = canvas.captureStream(10);
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const finished = new Promise((resolve) => { recorder.onstop = resolve; });
    recorder.start();
    const context = canvas.getContext('2d');
    for (let i = 0; i < 10; i++) {
      context.fillStyle = i % 2 ? 'white' : 'black';
      context.fillRect(0, 0, 64, 64);
      if (withEdges && i >= 4) {
        for (let y = 0; y < 64; y += 8) for (let x = 0; x < 64; x += 8) {
          context.fillStyle = (x + y) % 16 ? 'white' : 'black';
          context.fillRect(x, y, 8, 8);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    recorder.stop();
    await finished;
    stream.getTracks().forEach((track) => track.stop());
    const bytes = new Uint8Array(await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer());
    return Array.from(bytes);
  }, withEdges);
}

test('house 3d: AI proposes zones from a video with no existing zones', async ({ page }) => {
  const state = await mockKernel(page);
  state.zones = [];
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.houseProposal = { rooms: [
    { id: 'room1', zoneId: '', name: 'Kitchen', x: 0, z: 0, width: 4, depth: 4, objects: [] },
    { id: 'room2', zoneId: '', name: 'Bedroom', x: 5, z: 0, width: 4, depth: 4, objects: [] },
  ] };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const video = await sampleHouseVideo(page);
  await page.locator('input[type=file]').setInputFiles({ name: 'home.webm', mimeType: 'application/octet-stream', buffer: Buffer.from(video) });
  await expect(page.getByTestId('house3d-media-ready')).toContainText('candidate frame(s) ready', { timeout: 20000 });
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length).toBe(2);
  expect(state.houseProposals[0].images.length).toBeGreaterThan(0);
  await expect(page.getByTestId('house3d-scene')).toBeVisible();
  expect(state.zones).toHaveLength(0);
  await page.getByTestId('house3d-save').click();
  await expect.poll(() => state.zones.length).toBe(2);
  await page.getByTestId('house3d-simple').click();
  await expect(page.getByTestId('zones-list')).toBeVisible();
  expect(state.houseLayout.rooms.every((room) => !!room.zoneId)).toBe(true);
});

test('house 3d: longer videos update the draft in overlapping batches and resume after failure', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.houseProposal = { rooms: [
    { id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 4, depth: 4,
      objects: [{ id: 'fan1', kind: 'fan', x: 0, z: 0, rotation: 0 }] },
  ] };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  state.houseProposalGate = (_, count) => count === 3 ? gate : Promise.resolve();
  await seedSession(page);
  await page.addInitScript(() => {
    window.__houseSampleSeeks = 0;
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    const duration = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'duration');
    Object.defineProperty(HTMLMediaElement.prototype, 'duration', {
      configurable: true, get() { return Number.isFinite(duration.get.call(this)) ? 8 : duration.get.call(this); },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get() { return time.get.call(this) * 8 / duration.get.call(this); },
      set(value) { window.__houseSampleSeeks++; time.set.call(this, value * duration.get.call(this) / 8); },
    });
  });
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const video = await sampleHouseVideo(page);
  await page.locator('input[type=file]').setInputFiles({ name: 'walkthrough.webm', mimeType: 'video/webm', buffer: Buffer.from(video) });
  await expect(page.getByText('8 candidate frame(s) ready')).toBeVisible({ timeout: 30000 });
  expect(await page.evaluate(() => window.__houseSampleSeeks)).toBe(48);
  await page.getByTestId('house3d-generate').click();
  try {
    await expect.poll(() => state.houseProposals.length).toBe(3);
    await expect(page.getByTestId('house3d-analysis-status')).toContainText('6 of 8');
    await expect(page.getByTestId('house3d-scene')).toBeVisible();
    expect(state.houseProposals[0].images).toHaveLength(6);
    expect(state.houseProposals[2].images).toHaveLength(3);
    expect(state.houseProposals[2].images[0]).toBe(state.houseProposals[0].images[5]);
    expect(state.houseProposals[2].layout.rooms[0].objects[0].kind).toBe('fan');
    expect(state.houseRevision).toBe(0);
    state.houseProposalError = 'Second batch failed';
  } finally { release(); }
  await expect(page.getByTestId('house3d-error')).toHaveText('Geometry pass failed: Second batch failed');
  await expect(page.getByTestId('house3d-analysis-status')).toContainText('6 of 8');
  state.houseProposalError = '';
  state.houseProposalGate = null;
  state.houseRevisit = [{ frame: 2, reason: 'Need an earlier view', lookbackSeconds: 3 }];
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length).toBe(7);
  expect(state.houseProposals[3].images).toEqual(state.houseProposals[2].images);
  expect(state.houseProposals[5].images[0]).toBe(state.houseProposals[0].images[3]);
  expect(state.houseProposals[5].walkthrough).toContain('Need an earlier view');
  await expect(page.getByTestId('house3d-media-ready')).toHaveCount(0);
  await page.getByTestId('house3d-save').click();
  await expect.poll(() => state.houseRevision).toBe(1);
});

test('house 3d: selects a sharper frame from sampled video', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const video = await sampleHouseVideo(page, true);
  await page.locator('input[type=file]').setInputFiles({ name: 'sharp.webm', mimeType: 'video/webm', buffer: Buffer.from(video) });
  await expect(page.getByTestId('house3d-media-ready')).toContainText('candidate frame(s) ready', { timeout: 20000 });
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length).toBe(2);
  const contrast = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/jpeg;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, 64, 64).data;
    let min = 255, max = 0;
    for (let i = 0; i < pixels.length; i += 4) { min = Math.min(min, pixels[i]); max = Math.max(max, pixels[i]); }
    return max - min;
  }, state.houseProposals[0].images[0]);
  expect(contrast).toBeGreaterThan(100);
});

test('house 3d: model can request an alternate frame with its reason', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.houseRevisit = [{ frame: 1, reason: 'The switch is blurred' }];
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const video = await sampleHouseVideo(page);
  await page.locator('input[type=file]').setInputFiles({ name: 'home.webm', mimeType: 'video/webm', buffer: Buffer.from(video) });
  await expect(page.getByTestId('house3d-media-ready')).toContainText('candidate frame(s) ready', { timeout: 20000 });
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length).toBe(4);
  expect(state.houseProposals[0].reviewFrames).toBe(true);
  expect(state.houseProposals[2].reviewFrames).toBe(false);
  expect(state.houseProposals[2].images).toHaveLength(1);
  expect(state.houseProposals[2].walkthrough).toContain('The switch is blurred');
  await expect(page.getByTestId('house3d-media-ready')).toHaveCount(0);
  expect(state.houseRevision).toBe(0);
});

test('house 3d: insecure LAN hides camera but shows video progress and accepts upload', async ({ page }) => {
  await page.goto(APP_ORIGIN);
  const video = await sampleHouseVideo(page);
  await hostApp(page, HOME);
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  await page.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get() { return descriptor.get.call(this); },
      set(value) { setTimeout(() => descriptor.set.call(this, value), 200); },
    });
  });
  await page.goto(`${HOME}/zones`);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await expect(page.getByRole('button', { name: 'Record video' })).toHaveCount(0);
  await expect(page.getByTestId('house3d-camera-hint')).toContainText('HTTPS or localhost');
  await page.locator('input[type=file]').setInputFiles({ name: 'home.webm', mimeType: 'video/webm', buffer: Buffer.from(video) });
  await expect(page.getByTestId('house3d-media-status')).toContainText('Processing video');
  await expect(page.getByRole('progressbar', { name: 'Video frame extraction progress' })).toBeVisible();
  await expect(page.getByTestId('house3d-media-ready')).toContainText('home.webm', { timeout: 20000 });
  await expect(page.getByTestId('house3d-media-ready')).toContainText('Select Propose changes');
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseProposals.length).toBe(2);
  expect(state.houseProposals[0].images.length).toBeGreaterThan(0);
});

test('house 3d: video decoding errors preserve stored media for exclusion', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const video = await sampleHouseVideo(page);
  const input = page.locator('input[type=file]');
  await input.setInputFiles({ name: 'good.webm', mimeType: 'video/webm', buffer: Buffer.from(video) });
  await expect(page.getByTestId('house3d-media-ready')).toContainText('good.webm');
  await input.setInputFiles({ name: 'broken.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not a video') });
  await expect(page.getByTestId('house3d-media-error')).toContainText('Could not process this video');
  await expect(page.getByTestId('house3d-media-ready')).toHaveCount(0);
  await expect(page.getByTestId('house3d-media-list')).toContainText('good.webm');
  await page.getByRole('checkbox', { name: 'broken.mp4' }).uncheck();
  await expect(page.getByTestId('house3d-generate')).toBeEnabled();
  expect(state.houseProposals).toHaveLength(0);
});

test('house 3d: displays AI errors beside the video controls', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.houseProposalError = 'The selected model cannot process images';
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const video = await sampleHouseVideo(page);
  await page.locator('input[type=file]').setInputFiles({ name: 'home.webm', mimeType: 'video/webm', buffer: Buffer.from(video) });
  await expect(page.getByTestId('house3d-media-ready')).toContainText('home.webm');
  await page.getByTestId('house3d-generate').click();
  await expect(page.getByTestId('house3d-error')).toHaveText('Geometry pass failed: The selected model cannot process images');
  await expect(page.getByTestId('house3d-media-ready')).toContainText('home.webm');
});

test('house 3d: cancelling video processing clears the pending media', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  await page.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get() { return descriptor.get.call(this); },
      set(value) { setTimeout(() => { if (this.src) descriptor.set.call(this, value); }, 1000); },
    });
  });
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const video = await sampleHouseVideo(page);
  await page.locator('input[type=file]').setInputFiles({ name: 'home.webm', mimeType: 'video/webm', buffer: Buffer.from(video) });
  await expect(page.getByTestId('house3d-media-status')).toContainText('Processing video');
  await page.getByRole('button', { name: 'Cancel processing' }).click();
  await expect(page.getByTestId('house3d-media-status')).toHaveCount(0);
  await expect(page.getByTestId('house3d-media-ready')).toHaveCount(0);
  await expect(page.getByTestId('house3d-media-error')).toHaveCount(0);
  await expect(page.locator('input[type=file]')).toBeEnabled();
  expect(state.houseProposals).toHaveLength(0);
});

test('house 3d: camera controls stay hidden when recording is unsupported', async ({ page }) => {
  await mockKernel(page);
  await seedSession(page);
  await page.addInitScript(() => { Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: undefined }); });
  await page.goto('/zones');
  expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await expect(page.getByRole('button', { name: 'Record video' })).toHaveCount(0);
  await expect(page.getByTestId('house3d-camera-hint')).toBeVisible();
  await expect(page.locator('input[type=file]')).toBeEnabled();
});

test('house 3d: administrators can disable the feature without deleting the house', async ({ page }) => {
  const state = await mockKernel(page);
  state.houseLayout = { rooms: [{ id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 4, depth: 4, objects: [] }] };
  state.houseRevision = 1;
  await seedSession(page);
  await page.goto('/zones');
  const settings = page.getByTestId('app-settings');
  if (!await settings.isVisible()) await page.locator('button.show-xs-only').click();
  await settings.click();
  await page.getByTestId('settings-house3d').getByRole('switch').uncheck();
  await expect.poll(() => state.houseEnabled).toBe(false);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('house3d-view')).toHaveCount(0);
  expect(state.houseLayout.rooms).toHaveLength(1);
});

test('zones: rename, move and remove devices while preserving controls', async ({ page }) => {
  const state = await mockKernel(page);
  state.zones.push({ id: 'z2', name: 'Office' });
  await seedSession(page);
  await page.goto('/zones');
  const kitchen = page.getByTestId('zone-z1');
  const office = page.getByTestId('zone-z2');
  await expect(kitchen.getByTestId('device-dummy/lamp')).toBeVisible();
  await kitchen.getByTestId('device-dummy/lamp').getByRole('switch').click();
  await expect.poll(() => state.commands.length).toBe(1);
  await kitchen.getByRole('button', { name: 'Rename' }).click();
  await kitchen.getByTestId('zone-edit-name').fill('Dining');
  state.renameStatus = 409;
  await kitchen.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('That already exists or conflicts with the current state.')).toBeVisible();
  await expect(kitchen.getByTestId('zone-edit-name')).toHaveValue('Dining');
  state.renameStatus = 200;
  await kitchen.getByRole('button', { name: 'Save' }).click();
  await expect(kitchen).toContainText('Dining');
  await page.getByTestId('zone-next').click();
  await office.getByTestId('zone-assign-z2').selectOption('dummy/lamp');
  await expect(office.getByTestId('device-dummy/lamp')).toBeVisible();
  expect(state.zonePut).toMatchObject({ path: '/devices/dummy/lamp/zone', zoneId: 'z2' });
  await office.getByRole('button', { name: 'Remove Desk lamp from zone' }).click();
  await expect(office.getByTestId('device-dummy/lamp')).toHaveCount(0);
  expect(state.zonePut.zoneId).toBe('');
  await page.getByTestId('zone-previous').click();
  await kitchen.getByTestId('zone-assign-z1').selectOption('dummy/fan');
  await expect(kitchen.getByTestId('device-dummy/fan')).toContainText('Offline');
  await page.getByTestId('zone-name').fill('Garden');
  await page.getByTestId('zone-add').click();
  await expect(page.getByTestId('zones-list')).toContainText('Garden');
});

test('zones: carousel navigation, swiping, reordering and deletion', async ({ page }) => {
  const state = await mockKernel(page);
  state.zones.push({ id: 'z2', name: 'Office' }, { id: 'z3', name: 'Patio' });
  await seedSession(page);
  await page.goto('/zones');
  const previous = page.getByTestId('zone-previous');
  const next = page.getByTestId('zone-next');
  await expect(previous).toBeDisabled();
  await expect(page.getByTestId('zone-position')).toHaveText('1 of 3: Kitchen');
  await next.click();
  await expect(page.getByTestId('zone-position')).toHaveText('2 of 3: Office');
  await page.getByRole('button', { name: 'Rename' }).click();
  await expect(previous).toBeDisabled();
  await expect(next).toBeDisabled();
  await page.getByTestId('zone-edit-name').fill('Attic');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('zone-position')).toHaveText('1 of 3: Attic');
  await next.click();
  await expect(page.getByTestId('zone-position')).toHaveText('2 of 3: Kitchen');

  const cdp = await page.context().newCDPSession(page);
  const swipe = async (target, dx, dy) => {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await swipe(page.getByTestId('zone-z1').locator('mat-slider').first(), -80, 0);
  await expect(page.getByTestId('zone-position')).toHaveText('2 of 3: Kitchen');
  await expect.poll(() => state.commands.some((command) => command.io === 'level')).toBe(true);
  await swipe(page.getByTestId('zone-z1').locator('mat-card-title').first(), -10, 120);
  await expect(page.getByTestId('zone-position')).toHaveText('2 of 3: Kitchen');
  await swipe(page.getByTestId('zone-z1').locator('mat-card-title').first(), -120, 0);
  await expect(page.getByTestId('zone-position')).toHaveText('3 of 3: Patio');
  await expect(next).toBeDisabled();
  await swipe(page.getByTestId('zone-z3').locator('mat-card-title'), 120, 0);
  await expect(page.getByTestId('zone-position')).toHaveText('2 of 3: Kitchen');
  await page.getByTestId('zone-z1').getByRole('button', { name: 'Delete' }).click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('zone-position')).toHaveText('2 of 2: Patio');
  await expect(next).toBeDisabled();
  await page.getByTestId('zone-z3').getByRole('button', { name: 'Delete' }).click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('zone-z2')).toBeVisible();
  await expect(next).toHaveCount(0);
  await page.getByTestId('zone-z2').getByRole('button', { name: 'Delete' }).click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('zones-empty')).toBeVisible();
});

test('zones: read-only access and failed device loading', async ({ page }) => {
  const state = await mockKernel(page, { user: kid });
  state.devices = [{ ...state.devices[0], canControl: false }];
  await seedSession(page);
  await page.goto('/zones');
  const zone = page.getByTestId('zone-z1');
  await expect(zone.getByTestId('device-dummy/lamp')).toBeVisible();
  await expect(zone.getByRole('switch')).toHaveCount(0);
  await expect(zone.getByRole('button', { name: 'Rename' })).toHaveCount(0);
  await expect(zone.locator('select')).toHaveCount(0);
  state.devicesStatus = 500;
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('Could not load the devices');
  await expect(zone.getByTestId('device-dummy/lamp')).toHaveCount(0);
  state.devicesStatus = 200;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(zone.getByTestId('device-dummy/lamp')).toBeVisible();
});

const demoRule = {
  id: 'r1', name: 'Evening light', enabled: false, updatedAt: 1,
  graph: { nodes: [
    { id: 'n1', type: 'trigger.time', x: 20, y: 20, data: { time: '19:00', days: '' } },
    { id: 'n2', type: 'action.command', x: 300, y: 20, data: { device: 'dummy/lamp', io: 'switch', value: 'on' } },
  ], edges: [{ from: 'n1', to: 'n2' }] },
};

test('rules list shows rules, toggles enabled and deletes with confirmation', async ({ page }) => {
  const state = await mockKernel(page);
  state.rules = [structuredClone(demoRule)];
  await seedSession(page);
  await page.goto('/rules');
  await expect(page.getByTestId('rule-r1')).toContainText('Evening light');
  await page.getByTestId('rule-r1').getByRole('switch').click();
  await expect.poll(() => state.saved.length).toBe(1);
  expect(state.saved[0]).toMatchObject({ name: 'Evening light', enabled: true });
  await page.getByTestId('rule-delete').click();
  await page.getByRole('button', { name: /^Delete$/ }).last().click();
  await expect(page.getByTestId('rules-empty')).toBeVisible();
});

test('rules: folder and rule actions stay aligned with long names', async ({ page }) => {
  const state = await mockKernel(page);
  state.ruleFolders = [{ id: 'f1', name: 'A very long folder name that should not overlap the management button' }];
  state.rules = [{ ...structuredClone(demoRule), name: 'A very long automation name that should not overlap its action buttons', folderId: 'f1' }];
  await seedSession(page);
  await page.goto('/rules');
  const folder = page.getByTestId('folder-f1');
  const summary = folder.locator('summary');
  const manage = folder.getByTestId('folder-manage');
  const name = folder.locator('.folder-name');
  const rule = folder.getByTestId('rule-r1');
  const title = rule.locator('mat-card-title');
  const edit = rule.getByTestId('rule-edit');
  const remove = rule.getByTestId('rule-delete');
  await expect(rule).toBeVisible();
  const [summaryBox, manageBox, nameBox, titleBox, editBox, removeBox] = await Promise.all(
    [summary, manage, name, title, edit, remove].map((element) => element.boundingBox()),
  );
  expect(Math.abs(summaryBox.y + summaryBox.height / 2 - manageBox.y - manageBox.height / 2)).toBeLessThan(2);
  expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(manageBox.x);
  expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(editBox.x);
  expect(editBox.x).toBeLessThan(removeBox.x);
  expect(Math.abs(titleBox.y - editBox.y)).toBeLessThan(16);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await summary.click();
  await expect(rule).toBeHidden();
  await manage.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(rule).toBeHidden();
});

test('rules: folders organize rules without deleting or disabling them', async ({ page }) => {
  const state = await mockKernel(page);
  state.rules = [{ ...structuredClone(demoRule), enabled: true }];
  await seedSession(page);
  await page.goto('/rules');
  await page.getByTestId('folder-name').fill('Evening');
  await page.getByTestId('folder-add').click();
  await expect.poll(() => state.ruleFolders).toEqual([{ id: 'f1', name: 'Evening' }]);
  const folder = page.getByTestId('folder-f1');
  await expect(folder).toContainText('Evening');
  await expect(folder).toContainText('This folder has no rules.');
  await expect(page.getByTestId('rule-r1').locator('select')).toHaveCount(0);
  await expect(folder.getByRole('button')).toHaveCount(1);
  await expect(page.getByTestId('unfiled-add-rule')).toHaveCount(0);
  await folder.getByTestId('folder-manage').click();
  const modal = page.getByRole('dialog');
  const deleteFolder = modal.getByTestId('folder-delete');
  const close = modal.getByRole('button', { name: 'Close' });
  const [deleteBox, closeBox, actionsBox] = await Promise.all(
    [deleteFolder, close, deleteFolder.locator('..')].map((element) => element.boundingBox()),
  );
  expect(deleteBox.x - actionsBox.x).toBeLessThanOrEqual(32);
  expect(actionsBox.x + actionsBox.width - closeBox.x - closeBox.width).toBeLessThanOrEqual(32);
  const [deleteColor, errorColor] = await deleteFolder.evaluate((button) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--mat-sys-error)';
    button.appendChild(probe);
    const colors = [getComputedStyle(button).color, getComputedStyle(probe).color];
    probe.remove();
    return colors;
  });
  expect(deleteColor).toBe(errorColor);
  await expect(modal).toContainText('This folder has no rules.');
  await expect(modal.getByTestId('folder-choice-r1').locator('..')).toContainText('From: Unfiled');
  await modal.getByTestId('folder-choice-r1').click();
  await expect(modal.getByTestId('folder-remove-r1')).toBeVisible();
  await expect(modal).toContainText('No other rules to add.');
  await modal.getByRole('button', { name: 'Close' }).click();
  await expect(modal).toHaveCount(0);
  await expect(folder.getByTestId('rule-r1')).toBeVisible();
  await page.reload();
  await expect(folder.getByTestId('rule-r1')).toBeVisible();
  await page.getByTestId('folder-name').fill('Other');
  await page.getByTestId('folder-add').click();
  const other = page.getByTestId('folder-f2');
  await other.getByTestId('folder-manage').click();
  await expect(modal.getByTestId('folder-choice-r1').locator('..')).toContainText('From: Evening');
  await modal.getByTestId('folder-choice-r1').click();
  await expect(modal.getByTestId('folder-remove-r1')).toBeVisible();
  state.ruleMoveStatus = 500;
  await modal.getByTestId('folder-remove-r1').click();
  await expect(modal.getByRole('alert')).toContainText('Something went wrong');
  await expect(modal.getByTestId('folder-remove-r1')).toBeVisible();
  state.ruleMoveStatus = 204;
  await modal.getByTestId('folder-remove-r1').click();
  await expect(modal.getByTestId('folder-choice-r1').locator('..')).toContainText('From: Unfiled');
  await modal.getByRole('button', { name: 'Close' }).click();
  await expect(modal).toHaveCount(0);
  await expect(folder.getByTestId('rule-r1')).toHaveCount(0);
  await expect(other.getByTestId('rule-r1')).toHaveCount(0);
  await expect(page.getByTestId('rule-r1')).toBeVisible();
  state.ruleMoveStatus = 500;
  await folder.getByTestId('folder-manage').click();
  await modal.getByTestId('folder-choice-r1').click();
  await expect(modal.getByRole('alert')).toContainText('Something went wrong');
  await expect(modal.getByTestId('folder-choice-r1')).toBeVisible();
  state.ruleMoveStatus = 204;
  await modal.getByTestId('folder-choice-r1').click();
  await expect(modal.getByTestId('folder-remove-r1')).toBeVisible();
  await modal.getByTestId('folder-edit-name').fill('Lights');
  await modal.getByRole('button', { name: 'Rename folder' }).click();
  await expect(modal.getByRole('heading', { name: 'Manage folder: Lights' })).toBeVisible();
  await modal.getByTestId('folder-delete').click();
  await expect(page.getByRole('dialog').last()).toContainText('continue to run as before');
  await page.getByRole('dialog').last().getByRole('button', { name: 'Cancel' }).click();
  await expect(modal.getByTestId('folder-remove-r1')).toBeVisible();
  await modal.getByTestId('folder-delete').click();
  await page.getByTestId('confirm-ok').click();
  await expect(folder).toHaveCount(0);
  await expect(page.getByTestId('rule-r1').getByRole('switch')).toBeChecked();
  expect(state.rules[0].enabled).toBe(true);
});

test('rule editor: palette groups trigger, condition and action blocks', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', localConfigured: true, connected: true, local: { endpoint: 'http://127.0.0.1:11434', model: 'qwen' } };
  await seedSession(page);
  await page.goto('/rules/new');
  const triggers = page.getByTestId('palette-trigger');
  const conditions = page.getByTestId('palette-condition');
  const actions = page.getByTestId('palette-action');
  await expect(triggers).toContainText('Triggers');
  await expect(conditions).toContainText('Conditions');
  await expect(actions).toContainText('Actions');
  for (const type of ['trigger.state', 'trigger.time']) await expect(triggers.getByTestId('add-' + type)).toBeVisible();
  for (const type of ['condition.state', 'condition.ifelse']) await expect(conditions.getByTestId('add-' + type)).toBeVisible();
  for (const type of ['action.command', 'action.delay', 'action.ai']) await expect(actions.getByTestId('add-' + type)).toBeVisible();
});

test('rule editor: build blocks, connect, edit, test (dry run) and save', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/rules/new');
  await expect(page.getByTestId('canvas')).toBeVisible();
  await page.getByTestId('rule-name').fill('Lamp on motion');

  await page.getByTestId('add-trigger.state').click();
  await page.getByTestId('f-device').selectOption('dummy/lamp');
  await page.getByTestId('f-io').selectOption('lux');
  await page.getByTestId('f-op').selectOption('gt');
  await page.getByTestId('f-value').fill('5');
  await page.getByTestId('add-action.command').click();
  await page.getByTestId('f-device').selectOption('dummy/lamp');
  await page.getByTestId('f-io').selectOption('switch');
  await page.getByTestId('f-value').selectOption('on');

  // A link needs both ends: tap the trigger's output, then the action's input.
  await page.getByTestId('out-n1').click();
  await expect(page.getByTestId('connect-hint')).toBeVisible();
  await page.getByTestId('in-n2').click();
  await expect(page.getByTestId('edge')).toHaveCount(1);

  // A loop is refused: n2 -> n1 is impossible (triggers have no input), but n2 -> n2 style self links are ignored too.
  await page.getByTestId('out-n2').click();
  await page.getByTestId('in-n2').click();
  await expect(page.getByTestId('edge')).toHaveCount(1);

  await page.getByTestId('rule-test').click();
  await expect(page.getByTestId('steps')).toContainText('would set dummy/lamp.switch=on');
  expect(state.dry.graph.edges).toEqual([{ from: 'n1', to: 'n2' }]);

  await page.getByTestId('rule-save').click();
  await expect.poll(() => state.saved.length).toBe(1);
  expect(state.saved[0].name).toBe('Lamp on motion');
  expect(state.saved[0].graph.nodes[0].data).toMatchObject({ device: 'dummy/lamp', io: 'lux', op: 'gt', value: '5' });
  expect(state.saved[0].graph.nodes[1].data).toMatchObject({ io: 'switch', value: 'on' });
  await expect(page).toHaveURL(/\/rules\/r1$/);
});

test('rule editor: sunrise and sunset use the detected home location', async ({ page, context }) => {
  const state = await mockKernel(page);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 51.4779, longitude: 0 });
  await seedSession(page);
  await page.goto('/rules/new');
  await page.getByTestId('rule-name').fill('Evening light');
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('f-time-kind').selectOption('sunrise');
  await expect(page.getByTestId('solar-location-set')).toBeVisible();
  await page.getByText('Advanced location settings').click();
  await expect(page.getByTestId('f-latitude')).toHaveValue('51.4779');
  await expect(page.getByTestId('f-longitude')).toHaveValue('0.0000');
  await page.getByTestId('f-timezone').fill('Europe/London');
  await page.getByTestId('f-time-kind').selectOption('sunset');
  await expect(page.getByTestId('node-n1')).toContainText('Sunset');
  await page.getByTestId('add-action.command').click();
  await page.getByTestId('f-device').selectOption('dummy/lamp');
  await page.getByTestId('f-io').selectOption('switch');
  await page.getByTestId('f-value').selectOption('on');
  await page.getByTestId('out-n1').click();
  await page.getByTestId('in-n2').click();
  await page.getByTestId('rule-save').click();
  await expect.poll(() => state.saved.length).toBe(1);
  expect(state.saved[0].graph.nodes[0].data).toMatchObject({
    time: 'sunset', latitude: '51.4779', longitude: '0.0000', timezone: 'Europe/London',
  });
});

test('rule editor: solar location denial shows the fallback and allows manual coordinates', async ({ page }) => {
  await mockKernel(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'geolocation', { value: {
      getCurrentPosition: (_success, error) => error({ code: 1 }),
    } });
  });
  await seedSession(page);
  await page.goto('/rules/new');
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('f-time-kind').selectOption('sunrise');
  await expect(page.getByRole('alert')).toContainText('Location unavailable');
  await expect(page.getByTestId('solar-fallback')).toContainText('06:00');
  await page.getByText('Advanced location settings').click();
  await page.getByTestId('f-latitude').fill('40.7128');
  await page.getByTestId('f-longitude').fill('-74.0060');
  await expect(page.getByTestId('solar-fallback')).toHaveCount(0);
});

test('rule editor: multiple automatic location requests do not block each other or save early', async ({ page }) => {
  await mockKernel(page);
  await page.addInitScript(() => {
    window.locationRequests = [];
    Object.defineProperty(navigator, 'geolocation', { value: {
      getCurrentPosition: (success) => window.locationRequests.push(success),
    } });
  });
  await seedSession(page);
  await page.goto('/rules/new');
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('f-time-kind').selectOption('sunrise');
  await expect(page.getByTestId('rule-save')).toBeDisabled();
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('f-time-kind').selectOption('sunset');
  await expect.poll(() => page.evaluate(() => window.locationRequests.length)).toBe(2);
  await page.evaluate(() => window.locationRequests[1]({ coords: { latitude: 40, longitude: -74 } }));
  await expect(page.getByTestId('solar-location-set')).toBeVisible();
  await expect(page.getByTestId('rule-save')).toBeDisabled();
  await page.getByTestId('node-n1').click();
  await page.evaluate(() => window.locationRequests[0]({ coords: { latitude: 51, longitude: 0 } }));
  await expect(page.getByTestId('solar-location-set')).toBeVisible();
  await expect(page.getByTestId('rule-save')).toBeEnabled();
  await page.getByText('Advanced location settings').click();
  await expect(page.getByTestId('f-latitude')).toHaveValue('51.0000');
  await page.getByTestId('node-n2').click();
  await expect(page.getByTestId('f-latitude')).toHaveValue('40.0000');
});

test('rule editor: a deleted trigger ignores a late location response', async ({ page }) => {
  await mockKernel(page);
  await page.addInitScript(() => {
    window.locationRequests = [];
    Object.defineProperty(navigator, 'geolocation', { value: {
      getCurrentPosition: (success) => window.locationRequests.push(success),
    } });
  });
  await seedSession(page);
  await page.goto('/rules/new');
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('f-time-kind').selectOption('sunrise');
  await page.getByTestId('node-delete').click();
  await expect(page.getByTestId('rule-save')).toBeEnabled();
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('f-time-kind').selectOption('sunset');
  await page.evaluate(() => window.locationRequests[0]({ coords: { latitude: 51, longitude: 0 } }));
  await expect(page.getByTestId('rule-save')).toBeDisabled();
  await page.evaluate(() => window.locationRequests[1]({ coords: { latitude: 40, longitude: -74 } }));
  await expect(page.getByTestId('rule-save')).toBeEnabled();
  await page.getByText('Advanced location settings').click();
  await expect(page.getByTestId('f-latitude')).toHaveValue('40.0000');
});

test('rule editor: an unanswered location request times out and ignores a late response', async ({ page }) => {
  await page.clock.install();
  await mockKernel(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'geolocation', { value: {
      getCurrentPosition: (success) => { window.locationSuccess = success; },
    } });
  });
  await seedSession(page);
  await page.goto('/rules/new');
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('f-time-kind').selectOption('sunrise');
  await expect(page.getByTestId('rule-save')).toBeDisabled();
  await page.clock.fastForward(15000);
  await expect(page.getByRole('alert')).toContainText('Location unavailable');
  await expect(page.getByTestId('solar-fallback')).toBeVisible();
  await expect(page.getByTestId('rule-save')).toBeEnabled();
  await page.evaluate(() => window.locationSuccess({ coords: { latitude: 51, longitude: 0 } }));
  await expect(page.getByTestId('solar-location-set')).toHaveCount(0);
});

test('rule editor: discuss and refine an unsaved rule through AI chat', async ({ page }, info) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true, localConfigured: true, local: { endpoint: 'http://ollama.test:11434', model: 'test' } };
  state.ruleDraft = {
    name: 'Turn on the lamp',
    graph: {
      nodes: [
        { id: 'n1', type: 'trigger.state', x: 30, y: 30, data: { device: 'dummy/lamp', io: 'lux', op: 'gt', value: '40' } },
        { id: 'n2', type: 'action.command', x: 270, y: 30, data: { device: 'dummy/lamp', io: 'switch', value: 'on' } },
      ],
      edges: [{ from: 'n1', to: 'n2' }],
    },
    preview: [
      { node: 'n1', type: 'trigger.state', status: 'ok' },
      { node: 'n2', type: 'action.command', status: 'skipped', detail: 'would set dummy/lamp.switch=on' },
    ],
  };
  await seedSession(page);
  await page.goto('/rules/new');
  await expect(page.getByTestId('rule-draft-prompt')).toHaveCount(0);
  await page.getByTestId('rule-ai-assistant').click();
  await page.getByTestId('ai-message').fill('When brightness is above 40, turn on the lamp.');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('Draft updated.');
  expect(state.draftRequests[0]).toMatchObject({
    message: 'When brightness is above 40, turn on the lamp.',
    ruleEditor: { name: '', enabled: false, graph: { nodes: [], edges: [] }, history: [] },
  });
  expect(state.saved).toEqual([]);
  if (info.project.name === 'desktop') {
    const node = await page.getByTestId('node-n1').boundingBox();
    const panel = await page.getByTestId('ai-chat-panel').boundingBox();
    expect(node.x + node.width).toBeLessThanOrEqual(panel.x);
  }
  await page.getByTestId('ai-chat-close').click();
  await expect(page.getByTestId('rule-name')).toHaveValue('Turn on the lamp');
  await expect(page.getByTestId('node-n1')).toBeVisible();
  await expect(page.getByTestId('node-n2')).toBeVisible();
  state.ruleDraft.graph.nodes[1].data.value = 'off';
  state.ruleDraft.reply = 'Changed the lamp to off.';
  await page.getByTestId('rule-ai-assistant').click();
  await page.getByTestId('ai-message').fill('Make it turn off instead.');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('Changed the lamp to off.');
  expect(state.draftRequests[1].ruleEditor).toMatchObject({
    name: 'Turn on the lamp',
    graph: { nodes: [{ id: 'n1' }, { id: 'n2', data: { value: 'on' } }] },
    history: [{ role: 'user', text: 'When brightness is above 40, turn on the lamp.' }, { role: 'assistant', text: 'Draft updated.' }],
  });
  await page.getByTestId('ai-chat-close').click();
  await expect(page.getByTestId('node-n2')).toContainText('off');
  await page.getByTestId('rule-test').click();
  await expect(page.getByTestId('steps')).toContainText('would set dummy/lamp.switch=on');
  await page.getByTestId('rule-save').click();
  await expect.poll(() => state.saved.length).toBe(1);
  expect(state.saved[0]).toMatchObject({ name: 'Turn on the lamp', enabled: false });
  expect(state.saved[0].graph.edges).toEqual([{ from: 'n1', to: 'n2' }]);
  expect(state.saved[0].graph.nodes[1].data.value).toBe('off');
  await expect(page).toHaveURL(/\/rules\/r1$/);
  await page.getByTestId('ai-chat-toggle').click();
  await expect(page.getByTestId('ai-rule-context')).toHaveCount(0);
});

test('rule editor: AI does not overwrite edits made while it is responding', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true, localConfigured: true, local: { endpoint: 'http://ollama.test:11434', model: 'test' } };
  state.rules = [structuredClone({ ...demoRule, enabled: true })];
  state.ruleDraft = { name: 'AI replacement', graph: structuredClone(demoRule.graph) };
  await seedSession(page);
  await page.goto('/rules/r1');
  await page.getByTestId('rule-ai-assistant').click();
  await page.getByTestId('ai-message').fill('Edit the existing rule.');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('Draft updated.');
  expect(state.draftRequests[0].ruleEditor).toMatchObject({ name: 'Evening light', enabled: true, graph: demoRule.graph });
  await page.getByTestId('ai-chat-close').click();
  await expect(page.getByTestId('rule-name')).toHaveValue('AI replacement');
  await expect(page.getByRole('switch', { name: 'Enabled' })).toBeChecked();
  expect(state.saved).toEqual([]);
  state.aiChatDelay = 1200;
  await page.getByTestId('rule-ai-assistant').click();
  await page.getByTestId('ai-message').fill('Change this rule again.');
  await page.getByTestId('ai-send').click();
  await page.getByTestId('ai-chat-close').click();
  await page.getByTestId('rule-name').fill('My manual edit');
  await expect(page.getByTestId('ai-chat-toggle')).toBeVisible();
  await page.getByTestId('ai-chat-toggle').click();
  await expect(page.getByTestId('ai-log')).toContainText('The rule changed while the assistant was working');
  await page.getByTestId('ai-chat-close').click();
  await expect(page.getByTestId('rule-name')).toHaveValue('My manual edit');
  await expect(page.getByTestId('unsaved')).toBeVisible();
  expect(state.saved).toEqual([]);
});

test('rule editor: leaving and reopening the assistant discards its pending edit', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true, localConfigured: true, local: { endpoint: 'http://ollama.test:11434', model: 'test' } };
  state.ruleDraft = { name: 'Old response', graph: structuredClone(demoRule.graph) };
  state.aiChatDelay = 1200;
  await seedSession(page);
  await page.goto('/rules/new');
  await page.getByTestId('rule-ai-assistant').click();
  await page.getByTestId('ai-message').fill('Create a rule.');
  await page.getByTestId('ai-send').click();
  await page.getByRole('button', { name: 'Exit rule editing' }).click();
  await page.getByTestId('ai-chat-close').click();
  await page.getByTestId('rule-ai-assistant').click();
  await expect(page.getByTestId('ai-send')).toBeDisabled();
  await expect.poll(() => state.draftRequests.length).toBe(1);
  await page.getByTestId('ai-message').fill('Something else');
  await expect(page.getByTestId('ai-send')).toBeEnabled();
  await page.getByTestId('ai-chat-close').click();
  await expect(page.getByTestId('rule-name')).toHaveValue('');
  await expect(page.getByTestId('node-n1')).toHaveCount(0);
});

test('rule editor: loads an existing rule, drags a block and removes a link', async ({ page }) => {
  const state = await mockKernel(page);
  state.rules = [structuredClone(demoRule)];
  await seedSession(page);
  await page.goto('/rules/r1');
  await expect(page.getByTestId('rule-name')).toHaveValue('Evening light');
  await expect(page.getByTestId('edge')).toHaveCount(1);

  const node = page.getByTestId('node-n2');
  const head = node.locator('.node-head');
  const before = await node.boundingBox();
  const hb = await head.boundingBox();
  await page.mouse.move(hb.x + 20, hb.y + 10);
  await page.mouse.down();
  await page.mouse.move(hb.x + 20, hb.y + 70, { steps: 4 });
  await page.mouse.up();
  const after = await node.boundingBox();
  expect(Math.round(after.y - before.y)).toBeGreaterThan(40);
  await expect(page.getByTestId('unsaved')).toBeVisible();

  await page.locator('.edge-hit').dispatchEvent('click');
  await page.getByTestId('edge-delete').click();
  await expect(page.getByTestId('edge')).toHaveCount(0);

  await page.getByTestId('node-n1').locator('.node-head').click();
  await page.getByTestId('node-delete').click();
  await expect(page.getByTestId('node-n1')).toHaveCount(0);
});

test('rule editor: a block drags from anywhere on it, a tap only selects, link dots keep priority', async ({ page }) => {
  const state = await mockKernel(page);
  state.rules = [structuredClone(demoRule)];
  await seedSession(page);
  await page.goto('/rules/r1');
  const node = page.getByTestId('node-n2');
  await expect(node).toBeVisible();

  // A tap on the body selects the block without changing the rule.
  await node.locator('.node-body').click();
  await expect(node).toHaveClass(/\bsel\b/);
  await expect(page.getByTestId('unsaved')).toHaveCount(0);

  // Pressing the body and moving drags the block.
  const before = await node.boundingBox();
  const body = await node.locator('.node-body').boundingBox();
  await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2);
  await page.mouse.down();
  await page.mouse.move(body.x + body.width / 2 + 60, body.y + body.height / 2 + 50, { steps: 5 });
  await page.mouse.up();
  const moved = await node.boundingBox();
  expect(Math.round(moved.x - before.x)).toBeGreaterThan(40);
  expect(Math.round(moved.y - before.y)).toBeGreaterThan(30);
  await expect(page.getByTestId('unsaved')).toBeVisible();

  // Pressing its output dot draws a link instead of moving the block.
  const out = await page.getByTestId('out-n2').boundingBox();
  await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
  await page.mouse.down();
  await page.mouse.move(out.x + 70, out.y + 90, { steps: 5 });
  await page.mouse.up();
  const still = await node.boundingBox();
  expect(Math.round(still.x)).toBe(Math.round(moved.x));
  expect(Math.round(still.y)).toBe(Math.round(moved.y));
});

test('saving a rule the kernel rejects shows its explanation', async ({ page }) => {
  await mockKernel(page);
  await page.route('**/api/v1/rules', async (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({ status: 400, headers: cors, json: { error: 'a rule needs at least one trigger' } });
    }
    return route.fallback();
  });
  await seedSession(page);
  await page.goto('/rules/new');
  await page.getByTestId('rule-name').fill('Bad');
  await page.getByTestId('add-action.delay').click();
  await page.getByTestId('rule-save').click();
  await expect(page.locator('.mat-mdc-snack-bar-label').first()).toContainText('at least one trigger');
});

test('regular users get no Automations entry and cannot open it', async ({ page }) => {
  await mockKernel(page, { user: kid });
  await login(page, 'kid');
  await expect(page.locator('a[href="/rules"]')).toHaveCount(0);
  await page.goto('/rules');
  await expect(page).toHaveURL(/\/devices$/);
});

test('rule editor: if/else block has yes and no outputs that save as branches', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/rules/new');
  await page.getByTestId('rule-name').fill('Branching');
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('add-condition.ifelse').click();
  await page.getByTestId('f-device').selectOption('dummy/lamp');
  await page.getByTestId('f-io').selectOption('lux');
  await page.getByTestId('f-op').selectOption('gt');
  await page.getByTestId('f-value').fill('20');
  await page.getByTestId('add-action.command').click();
  await page.getByTestId('add-action.delay').click();

  await page.getByTestId('out-n1').click();
  await page.getByTestId('in-n2').click();
  await page.getByTestId('out-n2-true').click();
  await page.getByTestId('in-n3').click();
  await page.getByTestId('out-n2-false').click();
  await page.getByTestId('in-n4').click();
  await expect(page.getByTestId('edge')).toHaveCount(3);

  await page.getByTestId('rule-save').click();
  await expect.poll(() => state.saved.length).toBe(1);
  expect(state.saved[0].graph.edges).toEqual([
    { from: 'n1', to: 'n2' },
    { from: 'n2', to: 'n3', branch: 'true' },
    { from: 'n2', to: 'n4', branch: 'false' },
  ]);
});

test('rule editor: branch labels and edge endpoints align with the ports', async ({ page }, info) => {
  if (info.project.name === 'tablet') await page.addInitScript(() => localStorage.setItem('iaut.lang', 'pt'));
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/rules/new');
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('add-condition.ifelse').click();
  await page.getByTestId('add-action.delay').click();
  const condition = page.getByTestId('node-n2');
  const labels = condition.locator('.branch-label');
  const summaryBottom = await condition.locator('.node-body').evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().bottom;
  });
  for (const [index, branch] of ['true', 'false'].entries()) {
    const [label, port] = await Promise.all([
      labels.nth(index).boundingBox(), page.getByTestId(`out-n2-${branch}`).boundingBox(),
    ]);
    expect(Math.abs(label.x + label.width / 2 - port.x - port.width / 2)).toBeLessThanOrEqual(1);
    expect(label.y).toBeGreaterThanOrEqual(summaryBottom);
    expect(label.y + label.height).toBeLessThanOrEqual(port.y - 2);
    expect(Math.abs(port.width - port.height)).toBeLessThanOrEqual(0.5);
  }
  await page.getByTestId('out-n2-true').click();
  await page.getByTestId('in-n3').click();
  const start = await page.getByTestId('edge').evaluate((edge) => {
    const p = edge.getPointAtLength(0);
    const svg = edge.ownerSVGElement.getBoundingClientRect();
    return { x: svg.left + p.x, y: svg.top + p.y };
  });
  const port = await page.getByTestId('out-n2-true').boundingBox();
  expect(Math.abs(start.x - (port.x + port.width / 2))).toBeLessThanOrEqual(1);
  expect(Math.abs(start.y - (port.y + port.height / 2))).toBeLessThanOrEqual(1);
});

test('rule editor: wait block accepts seconds, minutes, hours and days', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/rules/new');
  await page.getByTestId('rule-name').fill('Waiter');
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('add-action.delay').click();
  await page.getByTestId('f-seconds').fill('2');
  await page.getByTestId('f-unit').selectOption('days');
  await expect(page.getByTestId('f-seconds')).toHaveValue('2');
  await page.getByTestId('f-unit').selectOption('hours');
  await page.getByTestId('out-n1').click();
  await page.getByTestId('in-n2').click();
  await page.getByTestId('rule-save').click();
  await expect.poll(() => state.saved.length).toBe(1);
  expect(state.saved[0].graph.nodes[1].data).toMatchObject({ seconds: '7200', amount: '2', unit: 'hours' });
});

test('rule editor: ports are vertical and phones get a bottom Save/Test bar', async ({ page }, info) => {
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/rules/new');
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('add-action.delay').click();
  const node = await page.getByTestId('node-n2').boundingBox();
  const inn = await page.getByTestId('in-n2').boundingBox();
  const out = await page.getByTestId('out-n1').boundingBox();
  expect(inn.y + inn.height / 2).toBeLessThanOrEqual(node.y + 2);
  const n1 = await page.getByTestId('node-n1').boundingBox();
  expect(out.y + out.height / 2).toBeGreaterThanOrEqual(n1.y + n1.height - 2);
  const save = await page.getByTestId('rule-save').boundingBox();
  const vh = page.viewportSize().height;
  if (info.project.name === 'phone') {
    expect(save.y + save.height).toBeGreaterThan(vh - 20);
  } else {
    expect(save.y).toBeLessThan(vh / 2);
  }
});

test('device AI security: hidden without AI or writable inputs and for nonadmins', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/devices');
  await expect(page.getByTestId('device-dummy/lamp')).toBeVisible();
  await expect(page.getByTestId('device-ai-security')).toHaveCount(0);
  state.devices.forEach((d) => { d.aiEnabled = true; d.ios.forEach((io) => { io.writable = false; }); });
  await page.reload();
  await expect(page.getByTestId('device-dummy/lamp')).toBeVisible();
  await expect(page.getByTestId('device-ai-security')).toHaveCount(0);
});

test('device AI security: per-input overrides persist, cancel and reset to driver', async ({ page }) => {
  const state = await mockKernel(page);
  state.devices.forEach((d) => { d.aiEnabled = true; });
  state.devices[0].ios.forEach((io) => { io.aiSecurityLevel = 1; io.aiSuggestedLevel = 1; });
  await seedSession(page);
  await page.goto('/devices');
  const button = page.getByTestId('device-dummy/lamp').getByTestId('device-ai-security');
  await button.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('AI input security');
  await expect(dialog.getByTestId('ai-level-lux')).toHaveCount(0);
  await expect(dialog.getByTestId('ai-level-switch')).toContainText('Use driver suggestion');
  await dialog.getByTestId('ai-level-switch').click();
  await page.getByRole('option', { name: '3 · High — no AI control', exact: true }).click();
  await dialog.getByTestId('ai-level-level').click();
  await page.getByRole('option', { name: '2 · Medium — confirmation required', exact: true }).click();
  await dialog.getByTestId('ai-security-save').click();
  await expect(dialog).toHaveCount(0);
  expect(state.aiSecuritySaved).toEqual([{ key: 'dummy/lamp', levels: { switch: 3, level: 2 } }]);
  await button.click();
  await expect(dialog.getByTestId('ai-level-switch')).toContainText('3 · High');
  await expect(dialog.getByTestId('ai-level-level')).toContainText('2 · Medium');
  await dialog.getByTestId('ai-level-switch').click();
  await page.getByRole('option', { name: '1 · Low — direct AI control', exact: true }).click();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.aiSecuritySaved).toHaveLength(1);
  await button.click();
  await expect(dialog.getByTestId('ai-level-switch')).toContainText('3 · High');
  for (const id of ['switch', 'level']) {
    await dialog.getByTestId('ai-level-' + id).click();
    await page.getByRole('option', { name: /Use driver suggestion/ }).click();
  }
  await dialog.getByTestId('ai-security-save').click();
  await expect(dialog).toHaveCount(0);
  expect(state.aiSecuritySaved[1].levels).toEqual({});
  await button.click();
  await expect(dialog.getByTestId('ai-level-switch')).toContainText('Use driver suggestion (1 · Low');
  const box = await dialog.boundingBox();
  expect(box.width).toBeLessThanOrEqual(page.viewportSize().width);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('device AI security: save failure stays visible and allows retry', async ({ page }) => {
  const state = await mockKernel(page);
  state.devices[0].aiEnabled = true;
  state.aiSecurityError = 'Could not save input AI security';
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('device-dummy/lamp').getByTestId('device-ai-security').click();
  await page.getByTestId('ai-security-save').click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText(state.aiSecurityError);
  await expect(page.getByTestId('ai-security-save')).toBeEnabled();
  state.aiSecurityError = '';
  await page.getByTestId('ai-security-save').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('device AI security: controllers cannot edit shared AI policy', async ({ page }) => {
  const state = await mockKernel(page, { user: kid });
  state.devices.forEach((d) => { d.aiEnabled = true; });
  await login(page, 'kid');
  await expect(page.getByTestId('device-dummy/lamp')).toBeVisible();
  await expect(page.getByTestId('device-ai-security')).toHaveCount(0);
});

test('AI tab: optional settings, write-only keys, connection test and actual replies', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/ai');
  await expect(page.getByTestId('ai-mode')).toContainText('Disabled');
  await expect(page.getByTestId('ai-local-endpoint')).toHaveCount(0);
  await expect(page.getByTestId('ai-chat-toggle')).toHaveCount(0);
  await expect(page.getByTestId('ai-log')).toHaveCount(0);

  await page.getByTestId('ai-mode').click();
  await page.getByRole('option', { name: 'Local AI + external provider' }).click();
  await expect(page.getByTestId('ai-local-endpoint')).toBeVisible();
  await expect(page.getByTestId('ai-provider-endpoint')).toBeVisible();
  await page.getByTestId('ai-autonomy').click();
  await page.getByRole('option', { name: 'Full control' }).click();
  await page.getByTestId('ai-local-endpoint').fill('http://127.0.0.1:11434');
  await page.getByTestId('ai-provider-name').fill('Acme');
  await page.getByTestId('ai-provider-endpoint').fill('https://api.example.com/v1');
  await page.getByTestId('ai-api-key').fill('sk-secret');
  await page.getByTestId('ai-save').click();
  await expect.poll(() => state.aiSaved.length).toBe(1);
  expect(state.aiSaved[0]).toMatchObject({ mode: 'local_proxy', autonomy: 'full', local: { endpoint: 'http://127.0.0.1:11434' }, provider: { name: 'Acme', apiKey: 'sk-secret' } });
  // The key is write-only: the field is emptied and only "stored" is hinted.
  await expect(page.getByTestId('ai-api-key')).toHaveValue('');
  await expect(page.getByTestId('ai-api-key')).toHaveAttribute('placeholder', /stored/);
  await page.getByTestId('ai-test').click();
  await expect(page.getByTestId('ai-status')).toContainText('Connected');

  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('is the lamp on?');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('The lamp is off.');
  expect(state.chats).toEqual(['is the lamp on?']);
  await page.getByTestId('ai-chat-close').click();
  await page.getByTestId('ai-mode').click();
  await page.getByRole('option', { name: 'Disabled (no AI)', exact: true }).click();
  await page.getByTestId('ai-save').click();
  await expect(page.getByTestId('ai-chat-toggle')).toHaveCount(0);
});

test('App settings: theme and language live at the sidebar bottom on every screen', async ({ page }) => {
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/devices');
  await expect(page.locator('mat-toolbar [data-testid="theme-toggle"]')).toHaveCount(0);
  await expect(page.locator('mat-toolbar select')).toHaveCount(0);
  const settings = page.getByTestId('app-settings');
  if (!await settings.isVisible()) await page.locator('button.show-xs-only').click();
  await expect(settings).toBeVisible();
  const settingsBox = await settings.boundingBox();
  const navBox = await page.locator('mat-sidenav').boundingBox();
  expect(settingsBox.y).toBeGreaterThan(navBox.y + navBox.height / 2);
  await settings.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('App settings');
  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('html')).toHaveClass(/theme-light/);
  await page.getByTestId('settings-language').selectOption('pt');
  await expect(dialog).toContainText('Configurações do aplicativo');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt');
  await expect(page.locator('html')).toHaveClass(/theme-light/);
});

test('GPU history: plots both GPUs and selects Whisper or Ollama requests', async ({ page }) => {
  const state = await mockKernel(page);
  const started = Date.now() - 6000;
  const samples = [
    { ts: started, gpuId: '3060', name: 'RTX 3060', usedMiB: 1024, totalMiB: 12288 },
    { ts: started, gpuId: '1070', name: 'GTX 1070', usedMiB: 512, totalMiB: 8192 },
    { ts: started + 1000, gpuId: '3060', name: 'RTX 3060', usedMiB: 4096, totalMiB: 12288 },
    { ts: started + 1000, gpuId: '1070', name: 'GTX 1070', usedMiB: 2560, totalMiB: 8192 },
  ];
  state.gpuHistory.requests = [
    { id: 'one', source: 'ollama', model: 'test-model', trigger: 'web_chat', started, ended: started + 2000, status: 'succeeded', samplingError: '', sampleCount: 4, samples },
    { id: 'two', source: 'whisper', model: 'small', started: started - 10000, ended: started - 9000, status: 'failed', samplingError: 'unavailable', sampleCount: 0, samples: [] },
  ];
  await seedSession(page);
  await page.goto('/ai');
  await expect(page.getByTestId('gpu-history-chart')).toBeVisible();
  await expect(page.getByTestId('gpu-history-chart').locator('polyline')).toHaveCount(2);
  await expect(page.getByTestId('gpu-history-trigger')).toContainText('Web chat');
  await expect(page.getByTestId('gpu-history-marker')).toHaveAttribute('aria-label', /Web chat.*\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}/);
  await expect(page.getByTestId('gpu-history-peaks')).toContainText('RTX 3060');
  await expect(page.getByTestId('gpu-history-peaks')).toContainText('2,560');
  await page.getByTestId('gpu-history-request').filter({ hasText: 'Whisper' }).click();
  await expect(page.getByTestId('gpu-history-detail')).toContainText('Failed');
  await expect(page.getByTestId('gpu-history-trigger')).toContainText('Trigger not recorded');
  await expect(page.getByTestId('gpu-history-detail')).toContainText('Some memory samples could not be recorded');
  await expect(page.getByTestId('gpu-history-no-samples')).toBeVisible();
  await expect(page.getByTestId('gpu-history-chart')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('GPU history: reports unavailable collection and recovers load failures', async ({ page }) => {
  const state = await mockKernel(page);
  state.gpuError = true;
  await seedSession(page);
  await page.goto('/ai');
  await expect(page.getByTestId('gpu-history')).toContainText('Could not load GPU history');
  state.gpuError = false;
  state.gpuHistory.configured = false;
  await page.getByTestId('gpu-history-refresh').click();
  await expect(page.getByTestId('gpu-history-unavailable')).toBeVisible();
  await expect(page.getByTestId('gpu-history-empty')).toBeVisible();
  await expect(page.getByTestId('gpu-history-chart')).toHaveCount(0);
});

test('reasoning: missing heavy requires task-only approval without approving devices', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true, reasoning: { endpoint: 'http://litellm:4000/v1', heavyExternal: false } };
  state.heavyMissing = true;
  state.aiReply = { reply: 'Confirm the device separately.', confirmation: 'device-pending', actions: [{ deviceKey: 'dummy/lamp', input: 'switch', value: 'on' }] };
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  const reasoning = await page.getByTestId('ai-reasoning').locator('..').boundingBox();
  const message = await page.getByTestId('ai-message').boundingBox();
  expect(reasoning.height).toBeLessThanOrEqual(28);
  expect(reasoning.width).toBeLessThanOrEqual(120);
  expect(reasoning.y + reasoning.height).toBeLessThanOrEqual(message.y);
  const panel = await page.getByTestId('ai-chat-panel').boundingBox();
  const send = await page.getByTestId('ai-send').boundingBox();
  expect(Math.abs(reasoning.x + reasoning.width - (send.x + send.width))).toBeLessThanOrEqual(1);
  expect(reasoning.x).toBeGreaterThan(panel.x + panel.width / 2);
  await expect(page.getByTestId('ai-reasoning')).toContainText('Reasoning');
  await page.getByTestId('ai-reasoning').click();
  await page.getByRole('option', { name: 'Heavy', exact: true }).click();
  await page.getByTestId('ai-message').fill('design a house');
  await page.getByTestId('ai-send').click();
  await expect(page.getByRole('dialog', { name: 'Confirm reasoning change' })).toContainText('Results may be less reliable');
  expect(state.chatRequests).toHaveLength(1);
  await page.getByTestId('reasoning-approve').click();
  await expect(page.getByTestId('ai-log')).toContainText('Confirm the device separately.');
  expect(state.chatRequests).toHaveLength(2);
  expect(state.chatRequests[1]).toMatchObject({ message: 'design a house', reasoning: 'heavy', allowLightFallback: true });
  expect(state.aiConfirms).toEqual([]);
});

test('reasoning: abbreviated tier labels have matching pastel colors', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true, reasoning: { endpoint: 'http://litellm:4000/v1', heavyExternal: false } };
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  const select = page.getByTestId('ai-reasoning');
  const button = select.locator('..');
  await expect(select).toContainText('Reasoning: A');
  await expect(button).toHaveCSS('background-color', 'rgb(220, 252, 231)');
  for (const [name, suffix, color] of [
    ['Heavy', 'H', 'rgb(243, 232, 255)'],
    ['Light', 'L', 'rgb(219, 234, 254)'],
    ['Automatic', 'A', 'rgb(220, 252, 231)'],
  ]) {
    await select.click();
    await page.getByRole('option', { name, exact: true }).click();
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(select).toContainText('Reasoning: ' + suffix);
    await expect(button).toHaveCSS('background-color', color);
    await expect(select).toHaveAttribute('aria-label', 'Reasoning: ' + name);
  }
});

test('reasoning: single-tier systems hide the selector but keep chat working', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true, reasoning: { endpoint: 'http://litellm:4000/v1', heavyExternal: false } };
  state.twoReasoningModes = false;
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await expect(page.getByTestId('ai-reasoning')).toHaveCount(0);
  await page.getByTestId('ai-message').fill('lamp status?');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('The lamp is off.');
  expect(state.chatRequests[0].reasoning).toBeUndefined();
});

test('reasoning: settings show only the actual proxy endpoint and preserve legacy values', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true, localConfigured: true,
    local: { endpoint: 'http://old-ollama:11434', model: 'old-model' },
    reasoning: { endpoint: 'http://litellm:4000/v1', heavyExternal: false } };
  await seedSession(page);
  await page.goto('/ai');
  await expect(page.getByTestId('ai-litellm-endpoint')).toHaveValue('http://litellm:4000/v1');
  await expect(page.getByTestId('ai-reasoning-settings')).toHaveCount(0);
  await expect(page.getByTestId('ai-litellm-endpoint')).toHaveJSProperty('readOnly', true);
  await expect(page.getByTestId('ai-local-model')).toHaveCount(0);
  await expect(page.getByTestId('ai-local-endpoint')).toHaveCount(0);
  await page.getByTestId('ai-save').click();
  await expect.poll(() => state.aiSaved.length).toBe(1);
  expect(state.aiSaved[0].local).toEqual({ endpoint: 'http://old-ollama:11434', model: 'old-model' });
  await page.getByTestId('ai-test').click();
  await expect.poll(() => state.ai.connected).toBe(true);
  state.ai.local = { endpoint: '', model: '' };
  await page.goto('/rules/new');
  await expect(page.getByTestId('rule-ai-assistant')).toBeEnabled();
});

test('reasoning: cancel does not retry and external consent is explicit', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.heavyExternal = true;
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('design a house');
  await page.getByTestId('ai-send').click();
  await expect(page.getByRole('dialog', { name: 'Confirm reasoning change' })).toContainText('external provider');
  await page.getByRole('dialog', { name: 'Confirm reasoning change' }).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('ai-log')).toContainText('Confirm sending');
  expect(state.chatRequests).toHaveLength(1);
  await page.getByTestId('ai-message').fill('design a house');
  await page.getByTestId('ai-send').click();
  await page.getByTestId('reasoning-approve').click();
  await expect(page.getByTestId('ai-log')).toContainText('The lamp is off.');
  expect(state.chatRequests).toHaveLength(3);
  expect(state.chatRequests[2].externalConsent).toBe(true);
  await page.getByTestId('ai-message').fill('design another house');
  await page.getByTestId('ai-send').click();
  await expect(page.getByRole('dialog', { name: 'Confirm reasoning change' })).toBeVisible();
  expect(state.chatRequests[3].externalConsent).toBeUndefined();
});

test('global AI chat: toggle preserves replies and drafts across page navigation', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  await page.goto('/devices');
  const toggle = page.getByTestId('ai-chat-toggle');
  await expect(toggle).toBeVisible();
  await toggle.click();
  const panel = page.getByTestId('ai-chat-panel');
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('ai-message')).toBeFocused();
  await page.getByTestId('ai-message').fill('lamp state?');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('The lamp is off.');
  await page.getByTestId('ai-message').fill('unsent draft');
  await toggle.click();
  await expect(panel).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const zonesLink = page.locator('a[href="/zones"]');
  if (!await zonesLink.isVisible()) await page.locator('button.show-xs-only').click();
  await zonesLink.click();
  await expect(page).toHaveURL(/\/zones$/);
  await toggle.click();
  await expect(page.getByTestId('ai-message')).toHaveValue('unsent draft');
  await expect(page.getByTestId('ai-log')).toContainText('The lamp is off.');
  const bounds = await panel.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize().width + 1);
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(toggle).toBeFocused();
});

test('global AI chat: language follows this chat and resets on reload', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiReply = { reply: 'A luz está apagada.', language: 'pt', actions: [] };
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('A luz está acesa?');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('A luz está apagada.');
  expect(state.chatRequests[0].language).toBe('');
  await page.getByTestId('ai-chat-close').click();
  await page.getByTestId('ai-chat-toggle').click();
  state.aiReply = { reply: 'Sim.', language: 'pt', actions: [] };
  await page.getByTestId('ai-message').fill('E agora?');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('Sim.');
  expect(state.chatRequests[1].language).toBe('pt');
  state.aiReply = { reply: 'Yes.', language: 'en', actions: [] };
  await page.getByTestId('ai-message').fill('In English please.');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('Yes.');
  await page.getByTestId('ai-message').fill('And now?');
  await page.getByTestId('ai-send').click();
  await expect.poll(() => state.chatRequests.length).toBe(4);
  expect(state.chatRequests[3].language).toBe('en');
  await page.reload();
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('Hello');
  await page.getByTestId('ai-send').click();
  await expect.poll(() => state.chatRequests.length).toBe(5);
  expect(state.chatRequests[4].language).toBe('');
});

test('global AI chat: unavailable model hides icon and reconnect restores it', async ({ page }) => {
  await page.clock.install();
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: false };
  await seedSession(page);
  await page.goto('/devices');
  await expect.poll(() => state.aiStatusRequests).toBeGreaterThan(0);
  await expect(page.getByTestId('ai-chat-toggle')).toHaveCount(0);
  state.ai.connected = true;
  await page.clock.fastForward(31000);
  await page.getByTestId('ai-chat-toggle').click();
  await expect(page.getByTestId('ai-chat-panel')).toBeVisible();
  state.ai.connected = false;
  state.aiStatusError = 'selected model is not available';
  await page.clock.fastForward(31000);
  await expect(page.getByTestId('ai-chat-toggle')).toHaveCount(0);
  await expect(page.getByTestId('ai-chat-panel')).toHaveCount(0);
});

test('global AI chat: closing during inference preserves the response and confirmation', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiChatDelay = 500;
  state.aiReply = { reply: 'Proposed change.', actions: [{ device: 'dummy/lamp', io: 'switch', value: 'on' }], confirmation: 'one-time-code' };
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('turn on lamp');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-send')).toBeDisabled();
  await page.getByTestId('ai-chat-close').click();
  await expect.poll(() => state.chats.length).toBe(1);
  await page.getByTestId('ai-chat-toggle').click();
  await expect(page.getByTestId('ai-pending')).toContainText('dummy/lamp');
  expect(state.aiConfirms).toEqual([]);
  await page.getByTestId('ai-confirm').click();
  await expect(page.getByTestId('ai-log')).toContainText('Confirmed device commands completed.');
  expect(state.aiConfirms).toEqual(['one-time-code']);
});

test('global AI chat: a follow-up needs a separate explicit decision', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiReply = { reply: 'Approval required. No device commands have been sent.', actions: [{ device: 'dummy/lamp', io: 'switch', value: 'off' }], confirmation: 'first-code' };
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('turn off my office light');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-confirm')).toBeVisible();
  await page.getByTestId('ai-message').fill('turn it back on');
  await expect(page.getByTestId('ai-send')).toBeDisabled();
  await page.getByTestId('ai-message').press('Enter');
  expect(state.aiConfirms).toEqual([]);
  expect(state.chats).toEqual(['turn off my office light']);
  await page.getByTestId('ai-confirm').click();
  await expect(page.getByTestId('ai-log')).toContainText('Confirmed device commands completed.');
  expect(state.aiConfirms).toEqual(['first-code']);
  state.aiReply = { reply: 'Approval required. No device commands have been sent.', actions: [{ device: 'dummy/lamp', io: 'switch', value: 'on' }], confirmation: 'second-code' };
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-pending')).toContainText('dummy/lamp · switch = on');
  expect(state.aiConfirms).toEqual(['first-code']);
  const followUp = state.chatRequests.find((request) => request.message === 'turn it back on');
  expect(followUp.history).toEqual([
    { role: 'user', text: 'turn off my office light' },
    { role: 'assistant', text: 'Approval required. No device commands have been sent.' },
    { role: 'assistant', text: 'Confirmed device commands completed.' },
  ]);
  expect(JSON.stringify(followUp.history)).not.toContain('first-code');
  await page.getByTestId('ai-confirm').click();
  await expect.poll(() => state.aiConfirms).toEqual(['first-code', 'second-code']);
});

test('global AI chat: deny revokes a pending action and reports failures', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiReply = { reply: 'Proposed change.', actions: [{ device: 'dummy/lamp', io: 'switch', value: 'on' }], confirmation: 'one-time-code' };
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('turn on lamp');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-pending')).toContainText('dummy/lamp · switch = on');
  await expect(page.getByTestId('ai-confirm')).toBeVisible();
  state.aiDenyError = 'Could not deny request';
  await page.getByTestId('ai-deny').click();
  await expect(page.getByTestId('ai-log')).toContainText('Could not deny request');
  await expect(page.getByTestId('ai-deny')).toBeVisible();
  state.aiDenyError = '';
  await page.getByTestId('ai-deny').click();
  await expect(page.getByTestId('ai-log')).toContainText('Request denied.');
  await expect(page.getByTestId('ai-pending')).toHaveCount(0);
  expect(state.aiDenials).toEqual(['one-time-code', 'one-time-code']);
  expect(state.aiConfirms).toEqual([]);
});

test('global AI chat: pending decisions survive model disconnection', async ({ page }) => {
  await page.clock.install();
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiReply = { reply: 'Proposed change.', actions: [{ device: 'dummy/lamp', io: 'switch', value: 'on' }], confirmation: 'one-time-code' };
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('turn on lamp');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-deny')).toBeVisible();
  state.ai.connected = false;
  await page.clock.fastForward(31000);
  await expect(page.getByTestId('ai-pending')).toBeVisible();
  await page.getByTestId('ai-chat-close').click();
  await page.getByTestId('ai-chat-toggle').click();
  await expect(page.getByTestId('ai-confirm')).toBeEnabled();
  await page.getByTestId('ai-deny').click();
  await expect(page.getByTestId('ai-log')).toContainText('Request denied.');
  expect(state.aiDenials).toEqual(['one-time-code']);
});

test('global AI chat: confirmation errors retain the proposal and decision controls', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiReply = { reply: 'Proposed changes.', actions: Array.from({ length: 5 }, (_, i) => ({ device: `dummy/lamp${i}`, io: 'switch', value: 'on' })), confirmation: 'one-time-code' };
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('turn on lights');
  await page.getByTestId('ai-send').click();
  const pending = page.getByTestId('ai-pending');
  const deny = page.getByTestId('ai-deny');
  const box = await pending.boundingBox();
  const denyBox = await deny.boundingBox();
  expect(denyBox.y + denyBox.height).toBeLessThanOrEqual(box.y + box.height + 1);
  state.aiConfirmError = 'Could not confirm request';
  await page.getByTestId('ai-confirm').click();
  await expect(page.getByTestId('ai-log')).toContainText('Could not confirm request');
  await expect(deny).toBeVisible();
  await deny.click();
  await expect(pending).toHaveCount(0);
  expect(state.aiDenials).toEqual(['one-time-code']);
});

test('global AI chat: review timed steps and cancel a running sequence', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiReply = {
    reply: 'Proposed sequence.', confirmation: 'sequence-code',
    sequence: [
      { kind: 'set', device: 'dummy/lamp', io: 'switch', value: 'on' },
      { kind: 'wait', ms: 500 },
      { kind: 'set', device: 'dummy/lamp', io: 'switch', value: 'off' },
    ],
  };
  state.aiJob = { id: 'job-1', status: 'running', completed: 0, total: 2 };
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('blink the lamp once');
  await page.getByTestId('ai-send').click();
  const preview = page.getByTestId('ai-sequence-preview');
  await expect(preview.locator('li')).toHaveText(['dummy/lamp · switch = on', 'Wait 500 ms', 'dummy/lamp · switch = off']);
  expect(state.aiConfirms).toEqual([]);
  await page.getByTestId('ai-confirm').click();
  const job = page.getByTestId('ai-sequence-job');
  await expect(job).toContainText('Running sequence');
  await page.getByTestId('ai-sequence-cancel').click();
  await expect(job).toContainText('Sequence stopped: 1 of 2');
  expect(state.aiConfirms).toEqual(['sequence-code']);
});

test('global AI chat: review automation branches and save or activate explicitly', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  const ruleDraft = { name: 'Lamp rule', graph: { nodes: [
    { id: 'trigger', type: 'trigger.time', x: 30, y: 30, data: { time: '07:00' } },
    { id: 'if', type: 'condition.ifelse', x: 270, y: 30, data: { device: 'dummy/lamp', io: 'lux', op: 'gt', value: '40' } },
    { id: 'on', type: 'action.command', x: 510, y: 30, data: { device: 'dummy/lamp', io: 'switch', value: 'on' } },
    { id: 'off', type: 'action.command', x: 30, y: 160, data: { device: 'dummy/lamp', io: 'switch', value: 'off' } },
  ], edges: [{ from: 'trigger', to: 'if' }, { from: 'if', to: 'on', branch: 'true' }, { from: 'if', to: 'off', branch: 'false' }] },
  preview: [{ node: 'on', type: 'action.command', status: 'skipped', detail: 'would set switch=on' }] };
  state.aiReply = { reply: 'Draft ready.', ruleDraft, confirmation: '12345678', saveConfirmation: '12345678' };
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('create a lamp rule');
  await page.getByTestId('ai-send').click();
  const preview = page.getByTestId('ai-rule-preview');
  await expect(preview).toContainText('Lamp rule');
  await expect(preview).toContainText('on · action.command');
  await expect(preview).toContainText('off · action.command');
  await expect(preview).toContainText('if → off (false)');
  await expect(preview).toContainText('would set switch=on');
  expect(state.aiConfirms).toEqual([]);
  await page.getByTestId('ai-confirm').click();
  await expect(page.getByTestId('ai-rule-preview')).toHaveCount(0);
  expect(state.aiConfirms).toEqual(['12345678']);

  state.aiReply = { reply: 'Draft ready.', ruleDraft, ruleBlocked: 'Medium write', saveConfirmation: '87654321' };
  await page.getByTestId('ai-message').fill('create a different rule');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-rule-preview')).toContainText('Medium write');
  await expect(page.getByTestId('ai-confirm')).toHaveCount(0);
  await page.getByTestId('ai-rule-save').click();
  await expect(page.getByTestId('ai-log')).toContainText('Automation saved disabled');
  expect(state.aiRuleSaves).toEqual(['87654321']);
});

test('global AI chat: system switch clears home replies and drafts', async ({ page }) => {
  const state = await mockKernel(page, { standalone: true });
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await mockRemoteKernel(page, 'http://garden.test:9000', { id: 'sys-garden', name: 'Garden Shed' });
  await page.addInitScript(({ home }) => {
    localStorage.setItem('iaut.systems', JSON.stringify([
      { id: 'sys-home', name: 'Beach House', url: home, token: 'iaut_token' },
      { id: 'sys-garden', name: 'Garden Shed', url: 'http://garden.test:9000', token: 'garden_token' },
    ]));
    localStorage.setItem('iaut.activeSystem', JSON.stringify('sys-home'));
  }, { home: HOME });
  await page.goto('/drivers');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('home-only question');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('The lamp is off.');
  await page.getByTestId('ai-message').fill('private home draft');
  await page.getByTestId('ai-chat-close').click();
  await openSidebar(page);
  await page.getByTestId('switch-environment').click();
  await expect(page.getByTestId('ai-chat-toggle')).toHaveCount(0);
  await page.getByTestId('system-sys-garden').getByTestId('system-open').click();
  await page.getByTestId('ai-chat-toggle').click();
  await expect(page.getByTestId('ai-message')).toHaveValue('');
  await expect(page.getByTestId('ai-log')).not.toContainText('The lamp is off.');
  await expect(page.getByTestId('ai-log')).not.toContainText('home-only question');
});

test('AI tab: proposals require explicit confirmation and inference failures are visible', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', autonomy: 'actuate', local: { endpoint: 'http://127.0.0.1:11434', model: 'qwen3.5:9b' }, localConfigured: true, connected: true };
  state.aiReply = { reply: 'Proposed turning on the lamp.', actions: [{ device: 'dummy/lamp', io: 'switch', value: 'on' }], confirmation: 'one-time-code' };
  await seedSession(page);
  await page.goto('/ai');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('turn on lamp');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-pending')).toContainText('dummy/lamp');
  expect(state.aiConfirms).toEqual([]);
  await page.getByTestId('ai-confirm').click();
  await expect(page.getByTestId('ai-log')).toContainText('Confirmed device commands completed.');
  expect(state.aiConfirms).toEqual(['one-time-code']);
  await expect(page.getByTestId('ai-pending')).toHaveCount(0);
  state.aiError = 'model endpoint is unreachable or timed out';
  await page.getByTestId('ai-message').fill('query');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText(state.aiError);
});

test('AI tab: Telegram settings redact token and account links can be revoked', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', local: { endpoint: 'http://127.0.0.1:11434', model: 'qwen3.5:9b' } };
  await seedSession(page);
  await page.goto('/ai');
  await expect(page.getByRole('heading', { name: 'Telegram bot setup' })).toBeVisible();
  await expect(page.getByTestId('ai-voice-setup')).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Enable Telegram bot' }).check();
  await expect(page.getByRole('checkbox', { name: 'Enable Telegram bot' })).toBeChecked();
  await expect(page.getByTestId('ai-voice-setup')).toContainText('Voice setup');
  await expect(page.getByTestId('ai-voice-test')).toBeDisabled();
  await page.getByTestId('ai-telegram-token').fill('test-bot-token');
  await page.getByTestId('ai-transcription-url').fill('http://127.0.0.1:8000/v1/audio/transcriptions');
  await page.getByTestId('ai-transcription-model').fill('my-provider/custom-whisper');
  await page.getByRole('checkbox', { name: 'Enable Telegram bot' }).uncheck();
  await expect(page.getByTestId('ai-voice-setup')).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Enable Telegram bot' }).check();
  await expect(page.getByTestId('ai-transcription-model')).toHaveValue('my-provider/custom-whisper');
  await page.getByTestId('ai-voice-save').click();
  await expect(page.getByTestId('ai-telegram-token')).toHaveValue('');
  await expect(page.getByTestId('ai-telegram-token')).toHaveAttribute('placeholder', /stored/);
  expect(state.aiSaved[0].messaging).toMatchObject({
    telegramEnabled: true, telegramToken: 'test-bot-token',
    transcriptionUrl: 'http://127.0.0.1:8000/v1/audio/transcriptions', transcriptionModel: 'my-provider/custom-whisper',
  });
  await page.getByTestId('ai-transcription-model').fill('unsaved-model');
  await page.getByTestId('ai-voice-test').click();
  await expect(page.getByTestId('ai-voice-result')).toContainText('Service reachable');
  expect(state.voiceTests[0].transcriptionModel).toBe('my-provider/custom-whisper');
  state.voiceError = 'selected model is not available';
  await page.getByTestId('ai-voice-test').click();
  await expect(page.getByTestId('ai-voice-result')).toContainText(state.voiceError);
  await page.getByTestId('ai-telegram-link-button').click();
  await expect(page.getByTestId('ai-telegram-command')).toContainText('/link test-once');
  await page.getByRole('button', { name: 'Revoke my Telegram connections' }).click();
  await expect(page.getByTestId('ai-telegram-command')).toHaveCount(0);
  expect(state.telegramUnlinks).toBe(1);
});

test('AI tab: Telegram conversation limits can be configured', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', local: { endpoint: 'http://127.0.0.1:11434', model: 'test' }, messaging: { telegramEnabled: true } };
  await seedSession(page);
  await page.goto('/ai');
  const exchanges = page.getByTestId('ai-telegram-history-exchanges');
  const hours = page.getByTestId('ai-telegram-history-hours');
  await expect(exchanges).toHaveValue('200');
  await expect(hours).toHaveValue('24');
  await exchanges.fill('201');
  await expect(page.getByTestId('ai-save')).toBeDisabled();
  await exchanges.fill('25');
  await hours.fill('6');
  await page.getByTestId('ai-save').click();
  await expect.poll(() => state.aiSaved.length).toBe(1);
  expect(state.aiSaved[0].messaging).toMatchObject({ telegramHistoryExchanges: 25, telegramHistoryHours: 6 });
  await expect(exchanges).toHaveValue('25');
  await expect(hours).toHaveValue('6');
});

test('My account: ordinary users can link Telegram without admin settings access', async ({ page }) => {
  const state = await mockKernel(page, { user: kid });
  state.ai.messaging = { telegramEnabled: true };
  await login(page, 'kid');
  await page.goto('/account');
  await page.getByTestId('ai-telegram-link-button').click();
  await expect(page.getByTestId('ai-telegram-command')).toContainText('/link test-once');
  expect(state.telegramLinks).toBe(1);
});

for (const role of ['user', 'guest']) {
  test(`connections: ${role} can invite own devices without admin controls`, async ({ page }) => {
    const state = await mockKernel(page, { user: { ...kid, role }, gated: true });
    await page.addInitScript(() => {
      if (!localStorage.getItem('iaut.systems')) localStorage.setItem('iaut.systems', JSON.stringify([{ id: 'sys-home', name: 'Beach House', url: '', deviceKeys: { kid: 'iautd_trusted' }, userName: 'kid' }]));
      localStorage.setItem('iaut.activeSystem', JSON.stringify('sys-home'));
    });
    await login(page, 'kid');
    await page.goto('/remote');
    await expect(page.getByTestId('connection-qr')).toBeVisible();
    await expect(page.getByTestId('connection-user')).toHaveCount(0);
    await expect(page.getByTestId('remote-provider')).toHaveCount(0);
    await expect(page.getByTestId('remote-devices')).toHaveCount(0);
    expect(state.selfPairings).toBe(1);
    await page.getByTestId('connection-generate').click();
    await expect.poll(() => state.selfPairings).toBe(2);
    await expect(page.getByTestId('connection-qr')).toBeVisible();
    expect(state.invitedUser).toBeUndefined();
  });
}

test('AI tab: the kernel explains invalid settings', async ({ page }) => {
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/ai');
  await page.getByTestId('ai-mode').click();
  await page.getByRole('option', { name: 'Local AI only' }).click();
  await page.getByTestId('ai-local-endpoint').fill('ftp://nope');
  await page.getByTestId('ai-save').click();
  await expect(page.getByText('must be an http(s) URL')).toBeVisible();
});

test('AI tab is admin only but regular users can chat', async ({ page }) => {
  const state = await mockKernel(page, { user: kid });
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await login(page, 'kid');
  await expect(page.locator('a[href="/ai"]')).toHaveCount(0);
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-message').fill('lamp state?');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('The lamp is off.');
  expect(state.chats).toEqual(['lamp state?']);
  await page.getByTestId('ai-chat-close').click();
  await page.goto('/ai');
  await expect(page).toHaveURL(/\/devices$/);
});

test('global AI chat: guests cannot see chat or poll availability', async ({ page }) => {
  const state = await mockKernel(page, { user: { ...kid, role: 'guest' } });
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await login(page, 'kid');
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  await expect(page.getByTestId('ai-chat-toggle')).toHaveCount(0);
  expect(state.aiStatusRequests).toBe(0);
});

test('rule editor: AI assistant requires a connected local model', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/rules/new');
  await expect(page.getByTestId('add-trigger.time')).toBeVisible();
  await expect(page.getByTestId('add-action.ai')).toHaveCount(0);
  await expect(page.getByTestId('rule-ai-assistant')).toBeDisabled();

  state.ai = { ...state.ai, mode: 'local', connected: true, localConfigured: true, local: { endpoint: 'http://127.0.0.1:11434', model: '' } };
  await page.goto('/rules/new');
  await expect(page.getByTestId('rule-ai-assistant')).toBeDisabled();
  state.ai.local.model = 'qwen';
  await page.goto('/rules/new');
  await expect(page.getByTestId('rule-ai-assistant')).toBeEnabled();
  await page.getByTestId('rule-name').fill('Ask AI');
  await page.getByTestId('add-trigger.time').click();
  await page.getByTestId('add-action.ai').click();
  await page.getByTestId('f-prompt').fill('Is anybody home?');
  await page.getByTestId('add-condition.ifelse').click();
  await page.getByTestId('out-n1').click();
  await page.getByTestId('in-n2').click();
  await page.getByTestId('out-n2').click();
  await page.getByTestId('in-n3').click();
  await expect(page.getByTestId('edge')).toHaveCount(2);
  await expect(page.getByTestId('node-n2')).toContainText('Is anybody home?');
  await page.getByTestId('rule-save').click();
  await expect.poll(() => state.saved.length).toBe(1);
  expect(state.saved[0].graph.nodes[1]).toMatchObject({ type: 'action.ai', data: { prompt: 'Is anybody home?' } });
  expect(state.saved[0].graph.edges).toContainEqual({ from: 'n2', to: 'n3' });
});

test('rule editor: dragging from an output dot to an input dot creates a link', async ({ page }) => {
  const state = await mockKernel(page);
  state.rules = [structuredClone({ ...demoRule, graph: { ...demoRule.graph, edges: [] } })];
  await seedSession(page);
  await page.goto('/rules/r1');
  await expect(page.getByTestId('edge')).toHaveCount(0);
  await page.getByTestId('canvas').scrollIntoViewIfNeeded();
  await page.locator('.canvas-scroll').evaluate((el) => (el.scrollLeft = 100));
  const out = await page.getByTestId('out-n1').boundingBox();
  const inn = await page.getByTestId('in-n2').boundingBox();
  await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
  await page.mouse.down();
  await page.mouse.move(out.x + 60, out.y + 30, { steps: 3 });
  await expect(page.locator('.edge.preview')).toHaveCount(1);
  await page.mouse.move(inn.x + inn.width / 2, inn.y + inn.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('edge')).toHaveCount(1);
  await expect(page.locator('.edge.preview')).toHaveCount(0);
  await expect(page.getByTestId('connect-hint')).toHaveCount(0);

  // Released over empty canvas: nothing new.
  await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
  await page.mouse.down();
  await page.mouse.move(out.x + 80, out.y + 150, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId('edge')).toHaveCount(1);
});

test('remote access: off by default, named tunnel setup, live status and pairing QR', async ({ page }) => {
  const state = await mockKernel(page);
  state.localUrl = 'http://192.168.1.20:8080';
  await seedSession(page);
  await page.goto('/remote');
  await expect(page.getByTestId('remote-status')).toContainText('Off');
  await expect(page.getByTestId('connection-qr').locator('img')).toBeVisible();
  await expect(page.getByTestId('connection-address')).toContainText(state.localUrl);
  await expect(page.getByTestId('remote-public-qr')).toHaveCount(0);

  await page.getByTestId('remote-provider').click();
  await page.getByRole('option', { name: 'Cloudflare Tunnel' }).click();
  await expect(page.getByTestId('remote-steps')).toContainText('http://localhost:8080');
  await expect(page.getByTestId('remote-steps')).toContainText('Networking → Tunnels');
  await page.getByTestId('remote-hostname').fill('https://Home.Example.com/');
  await page.getByTestId('remote-save').click();
  await expect(page.getByText('needs its token')).toBeVisible();

  await page.getByTestId('remote-token').fill('eyJsecret');
  await page.getByTestId('remote-save').click();
  await expect.poll(() => state.remoteSaved.length).toBe(2);
  expect(state.remoteSaved[1]).toMatchObject({ provider: 'cloudflare', mode: 'named', token: 'eyJsecret' });
  await expect(page.getByTestId('remote-status')).toContainText('Connecting');
  await expect(page.getByTestId('remote-token')).toHaveValue('');
  await expect(page.getByTestId('remote-token')).toHaveAttribute('placeholder', /saved/);
  // The page polls while connecting and then shows the public pairing code.
  await expect(page.getByTestId('remote-status')).toContainText('Online', { timeout: 8000 });
  await expect(page.getByTestId('connection-address')).toContainText('https://home.example.com');
  await expect(page.getByTestId('connection-qr').locator('img')).toHaveAttribute('src', /^data:image\/png/);
  await expect(page.getByTestId('connection-qr').locator('img')).toHaveCount(1);
});

test('remote access: quick tunnel warns it is for testing only', async ({ page }) => {
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/remote');
  await page.getByTestId('remote-provider').click();
  await page.getByRole('option', { name: 'Cloudflare Tunnel' }).click();
  await page.getByTestId('remote-mode').click();
  await page.getByRole('option', { name: /Quick tunnel/ }).click();
  await expect(page.getByTestId('remote-quick-warning')).toBeVisible();
  await expect(page.getByTestId('remote-hostname')).toHaveCount(0);
});

test('remote access: warns before cutting the tunnel you are using', async ({ page }) => {
  const state = await mockKernel(page);
  state.remote = { provider: 'cloudflare', mode: 'named', hostname: 'home.example.com', hasToken: true, viaTunnel: true,
    status: { provider: 'cloudflare', state: 'online', url: 'https://home.example.com' } };
  await seedSession(page);
  await page.goto('/remote');
  await expect(page.getByTestId('remote-status')).toContainText('Online');
  await expect(page.getByTestId('remote-local-qr')).toHaveCount(0);
  await page.getByTestId('remote-provider').click();
  await page.getByRole('option', { name: /^Off/ }).click();
  await expect(page.getByTestId('remote-cut-warning')).toBeVisible();
});

test('remote access tab is admin only', async ({ page }) => {
  await mockKernel(page, { user: kid });
  await login(page, 'kid');
  await expect(page.locator('a[href="/remote"]')).toHaveCount(0);
  await page.goto('/remote');
  await expect(page).toHaveURL(/\/devices$/);
});
