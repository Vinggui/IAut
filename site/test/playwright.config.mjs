import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  timeout: 20000,
  fullyParallel: true,
  workers: 6,
  reporter: 'list',
  outputDir: '../test-results',
  webServer: { command: 'node serve.mjs 4401', cwd: new URL('..', import.meta.url).pathname, url: 'http://127.0.0.1:4401/IAut/', reuseExistingServer: false },
  use: { actionTimeout: 6000, baseURL: 'http://127.0.0.1:4401/IAut/', contextOptions: { reducedMotion: 'reduce' }, launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
});
