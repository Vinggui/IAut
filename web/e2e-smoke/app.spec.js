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
    houseEnabled: true, houseRevision: 0, houseLayout: { rooms: [] }, houseMedia: [], houseMediaBytes: new Map(), houseUploadsStarted: 0, houseUploadGate: null, houseUploadStatus: 201, houseProposals: [], houseProposal: null, houseAgentRequests: [], houseSurveyRequests: [], houseAgentReplies: [], houseRelayRequests: [], houseRelayReplies: [], houseRelayStops: 0, houseConnectRequests: [], houseConnectReplies: [], aiModels: null, houseProposalError: '', houseProposalGate: null, houseRevisit: [], assetMetadata: [], assetDownloads: [], assetFailure: false,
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
    nameSaved: [], nameStatus: 204, cardSaved: [], cardStatus: 204, commands: [], commandStarted: [], commandActive: 0, commandMaxActive: 0, commandStatus: 200, commandDelay: 0, devicesStatus: 200, renameStatus: 200, events: '', eventsGate: null,
    discoveries: [], discoveryAdds: [], discoveryStatus: 200,
    drivers: [{ id: 'dummy', state: 'ready', restarts: 0, name: 'Dummy', version: '1.0.0' }, { id: 'cam', state: 'broken', restarts: 3, lastError: 'boom' }],
    updates: { configured: false, installed: { version: '' }, latest: null, available: false, state: 'idle', auto: false, checkedAt: null, checkError: '', last: null }, updateCalls: [], updatesNext: {}, updatesDown: false,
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
    if (path.startsWith('/devices/') && path.endsWith('/card') && m === 'PATCH') {
      state.cardSaved.push({ path, ...body });
      if (state.cardStatus !== 204) return send(route, state.cardStatus, { error: 'no' });
      const key = path.slice('/devices/'.length, -'/card'.length);
      state.devices = state.devices.map((d) => d.key !== key ? d : { ...d, hiddenIos: d.ios.map((io) => io.id)
        .filter((id) => !(body.show[id] ?? !(d.hiddenIos ?? []).includes(id))) });
      return send(route, 204, null);
    }
    if (path.startsWith('/devices/') && path.endsWith('/name') && m === 'PUT') {
      state.nameSaved.push({ path, ...body });
      if (state.nameStatus !== 204) return send(route, state.nameStatus, { error: 'no' });
      const key = path.slice('/devices/'.length, -'/name'.length);
      state.devices = state.devices.map((d) => {
        const original = d.driverName ?? d.name;
        return d.key !== key ? d : { ...d, name: body.name || original, driverName: body.name && body.name !== original ? original : undefined };
      });
      return send(route, 204, null);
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
      if (body.layout.scanId) layout.scanId = body.layout.scanId;
      if (body.stage === 'geometry') {
        for (const room of layout.rooms) room.objects = body.layout.rooms.find((old) => old.id === room.id)?.objects ?? [];
      }
      return send(route, 200, body.reviewFrames ? { layout, revisit: state.houseRevisit } : layout);
    }
    if (path === '/house3d/agent' && m === 'POST') {
      if (state.currentUser.role !== 'admin') return send(route, 403, { error: 'admin only' });
      if (body.task === 'survey') {
        state.houseSurveyRequests.push(body);
        return send(route, 200, { thought: '', actions: [], summary: '', done: false, inventory: [`seen in view ${state.houseSurveyRequests.length}`] });
      }
      state.houseAgentRequests.push(body);
      const reply = state.houseAgentReplies.shift() ?? { done: true };
      if (reply.hang) return;
      return send(route, 200, { thought: '', actions: [], summary: '', done: false, ...reply });
    }
    if (path === '/house3d/passthrough' && m === 'POST') {
      state.houseRelayRequests.push(body);
      return send(route, 202, { id: 'job1', status: 'running', stage: 'preparing', runs: 0, seconds: 0 });
    }
    if (path === '/house3d/passthrough/job1') {
      if (m === 'DELETE') { state.houseRelayStops++; return send(route, 204, null); }
      return send(route, 200, { id: 'job1', runs: 0, seconds: 65, stage: 'working', ...(state.houseRelayReplies.shift() ?? { status: 'running', runs: 3 }) });
    }
    if (path === '/house3d/connect' && m === 'POST') {
      state.houseConnectRequests.push(body);
      return send(route, 200, state.houseConnectReplies.shift() ?? { options: [], question: '' });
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
    if (state.currentUser.role !== 'admin' && !['/ai/status', '/ai/chat', '/ai/models'].includes(path)) return send(route, 403, { error: 'admin only' });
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
      return send(route, 200, { enabled: state.ai.mode !== 'disabled', connected: state.ai.mode !== 'disabled' && state.ai.connected, ...(state.aiStatusError ? { error: state.aiStatusError } : {}) });
    }
    if (path === '/ai/agent') {
      if (!state.aiAgent) return send(route, 403, { error: 'only the main account can use the External Agent' });
      if (m === 'PUT') { (state.aiAgentSaved ??= []).push(body); state.aiAgent = { ...state.aiAgent, ...body }; }
      return send(route, 200, state.aiAgent);
    }
    if (path === '/ai/models') return send(route, 200, state.aiModels ?? { models: [], default: '', houseDefault: '', automatic: false });
    if (path === '/ai/config' && m === 'PUT') {
      state.aiSaved.push(body);
      if (body.mode === 'local' && !state.ai.reasoning?.managed && !/^https?:\/\//.test(body.local.endpoint)) return send(route, 400, { error: 'local endpoint: must be an http(s) URL' });
      state.ai = { reasoning: state.ai.reasoning, mode: body.mode, autonomy: body.autonomy, routeModel: body.routeModel,
        local: { endpoint: body.local.endpoint, model: body.local.model, kind: body.local.kind, hasKey: !!body.local.apiKey },
        provider: { name: body.provider.name, endpoint: body.provider.endpoint, model: body.provider.model, hasKey: !!body.provider.apiKey },
        messaging: { telegramEnabled: body.messaging.telegramEnabled, hasTelegramToken: body.clearTelegramToken ? false : !!body.messaging.telegramToken || state.ai.messaging?.hasTelegramToken, transcriptionUrl: body.messaging.transcriptionUrl, transcriptionModel: body.messaging.transcriptionModel, telegramHistoryExchanges: body.messaging.telegramHistoryExchanges, telegramHistoryHours: body.messaging.telegramHistoryHours },
        localConfigured: body.mode === 'local' && (!!state.ai.reasoning || !!body.local.endpoint), connected: false };
      return send(route, 200, state.ai);
    }
    if (path.startsWith('/updates')) {
      if (m !== 'GET') state.updateCalls.push({ path, body });
      if (path === '/updates/settings') state.updates.auto = body.auto;
      if (path === '/updates/check') Object.assign(state.updates, state.updatesNext);
      if (path === '/updates/install') state.updates.state = 'building';
      return state.updatesDown ? route.abort() : send(route, 200, state.updates);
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
      if (body.message && state.heavyExternal && !body.externalConsent) return send(route, 502, { error: 'The selected model uses an external provider. Confirm sending this task and its context' });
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

/** Ends a drag and waits until its last move is drawn, so that positions can be measured. */
async function drop(page) {
  await page.mouse.up();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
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

test('drivers: the relayed driver page opens in its own sandboxed window', async ({ page }, info) => {
  const state = await mockKernel(page.context()); // the new window needs the kernel too
  state.drivers.push({ id: 'zwave', name: 'Z-Wave', state: 'ready', restarts: 0, configurationMode: 'form' });
  state.driverConfigs.zwave = { mode: 'form', localPortalPort: 8091, relayedPage: true, fields: [] };
  const path = '/api/driver-page/' + 'a'.repeat(64) + '/';
  let opened = 0;
  await page.context().route('**/api/v1/drivers/zwave/page', (route) => {
    opened++;
    return route.fulfill({ status: 201, json: { path } });
  });
  await page.context().route('**' + path, (route) => route.fulfill({ status: 200, contentType: 'text/html',
    body: `<p id="p"></p><script>let t; try { t = localStorage.length } catch (e) { t = e.name }
      document.getElementById('p').textContent = origin + ' ' + t</script>` }));
  await login(page);
  await page.goto('/drivers');
  await page.getByTestId('configure-zwave').click();
  await expect(page.getByTestId('driver-portal')).toHaveCount(0);
  const phone = info.project.name === 'phone';
  const popupPromise = phone ? null : page.waitForEvent('popup');
  await page.getByTestId('driver-page-open').click();
  const view = phone ? page : await popupPromise;
  await expect(view.frameLocator('iframe').locator('#p')).toHaveText('null SecurityError');
  expect(new URL(view.url()).pathname).toBe('/drivers/zwave/page');
  expect(view.url()).not.toContain('aaaa');
  const box = await view.getByTestId('driver-page-frame').boundingBox();
  const size = view.viewportSize() ?? await view.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  expect(box.width).toBe(size.width);
  expect(box.height).toBeGreaterThan(size.height - 80);
  await view.getByTestId('driver-page-reload').click();
  await expect.poll(() => opened).toBe(2);
  await expect(view.frameLocator('iframe').locator('#p')).toHaveText('null SecurityError');
  if (phone) {
    await view.getByTestId('driver-page-close').click();
    await expect(page.getByTestId('drivers-list')).toBeVisible();
  } else {
    const closed = view.waitForEvent('close');
    await view.getByTestId('driver-page-close').click();
    await closed;
  }
});

test('devices: a device with its own page opens it from its configuration', async ({ page }, info) => {
  const state = await mockKernel(page.context());
  state.devices[0].settingsPage = true;
  const start = '/api/driver-page/' + 'b'.repeat(64) + '/setup?tab=1#zones';
  let status = 201;
  await page.context().route('**/api/v1/devices/dummy/lamp/page', (route) => route.fulfill(status === 201
    ? { status, json: { path: start, address: '192.168.1.9' } } : { status, json: { error: 'x', code: 'device_page_address' } }));
  await page.context().route('**/api/driver-page/**', (route) => route.fulfill({ status: 200, contentType: 'text/html',
    body: `<p id="p"></p><script>document.getElementById('p').textContent = origin + ' ' + location.pathname.slice(-6) + location.search + location.hash</script>` }));
  await login(page);
  await page.goto('/devices');
  await page.getByTestId('device-dummy/fan').getByTestId('device-configure').click();
  await expect(page.getByTestId('device-config')).toBeVisible();
  await expect(page.getByTestId('device-open-page')).toHaveCount(0);
  await page.getByTestId('device-config-close').click();
  await expect(page.getByTestId('device-config')).toHaveCount(0);
  await page.getByTestId('device-dummy/lamp').getByTestId('device-configure').click();
  const phone = info.project.name === 'phone';
  const popupPromise = phone ? null : page.waitForEvent('popup');
  await page.getByTestId('device-open-page').click();
  const view = phone ? page : await popupPromise;
  await expect(view.frameLocator('iframe').locator('#p')).toHaveText('null /setup?tab=1#zones');
  await expect(view.getByTestId('driver-page-address')).toHaveText('192.168.1.9');
  await expect(view.locator('header strong', { hasText: 'Desk lamp' })).toBeVisible();
  expect(new URL(view.url()).pathname).toBe('/devices/dummy/lamp/page');
  status = 502;
  await view.getByTestId('driver-page-reload').click();
  await expect(view.getByTestId('driver-page-error')).toContainText('home network');
  if (phone) {
    await view.getByTestId('driver-page-close').click();
    await expect(page.getByTestId('device-dummy/lamp')).toBeVisible();
  }
});

test('devices: a typed value is sent on Enter or when its field loses focus', async ({ page }) => {
  const state = await mockKernel(page);
  state.devices[0].ios.push({ id: 'minutes', name: 'Minutes', type: 'double', value: '10', ranges: ['0', '5000', '1'], writable: true });
  await seedSession(page);
  await page.goto('/devices');
  const card = page.getByTestId('device-dummy/lamp');
  const field = card.getByTestId('io-minutes').getByRole('textbox');
  const away = page.getByRole('heading', { name: 'Devices', exact: true });
  const sent = () => state.commandStarted.map((c) => c.value);
  await field.fill('25');
  expect(sent()).toEqual([]);
  await away.click();
  await expect.poll(sent).toEqual(['25']);
  await expect(field).toHaveValue('25');

  // Enter sends once, not again when the focus leaves.
  await field.fill('30');
  await field.press('Enter');
  await expect.poll(sent).toEqual(['25', '30']);
  await expect(field).toBeEnabled();
  await field.focus();
  await away.click();
  // Nothing changed, an emptied number and a cancelled edit are not sent.
  await field.fill('');
  await away.click();
  await expect(field).toHaveValue('10');
  await field.fill('99');
  await field.press('Escape');
  await expect(field).toHaveValue('10');
  await away.click();
  await page.waitForTimeout(200);
  expect(sent()).toEqual(['25', '30']);
});

test('devices: each user chooses what a card shows', async ({ page }) => {
  const state = await mockKernel(page, { user: kid });
  await seedSession(page);
  await page.goto('/devices');
  const card = page.getByTestId('device-dummy/lamp');
  const dialog = page.getByTestId('device-config');
  await card.getByTestId('device-configure').click();
  await expect(dialog.locator('.io')).toHaveCount(3);
  const show = (id) => dialog.getByTestId('show-' + id).getByRole('checkbox');
  await show('level').uncheck();
  await show('lux').uncheck();
  await expect.poll(() => state.cardSaved).toEqual([
    { path: '/devices/dummy/lamp/card', show: { level: false } }, { path: '/devices/dummy/lamp/card', show: { lux: false } }]);
  // Everything stays usable from the dialog.
  await dialog.getByRole('switch').click();
  await expect.poll(() => state.commands.at(-1)).toMatchObject({ io: 'switch', value: 'on' });
  state.commandStatus = 502;
  await expect(dialog.getByRole('switch')).toBeEnabled();
  await dialog.getByRole('switch').click();
  await expect(page.locator('.mat-mdc-snack-bar-label').first()).toBeVisible();

  await page.getByTestId('device-config-close').click();
  await expect(dialog).toHaveCount(0);
  await expect(card.locator('.io')).toHaveCount(1);
  await page.reload();
  await expect(card.getByTestId('io-switch')).toBeVisible();
  await expect(card.locator('.io')).toHaveCount(1);

  await card.getByTestId('device-configure').click();
  await dialog.getByTestId('show-all').getByRole('checkbox').check();
  await expect(card.locator('.io')).toHaveCount(3);
  // A choice that could not be saved does not stick.
  state.cardStatus = 500;
  await show('lux').click(); // not uncheck(), which fails if the choice is already back
  await expect(show('lux')).toBeChecked();
});

test('devices: clicking the name in the configuration renames the device for everyone', async ({ page }) => {
  const state = await mockKernel(page, { user: kid });
  await seedSession(page);
  await page.goto('/devices');
  const card = page.getByTestId('device-dummy/lamp');
  const button = page.getByTestId('device-name');
  const field = page.getByTestId('device-name-field');
  const names = () => state.nameSaved.map((n) => n.name);
  await card.getByTestId('device-configure').click();

  await button.click();
  await expect(field).toBeFocused();
  await expect(page.getByTestId('device-name-hint')).toContainText('Desk lamp');
  await page.keyboard.type('Reading lamp'); // replaces the selected name
  await field.press('Enter');
  await expect(button).toHaveText(/Reading lamp/);
  await expect(button).toBeFocused();
  await expect(card.locator('mat-card-title')).toHaveText('Reading lamp');
  await expect(page.getByTestId('device-driver-name')).toContainText('Desk lamp');
  expect(state.nameSaved).toEqual([{ path: '/devices/dummy/lamp/name', name: 'Reading lamp' }]);

  // Escape keeps the name and the window; leaving the field saves.
  await button.click();
  await field.fill('Nope');
  await field.press('Escape');
  await expect(button).toHaveText(/Reading lamp/);
  await button.click();
  await field.fill('Bed lamp');
  await page.getByTestId('device-driver-name').or(page.getByTestId('device-name-hint')).click();
  await expect(button).toHaveText(/Bed lamp/);
  expect(names()).toEqual(['Reading lamp', 'Bed lamp']);

  // A name that could not be saved does not stick; an empty one restores the original.
  state.nameStatus = 500;
  await button.click();
  await field.fill('Broken');
  await field.press('Enter');
  await expect(page.locator('.mat-mdc-snack-bar-label').first()).toBeVisible();
  await expect(button).toHaveText(/Bed lamp/);
  state.nameStatus = 204;
  await button.click();
  await field.fill('');
  await field.press('Enter');
  await expect(button).toHaveText(/Desk lamp/);
  await expect(page.getByTestId('device-driver-name')).toHaveCount(0);
  await page.getByTestId('device-config-close').click();
  await expect(card.locator('mat-card-title')).toHaveText('Desk lamp');

  // Read-only users see the name as plain text.
  state.devices[0].canControl = false;
  await page.reload();
  await card.getByTestId('device-configure').click();
  await expect(page.getByTestId('device-config')).toBeVisible();
  await expect(button).toHaveCount(0);
});

test('devices: cards keep their height and fill the space beside tall ones', async ({ page }, info) => {
  const state = await mockKernel(page);
  const ios = (n) => Array.from({ length: n }, (_, i) => ({ id: 'io' + i, name: 'Value ' + i, type: 'int', value: '1', writable: false }));
  state.devices = [1, 2, 12, 1, 3, 2, 4, 1].map((n, i) => ({ key: 'dummy/d' + i, driverId: 'dummy', id: 'd' + i, name: 'Device ' + i, online: true, canControl: true, ios: ios(n) }));
  await seedSession(page);
  await page.goto('/devices');
  await expect(page.getByTestId('device-dummy/d0')).toBeVisible();
  const boxes = () => page.locator('app-device-card').evaluateAll((all) => all.map((e) => {
    const { x, y, width, height } = e.getBoundingClientRect();
    return { x, y, width, height, inner: e.firstElementChild.getBoundingClientRect().height, name: e.querySelector('mat-card-title').textContent };
  }));
  if (info.project.name === 'phone') {
    expect((await boxes()).map((b) => b.name)).toEqual(state.devices.map((d) => d.name));
    return;
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect.poll(async () => (await boxes())[0].name).toBe('Device 2');
  const check = async () => {
    const all = await boxes();
    for (const b of all) expect(Math.abs(b.height - b.inner)).toBeLessThan(1);
    for (const a of all) for (const b of all) {
      if (a !== b) expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, a.name + ' over ' + b.name).toBe(true);
    }
    const columns = new Map();
    for (const b of all) columns.set(b.x, [...(columns.get(b.x) ?? []), b].sort((a, c) => a.y - c.y));
    expect(columns.size).toBeGreaterThan(1);
    for (const column of columns.values()) for (let i = 1; i < column.length; i++) {
      const gap = column[i].y - column[i - 1].y - column[i - 1].height;
      expect(gap).toBeGreaterThan(8);
      expect(gap).toBeLessThan(26);
    }
  };
  await check();
  await page.screenshot({ path: info.outputPath('cards.png'), fullPage: true });
  // Narrower columns and a smaller selection are packed again.
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.getByTestId('device-dummy/d2').getByTestId('device-configure').click();
  await page.getByTestId('show-all').getByRole('checkbox').uncheck();
  await page.screenshot({ path: info.outputPath('dialog.png') });
  await page.getByTestId('device-config-close').click();
  await expect.poll(async () => (await boxes()).at(-1).name).toBe('Device 2');
  await page.waitForTimeout(200);
  await check();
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

test('signing out from the account page leads to the login page', async ({ page }) => {
  await mockKernel(page);
  await login(page);
  await page.goto('/account');
  await page.getByTestId('account-sign-out').click();
  await expect(page).toHaveURL(/\/login$/);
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
  await openSidebar(page);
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
  await openSidebar(page);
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

test('devices: the zone field shows the zone each device is in', async ({ page }) => {
  await mockKernel(page);
  await seedSession(page);
  await page.goto('/devices');
  await expect(page.getByTestId('device-dummy/lamp').getByTestId('zone-select')).toHaveValue('z1');
  await expect(page.getByTestId('device-dummy/fan').getByTestId('zone-select')).toHaveValue('');
});

test('account: signs out on every screen size', async ({ page }) => {
  await mockKernel(page);
  await login(page);
  await page.goto('/account');
  await expect(page).toHaveTitle('My account · IAut');
  await page.getByTestId('account-sign-out').click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('iaut.systems'))[0].token)).toBeFalsy();
});

test('text and icons load without internet access', async ({ page }) => {
  await mockKernel(page);
  await seedSession(page);
  const outside = [];
  page.on('request', (request) => { if (!request.url().startsWith(APP_ORIGIN) && !/^(data|blob):/.test(request.url())) outside.push(request.url()); });
  await page.goto('/devices');
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.fonts.check('24px "Material Icons"') && document.fonts.check('16px Roboto'))).toBe(true);
  expect(outside).toEqual([]);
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

/** The production build gives lazy pages anonymous names (chunk-<hash>.js), so find one by a test id in its template. */
function chunkWith(testId) {
  const fs = require('fs');
  const found = fs.readdirSync(DIST).filter((f) => /^chunk-.*\.js$/.test(f) && fs.readFileSync(require('path').join(DIST, f), 'utf8').match(new RegExp(`["'\`]${testId}["'\`]`)));
  expect(found, `the chunk with ${testId}`).toHaveLength(1);
  return found[0];
}

for (const status of [200, 404]) {
  test(`direct access: login module failure (${status}) offers reload and recovers`, async ({ page }) => {
    const origin = 'http://remote.test';
    await hostApp(page, origin);
    await mockKernel(page);
    const pattern = `${origin}/${chunkWith('login-form')}`;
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
  const pattern = `${remote}/${chunkWith('devices-list')}`;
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
  await drop(page);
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
  await drop(page);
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
  await drop(page);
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

test('house 3d: linked objects are controls in both views, also in full screen', async ({ page }) => {
  const state = await mockKernel(page);
  const scan = sampleHouseGLB();
  state.houseMedia = [{ id: '1', name: 'kitchen.glb', kind: 'scan', contentType: 'model/gltf-binary', size: scan.length, createdAt: '2026-01-01T00:00:00Z' }];
  state.houseMediaBytes.set('1', scan);
  state.houseLayout = { scans: [{ id: '1', x: 0, z: 0, rotation: 0 }], rooms: [{ id: 'room1', scanId: '1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 4, depth: 4, height: 1, objects: [
    { id: 'lamp1', kind: 'other', deviceKey: 'dummy/lamp', x: 0, z: 0, elevation: 0.25, rotation: 0 },
  ] }] };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-open-scene').click();
  const canvas = page.getByTestId('house3d-scene').locator('canvas');
  const panel = page.locator('.device-panel');
  const useObject = async () => {
    // The picture gets its new size a moment after the page around it does.
    await expect.poll(() => canvas.evaluate((element) => Math.abs(element.clientWidth - element.parentElement.clientWidth) + Math.abs(element.clientHeight - element.parentElement.clientHeight))).toBeLessThan(2);
    const box = await canvas.boundingBox();
    await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect(page.getByTestId('device-dummy/lamp')).toBeVisible();
    await panel.getByTestId('device-configure').click();
    await page.getByTestId('device-config').getByTestId('io-lux').click(); // on top, also in full screen
    await page.getByTestId('device-config-close').click();
    await panel.getByRole('button', { name: 'Close' }).click();
  };
  await useObject();
  await page.getByRole('button', { name: 'Original scan' }).click();
  await useObject();

  const viewer = page.getByTestId('house3d-viewer');
  const covers = () => viewer.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return Math.abs(box.width - innerWidth) < 2 && Math.abs(box.height - innerHeight) < 2 && box.x === 0 && box.y === 0;
  });
  const toggle = page.getByTestId('house3d-fullscreen');
  await toggle.click();
  await expect(toggle).toContainText('Exit full screen');
  expect(await page.evaluate(() => document.fullscreenElement?.dataset.testid)).toBe('house3d-viewer');
  await expect.poll(covers).toBe(true);
  await useObject();
  await toggle.click();
  await expect(toggle).toHaveText(/Full screen/);
  await expect.poll(covers).toBe(false);

  // Browsers without full screen for page elements, such as those on iPhones.
  await viewer.evaluate((element) => { element.requestFullscreen = undefined; });
  await toggle.click();
  await expect.poll(covers).toBe(true);
  await useObject();
  // Escape closes an open dialog before it leaves full screen.
  const middle = await canvas.boundingBox();
  await canvas.click({ position: { x: middle.width / 2, y: middle.height / 2 } });
  await panel.getByTestId('device-configure').click();
  await expect(page.getByTestId('device-config')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('device-config')).toHaveCount(0);
  await expect.poll(covers).toBe(true);
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveText(/Full screen/);
  await expect.poll(covers).toBe(false);
});

/** A house with one object at a time, and a look at the colors of its picture. */
async function houseWithDevices(page) {
  test.slow(); // drawing without a graphics card takes long on a slow machine
  const state = await mockKernel(page);
  const device = (id, domain, ios) => ({ key: `mqtt/${id}`, driverId: 'mqtt', id, name: id, domain, online: true, zoneId: 'z1', canControl: true, ios });
  const power = (id) => ({ id, type: 'toggle', value: 'off', writable: true });
  state.devices = [
    device('plug', 'switch', [power('switch_plug')]), device('lamp', 'light', [power('light_lamp')]),
    device('ac', 'climate', [{ id: 'climate_ac_mode', type: 'text', value: 'off', ranges: ['off', 'cool', 'heat'], writable: true },
      { id: 'climate_ac_fan_mode', type: 'text', value: 'high', writable: true }]),
    device('lock', 'lock', [{ id: 'lock_door', type: 'text', value: 'locked', writable: false }]),
    device('garage', 'cover', [{ id: 'cover_garage', type: 'text', value: 'closed', writable: false },
      { id: 'cover_garage_position', type: 'slider', value: '0', ranges: ['0', '100', '1'], writable: true }]),
    device('fan', 'fan', [power('fan_fan'), { ...power('fan_fan_oscillation'), value: 'on' }]),
    device('contact', 'sensor', [{ id: 'binary_sensor_door', name: 'Door (on = open)', type: 'toggle', value: 'off', writable: false }]),
  ];
  const house = (kind, id, look) => ({ rooms: [{ id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 4, depth: 4, wallColor: '#808080', floorColor: '#808080', objects: [
    { id: 'item1', kind, deviceKey: `mqtt/${id}`, x: 0, z: 0, elevation: 1, rotation: 0, width: 1, height: 0.5, depth: 1, color: '#808080', ...look },
  ] }] });
  await seedSession(page);
  const open = async (kind, id, look) => {
    state.houseLayout = house(kind, id, look);
    await page.goto('/devices');
    await page.goto('/zones');
    if (!await page.getByTestId('house3d-snapshot').isVisible()) await page.getByTestId('house3d-view').click();
    await page.getByTestId('house3d-open-scene').click();
    await expect(page.getByTestId('house3d-scene').locator('canvas')).toBeVisible();
    // Their smoothed letters have colored edges.
    await page.addStyleTag({ content: '.fit-view, .close-view { visibility: hidden; }' });
  };
  // How many pixels of the picture have a strong green, blue, or orange to yellow color.
  const colors = async () => {
    const picture = (await page.getByTestId('house3d-scene').locator('canvas').screenshot()).toString('base64');
    return page.evaluate(async (data) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      const count = { green: 0, blue: 0, warm: 0 };
      for (let i = 0; i < pixels.length; i += 4) {
        const [r, g, b] = pixels.subarray(i, i + 3);
        if (g > r + 60 && g > b + 40) count.green++;
        if (b > r + 40 && b > g + 15) count.blue++;
        if (r > b + 50 && g > b + 10) count.warm++;
      }
      return count;
    }, picture);
  };
  const set = (id, io, value) => {
    state.devices.find((item) => item.id === id).ios.find((item) => item.id === io).value = value;
    state.events = `data: ${JSON.stringify({ kind: 'state', device: `mqtt/${id}`, io, value })}\n\n`;
  };

  const moves = async () => {
    const canvas = page.getByTestId('house3d-scene').locator('canvas');
    const before = await canvas.screenshot();
    await page.waitForTimeout(700);
    return !before.equals(await canvas.screenshot());
  };
  /** The picture once it stands still. */
  const still = async () => {
    await expect.poll(moves, { timeout: 20000 }).toBe(false);
    return page.getByTestId('house3d-scene').locator('canvas').screenshot();
  };
  return { open, colors, set, moves, still, state };
}

test('house 3d: a switch turns green while on', async ({ page }) => {
  const { open, colors, set } = await houseWithDevices(page);
  await open('switch', 'plug');
  await expect.poll(async () => (await colors()).blue, { timeout: 15000 }).toBeGreaterThan(100);
  expect((await colors()).green).toBeLessThan(20);
  set('plug', 'switch_plug', 'on'); // arrives while the house is open
  await expect.poll(async () => (await colors()).green, { timeout: 15000 }).toBeGreaterThan(100);
  expect((await colors()).blue).toBeLessThan(20);
});

test('house 3d: a light glows while on', async ({ page }) => {
  const { open, colors, set } = await houseWithDevices(page);
  await open('lamp', 'lamp');
  await expect.poll(async () => (await colors()).blue, { timeout: 15000 }).toBeGreaterThan(100);
  expect((await colors()).warm).toBeLessThan(20);
  set('lamp', 'light_lamp', 'on');
  await open('lamp', 'lamp');
  await expect.poll(async () => (await colors()).warm, { timeout: 15000 }).toBeGreaterThan(100);
});

test('house 3d: an air conditioner blows cold or hot air', async ({ page }) => {
  const { open, colors, set } = await houseWithDevices(page);
  await open('ac', 'ac');
  await expect.poll(async () => (await colors()).blue, { timeout: 15000 }).toBeGreaterThan(100);
  const off = await colors();
  expect(off.warm).toBeLessThan(20);
  set('ac', 'climate_ac_mode', 'cool');
  await open('ac', 'ac');
  await expect.poll(async () => (await colors()).blue, { timeout: 15000 }).toBeGreaterThan(off.blue + 200);
  expect((await colors()).warm).toBeLessThan(20);
  set('ac', 'climate_ac_mode', 'heat');
  await open('ac', 'ac');
  await expect.poll(async () => (await colors()).warm, { timeout: 15000 }).toBeGreaterThan(200);
});

test('house 3d: a fan that is changed into a light stops turning', async ({ page }) => {
  const { open, set, moves } = await houseWithDevices(page);
  set('plug', 'switch_plug', 'on');
  await open('fan', 'plug');
  await expect.poll(moves, { timeout: 20000 }).toBe(true);
  await page.getByTestId('house3d-setup').click();
  await page.getByTestId('house3d-edit-mode').click();
  await page.getByTestId('house3d-select-next').click();
  const tools = page.getByTestId('house3d-selected-object');
  await expect(tools.getByLabel('Item')).toHaveValue('fan');
  await expect(tools.getByLabel('Linked device')).toHaveValue('mqtt/plug');
  await tools.getByLabel('Item').selectOption('lamp');
  await expect.poll(moves, { timeout: 20000 }).toBe(false);
});

test('house 3d: a light linked to a fan does not turn it', async ({ page }) => {
  const { open, colors, set, moves } = await houseWithDevices(page);
  set('lamp', 'light_lamp', 'on');
  await open('fan', 'lamp');
  await expect.poll(async () => (await colors()).warm, { timeout: 15000 }).toBeGreaterThan(100);
  expect(await moves()).toBe(false);
});

// Also its fields, which fade in and out on their own.
const withoutPanel = '[data-testid=house3d-scene-editor], [data-testid=house3d-scene-editor] * { visibility: hidden !important; transition: none !important; }';

/** Opens the editor of a house with a stool that the AI drew from two parts. */
async function editStool(page) {
  test.slow();
  const state = await mockKernel(page);
  const parts = [{ x: 0, y: 0, z: 0, width: 0.4, height: 0.9, depth: 0.4, color: '#aa3300' }, { x: 0, y: 0.9, z: 0, width: 1, height: 0.1, depth: 1, color: '#aa3300' }];
  state.houseLayout = { rooms: [{ id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 6, depth: 6, objects: [
    { id: 'stool', kind: 'table', x: 0, z: 0, rotation: 0, elevation: 0, parts }] }] };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await page.getByTestId('house3d-edit-mode').click();
  await page.getByTestId('house3d-select-next').click();
  const tools = page.getByTestId('house3d-selected-object');
  const type = async (id, value) => {
    await tools.getByTestId(id).fill(value);
    await tools.getByTestId(id).press('Tab');
  };
  const saved = async () => {
    await page.getByTestId('house3d-save').click();
    await expect.poll(() => state.houseRevision).toBeGreaterThan(0);
    return state.houseLayout.rooms[0].objects[0];
  };
  return { parts, tools, type, saved };
}

test('house 3d: another type keeps the original drawing until the catalog is chosen', async ({ page }) => {
  const { parts, tools, type, saved } = await editStool(page);
  await type('house3d-x', '-2'); // out from under the panel
  const canvas = page.getByTestId('house3d-scene').locator('canvas');
  const picture = async () => {
    await page.waitForTimeout(300);
    return canvas.screenshot({ style: withoutPanel });
  };
  const before = await picture();
  const isOriginal = async () => before.equals(await picture());
  await expect(tools.getByTestId('house3d-look-original')).toBeChecked();
  await tools.getByLabel('Item').selectOption('lamp');
  await expect(tools.getByTestId('house3d-look-original')).toBeChecked();
  await expect.poll(isOriginal, { timeout: 15000 }).toBe(true);
  await tools.getByTestId('house3d-look-catalog').check();
  await expect.poll(isOriginal, { timeout: 15000 }).toBe(false);
  await tools.getByTestId('house3d-look-original').check();
  await expect.poll(isOriginal, { timeout: 15000 }).toBe(true);
  await tools.getByTestId('house3d-look-catalog').check();
  const item = await saved();
  expect(item.kind).toBe('lamp');
  expect(item.drawing).toBeTruthy();
  expect(item.parts).toEqual(parts); // so that the original can come back later
});

test('house 3d: the editor offers every drawing of a type, and things without a type of their own', async ({ page }) => {
  const { tools, saved } = await editStool(page);
  await tools.getByTestId('house3d-look-catalog').check();
  const drawings = tools.getByTestId('house3d-drawing');
  await expect(drawings).toHaveValue('table-dining');
  await drawings.selectOption('desk-drawers');
  await tools.getByLabel('Item').selectOption('other');
  await expect(drawings).toHaveValue('other'); // a plain shape
  await expect(drawings.locator('option')).toContainText(['Plain shape', 'Sedan', 'Pickup', 'Bicycle']);
  await drawings.selectOption('car-pickup');
  expect(await saved()).toMatchObject({ kind: 'other', drawing: 'car-pickup' });
});

test('house 3d: coordinates and sizes can be typed', async ({ page }) => {
  const { tools, type, saved } = await editStool(page);
  await type('house3d-x', '1.25');
  await type('house3d-y', '0.4');
  await type('house3d-z', '-9');
  await expect(tools.getByTestId('house3d-z')).toHaveValue('-3'); // the wall of the room
  await tools.getByTestId('house3d-handles-resize').click();
  await expect(tools.getByTestId('house3d-width')).toHaveValue('100');
  await type('house3d-scale', '150');
  await expect(tools.getByTestId('house3d-width')).toHaveValue('150');
  await expect(tools.getByTestId('house3d-height')).toHaveValue('150');
  await type('house3d-height', '50');
  const item = await saved();
  expect(item).toMatchObject({ x: 1.25, z: -3, elevation: 0.4, scale: [1.5, 0.5, 1.5] });
});

test('house 3d: the axes of an object move it in one direction and resize it', async ({ page }) => {
  const { tools, type, saved } = await editStool(page);
  await type('house3d-x', '-2'); // out from under the panel
  await page.getByRole('button', { name: '2D plan' }).click();
  const canvas = page.getByTestId('house3d-scene').locator('canvas');
  const drag = async (dx, dy) => {
    await page.waitForTimeout(400);
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    const [x, y] = await axisEnd(page, canvas, box, dx ? 'red' : 'blue');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await drop(page);
  };
  await drag(50, 20); // across the axis does not count
  await expect.poll(async () => Number(await tools.getByTestId('house3d-x').inputValue())).toBeGreaterThan(-1.8);
  await expect(tools.getByTestId('house3d-z')).toHaveValue('0');
  const x = Number(await tools.getByTestId('house3d-x').inputValue());
  await tools.getByTestId('house3d-handles-resize').click();
  await drag(0, 30);
  await expect.poll(async () => Number(await tools.getByTestId('house3d-depth').inputValue())).toBeGreaterThan(110);
  await expect(tools.getByTestId('house3d-width')).toHaveValue('100');
  const item = await saved();
  expect(item.x).toBeCloseTo(x, 1);
  expect(item.elevation).toBe(0);
  expect(item.scale[0]).toBe(1);
});

test('house 3d: shortcuts undo, redo, copy and paste while editing', async ({ page }) => {
  const { tools, type, saved } = await editStool(page);
  const x = tools.getByTestId('house3d-x');
  await type('house3d-x', '1');
  await type('house3d-x', '2');
  await page.keyboard.press('Control+z');
  await expect(x).toHaveValue('1');
  await page.keyboard.press('Control+z');
  await expect(x).toHaveValue('0');
  await expect(page.getByTestId('house3d-undo')).toBeDisabled();
  await page.keyboard.press('Control+y');
  await expect(x).toHaveValue('1');
  await page.keyboard.press('Control+Shift+Z');
  await expect(x).toHaveValue('2');
  await expect(page.getByTestId('house3d-redo')).toBeDisabled();
  await page.keyboard.press('Control+z');

  // Something that is being typed is undone first, also in its field.
  await x.fill('2.5');
  await page.keyboard.press('Control+z');
  await expect(x).toHaveValue('1');

  await page.getByTestId('house3d-handles-move').focus();
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await expect(x).toHaveValue('1.3');
  await page.keyboard.press('Control+v');
  await expect(x).toHaveValue('1.6');
  await page.keyboard.press('Control+z');
  await expect(tools).toHaveCount(0); // the second copy was selected
  const original = await saved();
  expect(original).toMatchObject({ id: 'stool', x: 1 });
});

test('house 3d: saving is at the top of the editor', async ({ page }) => {
  await editStool(page);
  const [save, picture] = await Promise.all([page.getByTestId('house3d-save').boundingBox(), page.getByTestId('house3d-viewer').boundingBox()]);
  expect(save.y + save.height).toBeLessThanOrEqual(picture.y);
  await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(1);
});

/** How much of the picture has the color of the box around a selected object. */
async function orangePixels(page, picture) {
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 200 && pixels[i + 1] > 70 && pixels[i + 1] < 160 && pixels[i + 2] < 80) count++;
    return count;
  }, picture.toString('base64'));
}

/** Where the arrow of an axis ends: the farthest pixel of its color from the center of the picture. */
async function axisEnd(page, canvas, box, color) {
  const picture = (await canvas.screenshot({ style: withoutPanel })).toString('base64');
  const [x, y] = await page.evaluate(async ([data, color]) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
    let end = [NaN, NaN];
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const [r, g, b] = pixels.subarray((y * image.width + x) * 4);
      if (color === 'red' ? r > 200 && g < 60 && b < 60 && !(x < end[0]) : b > 200 && r < 60 && g < 60 && !(y < end[1])) end = [x, y];
    }
    return [end[0] / image.width, end[1] / image.height];
  }, [picture, color]);
  const inward = 6; // on the arrow rather than at its tip
  return [box.x + x * box.width - (color === 'red' ? inward : 0), box.y + y * box.height - (color === 'blue' ? inward : 0)];
}

test('house 3d: a door shows an open or closed lock', async ({ page }) => {
  const { open, colors, set, still } = await houseWithDevices(page);
  await open('door', 'lock');
  await expect.poll(async () => (await colors()).blue, { timeout: 15000 }).toBeGreaterThan(1000);
  const locked = await still(), { blue } = await colors();
  set('lock', 'lock_door', 'unlocked'); // arrives while the house is open
  await expect.poll(async () => locked.equals(await still()), { timeout: 20000 }).toBe(false);
  const unlocked = await still();
  // Only the icon changes; the door itself stays as it is.
  expect(Math.abs((await colors()).blue - blue)).toBeLessThan(blue * 0.03);
  set('lock', 'lock_door', 'open'); // its latch, not the door
  await open('door', 'lock');
  await expect.poll(async () => unlocked.equals(await still()), { timeout: 20000 }).toBe(true);
  set('lock', 'lock_door', 'jammed');
  await open('door', 'lock');
  await expect.poll(async () => (await colors()).blue, { timeout: 15000 }).toBeGreaterThan(1000);
  const jammed = await still();
  expect(jammed.equals(locked) || jammed.equals(unlocked)).toBe(false);
});

for (const [name, look] of [['from the catalog', {}], ['that was drawn from a scan', { parts: [{ x: 0, y: 0, z: 0, width: 1, height: 1.5, depth: 0.1, color: '#808080' }] }]]) {
  test(`house 3d: a door ${name} swings open and closed`, async ({ page }) => {
    const { open, colors, set, still } = await houseWithDevices(page);
    await open('door', 'contact', { height: 1.5, depth: 0.1, ...look });
    await expect.poll(async () => (await colors()).blue, { timeout: 15000 }).toBeGreaterThan(1000);
    const closed = await still();
    set('contact', 'binary_sensor_door', 'on');
    await expect.poll(async () => closed.equals(await still()), { timeout: 20000 }).toBe(false);
    set('contact', 'binary_sensor_door', 'off');
    await expect.poll(async () => closed.equals(await still()), { timeout: 20000 }).toBe(true);
  });
}

for (const [name, look] of [['from the catalog', { drawing: 'tv' }], ['that was drawn from a scan', { label: 'TV', parts: [{ x: 0, y: 0, z: 0, width: 2.5, height: 1.4, depth: 0.05, color: '#202020' }] }]]) {
  test(`house 3d: a television ${name} shows another picture each time it is on`, async ({ page }) => {
    const { open, colors, set, still } = await houseWithDevices(page);
    await open('other', 'plug', { ...look, width: 2.5, height: 1.4, depth: 0.05 });
    await expect.poll(async () => (await colors()).blue, { timeout: 15000 }).toBeGreaterThan(100);
    const off = await still();
    const turn = async (value, previous) => {
      set('plug', 'switch_plug', value);
      await expect.poll(async () => previous.equals(await still()), { timeout: 20000 }).toBe(false);
      return still();
    };
    const first = await turn('on', off);
    // It stays the same while the house is drawn again.
    await page.getByRole('button', { name: '2D plan' }).click();
    await page.getByRole('button', { name: '3D view' }).click();
    await expect.poll(async () => first.equals(await still()), { timeout: 20000 }).toBe(true);
    expect((await turn('off', first)).equals(off)).toBe(true);
    // Nothing but the picture can differ here.
    expect((await turn('on', off)).equals(first)).toBe(false);
  });
}

test("house 3d: an object carries its device's icon", async ({ page }) => {
  const { open, colors, still, state } = await houseWithDevices(page);
  const picture = async (icon) => {
    state.devices.find(({ id }) => id === 'plug').icon = icon;
    await open('outlet', 'plug');
    await expect.poll(async () => (await colors()).blue, { timeout: 15000 }).toBeGreaterThan(100);
    return still();
  };
  const [none, coffee, unknown] = [await picture(undefined), await picture('coffee'), await picture('not_an_icon_of_this_font')];
  expect(coffee.equals(none)).toBe(false);
  expect(unknown.equals(none)).toBe(true); // rather than its name written out
});

test('house 3d: an open garage door shows only its top', async ({ page }) => {
  const { open, colors, set } = await houseWithDevices(page);
  await open('garage-door', 'garage');
  const blue = async () => (await colors()).blue;
  await expect.poll(blue, { timeout: 15000 }).toBeGreaterThan(1000);
  const closed = await blue();
  set('garage', 'cover_garage', 'open');
  await expect.poll(blue, { timeout: 15000 }).toBeLessThan(closed * 0.8);
  set('garage', 'cover_garage', 'closed');
  await open('garage-door', 'garage');
  await expect.poll(blue, { timeout: 15000 }).toBeGreaterThan(closed * 0.9);
});

test('devices: an air conditioner has a slider for auto, heat and cool', async ({ page }) => {
  const state = await mockKernel(page);
  const mode = (id, value, ranges) => ({ key: `mqtt/${id}`, driverId: 'mqtt', id, name: id, domain: 'climate', online: true, zoneId: 'z1', canControl: true,
    ios: [{ id: 'climate_mode', name: 'Mode', type: 'text', value, ranges, writable: true }, { id: 'climate_fan_mode', name: 'Fan', type: 'text', value: 'low', writable: true }] });
  state.devices = [mode('full', 'off', ['auto', 'off', 'cool', 'heat', 'dry']), mode('combined', 'heat_cool', ['off', 'heat_cool', 'heat', 'cool'])];
  const sent = [];
  page.on('request', (request) => { if (request.url().endsWith('/commands')) sent.push([request.url().split('/').at(-2), request.postDataJSON().value]); });
  await seedSession(page);
  await page.goto('/devices');
  const control = (id) => page.getByTestId('device-mqtt/' + id).locator('app-mode-slider');
  const full = control('full');
  await expect(full.getByTestId('mode-off')).toBeChecked();
  await expect(full.locator('.thumb')).toHaveCount(0);
  await full.getByText('Cool', { exact: true }).click();
  await expect(full.getByTestId('mode-cool')).toBeChecked();
  await expect.poll(() => sent).toEqual([['full', 'cool']]);

  // Dragging sends only where it ends.
  const track = await full.locator('.track').boundingBox();
  const middle = track.y + track.height / 2;
  await expect(full.getByTestId('mode-cool')).toBeEnabled();
  await page.mouse.move(track.x + track.width * 0.85, middle);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width * 0.5, middle, { steps: 4 });
  await page.mouse.move(track.x + track.width * 0.1, middle, { steps: 4 });
  await page.mouse.up();
  await expect(full.getByTestId('mode-auto')).toBeChecked();
  expect(sent).toEqual([['full', 'cool'], ['full', 'auto']]);

  const combined = control('combined');
  await expect(combined.getByTestId('mode-heat_cool')).toBeChecked();
  await expect(combined.locator('.track')).toContainText('Auto');
});

test('house 3d: a fan turns while on', async ({ page }) => {
  const { open, set, moves } = await houseWithDevices(page);
  await open('fan', 'fan');
  await page.waitForTimeout(700);
  expect(await moves()).toBe(false); // oscillation alone does not run the fan
  set('fan', 'fan_fan', 'on');
  await open('fan', 'fan');
  await expect.poll(moves, { timeout: 20000 }).toBe(true);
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

function sampleHouseScan(uri = 'room.bin') {
  const buffer = Buffer.alloc(36);
  [-1, 0, -1, 1, 0, -1, 0, 1, 1].forEach((value, i) => buffer.writeFloatLE(value, i * 4));
  const gltf = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, 0, -1], max: [1, 1, 1] }],
    bufferViews: [{ buffer: 0, byteLength: buffer.length }],
    buffers: [{ uri, byteLength: buffer.length }],
  };
  return [
    { name: 'room.gltf', mimeType: 'model/gltf+json', buffer: Buffer.from(JSON.stringify(gltf)) },
    { name: 'room.bin', mimeType: 'application/octet-stream', buffer },
  ];
}

function sampleHouseGLB(externalUri) {
  const [document, resource] = sampleHouseScan(externalUri);
  const gltf = JSON.parse(document.buffer.toString());
  if (!externalUri) delete gltf.buffers[0].uri;
  const json = Buffer.from(JSON.stringify(gltf));
  const jsonLength = (json.length + 3) & ~3;
  const binaryLength = (resource.buffer.length + 3) & ~3;
  const glb = Buffer.alloc(20 + jsonLength + 8 + binaryLength);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(jsonLength, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  glb.fill(0x20, 20, 20 + jsonLength);
  json.copy(glb, 20);
  glb.writeUInt32LE(binaryLength, 20 + jsonLength);
  glb.writeUInt32LE(0x004e4942, 24 + jsonLength);
  resource.buffer.copy(glb, 28 + jsonLength);
  return glb;
}

test('house 3d: accepts GLB and requires consent for an external model', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'external', connected: true, provider: { name: 'Provider', endpoint: 'https://ai.example', model: 'vision', hasKey: true } };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await page.locator('input[type=file]').first().setInputFiles({ name: 'room.glb', mimeType: 'model/gltf-binary', buffer: sampleHouseGLB() });
  await expect(page.getByTestId('house3d-media-ready')).toContainText('scan ready');
  await expect(page.getByTestId('house3d-generate')).toBeDisabled();
  await page.getByTestId('house3d-consent').getByRole('checkbox').check();
  state.houseAgentReplies = [{ done: true, layout: { rooms: [{ id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 2, depth: 2, objects: [] }] } }];
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseAgentRequests.length).toBe(2);
  expect(state.houseAgentRequests.every((request) => request.externalConsent)).toBe(true);
  expect(state.houseAgentRequests[0].images.every((image) => Buffer.byteLength(image.data, 'base64') <= 1024 * 1024)).toBe(true);
  expect(state.houseRevision).toBe(0);
});

test('house 3d: passthrough uploads the scan to an external agent only after its own confirmation', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiModels = { models: [{ id: 'heavy', label: 'qwen-vision', external: false }, { id: 'other', label: 'gemini', external: true },
    { id: 'claude', label: 'claude', external: true, agent: 'anthropic' }], default: 'heavy', houseDefault: 'heavy', automatic: false };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await page.locator('input[type=file]').first().setInputFiles({ name: 'room.glb', mimeType: 'model/gltf-binary', buffer: sampleHouseGLB() });
  await expect(page.getByTestId('house3d-media-ready')).toContainText('scan ready');
  const pick = async (control, option) => {
    await page.getByTestId(control).click();
    await page.getByRole('option', { name: option }).click();
    // A list that is still closing swallows the click that would open the next one.
    await expect(page.getByRole('listbox')).toHaveCount(0);
  };
  await expect(page.getByTestId('house3d-method')).toHaveCount(0);
  await pick('house3d-model', /gemini/);
  await expect(page.getByTestId('house3d-relay-unavailable')).toBeVisible();
  await expect(page.getByTestId('house3d-method')).toHaveCount(0);

  await pick('house3d-model', /^claude \u00b7 External/);
  await page.getByTestId('house3d-consent').getByRole('checkbox').check();
  await pick('house3d-method', /Passthrough/);
  await expect(page.getByTestId('house3d-relay-notice')).toContainText('complete scan leaves your network');
  await expect(page.getByTestId('house3d-relay-notice')).toContainText('Anthropic (Claude)');
  // Agreeing to send views is not agreeing to upload the file, and switching away withdraws it.
  await expect(page.getByTestId('house3d-generate')).toBeDisabled();
  const consent = page.getByTestId('house3d-relay-consent').getByRole('checkbox');
  await consent.check();
  await pick('house3d-method', /Step by step/);
  await pick('house3d-method', /Passthrough/);
  await expect(consent).not.toBeChecked();
  await consent.check();
  await page.getByTestId('house3d-generate').click();
  await expect(page.getByTestId('house3d-relay-progress')).toContainText('code runs: 3');
  await page.getByTestId('house3d-stop').click();
  await expect.poll(() => state.houseRelayStops).toBe(1);
  await expect(page.getByTestId('house3d-relay-progress')).toHaveCount(0);
  await expect(page.getByTestId('house3d-error')).toHaveCount(0);

  state.houseRelayReplies = [{ status: 'done', leftover: true, summary: 'One lamp.', layout: { rooms: [{ id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 2, depth: 2,
    objects: [{ id: 'lamp1', kind: 'lamp', label: 'Lamp', x: 0, z: 0, rotation: 0 }] }] } }];
  await page.getByTestId('house3d-generate').click();
  await expect(page.getByTestId('house3d-summary')).toContainText('One lamp.');
  await expect(page.getByTestId('house3d-summary')).toContainText('did not confirm deleting');
  expect(state.houseAgentRequests).toHaveLength(0);
  const request = state.houseRelayRequests[1];
  expect(request).toMatchObject({ model: 'claude', uploadConsent: true, scope: 'room', fileName: 'room.glb' });
  expect(request.transform).toHaveLength(16);
  expect(request.images.length).toBeGreaterThan(4);
  expect(state.houseRevision).toBe(0);

  state.houseRelayReplies = [{ status: 'failed', error: 'the external agent stopped before finishing' }];
  await page.getByTestId('house3d-relay-consent').getByRole('checkbox').check();
  await page.getByTestId('house3d-generate').click();
  await expect(page.getByTestId('house3d-error')).toContainText('stopped before finishing');
});

test('house 3d: AI inspects the scan with its tools, reviews its draft, and the result stays editable', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiModels = { models: [{ id: 'light', label: 'qwen-small', external: false }, { id: 'heavy', label: 'qwen-vision', external: false }], default: 'light', houseDefault: 'heavy', automatic: true };
  const room = { id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 2, depth: 2, objects: [
    { id: 'lamp1', kind: 'lamp', label: 'Reading lamp', x: 0, z: 0, rotation: 0, color: '#aa0000', parts: [
      { shape: 'cylinder', x: 0, y: 0, z: 0, width: 0.1, height: 1, depth: 0.1, color: '#aa0000' },
      { shape: 'sphere', x: 0, y: 1, z: 0, width: 0.3, height: 0.3, depth: 0.3, color: '#ffffff' }] },
  ] };
  state.houseAgentReplies = [
    { thought: 'The triangle spans two meters.', actions: [
      { tool: 'measure', min: [-2, -1, -2], max: [2, 2, 2] }, { tool: 'ray', from: [0, 3, 0], to: [0, 0, 0] },
      { tool: 'plan', height: 0.5 }, { tool: 'elevation', look: '-Z', clip: 2 }] },
    { layout: { rooms: [room] }, done: true },
    { done: true, summary: 'A small kitchen with one lamp.' },
  ];
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await expect(page.getByTestId('house3d-model')).toContainText('qwen-vision');
  await page.locator('input[type=file]').first().setInputFiles(sampleHouseScan());
  await expect(page.getByTestId('house3d-media-ready')).toContainText('scan ready');
  expect(state.houseMedia[0].kind).toBe('scan');
  expect(JSON.parse(state.houseMediaBytes.get(state.houseMedia[0].id).toString()).buffers[0].uri).toMatch(/^data:/);
  await expect(page.getByRole('button', { name: 'Original scan' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('house3d-generate').click();
  await expect(page.getByTestId('house3d-summary')).toContainText('A small kitchen');
  const [first, second, third] = state.houseAgentRequests;
  expect(state.houseAgentRequests).toHaveLength(3);
  expect(first).toMatchObject({ task: 'scan', model: 'heavy', step: 1, maxSteps: 8 });
  expect(first.scan).toContain('1 triangles');
  // Every wall is described on its own, without notes, before drafting starts.
  expect(state.houseSurveyRequests.map((request) => [request.images.length, request.notes.length, request.inventory.length])).toEqual(Array(5).fill([1, 0, 0]));
  expect(first.inventory).toContain('west wall: seen in view 3');
  expect(state.houseSurveyRequests[2].images[0].label).toContain('straight along -X');
  expect(first.images.length).toBeGreaterThanOrEqual(4);
  // Exact answers from the mesh: a triangle with corners (-1,0,-1), (1,0,-1) and (0,1,1).
  const results = second.notes[0].result;
  expect(results).toContain('"area":2.24');
  expect(results).toContain('"hit":true,"point":[0,0.5,0],"distance":2.5');
  expect(second.images.map((image) => image.label).join()).toMatch(/cut at height 0.5 m.*seen straight along -Z/);
  // Finishing early is refused until the draft has been compared with the scan.
  expect(third.images[0].label).toMatch(/^Scan \(left\) and current illustration \(right\), FOCUS OF THIS STEP: the north wall/);
  expect(third.notes).toHaveLength(1); // reviews see only the latest notes
  expect(third.notes[0].result).toContain('Before finishing');

  await page.getByTestId('house3d-edit-mode').click();
  await page.getByTestId('house3d-select-next').click();
  await expect(page.getByTestId('house3d-selected-object')).toContainText('Reading lamp');
  await page.getByTestId('house3d-color').fill('#00aa00');
  await page.getByLabel('Linked device').selectOption('dummy/lamp');
  state.houseAgentReplies = [{ thought: 'Nothing to change.', done: true }];
  await page.getByTestId('house3d-prompt').fill('Check the lamp');
  await page.getByTestId('house3d-refine').click();
  await expect.poll(() => state.houseAgentRequests.length).toBe(4);
  expect(state.houseAgentRequests[3]).toMatchObject({ task: 'refine', message: 'Check the lamp' });
  expect(state.houseAgentRequests[3].base.rooms[0].objects[0].deviceKey).toBe('dummy/lamp');
  await page.getByTestId('house3d-save').click();
  await expect.poll(() => state.houseRevision).toBe(1);
  expect(state.houseLayout.scans.map((scan) => scan.id)).toEqual([state.houseMedia[0].id]);
  const saved = state.houseLayout.rooms[0].objects[0];
  expect(saved.deviceKey).toBe('dummy/lamp');
  expect(saved.parts.map((part) => part.color)).toEqual(['#00aa00', '#ffffff']);
});

test('house 3d: separate room scans are named, connected by AI or by hand, or kept aside', async ({ page }) => {
  test.slow();
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  const door = (id, x, z) => ({ id, kind: 'door', x, z, rotation: 0 });
  const room = (name, width, depth, objects) => ({ id: 'room1', zoneId: '', name, x: 0, z: 0, width, depth, objects });
  const answer = (value) => [{ layout: { rooms: [value] } }, { done: true, summary: 'Done.' }];
  // Both replies reuse the IDs room1 and door1, as independent analyses do.
  state.houseAgentReplies = [...answer(room('Kitchen', 4, 4, [door('door1', 1, 2)])), ...answer(room('Study', 2, 3, [door('door1', -1, 0.5)]))];
  state.houseConnectReplies = [{ options: [], question: 'Which door leads to the living room?' },
    { options: [{ roomId: 'room1', wall: 'south', at: 1, newRoomId: 'room1-2', newWall: 'west', newAt: 0.5, confidence: 0.8, reason: 'Same white door.' }], question: '' }];
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await expect(page.getByTestId('house3d-scan-guide')).toContainText('LiDAR');
  await page.locator('input[type=file]').first().setInputFiles([
    { name: 'Scaniverse_2020-01-02_030405.glb', mimeType: 'model/gltf-binary', buffer: sampleHouseGLB() },
    { name: 'living_room-scan.glb', mimeType: 'model/gltf-binary', buffer: sampleHouseGLB() }]);
  await expect(page.getByTestId('house3d-media-ready')).toContainText('living_room-scan.glb');
  await page.getByTestId('house3d-generate').click();

  // The file name decides the second room's name; the first says nothing, so the AI's name stays.
  const panel = page.getByTestId('house3d-connection');
  await expect(panel).toContainText('Where does Living room connect?', { timeout: 40000 });
  await expect(page.getByTestId('house3d-connect-question')).toHaveText('Which door leads to the living room?');
  expect(state.houseAgentRequests.map((request) => [request.fileName, request.step, request.base.rooms.length, request.otherRooms])).toEqual([
    ['Scaniverse_2020-01-02_030405.glb', 1, 0, []], ['Scaniverse_2020-01-02_030405.glb', 2, 0, []],
    ['living_room-scan.glb', 1, 0, ['Kitchen']], ['living_room-scan.glb', 2, 0, ['Kitchen']]]);
  expect(state.houseConnectRequests[0].house.rooms.map((entry) => entry.name)).toEqual(['Kitchen']);
  expect(state.houseConnectRequests[0].images.map((image) => image.label.split(':')[0])).toEqual(expect.arrayContaining(['EXISTING HOUSE', 'NEW PART in its own coordinates']));

  // The user's description leads to a confident suggestion, which is applied for review.
  await page.getByTestId('house3d-connect-note').fill('Through the white door');
  await page.getByTestId('house3d-connect-ask').click();
  await expect(page.getByTestId('house3d-connect-option')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('house3d-connect-option')).toContainText('80% sure');
  expect(state.houseConnectRequests[1].message).toBe('Through the white door');
  await expect(page.getByTestId('house3d-connect-overlap')).toHaveCount(0);
  await page.getByTestId('house3d-connect-done').click();
  await page.getByTestId('house3d-save').click();
  await expect.poll(() => state.houseRevision).toBe(1);
  let [kitchen, living] = state.houseLayout.rooms;
  expect([kitchen.name, living.name]).toEqual(['Kitchen', 'Living room']);
  expect(new Set([kitchen.id, living.id, kitchen.objects[0].id, living.objects[0].id]).size).toBe(4);
  // The west wall now faces north against the kitchen's south wall, with both doors at x = 1.
  expect([living.width, living.depth, living.z - living.depth / 2]).toEqual([3, 2, 2.1]);
  expect(living.x + living.objects[0].x).toBeCloseTo(1);
  expect(living.z + living.objects[0].z).toBeCloseTo(2.1);
  expect(state.houseLayout.scans[1]).toMatchObject({ scope: 'room', rotation: 270 });
  expect(state.houseLayout.scans[1].aside).toBeUndefined();

  // Later, the walls can be chosen by hand and the room can be set aside again.
  await page.getByTestId('house3d-setup').click();
  await page.getByTestId('house3d-connect').last().click();
  await page.getByTestId('house3d-connect-wall').click();
  await page.getByRole('option', { name: 'Right' }).click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await page.getByTestId('house3d-connect-new-wall').click();
  await page.getByRole('option', { name: 'Top' }).click();
  await page.getByTestId('house3d-connect-apply').click();
  await page.getByTestId('house3d-connect-done').click();
  await page.getByTestId('house3d-save').click();
  await expect.poll(() => state.houseRevision).toBe(2);
  [kitchen, living] = state.houseLayout.rooms;
  expect([living.width, living.depth]).toEqual([2, 3]);
  expect(living.x - living.width / 2).toBeCloseTo(2.1);
  expect(living.z + living.objects[0].z).toBeCloseTo(0);
  await page.getByTestId('house3d-setup').click();
  await page.getByTestId('house3d-connect').last().click();
  await page.getByTestId('house3d-connect-aside').click();
  await page.getByTestId('house3d-save').click();
  await expect.poll(() => state.houseRevision).toBe(3);
  expect(state.houseLayout.scans[1].aside).toBe(true);
  expect(state.houseLayout.rooms[1].x - state.houseLayout.rooms[1].width / 2).toBeCloseTo(3.5);
});

test('house 3d: FBX scans are converted to GLB with real-world units', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  // A 4 x 2.5 x 3 m surface in centimeters, with a texture that is not supplied.
  const fbx = `; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXHeaderVersion: 1003
	FBXVersion: 7400
}
GlobalSettings:  {
	Version: 1000
	Properties70:  {
		P: "UpAxis", "int", "Integer", "",1
		P: "UnitScaleFactor", "double", "Number", "",1
	}
}
Objects:  {
	Geometry: 100, "Geometry::wall", "Mesh" {
		Vertices: *9 {
			a: 0,0,0,400,0,0,400,250,300
		}
		PolygonVertexIndex: *3 {
			a: 0,1,-3
		}
	}
	Model: 200, "Model::wall", "Mesh" {
		Version: 232
	}
	Material: 300, "Material::paint", "" {
		Version: 102
		ShadingModel: "phong"
	}
	Texture: 400, "Texture::paint", "" {
		Type: "TextureVideoClip"
		FileName: "C:\\scans\\paint.png"
		RelativeFilename: "paint.png"
	}
	Video: 500, "Video::paint", "Clip" {
		Type: "Clip"
		RelativeFilename: "paint.png"
	}
}
Connections:  {
	C: "OO",200,0
	C: "OO",100,200
	C: "OO",300,200
	C: "OP",400,300, "DiffuseColor"
	C: "OO",500,400
}
`;
  await page.locator('input[type=file]').first().setInputFiles({ name: 'garage.fbx', mimeType: 'application/octet-stream', buffer: Buffer.from(fbx) });
  await expect(page.getByTestId('house3d-media-ready')).toContainText('garage.glb');
  await expect(page.getByTestId('house3d-media-error')).toContainText('paint.png');
  const glb = state.houseMediaBytes.get(state.houseMedia[0].id);
  expect(glb.readUInt32LE(0)).toBe(0x46546c67);
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseAgentRequests.length).toBeGreaterThan(0);
  expect(state.houseAgentRequests[0].scan).toMatch(/X -2 to 2, Y 0 to 2.5, Z -1.5 to 1.5/);
});

test('house 3d: photos add new items to the chosen room and analysis can be stopped', async ({ page }) => {
  test.slow(); // several renders without a GPU
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiModels = { models: [{ id: 'cloud', label: 'cloud-vision', external: true }, { id: 'heavy', label: 'qwen-vision', external: false }], default: 'heavy', houseDefault: 'heavy', automatic: false };
  const bed = { id: 'bed1', kind: 'bed', x: 0, z: 0, rotation: 0 };
  const rooms = [{ id: 'room1', zoneId: 'z1', name: 'Kitchen', x: 0, z: 0, width: 4, depth: 4, objects: [bed] },
    { id: 'room2', zoneId: 'z1', name: 'Hall', x: 5, z: 0, width: 2, depth: 2, objects: [] }];
  state.houseLayout = { rooms };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  const add = page.getByTestId('house3d-photo-add');
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await page.getByTestId('house3d-photo-input').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: pixel });
  await expect(page.getByAltText('Photo 1')).toBeVisible();
  await expect(add).toBeDisabled();
  // The floating label covers an empty select; clicking it opens the field all the same.
  await page.getByTestId('house3d-photo-room').click({ force: true });
  await page.getByRole('option', { name: 'Kitchen' }).click();

  // An external model needs consent for this destination.
  await page.getByTestId('house3d-model').click();
  await page.getByRole('option', { name: 'cloud-vision' }).click();
  await expect(page.getByTestId('house3d-consent')).toContainText('cloud-vision');
  await expect(add).toBeDisabled();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await page.getByTestId('house3d-model').click();
  await page.getByRole('option', { name: 'qwen-vision' }).click();
  await expect(page.getByTestId('house3d-consent')).toHaveCount(0);

  state.houseAgentReplies = [{ hang: true }];
  await add.click();
  await expect(page.getByTestId('house3d-agent-progress')).toContainText('Step 1 of 8');
  await page.getByTestId('house3d-stop').click();
  await expect(page.getByTestId('house3d-agent-progress')).toHaveCount(0);
  await expect(page.getByTestId('house3d-error')).toHaveCount(0);

  state.houseAgentReplies = [{ done: true, summary: 'The bed looks unmoved.', layout: { rooms: [
    { ...rooms[0], objects: [bed, { id: 'plant1', kind: 'plant', label: 'Fern', x: 1, z: 1, rotation: 0 }] }, rooms[1]] } }];
  await add.click();
  await expect(page.getByTestId('house3d-summary')).toHaveText('Added: Fern. Review before saving. The bed looks unmoved.');
  const request = state.houseAgentRequests[1];
  expect(request).toMatchObject({ task: 'photo', roomId: 'room1', scan: '' });
  expect(request.images[0].label).toContain('New photo 1');
  expect(request.images[1].label).toContain('Current illustration');
  await expect(page.getByAltText('Photo 1')).toHaveCount(0);
  await page.getByTestId('house3d-save').click();
  await expect.poll(() => state.houseLayout.rooms[0].objects.length).toBe(2);
});

test('house 3d: rejects missing and remote scan resources before uploading', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await page.locator('input[type=file]').setInputFiles(sampleHouseScan()[0]);
  await expect(page.getByTestId('house3d-media-error')).toContainText('room.bin');
  await page.locator('input[type=file]').first().setInputFiles(sampleHouseScan('https://example.com/room.bin'));
  await expect(page.getByTestId('house3d-media-error')).toContainText('Network');
  await page.locator('input[type=file]').setInputFiles({ name: 'bad.glb', mimeType: 'model/gltf-binary', buffer: sampleHouseGLB('https://example.com/room.bin') });
  await expect(page.getByTestId('house3d-media-error')).toContainText('resources must be embedded');
  await page.locator('input[type=file]').setInputFiles({ name: 'bad.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('not a glb') });
  await expect(page.getByTestId('house3d-media-error')).toContainText('not a valid glTF');
  expect(state.houseUploadsStarted).toBe(0);
});

test('house 3d: keeping a scan while adding a room', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await page.locator('input[type=file]').setInputFiles(sampleHouseScan());
  await expect(page.getByTestId('house3d-media-ready')).toContainText('scan ready');
  await page.getByRole('button', { name: 'Add room' }).click();
  await page.getByTestId('house3d-save').click();
  await expect.poll(() => state.houseRevision).toBe(1);
  expect(state.houseLayout.scans.map((scan) => scan.id)).toEqual([state.houseMedia[0].id]);
});

test('house 3d: opens a saved scan even without an illustration', async ({ page }) => {
  const state = await mockKernel(page);
  state.houseLayout = { rooms: [], scans: [{ id: '1', x: 0, z: 0, rotation: 0 }] };
  state.houseRevision = 1;
  state.houseMediaBytes.set('1', sampleHouseGLB());
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-open-scene').click();
  await expect(page.getByRole('button', { name: 'Original scan' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('house3d-scene').locator('canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Close 3D house' }).click();
  await expect(page.getByTestId('house3d-snapshot')).toBeVisible();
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
  // Dragging an object turns the view. It moves only by its axes.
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
    await drop(page);
  }
  await expect(page.getByTestId('house3d-selected-object')).toHaveCount(0);
  await expect(page.getByTestId('house3d-undo')).toBeDisabled();
  const boxLines = async () => orangePixels(page, await canvas.screenshot({ style: withoutPanel }));
  expect(await boxLines()).toBe(0);
  await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect(page.getByTestId('house3d-selected-object')).toBeVisible();
  await expect(page.getByTestId('house3d-undo')).toBeDisabled();
  await expect.poll(boxLines, { timeout: 15000 }).toBeGreaterThan(50);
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
  await drop(page);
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
  await drop(page);
  const moved = await node.boundingBox();
  expect(Math.round(moved.x - before.x)).toBeGreaterThan(40);
  expect(Math.round(moved.y - before.y)).toBeGreaterThan(30);
  await expect(page.getByTestId('unsaved')).toBeVisible();

  // Pressing its output dot draws a link instead of moving the block.
  const out = await page.getByTestId('out-n2').boundingBox();
  await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
  await page.mouse.down();
  await page.mouse.move(out.x + 70, out.y + 90, { steps: 5 });
  await drop(page);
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
  await expect(page.getByRole('option')).toHaveText(['Disabled (no AI)', 'Local endpoint (LiteLLM recommended)', 'External API key']);
  await page.getByRole('option', { name: 'Local endpoint' }).click();
  await expect(page.getByTestId('ai-local-kind')).toContainText('LiteLLM');
  await expect(page.getByTestId('ai-local-key')).toBeVisible();
  await expect(page.getByTestId('ai-provider-endpoint')).toHaveCount(0);
  await page.getByTestId('ai-mode').click();
  await page.getByRole('option', { name: 'External API key' }).click();
  await expect(page.getByTestId('ai-local-endpoint')).toHaveCount(0);
  await page.getByTestId('ai-autonomy').click();
  await page.getByRole('option', { name: 'Full control' }).click();
  await page.getByTestId('ai-provider-name').fill('Acme');
  await page.getByTestId('ai-provider-endpoint').fill('https://api.example.com/v1');
  await page.getByTestId('ai-api-key').fill('sk-secret');
  await page.getByTestId('ai-save').click();
  await expect.poll(() => state.aiSaved.length).toBe(1);
  expect(state.aiSaved[0]).toMatchObject({ mode: 'external', autonomy: 'full', provider: { name: 'Acme', apiKey: 'sk-secret' } });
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
  await expect(async () => { // the stylesheet may still be loading
    const settingsBox = await settings.boundingBox();
    const navBox = await page.locator('mat-sidenav').boundingBox();
    expect(settingsBox.y).toBeGreaterThan(navBox.y + navBox.height / 2);
  }).toPass({ timeout: 5000 });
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
  const chart = page.getByTestId('gpu-history-chart');
  await chart.scrollIntoViewIfNeeded();
  const chartBox = await chart.boundingBox();
  expect(chartBox.height).toBeLessThanOrEqual(160);
  await chart.hover({ position: { x: chartBox.width / 2, y: chartBox.height / 2 } });
  await expect(page.getByTestId('gpu-history-tooltip')).toContainText('4.0 GiB');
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

const liteModels = { models: [{ id: 'light', label: 'qwen3.5:9b', external: false }, { id: 'heavy', label: 'qwen4-35b', external: false },
  { id: 'openai/gpt', label: 'openai/gpt', external: true }], default: 'light', houseDefault: 'heavy', automatic: true };

test('AI model: chat names the model, sends the choice and remembers it', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true, reasoning: { endpoint: 'http://litellm:4000/v1', heavyExternal: false, managed: true } };
  state.aiModels = liteModels;
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  const select = page.getByTestId('ai-model');
  await expect(select).toHaveText('qwen3.5:9b');
  await expect(page.getByTestId('ai-chat-panel')).not.toContainText('Reasoning');
  const control = await select.locator('..').boundingBox();
  const message = await page.getByTestId('ai-message').boundingBox();
  expect(control.y + control.height).toBeLessThanOrEqual(message.y);
  await select.click();
  await expect(page.locator('mat-option')).toHaveText(['qwen3.5:9b · Local', 'qwen4-35b · Local', 'openai/gpt · External API']);
  await page.getByRole('option', { name: 'qwen4-35b' }).click();
  await page.getByTestId('ai-message').fill('lamp status?');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('The lamp is off.');
  expect(state.chatRequests[0].model).toBe('heavy');
  expect(state.chatRequests[0].reasoning).toBeUndefined();
  await page.reload();
  await page.getByTestId('ai-chat-toggle').click();
  await expect(select).toHaveText('qwen4-35b');
});

const claudeAgent = { id: 'claude-code', name: 'Claude Code', provider: 'Anthropic', models: [{ id: 'claude-opus-5-6', label: 'Opus 5.6' }, { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' }],
  signIn: 'deploy/generated/compose.sh exec claude-agent claude auth login', termsUrl: 'https://code.claude.com/docs/en/legal-and-compliance' };
const agentConfig = { enabled: false, agent: 'claude-code', model: 'claude-opus-5-6', minutes: 60, installed: true, agents: [claudeAgent], status: { agent: 'claude-code', version: '2.1.358', signedIn: false } };
const agentModel = { id: 'external-agent', label: 'Claude Code (Opus 5.6)', external: true, externalAgent: 'claude-code' };

test('External Agent: the main account sets it up, sees its responsibility and signs in outside IAUT', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiModels = liteModels;
  state.aiAgent = structuredClone(agentConfig);
  await seedSession(page);
  await page.goto('/ai');
  const section = page.getByTestId('external-agent');
  await expect(section).toContainText('External Agent');
  await expect(page.getByTestId('external-agent-status')).toContainText('Not signed in');
  await expect(page.getByTestId('external-agent-sign-in')).toContainText('claude auth login');
  await expect(section.locator('input[type=password]')).toHaveCount(0);
  const notice = page.getByTestId('external-agent-notice');
  await expect(notice).toContainText('for your own use only');
  await expect(notice).toContainText('not letting anyone else use your IAUT account');
  await expect(notice.getByRole('link')).toHaveAttribute('href', claudeAgent.termsUrl);
  await page.getByTestId('external-agent-enabled').getByRole('switch').click();
  await page.getByTestId('external-agent-model').click();
  await page.getByRole('option', { name: 'Sonnet 5.6' }).click();
  await page.getByTestId('external-agent-minutes').fill('30');
  state.aiAgent.status.signedIn = true;
  await page.getByTestId('external-agent-refresh').click();
  await expect(page.getByTestId('external-agent-status')).toContainText('Signed in');
  await expect(page.getByTestId('external-agent-sign-in')).toHaveCount(0);
  await page.getByTestId('external-agent-save').click();
  await expect.poll(() => state.aiAgentSaved).toEqual([{ enabled: true, agent: 'claude-code', model: 'claude-sonnet-5-6', minutes: 30 }]);
});

test('External Agent: other administrators do not see the settings', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  const answer = page.waitForResponse((response) => response.url().endsWith('/ai/agent'));
  await page.goto('/ai');
  expect((await answer).status()).toBe(403);
  await expect(page.getByTestId('ai-save')).toBeVisible();
  await expect(page.getByTestId('external-agent')).toHaveCount(0);
  await expect(page.getByText('Could not load the External Agent settings.')).toHaveCount(0);
});

test('External Agent: chat tells it apart, says what is sent and is never a shared default', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true, reasoning: { endpoint: 'http://litellm:4000/v1', heavyExternal: false, managed: true } };
  state.aiModels = { ...liteModels, models: [...liteModels.models, agentModel] };
  state.heavyExternal = true;
  await seedSession(page);
  await page.goto('/ai');
  await page.getByTestId('ai-default-model').click();
  await expect(page.getByRole('option', { name: /openai/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /Claude Code/ })).toHaveCount(0);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await page.getByTestId('ai-model').click();
  await expect(page.locator('mat-option')).toHaveText(['qwen3.5:9b · Local', 'qwen4-35b · Local', 'openai/gpt · External API', 'Claude Code (Opus 5.6) · External Agent']);
  await page.getByRole('option', { name: /Claude Code/ }).click();
  await page.getByTestId('ai-message').fill('lamp status?');
  await page.getByTestId('ai-send').click();
  const dialog = page.getByRole('dialog', { name: 'Confirm AI model' });
  await expect(dialog).toContainText('names, zones and states of the devices you can access');
  await expect(dialog).toContainText('your own Claude plan');
  await page.getByTestId('reasoning-approve').click();
  await expect(page.getByTestId('ai-log')).toContainText('The lamp is off.');
  expect(state.chatRequests.at(-1)).toMatchObject({ model: 'external-agent', externalConsent: true });
});

test('External Agent: a scan goes to it only after the owner confirms the notice', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiModels = { ...liteModels, models: [...liteModels.models, agentModel] };
  await seedSession(page);
  await page.goto('/zones');
  await page.getByTestId('house3d-view').click();
  await page.getByTestId('house3d-setup').click();
  await page.locator('input[type=file]').first().setInputFiles({ name: 'room.glb', mimeType: 'model/gltf-binary', buffer: sampleHouseGLB() });
  await expect(page.getByTestId('house3d-media-ready')).toContainText('scan ready');
  await page.getByTestId('house3d-model').click();
  await page.getByRole('option', { name: /Claude Code/ }).click();
  await expect(page.getByTestId('house3d-method')).toHaveCount(0);
  await expect(page.getByTestId('house3d-agent-notice')).toContainText('for your own use only');
  await expect(page.getByTestId('house3d-generate')).toBeDisabled();
  await page.getByTestId('house3d-relay-consent').getByRole('checkbox').check();
  await page.getByTestId('house3d-generate').click();
  await expect.poll(() => state.houseRelayRequests.length).toBe(1);
  expect(state.houseRelayRequests[0]).toMatchObject({ model: 'external-agent', uploadConsent: true });
  expect(state.houseAgentRequests).toHaveLength(0);
});

test('AI model: chat works when the endpoint does not list models', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await expect(page.getByTestId('ai-model')).toHaveCount(0);
  await page.getByTestId('ai-message').fill('lamp status?');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('The lamp is off.');
  expect(state.chatRequests[0].model).toBeUndefined();
});

test('reasoning: settings show only the actual proxy endpoint and preserve legacy values', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true, localConfigured: true,
    local: { endpoint: 'http://old-ollama:11434', model: 'old-model', kind: 'ollama' },
    reasoning: { endpoint: 'http://litellm:4000/v1', heavyExternal: false, managed: true } };
  state.aiModels = liteModels;
  await seedSession(page);
  await page.goto('/ai');
  await expect(page.getByTestId('ai-litellm-endpoint')).toHaveValue('http://litellm:4000/v1');
  await expect(page.getByTestId('ai-reasoning-settings')).toHaveCount(0);
  await expect(page.getByTestId('ai-litellm-endpoint')).toHaveJSProperty('readOnly', true);
  await expect(page.getByTestId('ai-local-model')).toHaveCount(0);
  await expect(page.getByTestId('ai-local-endpoint')).toHaveCount(0);
  await page.getByTestId('ai-default-model').click();
  await page.getByRole('option', { name: 'openai/gpt · External API' }).click();
  await page.getByTestId('ai-save').click();
  await expect.poll(() => state.aiSaved.length).toBe(1);
  expect(state.aiSaved[0].local).toMatchObject({ endpoint: 'http://old-ollama:11434', model: 'old-model', kind: 'ollama' });
  expect(state.aiSaved[0].routeModel).toBe('openai/gpt');
  await page.getByTestId('ai-test').click();
  await expect.poll(() => state.ai.connected).toBe(true);
  state.ai.local = { endpoint: '', model: '' };
  await page.goto('/rules/new');
  await expect(page.getByTestId('rule-ai-assistant')).toBeEnabled();
});

test('AI model: external models need consent once per session and cancel does not retry', async ({ page }) => {
  const state = await mockKernel(page);
  state.ai = { ...state.ai, mode: 'local', connected: true };
  state.aiModels = { ...liteModels, default: 'openai/gpt' };
  state.heavyExternal = true;
  await seedSession(page);
  await page.goto('/devices');
  await page.getByTestId('ai-chat-toggle').click();
  await expect(page.getByTestId('ai-model')).toHaveText('openai/gpt');
  const dialog = page.getByRole('dialog', { name: 'Confirm AI model' });
  await page.getByTestId('ai-message').fill('first');
  await page.getByTestId('ai-send').click();
  await expect(dialog).toContainText('external provider');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('ai-log')).toContainText('Confirm sending');
  expect(state.chatRequests).toHaveLength(1);
  await page.getByTestId('ai-message').fill('second');
  await page.getByTestId('ai-send').click();
  await page.getByTestId('reasoning-approve').click();
  await expect(page.getByTestId('ai-log')).toContainText('The lamp is off.');
  expect(state.chatRequests[2]).toMatchObject({ model: 'openai/gpt', externalConsent: true });
  await page.getByTestId('ai-message').fill('third');
  await page.getByTestId('ai-send').click();
  await expect.poll(() => state.chatRequests.length).toBe(4);
  expect(state.chatRequests[3].externalConsent).toBe(true);
  await expect(dialog).toHaveCount(0);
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
  await page.getByRole('option', { name: 'Local endpoint' }).click();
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
  await drop(page);
  await expect(page.getByTestId('edge')).toHaveCount(1);
  await expect(page.locator('.edge.preview')).toHaveCount(0);
  await expect(page.getByTestId('connect-hint')).toHaveCount(0);

  // Released over empty canvas: nothing new.
  await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
  await page.mouse.down();
  await page.mouse.move(out.x + 80, out.y + 150, { steps: 4 });
  await drop(page);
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

test('remote access: regular users can pair their own phone but not see the tunnel settings', async ({ page }) => {
  await mockKernel(page, { user: kid });
  const adminCalls = [];
  page.on('request', (r) => { if (/\/api\/v1\/(remote|connections\/invitation|users)$/.test(r.url())) adminCalls.push(r.url()); });
  await login(page, 'kid');
  await openSidebar(page);
  await page.locator('a[href="/remote"]').click();
  await expect(page).toHaveURL(/\/remote$/);
  await expect(page.getByTestId('connection-generate')).toBeVisible();
  await expect(page.getByTestId('remote-provider')).toHaveCount(0);
  await expect(page.getByTestId('connection-user')).toHaveCount(0);
  await expect(page.getByTestId('remote-devices')).toHaveCount(0);
  expect(adminCalls).toEqual([]);
});

const installedV1 = { configured: true, installed: { version: 'v1.0.0', revision: 'a'.repeat(40) }, latest: { version: 'v1.0.0' }, available: false, state: 'idle', auto: false, checkedAt: '2026-01-01T12:00:00Z', checkError: '', last: null };
const offeredV2 = { latest: { version: 'v1.1.0', notes: '- Faster lights\n- New lamp' }, available: true };

async function openSettings(page) {
  await openSidebar(page);
  await page.getByTestId('app-settings').click();
}

test('updates: an administrator checks, accepts and follows an update across the restart', async ({ page }) => {
  await page.clock.install();
  const state = await mockKernel(page);
  state.updates = { ...installedV1 };
  state.updatesNext = offeredV2;
  await seedSession(page);
  await page.goto('/devices');
  await openSettings(page);
  await expect(page.getByTestId('updates-installed')).toContainText('v1.0.0');
  await expect(page.getByTestId('updates-current')).toBeVisible();
  await expect(page.getByTestId('updates-auto').getByRole('switch')).not.toBeChecked();
  await page.getByTestId('updates-check').click();
  await expect(page.getByTestId('updates-notes')).toContainText('New lamp');
  await page.getByTestId('updates-install').click();
  expect(state.updateCalls.map((c) => c.path)).toEqual(['/updates/check']);
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('updates-progress')).toContainText('Preparing v1.1.0');
  expect(state.updateCalls.at(-1)).toEqual({ path: '/updates/install', body: { version: 'v1.1.0' } });
  state.updates.state = 'installing';
  await page.clock.fastForward(3100);
  await expect(page.getByTestId('updates-progress')).toContainText('Installing v1.1.0');
  state.updatesDown = true;
  await page.clock.fastForward(3100);
  await page.clock.fastForward(3100);
  await expect(page.getByTestId('updates-error')).toHaveCount(0);
  state.updatesDown = false;
  state.updates = { ...installedV1, installed: { version: 'v1.1.0', revision: 'b'.repeat(40) }, last: { version: 'v1.1.0', ok: true, message: '', at: '2026-01-01T12:00:00Z' } };
  await page.clock.fastForward(3100);
  await expect(page.getByTestId('updates-done')).toContainText('v1.1.0');
});

test('updates: the offer opens the settings, can wait, and automatic updates are a choice', async ({ page }) => {
  const state = await mockKernel(page);
  state.updates = { ...installedV1, ...offeredV2, last: { version: 'v1.1.0', ok: false, message: 'The previous version and its data are back.', at: '2026-01-01T12:00:00Z' } };
  await seedSession(page);
  await page.goto('/devices');
  await expect(page.getByTestId('update-offer')).toContainText('v1.1.0');
  await page.getByTestId('update-view').click();
  await expect(page.getByTestId('updates-failed')).toContainText('previous version');
  await page.getByTestId('updates-auto').getByRole('switch').click();
  await expect(page.getByTestId('updates-auto').getByRole('switch')).toBeChecked();
  await expect.poll(() => state.updateCalls).toEqual([{ path: '/updates/settings', body: { auto: true } }]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByTestId('update-later').click();
  await expect(page.getByTestId('update-offer')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('devices-list').first()).toBeVisible();
  await expect(page.getByTestId('update-offer')).toHaveCount(0);
});

test('updates: hidden from regular users and from systems without an updater', async ({ page }) => {
  const state = await mockKernel(page, { user: kid });
  state.updates = { ...installedV1, ...offeredV2 };
  let asked = 0;
  page.on('request', (r) => { if (r.url().includes('/api/v1/updates')) asked++; });
  await login(page, 'kid');
  await openSettings(page);
  await expect(page.getByTestId('theme-toggle')).toBeVisible();
  await expect(page.getByTestId('system-updates')).toHaveCount(0);
  await expect(page.getByTestId('update-offer')).toHaveCount(0);
  expect(asked).toBe(0);
});
