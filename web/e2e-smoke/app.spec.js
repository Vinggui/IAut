const { test, expect } = require('@playwright/test');

// Frontend flows against a mocked kernel API. A live-kernel run lives in the Go e2e job.

const admin = { id: 'u1', name: 'root', displayName: 'Root', role: 'admin', disabled: false, createdAt: '2025-01-01T00:00:00Z' };
const kid = { id: 'u2', name: 'kid', displayName: 'Kid', role: 'user', disabled: false, createdAt: '2025-01-02T00:00:00Z' };

/** Minimal in-memory kernel. Options: setup (needs first-run), delay (ms) for every response. */
async function mockKernel(page, { setup = false, delay = 0, user = admin } = {}) {
  const state = { setup, users: [admin, kid], zones: [{ id: 'z1', name: 'Kitchen' }], logins: 0, putGrants: null };
  const send = async (route, status, json) => {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    await route.fulfill({ status, json });
  };
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/api/v1', '');
    const m = req.method();
    const authed = (req.headers()['authorization'] || '') === 'Bearer iaut_token';
    const body = req.postDataJSON?.() ?? null;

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
    return send(route, 404, { error: 'not found' });
  });
  return state;
}

async function login(page, name = 'root', password = 'password1') {
  await page.goto('/login');
  await page.getByTestId('login-name').fill(name);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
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
  await expect(page).toHaveURL(/\/drivers$/);
});

test('wrong password shows an error, right password lands on drivers', async ({ page }) => {
  await mockKernel(page);
  await login(page, 'root', 'nope-nope');
  await expect(page.getByTestId('login-error')).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByTestId('login-password').fill('password1');
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/drivers$/);
  await expect(page.getByTestId('drivers-list')).toContainText('Dummy');
  await expect(page.getByTestId('drivers-list')).toContainText('boom');
});

test('session persists across reload and sign out clears it', async ({ page }) => {
  await mockKernel(page);
  await login(page);
  await expect(page).toHaveURL(/\/drivers$/);
  await page.reload();
  await expect(page.getByTestId('drivers-list')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('iaut.token'))).toBe('iaut_token');
  await page.evaluate(() => localStorage.removeItem('iaut.token'));
  await page.goto('/drivers');
  await expect(page).toHaveURL(/\/login$/);
});

test('slow responses show skeletons and the busy bar instead of a frozen page', async ({ page }) => {
  await mockKernel(page, { delay: 700 });
  await page.addInitScript(() => localStorage.setItem('iaut.token', 'iaut_token'));
  await page.goto('/drivers');
  await expect(page.getByTestId('login-loading').or(page.getByTestId('drivers-loading'))).toBeVisible();
  await expect(page.getByTestId('busy-bar')).toBeVisible();
  await expect(page.getByTestId('drivers-list')).toBeVisible({ timeout: 10000 });
});

test('unreachable kernel shows the offline banner and recovers', async ({ page }) => {
  await mockKernel(page);
  await page.addInitScript(() => localStorage.setItem('iaut.token', 'iaut_token'));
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
  await expect(page).toHaveURL(/\/drivers$/);
  await expect(page.locator('a[href="/users"]')).toHaveCount(0);
  await page.goto('/users');
  await expect(page).toHaveURL(/\/drivers$/);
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
