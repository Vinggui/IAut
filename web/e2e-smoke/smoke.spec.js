const { test, expect } = require('@playwright/test');

// Safety net for every Angular upgrade step: the built app must boot, route and render
// without runtime errors at phone, tablet and desktop sizes.

const errorsByPage = new WeakMap();

test.beforeEach(async ({ page }) => {
  // Anonymous kernel that has already been set up.
  await page.route('**/api/v1/system', (r) => r.fulfill({ json: { id: 'sys-smoke', name: 'Smoke Home' } }));
  await page.route('**/api/v1/setup', (r) => r.fulfill({ json: { needsSetup: false } }));
  const errors = [];
  errorsByPage.set(page, errors);
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
});

// Missing translation files or assets are tolerated; script/runtime errors are not.
const fatal = (page) => errorsByPage.get(page).filter((e) => !/Failed to load resource|404/.test(e));

test('root redirects anonymous users to /login and renders the shell', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator('mat-toolbar')).toBeVisible();
  await expect(page.getByTestId('login-form')).toBeVisible();
  expect(fatal(page)).toEqual([]);
});

test('unknown route ends on the 404 page', async ({ page }) => {
  await page.goto('/does/not/exist');
  await expect(page).toHaveURL(/\/pageNotFound404$/);
  await expect(page.locator('mat-toolbar')).toBeVisible();
  expect(fatal(page)).toEqual([]);
});

test('layout does not overflow horizontally', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByTestId('login-form')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('theme toggle cycles system -> light -> dark and persists', async ({ page }) => {
  await page.goto('/login');
  const settings = page.getByTestId('app-settings');
  if (!await settings.isVisible()) await page.locator('mat-toolbar button').filter({ has: page.locator('mat-icon', { hasText: 'menu' }) }).click();
  await settings.click();
  const html = page.locator('html');
  const toggle = page.getByTestId('theme-toggle');
  await expect(html).not.toHaveClass(/theme-/);
  await toggle.click();
  await expect(html).toHaveClass(/theme-light/);
  await toggle.click();
  await expect(html).toHaveClass(/theme-dark/);
  await page.reload();
  await expect(html).toHaveClass(/theme-dark/);
  const scheme = await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  expect(scheme).toBe('dark');
  expect(fatal(page)).toEqual([]);
});

test('saved language is applied from local JSON files', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('iaut.lang', 'pt'));
  await page.goto('/login');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt');
  await expect(page.getByTestId('login-form')).toContainText('Usuário');
  expect(fatal(page)).toEqual([]);
});
