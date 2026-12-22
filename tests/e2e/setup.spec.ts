import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { mockRegistry, type Shape } from '../mocks/registry';
import { openExample } from './helpers';

// A computer where nothing is installed: a second server with an empty home folder, and a stand-in for npm.
const PORT = 8236, NPM = 8237, URL_ = `http://127.0.0.1:${PORT}`;
test.skip(process.platform === 'win32', 'A script cannot stand in for an .exe file.');

let home = '', server: ChildProcess, npm: Awaited<ReturnType<typeof mockRegistry>>, shape: Shape;
test.beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'partsmith-e2e-'));
  const filler = randomBytes(200_000); // must not shrink when it is packed
  shape = { pause: 10, entries: (all) => [...all, { name: 'package/filler', data: filler }] };
  npm = await mockRegistry(NPM, shape);
  // The short PATH keeps a real installation of the developer out of this.
  server = spawn(process.execPath, [resolve('dist-server/index.js')], { env: { HOME: home, PATH: '/usr/bin:/bin', PORT: String(PORT), PROGRAM_REGISTRY: npm.url }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL_}/healthz`).then((r) => r.ok, () => false)).toBe(true);
});
test.afterEach(async () => {
  if (server.exitCode === null) {
    const gone = once(server, 'exit');
    server.kill();
    await gone;
  }
  npm.server.closeAllConnections();
  await new Promise((ok) => npm.server.close(ok));
  rmSync(home, { recursive: true, force: true });
});

const claude = () => join(home, '.partsmith/programs/claude-code/9.9.1');
const row = (page: Page, name: string) => page.locator('.ways > li', { has: page.getByRole('heading', { name, exact: true }) });
/** Asking npm for the size takes the first byte. Everything else that ends in .tgz is a download. */
const downloads = () => npm.seen.filter((x) => x.endsWith('.tgz'));
const field = (page: Page) => page.getByLabel('Message to the AI');

test('from nothing installed to the first message', async ({ page }) => {
  await page.goto(URL_);
  await openExample(page, 'Phone stand');
  await field(page).fill('Build a cube');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  const r = row(page, 'Claude Code');

  // The question comes first, and "Cancel" there leaves no trace.
  await r.getByRole('button', { name: 'Install' }).click();
  const question = r.getByRole('group', { name: 'Download and install Claude Code?' });
  await expect(question).toContainText('9.9.1');
  await expect(question).toContainText(/Download0\.\d MB/);
  await expect(question).toContainText(/On disk0\.\d MB/);
  await expect(question).toContainText(`127.0.0.1:${NPM}`);
  await expect(question).toContainText(claude());
  await expect(question.getByRole('link', { name: "Anthropic's terms" })).toHaveAttribute('href', 'https://www.anthropic.com/legal/commercial-terms');
  await expect(question.getByRole('button', { name: 'Download and install' })).toBeInViewport();
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toHaveCount(0);
  expect(downloads()).toEqual([]);
  expect(existsSync(join(home, '.partsmith/programs'))).toBe(false);

  // Cancel in the middle of the download.
  shape.pause = 60;
  await r.getByRole('button', { name: 'Install' }).click();
  await question.getByRole('button', { name: 'Download and install' }).click();
  await expect(r.getByRole('progressbar')).toBeVisible();
  await expect(r).toContainText(/0\.\d MB of 0\.\d MB/);
  await r.getByRole('button', { name: 'Cancel' }).click();
  await expect(r).toContainText('Cancelled. Nothing was installed.');
  expect(existsSync(claude())).toBe(false);

  // A reload in the middle finds the running download again.
  shape.pause = 30;
  await r.getByRole('button', { name: 'Install' }).click();
  await question.getByRole('button', { name: 'Download and install' }).click();
  await expect(r.getByRole('progressbar')).toBeVisible();
  await page.reload();
  await expect(r.getByRole('progressbar')).toBeVisible();
  await expect(r).toContainText('Claude Code is installed but not signed in.');
  await expect(r).toContainText('Partsmith never asks for a password, code or key here.');

  // A sign-in that never comes back can be stopped.
  writeFileSync(join(claude(), 'LOGIN'), 'wait');
  await r.getByRole('button', { name: 'Sign in with a Claude subscription' }).click();
  await expect(r).toContainText('Waiting for your sign-in');
  await expect(r.locator('input, textarea')).toHaveCount(0);
  await r.getByRole('button', { name: 'Cancel' }).click();
  await expect(r).toContainText('Cancelled.');
  writeFileSync(join(claude(), 'LOGIN'), 'fail');
  await r.getByRole('button', { name: 'Sign in with a Console account' }).click();
  await expect(r.getByRole('alert')).toContainText('The sign-in to Claude Code did not work. Try again.');
  await expect(r.getByRole('alert')).not.toContainText('someone@example.org');
  rmSync(join(claude(), 'LOGIN'));

  await r.getByRole('button', { name: 'Sign in with a Console account' }).click();
  await expect(page.getByLabel('AI and model')).toHaveValue('claude-code|default');
  await expect(field(page)).toBeFocused();
  await field(page).fill('Build a cube');
  await page.keyboard.press('Enter');
  await expect(page.locator('.msg.ai').last()).toContainText('cube of 30 mm', { timeout: 90_000 });
});

test('a changed download is refused, and the next try can work', async ({ page }) => {
  shape.served = (tgz) => { const b = Buffer.from(tgz); b[b.length - 1000] ^= 1; return b; };
  await page.goto(URL_);
  await openExample(page, 'Phone stand');
  const r = row(page, 'Claude Code');
  const install = async () => {
    await r.getByRole('button', { name: 'Install' }).click();
    await r.getByRole('button', { name: 'Download and install' }).click();
  };
  await install();
  await expect(r.getByRole('alert')).toContainText('does not match the checksum, so nothing was installed');
  expect(existsSync(claude())).toBe(false);
  delete shape.served;
  await install();
  await expect(r).toContainText('installed but not signed in');
  await expect(r.getByRole('alert')).toHaveCount(0);
  // Without npm nothing can be offered.
  npm.server.closeAllConnections();
  await new Promise((ok) => npm.server.close(ok));
  await row(page, 'Codex').getByRole('button', { name: 'Install' }).click();
  await expect(row(page, 'Codex').getByRole('alert')).toContainText('npm could not be reached.');
  npm = await mockRegistry(NPM, shape);
});

test.describe('in German', () => {
  test.use({ locale: 'de-DE' });
  test('Codex: install, sign in, sign out and remove', async ({ page }) => {
    await page.goto(URL_);
    await page.getByRole('button', { name: 'Einstellungen', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Einstellungen' }), r = dialog.locator('.ways > li', { has: page.getByRole('heading', { name: 'Codex', exact: true }) });
    await r.getByRole('button', { name: 'Installieren' }).click();
    await expect(r).toContainText('Codex herunterladen und installieren?');
    await expect(r).toContainText(/Download0,\d MB/);
    await expect(r.getByRole('link', { name: 'Bedingungen von OpenAI' })).toHaveAttribute('href', 'https://openai.com/policies/');
    await r.getByRole('button', { name: 'Herunterladen und installieren' }).click();
    await r.getByRole('button', { name: 'Mit ChatGPT anmelden' }).click();
    const again = r.getByRole('link', { name: 'Seite noch einmal öffnen' });
    await expect(again).toHaveAttribute('href', /^https:\/\/auth\.openai\.com\//);
    await expect(r).toContainText('Bereit');
    await expect(r).toContainText('Version 0.990.0, ChatGPT-Abo');
    await expect(r).toContainText('Antwortet im Chat');
    await r.getByRole('button', { name: 'Nach Update suchen' }).click();
    await expect(r).toContainText('Das ist die aktuelle Version von Codex.');
    await r.getByRole('button', { name: 'Abmelden' }).click();
    await expect(r).toContainText('Das gilt für den ganzen Computer');
    await r.getByRole('button', { name: 'Abmelden' }).click();
    await expect(r).toContainText('installiert, aber nicht angemeldet');
    await r.getByRole('button', { name: 'Entfernen' }).click();
    await r.getByRole('button', { name: 'Entfernen' }).click();
    await expect(r.getByRole('button', { name: 'Installieren' })).toBeVisible();
    expect(existsSync(join(home, '.partsmith/programs/codex/0.990.0'))).toBe(false);
  });
});
