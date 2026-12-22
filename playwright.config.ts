import { defineConfig, devices } from '@playwright/test';

const port = 8137;
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 240_000,
  expect: { timeout: 60_000 },
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure', actionTimeout: 30_000, locale: 'en-GB' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  // Tests run against the real build and the real server.
  webServer: { command: 'node dist-server/index.js', env: { PORT: String(port) }, url: `http://127.0.0.1:${port}/healthz`, reuseExistingServer: false },
});
