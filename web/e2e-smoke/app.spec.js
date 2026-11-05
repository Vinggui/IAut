const { test, expect } = require('@playwright/test');

// Frontend flows against a mocked kernel API. A live-kernel run lives in the Go e2e job.

const admin = { id: 'u1', name: 'root', displayName: 'Root', role: 'admin', disabled: false, createdAt: '2025-01-01T00:00:00Z' };
const kid = { id: 'u2', name: 'kid', displayName: 'Kid', role: 'user', disabled: false, createdAt: '2025-01-02T00:00:00Z' };

const APP_ORIGIN = 'http://127.0.0.1:4300';
const HOME = 'http://home.test:8080';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS' };

/**
 * Minimal in-memory kernel. Options: setup (needs first-run), delay (ms) for every response, user.
 * standalone: the app origin is NOT a kernel (like `npm start` or the future app); the kernel lives at HOME.
 */
async function mockKernel(page, { setup = false, delay = 0, user = admin, standalone = false } = {}) {
  const state = { setup, users: [admin, kid], zones: [{ id: 'z1', name: 'Kitchen' }], logins: 0, putGrants: null,
    devices: [
      { key: 'dummy/lamp', driverId: 'dummy', id: 'lamp', name: 'Desk lamp', online: true, zoneId: 'z1', canControl: true, ios: [
        { id: 'switch', name: 'Power', type: 'toggle', value: 'off', writable: true },
        { id: 'level', name: 'Brightness', type: 'slider', value: '10', ranges: ['0', '100'], writable: true },
        { id: 'lux', name: 'Light', type: 'int', value: '42', writable: false }] },
      { key: 'dummy/fan', driverId: 'dummy', id: 'fan', name: 'Fan', online: false, canControl: true, ios: [{ id: 'power', type: 'toggle', value: 'off', writable: true }] },
    ],
    ai: { mode: 'disabled', autonomy: 'query', local: { endpoint: '', model: '' }, provider: { name: '', endpoint: '', model: '', hasKey: false }, localConfigured: false, connected: false },
    aiSaved: [], chats: [],
    remote: { provider: 'none', mode: 'named', hostname: '', hasToken: false, status: { provider: 'none', state: 'off' }, viaTunnel: false },
    remoteSaved: [], remoteNext: null,
    rules: [], saved: [], dry: null, commands: [], commandStatus: 200, commandDelay: 0, events: '' };
  const send = async (route, status, json) => {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    await route.fulfill({ status, json, headers: cors });
  };
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (standalone && new URL(req.url()).origin === APP_ORIGIN) {
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html></html>' });
    }
    const path = new URL(req.url()).pathname.replace('/api/v1', '');
    const m = req.method();
    const authed = (req.headers()['authorization'] || '') === 'Bearer iaut_token';
    const body = req.postDataJSON?.() ?? null;

    if (path === '/system') return send(route, 200, { id: 'sys-home', name: 'Beach House' });
    if (path === '/setup' && m === 'GET') return send(route, 200, { needsSetup: state.setup });
    if (path === '/setup' && m === 'POST') {
      state.setup = false;
      return send(route, 201, admin);
    }
    if (path === '/auth/login') {
      state.logins++;
      if (body.password !== 'password1') return send(route, 401, { error: 'invalid credentials' });
      return send(route, 200, { token: 'iaut_token', user });
    }
    if (!authed) return send(route, 401, { error: 'authentication required' });
    if (path === '/me') return send(route, 200, { user, grants: [] });
    if (path === '/auth/logout') return send(route, 204, null);
    if (path === '/drivers') return send(route, 200, [{ id: 'dummy', state: 'ready', restarts: 0, name: 'Dummy', version: '1.0.0' }, { id: 'cam', state: 'broken', restarts: 3, lastError: 'boom' }]);
    if (path === '/devices' && m === 'GET') return send(route, 200, state.devices);
    if (path === '/events') return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: ': connected\n\n' + state.events });
    if (path.startsWith('/devices/') && path.endsWith('/commands') && m === 'POST') {
      if (state.commandDelay) await new Promise((r) => setTimeout(r, state.commandDelay));
      state.commands.push({ path, ...body });
      return send(route, state.commandStatus, state.commandStatus === 200 ? { status: 'ok' } : { error: 'driver said no' });
    }
    if (path.startsWith('/devices/') && path.endsWith('/zone') && m === 'PUT') {
      state.zonePut = { path, ...body };
      return send(route, 204, null);
    }
    if (path === '/zones' && m === 'GET') return send(route, 200, state.zones);
    if (path === '/zones' && m === 'POST') {
      const z = { id: 'z' + (state.zones.length + 1), name: body.name };
      state.zones.push(z);
      return send(route, 201, z);
    }
    if (user.role !== 'admin') return send(route, 403, { error: 'admin only' });
    if (path === '/users' && m === 'GET') return send(route, 200, state.users);
    if (path === '/users' && m === 'POST') {
      const u = { id: 'u' + (state.users.length + 1), name: body.name, displayName: body.displayName || body.name, role: body.role, disabled: false, createdAt: '2025-02-01T00:00:00Z' };
      state.users.push(u);
      return send(route, 201, u);
    }
    if (path === '/users/u2/grants' && m === 'GET') return send(route, 200, [{ scope: 'device', scopeId: 'd1', level: 'read' }]);
    if (path === '/users/u2/grants' && m === 'PUT') {
      state.putGrants = body;
      return send(route, 200, body);
    }
    if (path === '/ai/config' && m === 'GET') return send(route, 200, state.ai);
    if (path === '/ai/config' && m === 'PUT') {
      state.aiSaved.push(body);
      if (body.mode === 'local' && !/^https?:\/\//.test(body.local.endpoint)) return send(route, 400, { error: 'local endpoint: must be an http(s) URL' });
      state.ai = { mode: body.mode, autonomy: body.autonomy, local: body.local,
        provider: { name: body.provider.name, endpoint: body.provider.endpoint, model: body.provider.model, hasKey: !!body.provider.apiKey },
        localConfigured: (body.mode === 'local' || body.mode === 'local_proxy') && !!body.local.endpoint, connected: false };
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
    if (path === '/ai/chat') { state.chats.push(body.message); return send(route, 200, { noop: true, reply: '' }); }
    if (path === '/rules' && m === 'GET') return send(route, 200, state.rules);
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
    if (path === '/drivers') return route.fulfill({ status: 200, headers: cors, json: [{ id: 'sprinkler', state: 'ready', restarts: 0, name: 'Sprinkler', version: '1.0.0' }] });
    return route.fulfill({ status: 404, headers: cors, json: { error: 'not found' } });
  });
}

/** On phones the sidebar is a drawer behind the menu button. */
async function openSidebar(page) {
  const menu = page.locator('button.show-xs-only');
  if ((await menu.isVisible()) && !(await page.getByTestId('switch-environment').isVisible())) await menu.click();
}

async function toDrivers(page) {
  await openSidebar(page);
  await page.locator('a[href="/drivers"]').first().click();
}

async function login(page, name = 'root', password = 'password1') {
  await page.goto('/login');
  await page.getByTestId('login-name').fill(name);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
  // Wait for the sign-in to finish so later navigations see the stored session.
  await expect(page.getByTestId('login-submit')).toHaveCount(0, { timeout: 8000 }).catch(() => {});
}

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
  expect(state.putGrants).toEqual([
    { scope: 'zone', scopeId: 'z1', level: 'control' },
    { scope: 'device', scopeId: 'd1', level: 'read' }, // device grants survive
  ]);
});

test('regular users do not see admin navigation and cannot open /users', async ({ page }) => {
  await mockKernel(page, { user: kid });
  await login(page, 'kid');
  await expect(page).toHaveURL(/\/devices$/);
  await expect(page.locator('a[href="/users"]')).toHaveCount(0);
  await page.goto('/users');
  await expect(page).toHaveURL(/\/devices$/);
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

test('AI tab: AI is optional, modes show the right fields, settings save and chat is a no-op', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/ai');
  await expect(page.getByTestId('ai-mode')).toContainText('Disabled');
  await expect(page.getByTestId('ai-local-endpoint')).toHaveCount(0);
  await expect(page.getByTestId('ai-log')).toContainText('disabled');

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

  await page.getByTestId('ai-message').fill('turn on the lamp');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-log')).toContainText('turn on the lamp');
  await expect(page.getByTestId('ai-log')).toContainText('not connected');
  expect(state.chats).toEqual(['turn on the lamp']);
});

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

test('AI tab is admin only', async ({ page }) => {
  await mockKernel(page, { user: kid });
  await login(page, 'kid');
  await expect(page.locator('a[href="/ai"]')).toHaveCount(0);
  await page.goto('/ai');
  await expect(page).toHaveURL(/\/devices$/);
});

test('rule editor: the AI prompt block appears only with a configured local AI', async ({ page }) => {
  const state = await mockKernel(page);
  await seedSession(page);
  await page.goto('/rules/new');
  await expect(page.getByTestId('add-trigger.time')).toBeVisible();
  await expect(page.getByTestId('add-action.ai')).toHaveCount(0);

  state.ai = { ...state.ai, mode: 'local', localConfigured: true, local: { endpoint: 'http://127.0.0.1:11434', model: '' } };
  await page.goto('/rules/new');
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
  await seedSession(page);
  await page.goto('/remote');
  await expect(page.getByTestId('remote-status')).toContainText('Off');
  await expect(page.getByTestId('remote-local-qr').locator('img')).toBeVisible();
  await expect(page.getByTestId('remote-public-qr')).toHaveCount(0);

  await page.getByTestId('remote-provider').click();
  await page.getByRole('option', { name: 'Cloudflare Tunnel' }).click();
  await expect(page.getByTestId('remote-steps')).toContainText('http://localhost:8080');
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
  await expect(page.getByTestId('remote-public-qr')).toContainText('https://home.example.com');
  await expect(page.getByTestId('remote-public-qr').locator('img')).toHaveAttribute('src', /^data:image\/png/);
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
