import { readFileSync } from 'node:fs';
import { expect, test as base } from '@playwright/test';

/** Every test also fails on page errors, missing files and requests to anywhere else. */
const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const problems = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
    page.on('request', (request) => /^(blob|data):/.test(request.url()) || request.url().startsWith(baseURL) || problems.push('outside request: ' + request.url()));
    page.on('response', (response) => response.status() >= 400 && problems.push(`${response.status()} ${response.url()}`));
    await use(page);
    expect(problems.filter((text) => !test.info().annotations.some((note) => note.type === 'expected' && text.includes(note.description)))).toEqual([]);
  },
});
const device = (page, name) => page.locator('app-device-card', { hasText: name });
const ask = async (page, text) => {
  await page.getByTestId('ai-chat-panel').getByRole('textbox').fill(text);
  await page.keyboard.press('Enter');
};

test('front page: story, app views, registry and demo button', async ({ page }) => {
  await page.goto('');
  await expect(page.locator('.stage.ready')).toBeVisible();
  const lamp = page.getByRole('button', { name: 'Ceiling light in the picture' });
  await expect(lamp).toHaveAttribute('aria-pressed', 'true');
  await lamp.click();
  await expect(lamp).toHaveAttribute('aria-pressed', 'false');
  // Devices that move, and the lock: each has its own button.
  for (const [name, on] of [['Ceiling fan', true], ['Irrigation', true], ['Air conditioner', false], ['TV', false], ['Fridge door', false], ['Front door lock', true], ['Garage door', false]]) {
    const button = page.getByRole('button', { name: `${name} in the picture` });
    await expect(button).toHaveAttribute('aria-pressed', String(on));
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', String(!on));
  }
  // The air conditioner is on now, so its slider is there.
  const mode = page.getByRole('slider', { name: 'Air conditioner mode in the picture' });
  await expect(mode).toHaveAttribute('aria-valuetext', 'Cold');
  await mode.press('ArrowRight');
  await expect(mode).toHaveAttribute('aria-valuetext', 'Heat');
  await mode.click({ position: { x: 10, y: 17 } });
  await expect(mode).toHaveAttribute('aria-valuetext', 'Auto');
  await page.locator('.chapter').nth(3).evaluate((chapter) => chapter.scrollIntoView({ block: 'center' }));
  await expect(page.locator('.clock')).toHaveText(/^2[23]:/);

  await page.getByRole('tab', { name: 'Automations' }).click();
  await expect(page.getByRole('tabpanel').getByRole('link', { name: 'Open Automations in the demo' })).toBeVisible();

  await page.getByRole('button', { name: 'By IAut' }).click();
  await expect(page.locator('.registry li:visible')).toHaveCount(2);
  await page.getByRole('button', { name: 'Community' }).click();
  await expect(page.getByText('No community drivers yet')).toBeVisible();

  await expect(page.getByText('Support IAut')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.locator('.bar').getByRole('link', { name: 'Demo' }).click();
  await expect(device(page, 'Thermostat')).toBeVisible();
  await expect(page.locator('#demo-note')).toBeVisible();
});

test('architecture page: examples, languages and links', async ({ page }) => {
  await page.goto('');
  await page.getByRole('link', { name: 'Architecture' }).last().click();
  await expect(page.locator('[data-part=supervisor]')).not.toHaveClass(/on/);
  await page.getByRole('tab', { name: 'A driver crashes' }).click();
  await expect(page.locator('[data-part=supervisor]')).toHaveAttribute('data-steps', '2, 4');
  await expect(page.getByRole('tabpanel', { name: 'A driver crashes' }).getByRole('listitem')).toHaveCount(6);
  await page.getByRole('tab', { name: 'Python' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Python' })).toContainText('class Fan');
  await expect(page.getByRole('tabpanel', { name: 'A driver crashes' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.getByRole('link', { name: 'Driver registry' }).click();
  await expect(page.locator('#registry')).toBeInViewport();
});

test('front page: readable without 3D', async ({ page }) => {
  test.info().annotations.push({ type: 'expected', description: 'house.glb' }, { type: 'expected', description: '404' }, { type: 'expected', description: 'Failed to load resource' });
  await page.route('**/house.glb', (route) => route.fulfill({ status: 404 }));
  await page.goto('');
  await page.locator('.chapter.last').scrollIntoViewIfNeeded();
  await expect(page.locator('.chapter.last h2')).toHaveCSS('color', 'rgb(243, 250, 247)');
});

test('demo: does not offer the local address of its made-up home', async ({ page, baseURL }) => {
  // The app only offers it on a public address, so the site is served as one here.
  test.info().annotations.push({ type: 'expected', description: 'https://demo.example/IAut/' });
  await page.route('https://demo.example/IAut/**', async (route) =>
    route.fulfill({ response: await route.fetch({ url: route.request().url().replace('https://demo.example/IAut/', baseURL) }) }));
  await page.goto('https://demo.example/IAut/demo/');
  await expect(device(page, 'Thermostat')).toBeVisible();
  await expect(page.getByTestId('connection-options')).toHaveCount(0);
});

test('demo: keeps a hosted IAut on the same address signed in', async ({ page }) => {
  await page.goto('');
  await page.evaluate(() => localStorage.setItem('iaut.systems', 'mine'));
  await page.goto('demo/');
  await expect(device(page, 'Thermostat')).toBeVisible();
  await page.goto('');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe('{"iaut.systems":"mine"}');
});

test('demo: AI settings are kept, and a question switches nothing', async ({ page }) => {
  await page.goto('demo/');
  const call = (method, path, body) => page.evaluate(async ([m, p, b]) => (await fetch('/api/v1/' + p, { method: m, body: b && JSON.stringify(b) })).json().catch(() => null), [method, path, body]);
  const chat = (body) => call('POST', 'ai/chat', body);
  const power = async (key, io) => (await call('GET', 'devices')).find((item) => item.key === key).ios.find((item) => item.id === io).value;
  const before = await power('kasa/kitchen-lights', 'power');
  await chat({ message: 'Are the kitchen lights on?' });
  expect(await power('kasa/kitchen-lights', 'power')).toBe(before);

  // Raised to High after the question: the confirmation no longer counts.
  const { confirmation } = await chat({ message: 'Open the garage door' });
  await call('PUT', 'devices/mqtt/garage-door/ai-security', { levels: { open: 3 } });
  expect((await chat({ confirmation })).reply).toContain('never control it');
  expect(await power('mqtt/garage-door', 'open')).toBe('off');

  const config = await call('GET', 'ai/config');
  const saved = await call('PUT', 'ai/config', { ...config, mode: 'external', provider: { name: 'Example', endpoint: 'https://ai.example.com', model: 'm', apiKey: 'not-a-key' } });
  expect(saved.provider).toEqual({ name: 'Example', endpoint: 'https://ai.example.com', model: 'm', hasKey: true });

  // A lock button needs no value.
  const graph = { nodes: [{ id: 'a', type: 'trigger.time', data: { time: '23:00' } }, { id: 'b', type: 'action.command', data: { device: 'zwave/front-door', io: 'lock', value: '' } }], edges: [{ from: 'a', to: 'b' }] };
  expect(await call('POST', 'rules/dry-run', { graph })).toHaveLength(2);
});

test('demo: the visitor stays signed in, and the people stay as they are', async ({ page }) => {
  test.info().annotations.push({ type: 'expected', description: '404' });
  for (const closed of ['login', 'systems']) {
    await page.goto('demo/' + closed);
    await expect(page).toHaveURL(/\/demo\/devices$/);
    await expect(device(page, 'Thermostat')).toBeVisible();
  }
  // A phone has no avatar menu, only the account page.
  if (test.info().project.name === 'desktop') {
    await page.locator('.avatar-button').click();
    await expect(page.getByTestId('menu-sign-out')).toBeDisabled();
  }
  await page.goto('demo/?route=account');
  await expect(page.getByTestId('account-sign-out')).toBeDisabled();
  await page.goto('demo/?route=users');
  await expect(page.getByTestId('users-list').locator('mat-card')).toHaveCount(3);
  await expect(page.getByTestId('user-add-toggle')).toBeDisabled();
  for (const button of await page.getByRole('button', { name: 'Delete' }).all()) await expect(button).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Permissions' }).first()).toBeEnabled();
});

test('demo: devices answer, and rules run', async ({ page }) => {
  await page.goto('demo/');
  const door = device(page, 'Garage door');
  await door.getByRole('switch').click();
  await expect(door).toContainText('opening');
  await expect(door).toContainText('open', { timeout: 5000 });
  await device(page, 'Front door').getByRole('button', { name: 'Unlock' }).click();
  await expect(device(page, 'Front door')).toContainText('unlocked');
  await expect(device(page, 'Front door').getByTestId('io-door')).toHaveText(/\bon\s*$/);
  await page.getByTestId('discover-devices').click();
  await page.getByTestId('discovery-add-kasa/patio').click();
  await page.getByRole('button', { name: /confirm|add device/i }).last().click();
  await page.getByRole('button', { name: 'Close' }).last().click();
  await expect(device(page, 'Patio plug')).toBeVisible();
});

test('demo: the assistant keeps to the safety levels', async ({ page }) => {
  await page.goto('demo/');
  const lamp = device(page, 'Floor lamp').getByRole('switch');
  await expect(lamp).toBeChecked();
  await page.locator('button[aria-controls="global-ai-chat"]').click();
  await ask(page, 'Turn off the floor lamp');
  await expect(lamp).not.toBeChecked();
  await ask(page, 'Open the garage door');
  const garage = device(page, 'Garage door').getByRole('switch');
  await expect(page.getByTestId('ai-pending')).toContainText('Garage door');
  await expect(garage).not.toBeChecked();
  await page.getByTestId('ai-confirm').click();
  await expect(garage).toBeChecked();
  await ask(page, 'Unlock the front door');
  await expect(page.getByTestId('ai-log')).toContainText('I can never control it');
  await expect(device(page, 'Front door')).toContainText('locked');
  await ask(page, 'Turn off all lights every day at 22:30');
  await page.getByTestId('ai-rule-save').click();
  await expect(page.getByTestId('ai-log')).toContainText('Saved as a disabled automation');
});

test('demo: an automation can be tried and saved, also from a deep link', async ({ page }) => {
  // The first answer is the 404 page, which opens the demo at the same place.
  test.info().annotations.push({ type: 'expected', description: '404' });
  await page.goto('demo/rules/r-night');
  await expect(page.getByTestId('rule-name')).toHaveValue('Good night');
  await page.getByTestId('rule-test').click();
  await expect(page.getByTestId('steps')).toContainText('would set mqtt/garage-door.open=off');
  await page.getByTestId('rule-name').fill('Sleep well');
  await page.getByTestId('rule-save').click();
  await expect(page.getByTestId('unsaved')).toHaveCount(0);
});

test('demo: the 3D house shows its rooms and takes a new scan', async ({ page }) => {
  await page.goto('demo/?route=zones');
  await page.getByTestId('house3d-open-scene').click();
  await expect(page.getByTestId('house3d-scene').locator('canvas')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Original scan' })).toBeDisabled();
  await expect(page.getByTestId('house3d-error')).toHaveCount(0);
  await page.getByTestId('house3d-setup').click();
  await expect(page.getByTestId('house3d-media-list')).toContainText('demo-house.glb');
  await page.locator('input[type=file][accept*=".glb"]').setInputFiles({ name: 'my-room.glb', mimeType: 'model/gltf-binary', buffer: readFileSync(new URL('../house/house.glb', import.meta.url)) });
  await expect(page.getByTestId('house3d-media-list')).toContainText('my-room.glb');
});

for (const [route, text] of Object.entries({ services: 'No services', drivers: 'Kasa switches', ai: 'AI settings', remote: 'Connect a device', account: 'Demo Admin', users: 'Weekend guest', rules: 'Light the way' })) {
  test(`demo: ${route} opens`, async ({ page }) => {
    await page.goto('demo/?route=' + route);
    await expect(page.locator('section.page')).toContainText(text);
  });
}
