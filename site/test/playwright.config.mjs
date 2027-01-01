import { defineConfig, devices } from '@playwright/test';

// GitHub's machines draw the 3D house without a graphics card, so they get fewer tests at once and more time.
const slow = !!process.env.CI;

export default defineConfig({
  testDir: '.',
  timeout: slow ? 60000 : 20000,
  fullyParallel: true,
  workers: slow ? 2 : 6,
  expect: { timeout: slow ? 15000 : 5000 },
  reporter: 'list',
  outputDir: '../test-results',
  webServer: { command: 'node serve.mjs 4401', cwd: new URL('..', import.meta.url).pathname, url: 'http://127.0.0.1:4401/IAut/', reuseExistingServer: false },
  use: { actionTimeout: slow ? 20000 : 6000, baseURL: 'http://127.0.0.1:4401/IAut/', contextOptions: { reducedMotion: 'reduce' }, launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
});
