const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
  testDir: '.',
  testMatch: '*.spec.js',
  timeout: 30000,
  webServer: {
    command: 'node serve.js 4300',
    url: 'http://127.0.0.1:4300',
    reuseExistingServer: true,
  },
  // The service worker would answer requests itself and hide them from page.route mocks.
  use: { baseURL: 'http://127.0.0.1:4300', serviceWorkers: 'block' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
    { name: 'tablet', use: { ...devices['iPad (gen 7)'], browserName: 'chromium' } },
  ],
});
