import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 8137), mock = port + 1;
// CI uses stand-ins for the local programs. Set CLAUDE_BIN and CODEX_BIN to wrappers around the real ones to test those.
const bin = (name: string) => process.env[`${name.toUpperCase()}_BIN`] ?? resolve(`tests/mocks/fake-${name}.mjs`);
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 240_000,
  expect: { timeout: 60_000 },
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure', actionTimeout: 30_000, locale: 'en-GB' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  // Tests run against the real build and the real server.
  webServer: [
    { command: 'node tests/mocks/serve.ts', env: { PORT: String(mock) }, url: `http://127.0.0.1:${mock}/v1/models`, reuseExistingServer: false },
    {
      command: 'node dist-server/index.js', url: `http://127.0.0.1:${port}/healthz`, reuseExistingServer: false,
      env: { PORT: String(port), ANTHROPIC_API_KEY: 'mock-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${mock}`, OPENAI_API_KEY: '', OPENAI_BASE_URL: `http://127.0.0.1:${mock}/v1`, CLAUDE_BIN: bin('claude'), CODEX_BIN: bin('codex') },
    },
  ],
});
