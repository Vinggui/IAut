// Regenerates the PWA icons (web/public/icons) from the IAUT logo: white logo on the brand blue,
// kept inside the central 80% so the same image also works as a maskable icon.
// Run from web/e2e-smoke: node make-icons.js
const { chromium } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const SIZES = [72, 96, 128, 144, 152, 192, 384, 512];
const svg = fs.readFileSync(path.join(__dirname, '../src/assets/iaut-logos/logo-IAUT-small-white.svg'), 'utf8');
const out = path.join(__dirname, '../public/icons');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const size of SIZES) {
    await page.setViewportSize({ width: size, height: size });
    const uri = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
    await page.setContent(`<html><body style="margin:0;width:${size}px;height:${size}px;background:#0b57d0;display:flex;align-items:center;justify-content:center">
      <img src="${uri}" style="width:${Math.round(size * 0.62)}px;height:auto"></body></html>`);
    await page.locator('img').evaluate((img) => img.decode());
    await page.screenshot({ path: path.join(out, `icon-${size}x${size}.png`), clip: { x: 0, y: 0, width: size, height: size } });
  }
  await browser.close();
})();
