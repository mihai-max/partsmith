// Starts the packed app like a user would and checks it from outside: node tests/desktop/smoke.mjs <program> [<picture to save>]
// It attaches through Chromium's debugging port, which the app allows only for a profile that is not the user's own.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { chromium } from '@playwright/test';

const [program, picture] = process.argv.slice(2).map((p) => resolve(p));
if (!program || !existsSync(program)) throw new Error('Usage: node tests/desktop/smoke.mjs <program> [<picture to save>]');
const dir = mkdtempSync(join(tmpdir(), 'ps-')), profile = join(dir, 'p'), linux = process.platform === 'linux';
const PORT = 47821;
const log = (s) => console.log(`ok  ${s}`);

// A stand-in for the system's browser notes which links leave the app.
const bin = join(dir, 'bin'), opened = join(dir, 'opened.txt');
mkdirSync(bin);
writeFileSync(join(bin, 'xdg-open'), `#!/bin/sh\necho "$1" >> '${opened}'\n`);
chmodSync(join(bin, 'xdg-open'), 0o755);
const mock = (name) => fileURLToPath(new URL(`../mocks/${name}.mjs`, import.meta.url));
// No test may ever start the real programs.
const env = { ...process.env, CHAT_ENGINES: 'none', CLAUDE_BIN: mock('fake-claude'), CODEX_BIN: mock('fake-codex'), PATH: [bin, process.env.PATH].join(delimiter) };
delete env.PORT;
delete env.SHELL;

const until = async (what, test, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    const v = await test();
    if (v) return v;
  }
  throw new Error(`Waited too long for: ${what}`);
};
const running = new Set();
function run() {
  const p = spawn(program, [`--user-data-dir=${profile}`, '--remote-debugging-port=0'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  p.stderr.on('data', (d) => (err = (err + d).slice(-4000)));
  const ended = new Promise((ok) => p.on('exit', (code, signal) => (running.delete(p), ok({ code, signal, err }))));
  running.add(p);
  return { p, ended };
}
// The page starts in the language of the system, and its layout may change, so any example will do.
const titles = ['en', 'de'].flatMap((l) => Object.values(JSON.parse(readFileSync(new URL(`../../src/i18n/${l}.json`, import.meta.url), 'utf8')).examples).map((e) => e.title));
const examples = new RegExp(titles.filter(Boolean).map((t) => t.replace(/[^\p{L}\p{N} ]/gu, '\\$&')).join('|'));

/** One expression at a time over the debugging port, without the many hooks that Playwright puts in. */
async function inspect(port) {
  const target = await until('the page', async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page' && t.url.startsWith('partsmith:')));
  const ws = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map();
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  ws.onmessage = (m) => { const { id, result } = JSON.parse(m.data); waiting.get(id)?.(result?.result?.value); };
  let id = 0;
  return { close: () => ws.close(), run: (expression) => new Promise((ok) => (waiting.set(++id, ok), ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })))) };
}

async function start() {
  const file = join(profile, 'DevToolsActivePort');
  rmSync(file, { force: true });
  const app = run();
  let over;
  void app.ended.then((e) => (over = e));
  const port = await until('the app to start', () => {
    if (over) throw new Error(`The app ended: ${JSON.stringify(over)}`);
    return existsSync(file) && readFileSync(file, 'utf8').split('\n')[0];
  });
  // Playwright holds every new worker for a moment, and the sandbox's worker sometimes never comes back from that.
  // So the first model is built before Playwright attaches.
  const c = await inspect(port);
  await until('the project', () => c.run('!!window.__partsmith?.project()'));
  if (!(await c.run('window.__partsmith.project().code')))
    await until('an example to click', () => c.run(`(() => { const b = [...document.querySelectorAll('button')].find((b) => ${examples}.test(b.textContent)); b?.click(); return !!b; })()`));
  await until('the model', () => c.run('window.__partsmith.model()?.parts.length > 0'), 120_000);
  c.close();
  const browser = await until('the debugging port', () => chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 8000 }).catch(() => null));
  const page = await until('the window', () => browser.contexts()[0]?.pages().find((p) => p.url().startsWith('partsmith:')));
  page.on('pageerror', (e) => assert.fail(`Error in the page: ${e.message}`));
  const info = await page.evaluate(() => fetch('/app.json').then((r) => r.json()));
  return { ...app, page, info };
}
/** Ends the app and waits until every process of it is gone. */
async function stop({ p, page, ended }) {
  if (process.platform === 'win32') {
    // Windows knows no signal that asks a program to end. A page that closes itself gets no time to save, so wait for that first.
    await sleep(1500);
    await page.evaluate(() => window.close()).catch(() => {});
  } else p.kill('SIGTERM');
  const e = await Promise.race([ended, sleep(15_000)]);
  assert.equal(e?.code, 0, `the app should end by itself, got ${JSON.stringify(e)}`);
  const left = () => process.platform === 'win32'
    ? execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${profile}*' -and $_.Name -notlike 'powershell*' }).ProcessId`]).toString().trim()
    : execFileSync('ps', ['-axww', '-o', 'args']).toString().split('\n').filter((l) => l.includes(profile)).join('\n');
  await until('all processes of the app to end', () => !left(), 10_000);
}
async function client(page, url) {
  const secret = await page.evaluate(() => new Promise((ok, no) => {
    const r = indexedDB.open('partsmith');
    r.onerror = () => no(r.error);
    r.onsuccess = () => (r.result.transaction('settings').objectStore('settings').get('workspace').onsuccess = (e) => (r.result.close(), ok(e.target.result)));
  }));
  const token = `psm_${createHash('sha256').update(`mcp\0${secret}`).digest('base64url')}`;
  const c = new Client({ name: 'smoke-test', version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return c;
}

try {
  let app = await start();
  assert.equal(app.page.url(), 'partsmith://app/');
  assert.equal(app.info.desktop, true);
  assert.equal(app.info.mcp, `http://127.0.0.1:${PORT}/mcp`);
  assert.ok(await app.page.evaluate(() => window.__partsmith.model().parts.length) > 0);
  log(`version ${app.info.version} started on ${app.info.platform}, an example was built in the sandbox`);

  const base = `http://127.0.0.1:${PORT}`;
  for (const [method, path] of [['GET', '/'], ['GET', '/index.html'], ['GET', '/app.json'], ['GET', '/licences.txt'], ['POST', '/chat/engines'], ['POST', '/chat/send'], ['POST', '/bridge/open'], ['GET', '/.well-known/oauth-protected-resource/mcp'], ['POST', '/oauth/register']])
    for (const headers of [{}, { 'x-partsmith-window': 'wrong' }]) assert.equal((await fetch(base + path, { method, headers })).status, 404, `${method} ${path} must not exist for others`);
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/mcp`, { method: 'POST' })).status, 401);
  log('without the window key only /mcp and /healthz answer');

  const ai = await client(app.page, app.info.mcp);
  const write = async (project_name) => {
    const made = await ai.callTool({ name: 'write_model', arguments: { code: 'export default (p, k) => ({ parts: [{ name: "Block", shape: k.box({ size: [21, 22, 23] }) }] })', message: 'Smoke test', project_name, new_project: true } }, { timeout: 120_000 });
    assert.ok(!made.isError, made.content?.[0]?.text);
  };
  await write('Smoke 1');
  const seen = await ai.callTool({ name: 'view_model', arguments: {} }, { timeout: 60_000 });
  assert.ok(seen.content.some((c) => c.type === 'image'), 'view_model should return a picture');
  log('an AI builds a model and gets a picture over MCP');

  const before = app.page.url();
  await app.page.evaluate(() => { for (const u of ['http://partsmith.invalid/', 'file:///etc/passwd', 'partsmith://app/index.html', 'smb://partsmith.invalid/x', 'mailto:a@partsmith.invalid', ...(navigator.platform.startsWith('Linux') ? ['https://partsmith.invalid/yes'] : [])]) window.open(u); });
  await app.page.evaluate(() => { location.href = 'https://partsmith.invalid/no'; });
  await sleep(1500);
  assert.equal(app.page.url(), before);
  assert.equal(app.page.context().pages().length, 1, 'no second window');
  if (linux) assert.equal(readFileSync(opened, 'utf8'), 'https://partsmith.invalid/yes\n');
  assert.equal(await app.page.evaluate(() => fetch('https://example.com/').then(() => 'reached', () => 'blocked')), 'blocked');
  assert.deepEqual(await app.page.evaluate(async () => [typeof require, typeof process, (await navigator.permissions.query({ name: 'camera' })).state, (await navigator.permissions.query({ name: 'geolocation' })).state]), ['undefined', 'undefined', 'denied', 'denied']);
  log('the window stays on the app, only an https link leaves it');

  const second = await Promise.race([run().ended, sleep(20_000)]);
  assert.equal(second?.code, 0, 'a second start should end at once');
  log('a second start hands over to the first');
  if (picture) await app.page.screenshot({ path: picture });
  // Ended at once after a change, which the page has not saved yet.
  await write('Smoke 7319');
  await stop(app);
  await ai.close().catch(() => {});
  log('the app ends with all its processes');

  const thief = createServer().listen(PORT, '127.0.0.1');
  await new Promise((ok) => thief.once('listening', ok));
  app = await start();
  assert.notEqual(app.info.mcp, `${base}/mcp`);
  assert.equal(await app.page.evaluate(() => window.__partsmith.project().name), 'Smoke 7319');
  assert.equal(await app.page.evaluate(() => window.__partsmith.model().parts[0].name), 'Block');
  await (await client(app.page, app.info.mcp)).close();
  log(`with port ${PORT} taken it uses ${app.info.mcp} and still has the project`);
  await stop(app);
  thief.close();
} catch (e) {
  for (const p of running) p.kill();
  console.error(e);
  process.exitCode = 1;
} finally {
  await sleep(500);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
