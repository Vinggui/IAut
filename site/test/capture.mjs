// Renews the pictures on the front page from the built site. Usage: node build.mjs && node test/capture.mjs
import { writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';

const root = new URL('..', import.meta.url).pathname, base = 'http://127.0.0.1:4400/IAut/';
const server = spawn(process.execPath, [root + 'serve.mjs', '4400']);
await new Promise((resolve) => server.stdout.once('data', resolve));
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

async function save(page, file, options = {}) {
  const png = (await page.screenshot(options)).toString('base64');
  const webp = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + source;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL('image/webp', 0.86).split(',')[1];
  }, png);
  writeFileSync(root + 'src/' + file, Buffer.from(webp, 'base64'));
}

const views = {
  devices: ['devices', async () => {}],
  house: ['zones', async (page) => { await page.getByTestId('house3d-open-scene').click(); await page.waitForTimeout(3500); }],
  automations: ['rules/r-night', async () => {}],
  assistant: ['devices', async (page) => {
    await page.locator('button[aria-controls="global-ai-chat"]').click();
    for (const text of ['Turn off the living room lights', 'Open the garage door']) {
      await page.getByTestId('ai-chat-panel').getByRole('textbox').fill(text);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(1500);
    }
  }],
};
const open = (options) => browser.newContext({ colorScheme: 'light', reducedMotion: 'reduce', ...options }).then((context) => context.newPage());
await Promise.all([
  ...Object.entries(views).flatMap(([name, [route, prepare]]) => ['', '-phone'].map(async (size) => {
    const page = await open(size ? { viewport: { width: 390, height: 620 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 });
    await page.goto(`${base}demo/?route=${route}`);
    await page.locator('#demo-note button').click();
    await page.waitForTimeout(1500);
    await prepare(page);
    await save(page, `screens/${name}${size}.webp`);
  })),
  (async () => {
    const page = await open({ viewport: { width: 1440, height: 900 } });
    await page.goto(base);
    await page.locator('.stage.ready').waitFor();
    await page.addStyleTag({ content: '.bar, .copy, .spots, .clock { visibility: hidden }' });
    await page.waitForTimeout(1500);
    await save(page, 'poster.webp');
  })(),
]);
await browser.close();
server.kill();
