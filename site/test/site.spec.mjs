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

test('demo: devices answer, and rules run', async ({ page }) => {
  await page.goto('demo/');
  const door = device(page, 'Garage door');
  await door.getByRole('switch').click();
  await expect(door).toContainText('opening');
  await expect(door).toContainText('open', { timeout: 5000 });
  await device(page, 'Front door').getByRole('button', { name: 'Unlock' }).click();
  await expect(device(page, 'Front door')).toContainText('unlocked');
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

test('demo: the 3D house shows its rooms, its scan and a new scan', async ({ page }) => {
  await page.goto('demo/?route=zones');
  await page.getByTestId('house3d-open-scene').click();
  await expect(page.getByTestId('house3d-scene').locator('canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Original scan' }).click();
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
