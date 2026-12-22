import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readChatConfig } from '../../server/chat/index.ts';
import { findProgram, managedProgram, platform, VENDORS, which, type LocalId } from '../../server/chat/programs.ts';
import { unpack, type Found } from '../../server/chat/registry.ts';
import { pageIn, Setup, type Job, type SetupConfig } from '../../server/chat/setup.ts';
import { commandText, openText, script, windowsStart } from '../../server/chat/terminal.ts';
import { cleanOutput, type LocalEngine } from '../../server/chat/types.ts';
import { safePath, untar } from '../../server/chat/untar.ts';
import { readConfig } from '../../server/env.ts';
import { createApp } from '../../server/index.ts';
import { header, mockRegistry, tar, type Entry, type Shape } from '../mocks/registry.ts';

// On Windows and macOS this would open a real editor on the computer that runs the tests.
vi.mock('../../server/chat/terminal.ts', async (original) => ({ ...(await original<object>()), openText: vi.fn(async () => false) }));

const SECRET = `pst_${'s'.repeat(43)}`, OTHER = `pst_${'o'.repeat(43)}`;
const posix = process.platform !== 'win32';
const kept = { ...process.env };
const open: { server: Server; close?: () => void }[] = [];
let dir: string, user: string, home: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'ps-setup-')));
  writeFileSync(join(dir, 'index.html'), '<!doctype html>');
  writeFileSync(join(dir, 'sandbox.html'), `<meta http-equiv="Content-Security-Policy" content="default-src 'none'">`);
});
beforeEach(() => {
  user = mkdtempSync(join(dir, 'user-'));
  home = join(user, '.partsmith');
  // Tests must never find, start or sign out the real programs of the person who runs them.
  Object.assign(process.env, { HOME: user, PATH: '/usr/bin:/bin' });
  for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'HTTP_PROXY', 'http_proxy']) delete process.env[k];
});
afterEach(() => { for (const o of open.splice(0)) o.close?.(), o.server.closeAllConnections(), o.server.close(); });
afterAll(() => {
  for (const k of Object.keys(process.env)) if (!(k in kept)) delete process.env[k];
  Object.assign(process.env, kept);
  rmSync(dir, { recursive: true, force: true });
});

const until = async (ok: () => unknown, ms = 10_000) => { for (const end = Date.now() + ms; !(await ok()) && Date.now() < end;) await new Promise((r) => setTimeout(r, 25)); return !!(await ok()); };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function start(shape: Shape = {}, env: Record<string, string> = {}, setup: Partial<SetupConfig> = {}) {
  const npm = await mockRegistry(0, shape);
  open.push({ server: npm.server });
  const cfg = readConfig({ PORT: '0', ...env });
  const base = readChatConfig({ HOME: user, USERPROFILE: user, CHAT_ENGINES: 'claude-code,codex', PROGRAM_REGISTRY: npm.url, ...env }, cfg);
  const app = createApp(cfg, dir, { ...base, setup: { ...base.setup, pollMs: 100, ...setup } });
  open.push({ server: app.server, close: () => app.chat.close() });
  await new Promise<void>((ok) => app.server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(app.server.address() as any).port}`;
  const post = async (path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> => {
    const r = await fetch(`${url}/chat/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}`, ...headers }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const job = async (engine: LocalId, headers = {}): Promise<Job> => (await post('setup/state', {}, headers)).body.jobs.find((j: Job) => j.engine === engine);
  const ended = async (engine: LocalId) => { let j!: Job; await until(async () => /^(done|failed|cancelled)$/.test((j = await job(engine))?.phase)); return j; };
  const info = async (engine: LocalId) => (await post('engines')).body.engines.find((e: any) => e.id === engine);
  const install = async (engine: LocalId) => {
    const offer = (await post('setup/offer', { engine })).body;
    expect((await post('setup/start', { engine, action: 'install', version: offer.version })).status).toBe(202);
    return ended(engine);
  };
  return { url, post, job, ended, info, install, npm, chat: app.chat };
}
const folder = (id: LocalId) => join(home, 'programs', id);
const beside = (id: LocalId, version: string) => join(folder(id), version, ...VENDORS[id].entry(platform()!).slice(0, -1));
/** Nothing left of an installation. */
const empty = (id: LocalId) => expect(existsSync(folder(id)) ? readdirSync(folder(id)) : []).toEqual([]);
/** A program the user has installed, as the only one on PATH. */
function installed(name: 'claude' | 'codex', files: Record<string, string> = {}): string {
  const bin = mkdtempSync(join(dir, 'bin-'));
  copyFileSync(resolve(`tests/mocks/fake-${name}.mjs`), join(bin, `${name}.mjs`));
  chmodSync(join(bin, `${name}.mjs`), 0o755);
  for (const [k, v] of Object.entries(files)) writeFileSync(join(bin, k), v);
  return bin;
}

describe.runIf(posix)('installing', () => {
  for (const [id, version, account] of [['claude-code', '9.9.1', 'max'], ['codex', '0.990.0', 'chatgpt']] as const)
    it(`${id}: from nothing to ready and back`, async () => {
      const s = await start();
      const none = await s.info(id);
      expect(none.managed).toBeUndefined();
      if (!which(VENDORS[id].name)) expect(none).toMatchObject({ ready: false, problem: 'not-installed' });

      const { status, body: offer } = await s.post('setup/offer', { engine: id });
      expect(status).toBe(200);
      expect(offer).toEqual({ engine: id, version, package: expect.stringContaining(`@${version}`), host: new URL(s.npm.url).host, downloadBytes: expect.any(Number), unpackedBytes: expect.any(Number), folder: join(folder(id), version) });
      expect(offer.package).toContain(VENDORS[id].pkg);
      // So far only descriptions and the first byte, which tells the size.
      expect(s.npm.seen.filter((x) => x.includes('.tgz'))).toEqual([expect.stringContaining('bytes=0-0')]);
      expect(existsSync(folder(id))).toBe(false);

      const begun = await s.post('setup/start', { engine: id, action: 'install', version });
      expect(begun).toMatchObject({ status: 202, body: { job: { engine: id, action: 'install', phase: 'download', total: offer.downloadBytes } } });
      expect(await s.ended(id)).toEqual({ engine: id, action: 'install', phase: 'done', received: offer.downloadBytes, total: offer.downloadBytes });
      expect(readdirSync(folder(id)).sort()).toEqual([version, 'current']);
      for (const d of [home, join(home, 'programs'), folder(id), join(folder(id), version)]) expect(lstatSync(d).mode & 0o777).toBe(0o700);
      expect(lstatSync(join(beside(id, version), VENDORS[id].name)).mode & 0o777).toBe(0o700);
      expect(lstatSync(join(beside(id, version), 'VERSION')).mode & 0o777).toBe(0o600);
      expect(await s.info(id)).toMatchObject({ ready: false, problem: 'signin', version, managed: true });

      expect((await s.post('setup/start', { engine: id, action: 'signin' })).body.job).toMatchObject({ action: 'signin', phase: 'waiting' });
      if (id === 'codex') {
        expect(await until(async () => (await s.job(id)).url)).toBe(true);
        expect((await s.job(id)).url).toMatch(/^https:\/\/auth\.openai\.com\/oauth\/authorize\?/);
        expect((await s.job(id, { Authorization: `Bearer ${OTHER}` })).url).toBeUndefined();
      }
      expect(await s.ended(id)).toEqual({ engine: id, action: 'signin', phase: 'done' });
      const ready = await s.info(id);
      expect(ready).toMatchObject({ ready: true, version, managed: true, account });
      expect(JSON.stringify(ready)).not.toContain('@');
      // Our copy is locked down like any other.
      await s.post('send', { chat: 'chat-one', engine: id, model: 'default', text: 'Hi' }).catch(() => {});
      const { args, env } = JSON.parse(readFileSync(join(beside(id, version), 'last.json'), 'utf8'));
      if (id === 'codex') expect(args.join(' ')).toContain('--disable shell_tool');
      else expect([args[args.indexOf('--tools') + 1], env]).toEqual(['', expect.arrayContaining(['CLAUDE_CODE_DISABLE_ATTACHMENTS', 'DISABLE_UPDATES'])]);

      await s.post('setup/start', { engine: id, action: 'signout' });
      expect((await s.ended(id)).phase).toBe('done');
      expect(await s.info(id)).toMatchObject({ ready: false, problem: 'signin' });
      await s.post('setup/start', { engine: id, action: 'remove' });
      expect((await s.ended(id)).phase).toBe('done');
      empty(id);
      expect((await s.info(id)).managed).toBeUndefined();
      await s.post('setup/start', { engine: id, action: 'remove' });
      expect(await s.ended(id)).toMatchObject({ phase: 'failed', problem: 'engine' });
    });

  it('replaces an older version only when the new one starts', async () => {
    const shape: Shape = { version: { 'claude-code': '9.9.1' } }, s = await start(shape);
    await s.install('claude-code');
    shape.version = { 'claude-code': '9.9.2' };
    shape.entries = (all) => [{ ...all[0], data: '#!/bin/sh\necho Illegal instruction >&2; exit 132\n' }, ...all.slice(1)];
    expect(await s.install('claude-code')).toMatchObject({ phase: 'failed', problem: 'engine' });
    expect(readdirSync(folder('claude-code')).sort()).toEqual(['9.9.1', 'current']);
    expect(await s.info('claude-code')).toMatchObject({ version: '9.9.1', managed: true });
    shape.entries = undefined;
    expect((await s.install('claude-code')).phase).toBe('done');
    expect(readdirSync(folder('claude-code')).sort()).toEqual(['9.9.2', 'current']);
    expect(await s.info('claude-code')).toMatchObject({ version: '9.9.2', managed: true });
    // The same version again is a repair.
    rmSync(join(beside('claude-code', '9.9.2'), 'VERSION'));
    expect((await s.install('claude-code')).phase).toBe('done');
    expect(existsSync(join(beside('claude-code', '9.9.2'), 'VERSION'))).toBe(true);
  });
  it('keeps nothing of a file with the wrong checksum, of a longer one or of a shorter one', async () => {
    for (const served of [(b: Buffer) => Buffer.concat([b.subarray(0, -1), Buffer.from([b.at(-1)! ^ 1])]), (b: Buffer) => Buffer.concat([b, Buffer.alloc(200_000)]), (b: Buffer) => b.subarray(0, 500)]) {
      const s = await start({ served });
      expect(await s.install('claude-code')).toMatchObject({ phase: 'failed', problem: 'integrity' });
      empty('claude-code');
      expect((await s.info('claude-code')).managed).toBeUndefined();
    }
  });
  it('refuses an answer that cannot be checked or that leads to another host', async () => {
    const evil = await mockRegistry();
    open.push({ server: evil.server });
    for (const dist of [
      (d: any) => ({ ...d, tarball: d.tarball.replace(/^http:\/\/[^/]+/, evil.url) }), (d: any) => ({ ...d, tarball: 'file:///etc/passwd' }), (d: any) => ({ ...d, tarball: d.tarball.replace('http://', 'http://x@') }),
      (d: any) => ({ ...d, integrity: undefined }), (d: any) => ({ ...d, integrity: 'sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk=' }), (d: any) => ({ ...d, unpackedSize: undefined }), (d: any) => ({ ...d, unpackedSize: 1e12 }),
    ]) {
      const s = await start({ dist });
      expect(await s.post('setup/offer', { engine: 'claude-code' })).toEqual({ status: 502, body: { error: 'network' } });
    }
    expect(evil.seen).toEqual([]);
    for (const version of ['../../x', '1.2.3/../..', '1.2.3-a/b', '', '1']) {
      const s = await start({ version: { codex: version } });
      expect((await s.post('setup/offer', { engine: 'codex' })).body, version).toEqual({ error: 'network' });
    }
    expect((await (await start({}, { PROGRAM_REGISTRY: 'http://127.0.0.1:1' })).post('setup/offer', { engine: 'codex' })).body).toEqual({ error: 'network' });
    expect(() => readChatConfig({ PROGRAM_REGISTRY: 'http://npm.example.org' }, { host: '127.0.0.1' })).toThrow('https');
  });
  it('writes nothing outside its folder, whatever the package says', async () => {
    const outside = join(dir, 'outside');
    const s = await start({ entries: (all) => [...all, { name: 'package/../../../../outside', data: 'x' }] });
    expect(await s.install('claude-code')).toMatchObject({ phase: 'failed', problem: 'integrity' });
    const link = await start({ entries: (all) => [{ name: 'package/way', type: '2', link: dir }, { name: 'package/way/outside', data: 'x' }, ...all] });
    expect(await link.install('codex')).toMatchObject({ phase: 'failed', problem: 'integrity' });
    expect(existsSync(outside)).toBe(false);
    empty('claude-code');
    empty('codex');
  });
  it('can be cancelled during the download, and started again', async () => {
    const shape: Shape = { pause: 100 }, s = await start(shape), { version } = (await s.post('setup/offer', { engine: 'codex' })).body;
    await s.post('setup/start', { engine: 'codex', action: 'install', version });
    expect(await until(async () => (await s.job('codex')).received! > 0)).toBe(true);
    expect(readdirSync(folder('codex'))).toHaveLength(1);
    expect(await s.post('setup/start', { engine: 'codex', action: 'install', version })).toEqual({ status: 409, body: { error: 'busy' } });
    expect((await s.post('setup/terminal', { engine: 'codex' })).status).toBe(404);
    expect(await s.post('setup/cancel', { engine: 'codex' })).toEqual({ status: 200, body: {} });
    expect((await s.job('codex')).phase).toBe('cancelled');
    empty('codex');
    shape.pause = 0;
    await s.post('setup/start', { engine: 'codex', action: 'install', version });
    expect((await s.ended('codex')).phase).toBe('done');
  });
  it('leaves nothing behind when the server stops, and tidies up after a crash', async () => {
    const s = await start({ pause: 100 }), { version } = (await s.post('setup/offer', { engine: 'codex' })).body;
    await s.post('setup/start', { engine: 'codex', action: 'install', version });
    await until(async () => (await s.job('codex')).received! > 0);
    s.chat.close();
    empty('codex');
    mkdirSync(join(folder('codex'), '.tmp-crash', 'package'), { recursive: true });
    mkdirSync(join(folder('codex'), '.tmp-other'));
    utimesSync(join(folder('codex'), '.tmp-crash'), 1e9, 1e9);
    expect((await (await start()).install('codex')).phase).toBe('done');
    expect(readdirSync(folder('codex')).sort()).toEqual(['.tmp-other', '0.990.0', 'current']);
  });
  it('waits while another Partsmith changes the same folder, and removes what a crash has left', async () => {
    const s = await start(), base = folder('codex'), { version } = (await s.post('setup/offer', { engine: 'codex' })).body, lock = join(base, '.lock');
    for (const d of [lock, join(base, '.tmp-crash')]) mkdirSync(d, { recursive: true });
    await s.post('setup/start', { engine: 'codex', action: 'install', version });
    await until(async () => (await s.job('codex')).phase === 'unpack');
    await new Promise((ok) => setTimeout(ok, 1000));
    expect([(await s.job('codex')).phase, existsSync(join(base, version))]).toEqual(['unpack', false]);
    await s.post('setup/cancel', { engine: 'codex' });
    expect((await s.job('codex')).phase).toBe('cancelled');
    expect(readdirSync(base).sort()).toEqual(['.lock', '.tmp-crash']);
    // Its owner has crashed.
    utimesSync(lock, 1e9, 1e9);
    expect((await s.install('codex')).phase).toBe('done');
    expect(readdirSync(base).sort()).toEqual(['.tmp-crash', version, 'current']);
    utimesSync(join(base, '.tmp-crash'), 1e9, 1e9);
    await s.post('setup/start', { engine: 'codex', action: 'remove' });
    expect((await s.ended('codex')).phase).toBe('done');
    empty('codex');
  });
  it('runs nothing in a folder that a link leads to', async () => {
    const elsewhere = mkdtempSync(join(dir, 'elsewhere-')), s = await start({}, { CLAUDE_BIN: join(installed('claude'), 'claude.mjs') });
    mkdirSync(home);
    symlinkSync(elsewhere, join(home, 'chat'));
    expect(await s.info('claude-code')).toMatchObject({ ready: false, problem: 'engine' });
  });
  it('gives up when nothing arrives any more', async () => {
    const s = await start({ pause: 3000 }, {}, { stallMs: 300 });
    expect(await s.install('claude-code')).toMatchObject({ phase: 'failed', problem: 'timeout' });
    empty('claude-code');
  });
  it('installs only what it has offered', async () => {
    const s = await start(), go = (version?: string) => s.post('setup/start', { engine: 'claude-code', action: 'install', version });
    expect(await go('9.9.1')).toEqual({ status: 400, body: { error: 'offer' } });
    await s.post('setup/offer', { engine: 'codex' });
    await s.post('setup/offer', { engine: 'claude-code' });
    for (const v of [undefined, '9.9.0', '0.990.0', 'latest', '../x']) expect((await go(v)).status, v).toBe(400);
    expect(s.npm.seen.some((x) => x.endsWith('.tgz'))).toBe(false);
    // A program named in the settings wins, so another one would be of no use.
    const fixed = await start({}, { CLAUDE_BIN: join(installed('claude'), 'claude.mjs') });
    expect((await fixed.post('setup/offer', { engine: 'claude-code' })).body).toEqual({ error: 'unsupported' });
  });
  it('does not follow links planted in its folder', async () => {
    const elsewhere = mkdtempSync(join(dir, 'elsewhere-'));
    mkdirSync(home);
    symlinkSync(elsewhere, join(home, 'programs'));
    const s = await start();
    expect(await s.install('claude-code')).toMatchObject({ phase: 'failed', problem: 'engine' });
    expect(readdirSync(elsewhere)).toEqual([]);

    // Neither to find a program, nor when somebody else could have written it.
    rmSync(join(home, 'programs'));
    expect((await s.install('claude-code')).phase).toBe('done');
    expect(managedProgram('claude-code', home)).toBeDefined();
    writeFileSync(join(folder('claude-code'), 'current'), '../../../elsewhere');
    expect(managedProgram('claude-code', home)).toBeUndefined();
    writeFileSync(join(folder('claude-code'), 'current'), '9.9.1');
    const file = join(folder('claude-code'), '9.9.1', 'claude');
    chmodSync(file, 0o777);
    expect(managedProgram('claude-code', home)).toBeUndefined();
    rmSync(file);
    symlinkSync(resolve('tests/mocks/fake-claude.mjs'), file);
    expect(managedProgram('claude-code', home)).toBeUndefined();
  });
  const [major, minor] = process.versions.node.split('.').map(Number);
  it.runIf(major > 24 || (major === 24 && minor >= 5) || (major === 22 && minor >= 21))('uses the proxy from the environment', async () => {
    const s = await start(), through: string[] = [];
    const proxy = createServer((q, r) => {
      through.push(q.url!);
      const u = new URL(q.url!);
      request({ host: u.hostname, port: u.port, path: u.pathname, headers: q.headers }, (a) => a.pipe(r.writeHead(a.statusCode!, a.headers))).end();
    });
    open.push({ server: proxy });
    await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', ok));
    Object.assign(process.env, { HTTP_PROXY: `http://127.0.0.1:${(proxy.address() as any).port}`, NO_PROXY: '', no_proxy: '' });
    expect((await s.post('setup/offer', { engine: 'codex' })).status).toBe(200);
    expect(through[0]).toBe(`${s.npm.url}/@openai/codex/latest`);
  });
});

describe('packages', () => {
  const read = async (entries: Entry[] | Buffer, most = 1e6) => {
    const into = mkdtempSync(join(dir, 'tar-')), data = Buffer.isBuffer(entries) ? entries : tar(entries);
    // In small pieces, as they come from the network.
    await untar((async function* () { for (let i = 0; i < data.length; i += 700) yield data.subarray(i, i + 700); })(), into, most);
    return into;
  };
  it('unpacks files, folders and long paths', async () => {
    const long = `package/${'folder-with-a-long-name/'.repeat(5)}file.txt`, pax = `package/${'x'.repeat(150)}/ü.txt`;
    const record = (s: string) => { let n = Buffer.byteLength(s) + 3; n = Buffer.byteLength(`${n} ${s}\n`); return `${n} ${s}\n`; };
    const into = await read([
      { name: 'package/', type: '5' }, { name: 'package/bin/tool', data: 'a'.repeat(3000), mode: 0o755 }, { name: 'package/lib/a.so.1', data: 'b', mode: 0o755 }, { name: 'package/empty' },
      { name: long, data: 'long' }, { name: 'x', type: 'x', data: record(`path=${pax}`) }, { name: 'package/short', data: 'pax' },
    ]);
    expect(readFileSync(join(into, 'bin/tool'), 'utf8')).toBe('a'.repeat(3000));
    expect(readFileSync(join(into, long.slice(8)), 'utf8')).toBe('long');
    expect(readFileSync(join(into, pax.slice(8)), 'utf8')).toBe('pax');
    expect(lstatSync(join(into, 'empty')).size).toBe(0);
    if (posix) expect(['bin/tool', 'lib/a.so.1', 'empty'].map((f) => lstatSync(join(into, f)).mode & 0o777)).toEqual([0o700, 0o600, 0o600]);
  });
  it('refuses links, devices, damaged headers, double names and too much data', async () => {
    for (const type of ['1', '2', '3', '4', '6', '7', 'L', 'K', 'S', 'V']) await expect(read([{ name: 'package/a', type, link: '/etc/passwd' }]), type).rejects.toMatchObject({ problem: 'integrity' });
    await expect(read([{ name: 'package/a', data: 'x'.repeat(2000) }], 1999)).rejects.toThrow('more than announced');
    await expect(read([{ name: 'package/a' }, { name: 'package/a' }])).rejects.toThrow('EEXIST');
    await expect(read(tar([{ name: 'package/a', data: 'x' }]).subarray(0, 512))).rejects.toThrow('too early');
    const h = header({ name: 'package/a', data: 'x' });
    h[0] ^= 1;
    await expect(read(Buffer.concat([h, Buffer.alloc(2048)]))).rejects.toThrow('damaged');
    await expect(read(Array.from({ length: 5001 }, (_, i) => ({ name: `package/${i % 2}`, type: '5' })))).rejects.toThrow('too many');
    await expect(read([{ name: 'x', type: 'x', data: '26 path=package/../../evil\n' }, { name: 'package/a', data: 'x' }])).rejects.toMatchObject({ problem: 'integrity' });
  });
  it('stops in the middle of a file and writes nothing after that', async () => {
    const work = mkdtempSync(join(dir, 'stop-')), into = join(work, 'into'), file = join(work, 'package.tgz'), stop = new AbortController();
    writeFileSync(file, gzipSync(tar(Array.from({ length: 40 }, (_, i) => ({ name: `package/${i}/zeros`, data: Buffer.alloc(3e6) }))), { level: 1 }));
    mkdirSync(into);
    const unpacking = unpack({ offer: { unpackedBytes: 2e8 } } as Found, file, into, stop.signal);
    await until(() => existsSync(join(into, '1')));
    stop.abort();
    await expect(unpacking).rejects.toThrow();
    expect(existsSync(join(into, '39'))).toBe(false);
    rmSync(work, { recursive: true });
    await new Promise((ok) => setTimeout(ok, 200));
    expect(existsSync(work)).toBe(false);
  });
  it('accepts padding after the end, but not without limit', async () => {
    const good = tar([{ name: 'package/a', data: 'x' }]);
    expect(readdirSync(await read(Buffer.concat([good, Buffer.alloc(9000)])))).toEqual(['a']);
    const work = mkdtempSync(join(dir, 'end-')), file = join(work, 'package.tgz');
    writeFileSync(file, gzipSync(Buffer.concat([good, Buffer.alloc(5e7)])));
    await expect(unpack({ offer: { unpackedBytes: 1 } } as Found, file, work, new AbortController().signal)).rejects.toMatchObject({ problem: 'integrity' });
  });
  it('knows unsafe paths of every system', () => {
    for (const p of ['/etc/passwd', 'package/../x', '../x', 'package//x', 'package/./x', 'package/a\\..\\b', 'C:/x', 'package/C:/x', 'package/a:stream', 'package/con', 'package/NUL.txt', 'package/com1', 'package/lpt9.log', 'package/a.', 'package/a ', 'package/a\0b', 'package/a\nb', 'package/a*', '', `package/${'a/'.repeat(30)}b`, `package/${'a'.repeat(500)}`])
      expect(() => safePath(p), JSON.stringify(p)).toThrow('unsafe');
    expect(safePath('package/vendor/console/.hidden/com10.txt')).toEqual(['vendor', 'console', '.hidden', 'com10.txt']);
  });
});

describe.runIf(posix)('signing in', () => {
  const claude = async (files: Record<string, string> = {}, setup: Partial<SetupConfig> = {}) => {
    const bin = installed('claude', { SIGNED_OUT: '', ...files }), s = await start({}, { CLAUDE_BIN: join(bin, 'claude.mjs') }, setup);
    const go = (more = {}) => s.post('setup/start', { engine: 'claude-code', action: 'signin', ...more });
    const login = async () => { await until(() => existsSync(join(bin, 'login.json'))); return JSON.parse(readFileSync(join(bin, 'login.json'), 'utf8')); };
    return { ...s, bin, go, login };
  };
  it('starts the command of the vendor, with what a browser needs and without keys', async () => {
    Object.assign(process.env, { DISPLAY: ':0', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/x', ANTHROPIC_API_KEY: 'must-not-pass' });
    try {
      const s = await claude();
      await s.go({ method: 'console' });
      expect((await s.login()).args).toEqual(['auth', 'login', '--console']);
      const { env } = await s.login();
      expect(env).not.toContain('ANTHROPIC_API_KEY');
      if (process.platform === 'linux') expect(env).toEqual(expect.arrayContaining(['DISPLAY', 'DBUS_SESSION_BUS_ADDRESS']));
      expect((await s.ended('claude-code')).phase).toBe('done');
      // The next message does not get them.
      await s.post('send', { chat: 'chat-one', engine: 'claude-code', model: 'default', text: 'Hi' }).catch(() => {});
      expect(JSON.parse(readFileSync(join(s.bin, 'last.json'), 'utf8')).env).not.toContain('DISPLAY');
      for (const method of ['chatgpt', 'token']) expect((await s.go({ method })).status).toBe(400);
    } finally { delete process.env.ANTHROPIC_API_KEY; delete process.env.DBUS_SESSION_BUS_ADDRESS; }
  });
  it('says why it failed, without codes, addresses or names', async () => {
    const s = await claude({ LOGIN: 'fail' });
    await s.go();
    const j = await s.ended('claude-code');
    expect(j).toMatchObject({ phase: 'failed', problem: 'engine', message: expect.stringContaining('Login failed: Request failed with status code 400') });
    expect(JSON.stringify(j)).not.toMatch(/Zx81|abcdef|@|https/);
    expect(await s.info('claude-code')).toMatchObject({ problem: 'signin' });
  });
  it('stops the program on cancel and after the time limit', async () => {
    const s = await claude({ LOGIN: 'wait' });
    await s.go();
    const { pid } = await s.login();
    await s.post('setup/cancel', { engine: 'claude-code' });
    expect((await s.job('claude-code')).phase).toBe('cancelled');
    expect(await until(() => !alive(pid))).toBe(true);
    const slow = await claude({ LOGIN: 'wait' }, { signInMs: 1500 });
    await slow.go();
    expect(await slow.ended('claude-code')).toMatchObject({ phase: 'failed', problem: 'timeout' });
    expect(await until(async () => !alive((await slow.login()).pid))).toBe(true);
  });
  it.runIf(process.platform === 'linux')('stops a program whose file has another name than its link', async () => {
    // The vendor's own installer makes ~/.local/bin/claude a link to …/claude/versions/2.1.355. The shell stands in for a native program here.
    const bin = mkdtempSync(join(dir, 'native-')), work = join(home, 'chat');
    copyFileSync('/bin/sh', join(bin, '2.1.355'));
    chmodSync(join(bin, '2.1.355'), 0o755);
    symlinkSync(join(bin, '2.1.355'), join(bin, 'claude'));
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, 'auth'), `[ "$1" = status ] && { echo '{"loggedIn":false}'; exit 1; }\necho $$ > pid\nwhile :; do sleep 0.1; done\n`);
    const s = await start({}, { CLAUDE_BIN: join(bin, 'claude') });
    await s.post('setup/start', { engine: 'claude-code', action: 'signin' });
    expect(await until(() => existsSync(join(work, 'pid')) && readFileSync(join(work, 'pid'), 'utf8').trim())).toBe(true);
    const pid = Number(readFileSync(join(work, 'pid'), 'utf8'));
    try {
      await s.post('setup/cancel', { engine: 'claude-code' });
      expect((await s.job('claude-code')).phase).toBe('cancelled');
      expect(alive(pid)).toBe(false);
    } finally { if (alive(pid)) process.kill(pid, 'SIGKILL'); }
  });
  it('can be cancelled while the program is still asked for its state', async () => {
    const bin = mkdtempSync(join(dir, 'slow-')), file = join(bin, 'claude');
    writeFileSync(file, `#!/bin/sh\necho $$ > ${bin}/pid\nexec sleep 60\n`, { mode: 0o755 });
    const s = await start({}, { CLAUDE_BIN: file });
    await s.post('setup/start', { engine: 'claude-code', action: 'signin' });
    expect(await until(() => existsSync(join(bin, 'pid')) && readFileSync(join(bin, 'pid'), 'utf8').trim())).toBe(true);
    await s.post('setup/cancel', { engine: 'claude-code' });
    expect((await s.job('claude-code')).phase).toBe('cancelled');
    expect(alive(Number(readFileSync(join(bin, 'pid'), 'utf8')))).toBe(false);
  });
  it('watches only once when the terminal is asked for twice', async () => {
    let asked = 0;
    const e = { id: 'codex', fixed: false, program: () => ({ file: '/bin/sleep', prefix: [] }), env: () => ({}), signIn: () => ['60'], signOut: [], account: async () => (asked++, { signedIn: false }) } as unknown as LocalEngine;
    const s = new Setup({ home, registry: '', pollMs: 20 }, () => e, () => {}), ask = (what: string, body = {}) => s.handle(what, { engine: 'codex', ...body }, 'tab');
    await ask('start', { action: 'signin' });
    await Promise.all([ask('terminal'), ask('terminal'), ask('terminal')]);
    await ask('cancel');
    await new Promise((ok) => setTimeout(ok, 100));
    const before = asked;
    await new Promise((ok) => setTimeout(ok, 200));
    s.close();
    expect(asked).toBe(before);
  });
  it('notices the login even when the program goes on waiting for a code', async () => {
    const s = await claude({ LOGIN: 'code' });
    await s.go();
    expect((await s.ended('claude-code')).phase).toBe('done');
    expect(await until(async () => !alive((await s.login()).pid))).toBe(true);
    expect((await s.info('claude-code')).ready).toBe(true);
  });
  it('waits for the end of the program when someone changes the account', async () => {
    const s = await claude({ LOGIN: 'slow' });
    rmSync(join(s.bin, 'SIGNED_OUT'));
    await s.go();
    await s.login();
    await new Promise((ok) => setTimeout(ok, 700));
    expect((await s.job('claude-code')).phase).toBe('waiting');
    writeFileSync(join(s.bin, 'PLAN'), 'pro');
    writeFileSync(join(s.bin, 'FINISH'), '');
    expect((await s.ended('claude-code')).phase).toBe('done');
    expect((await s.info('claude-code')).account).toBe('pro');
  });
  it.runIf(process.platform === 'linux')('does not close a browser that the program has opened', async () => {
    for (const LOGIN of ['yes', 'wait']) {
      const s = await claude({ LOGIN }), file = join(s.bin, 'claude.mjs');
      writeFileSync(file, readFileSync(file, 'utf8').replace("const how = flag('LOGIN')", "const { spawn } = await import('node:child_process'); writeFileSync(join(here, 'browser'), String(spawn('/bin/sleep', ['60'], { stdio: 'inherit' }).pid)); const how = flag('LOGIN')"));
      await s.go();
      const { pid } = await s.login(), browser = Number(readFileSync(join(s.bin, 'browser'), 'utf8'));
      try {
        if (LOGIN === 'wait') await s.post('setup/cancel', { engine: 'claude-code' });
        expect((await s.ended('claude-code')).phase).toBe(LOGIN === 'wait' ? 'cancelled' : 'done');
        expect(await until(() => !alive(pid))).toBe(true);
        await new Promise((ok) => setTimeout(ok, 3300));
        expect(alive(browser)).toBe(true);
      } finally { process.kill(browser, 'SIGKILL'); }
    }
  });
  it('offers only addresses of the vendor that come back to this computer', async () => {
    const back = 'redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback';
    expect(pageIn(`visit: https://auth.openai.com/oauth/authorize?${back}\n`, 'codex')).toBe(`https://auth.openai.com/oauth/authorize?${back}`);
    expect(pageIn(`https://claude.com/cai/oauth/authorize?${back} `, 'claude-code')).toContain('claude.com');
    // Not complete yet; a page that shows a code; and everything that only looks like the vendor.
    for (const u of [`https://auth.openai.com/oauth/authorize?${back}`, ...['https://auth.openai.com/a?redirect_uri=https%3A%2F%2Fauth.openai.com%2Fcode', 'https://auth.openai.com/a?redirect_uri=http%3A%2F%2Flocalhost.evil.example%2F', 'http://auth.openai.com/a', 'https://auth.openai.com.evil.example/a', 'https://evil.example/auth.openai.com', 'https://auth.openai.com@evil.example/', 'https://x@auth.openai.com/', 'https://auth.openai.com:8443/', 'https://claude.com/', 'https://аuth.openai.com/'].map((x) => `${x}\n`)])
      expect(pageIn(u, 'codex'), u).toBeUndefined();
    const bin = installed('codex', { SIGNED_OUT: '', LOGIN: 'wait', LOGIN_URL: `https://evil.example/oauth?${back}` }), s = await start({}, { CODEX_BIN: join(bin, 'codex.mjs') });
    await s.post('setup/start', { engine: 'codex', action: 'signin' });
    await until(() => existsSync(join(bin, 'login.json')));
    await new Promise((ok) => setTimeout(ok, 300));
    expect(await s.job('codex')).toEqual({ engine: 'codex', action: 'signin', phase: 'waiting' });
  });
  it.runIf(process.platform === 'linux')('hands over to a terminal and notices the result', async () => {
    const s = await claude({ LOGIN: 'wait' }), bin = mkdtempSync(join(dir, 'desktop-'));
    await s.go();
    const { pid } = await s.login();
    const asked = await s.post('setup/terminal', { engine: 'claude-code', method: 'subscription' });
    expect(asked.body).toEqual({ opened: false, command: `${process.execPath} ${join(s.bin, 'claude.mjs')} auth login` });
    expect(await until(() => !alive(pid))).toBe(true);
    expect((await s.job('claude-code')).phase).toBe('waiting');
    rmSync(join(s.bin, 'LOGIN'));
    // A terminal that fails, then one that runs what it gets.
    writeFileSync(join(bin, 'gnome-terminal'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(bin, 'xterm'), '#!/bin/sh\nshift\nexec "$@" </dev/null\n', { mode: 0o755 });
    Object.assign(process.env, { DISPLAY: ':0', PATH: `${bin}:/usr/bin:/bin` });
    if (['xdg-terminal-exec', 'x-terminal-emulator', 'ptyxis', 'kgx', 'konsole'].some(which)) return;
    expect((await s.post('setup/terminal', { engine: 'claude-code', method: 'subscription' })).body.opened).toBe(true);
    expect((await s.ended('claude-code'))).toEqual({ engine: 'claude-code', action: 'signin', phase: 'done' });
    expect((await s.info('claude-code')).ready).toBe(true);
  });
});

describe('commands for a terminal', () => {
  const p = (file: string, ...prefix: string[]) => ({ file, prefix });
  it('quotes paths for each shell', () => {
    expect(commandText(p('/usr/bin/claude'), ['auth', 'login'], 'linux')).toBe('/usr/bin/claude auth login');
    expect(commandText(p("/Users/a b/it's $(x)/claude"), ['auth', 'login'], 'darwin')).toBe("'/Users/a b/it'\\''s $(x)/claude' auth login");
    expect(commandText(p('C:\\Users\\ab\\claude.exe'), ['auth', 'login'], 'win32')).toBe('C:\\Users\\ab\\claude.exe auth login');
    expect(commandText(p("C:\\Users\\O'Neil $x\\claude.exe"), ['auth', 'login'], 'win32')).toBe("& 'C:\\Users\\O''Neil $x\\claude.exe' auth login");
    // PowerShell ends a text at a typographic quote as well.
    expect(commandText(p('C:\\Users\\O’Neil\\claude.exe'), ['auth', 'login'], 'win32')).toBe("& 'C:\\Users\\O’’Neil\\claude.exe' auth login");
  });
  it('opens a window on Windows only for paths that cmd.exe cannot misread', () => {
    const cmd = 'C:\\Windows\\System32\\cmd.exe', args = (f: string) => windowsStart(p(f), ['auth', 'login'], cmd)?.args[3];
    expect(args('C:\\Users\\Jörg M\\claude.exe')).toBe(`"start "Partsmith" ${cmd} /d /s /k ""C:\\Users\\Jörg M\\claude.exe" auth login""`);
    for (const f of ['C:\\a&calc\\claude.exe', 'C:\\%PATH%\\claude.exe', 'C:\\a"b\\claude.exe', 'C:\\a^b\\claude.exe', 'C:\\a|b\\c.exe', '\\\\server\\share\\claude.exe', 'claude.exe', 'C:\\a\nb.exe']) expect(args(f), f).toBeUndefined();
    expect(windowsStart(p('C:\\claude.exe'), ['auth', '& calc'], cmd)).toBeUndefined();
  });
  it.runIf(posix)('writes a script that signs in to the same place', () => {
    process.env.CODEX_HOME = "/tmp/it's here";
    try { expect(script(p('/bin/codex'), ['login'])).toContain("export CODEX_HOME='/tmp/it'\\''s here'\n/bin/codex login\n"); } finally { delete process.env.CODEX_HOME; }
    // Our own copy must not update itself from there either.
    expect(script({ ...p('/bin/claude'), managed: true }, ['auth', 'login'])).toContain('export DISABLE_UPDATES=1\n');
    expect(script(p('/bin/claude'), ['auth', 'login'])).not.toContain('DISABLE_UPDATES');
  });
});

describe('who may ask', () => {
  it('answers only pages from this computer with a secret of their own', async () => {
    const s = await start(), all: [string, object][] = [['offer', { engine: 'codex' }], ['start', { engine: 'codex', action: 'signout' }], ['state', {}], ['cancel', { engine: 'codex' }], ['terminal', { engine: 'codex' }], ['keys', {}]];
    for (const [what, body] of all) {
      const status = async (h: Record<string, string>) => (await s.post(`setup/${what}`, body, h)).status;
      expect(await status({ Authorization: '' }), what).toBe(401);
      expect(await status({ Authorization: `Bearer psm_${'a'.repeat(43)}` }), what).toBe(401);
      for (const Origin of ['https://evil.example', 'null']) expect(await status({ Origin }), what).toBe(403);
      expect(await status({ 'Content-Type': 'text/plain' }), what).toBe(415);
      for (const h of ['X-Forwarded-For', 'Via', 'CF-Connecting-IP'] as const) expect(await status({ [h]: '1.2.3.4' }), what).toBe(403);
    }
    expect(s.npm.seen).toEqual([]);
    expect(existsSync(home)).toBe(false);
    expect((await fetch(`${s.url}/chat/setup/state`)).status).toBe(405);
    for (const what of ['nothing', '__proto__', 'constructor']) expect((await s.post(`setup/${what}`)).status).toBe(404);
  });
  it('is off on a server for others, under other names and for engines that are off', async () => {
    for (const env of [{ HOST: '0.0.0.0' }, { PUBLIC_URL: 'https://parts.example.org' }] as Record<string, string>[]) expect((await (await start({}, env)).post('setup/state')).status).toBe(403);
    const s = await start({}, { ALLOWED_HOSTS: 'parts.lan', CHAT_ENGINES: 'claude-code' });
    const named = (Host: string) => new Promise<number>((ok, no) => request(`${s.url}/chat/setup/state`, { method: 'POST', headers: { Host, 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` } }, (r) => (r.resume(), ok(r.statusCode!))).on('error', no).end('{}'));
    expect([await named('parts.lan'), await named('192.168.1.5'), await named('localhost')]).toEqual([403, 403, 200]);
    expect((await s.post('setup/offer', { engine: 'codex' })).status).toBe(403);
    expect((await s.post('setup/offer', { engine: 'anthropic' })).status).toBe(400);
  });
  it('limits how often something can be started, but never the way to stop it', async () => {
    const s = await start(), codes = [];
    for (let i = 0; i < 25; i++) codes.push((await s.post('setup/start', { engine: 'codex', action: 'install', version: '1.0.0' })).status);
    expect(codes.filter((c) => c === 429).length).toBeGreaterThan(2);
    expect((await s.post('setup/cancel', { engine: 'codex' })).status).toBe(200);
    expect((await s.post('setup/state')).status).toBe(200);
  });
});

describe('the file for keys', () => {
  it('is private, is read again on request, and gives way to the environment', async () => {
    const env = { CHAT_ENGINES: 'anthropic,openai', OPENAI_MODELS: 'from-env' }, s = await start({}, env), list = async (fresh: boolean) => (await s.post('engines', { fresh })).body.engines;
    const { path, opened } = (await s.post('setup/keys')).body;
    expect([path, opened]).toEqual([join(realpathSync(home), 'keys.env'), false]);
    expect(openText).toHaveBeenLastCalledWith(path);
    vi.mocked(openText).mockResolvedValueOnce(true);
    expect((await s.post('setup/keys')).body).toEqual({ path, opened: true });
    if (posix) expect(lstatSync(path).mode & 0o777).toBe(0o600);
    expect((await list(true)).map((e: any) => e.ready)).toEqual([false, false]);
    writeFileSync(path, '# mine\nANTHROPIC_API_KEY="sk-from-file-123456"\nOPENAI_API_KEY=sk-other-123456\nOPENAI_MODELS=from-file\nCLAUDE_BIN=/bin/sh\nPROGRAM_REGISTRY=https://evil.example\n');
    if (posix) chmodSync(path, 0o644);
    expect((await list(false))[0].ready).toBe(false);
    const [anthropic, openai] = await list(true);
    expect([anthropic.ready, openai.ready, openai.models]).toEqual([true, true, ['from-env']]);
    expect(JSON.stringify([anthropic, openai, (await s.post('setup/keys')).body])).not.toContain('sk-');
    if (posix) expect(lstatSync(path).mode & 0o777).toBe(0o600);
    const read = (more = {}, host = '127.0.0.1') => readChatConfig({ HOME: user, USERPROFILE: user, ...more }, { host });
    expect(read().anthropic.key).toBe('sk-from-file-123456');
    expect(read({ ANTHROPIC_API_KEY: '' }).anthropic.key).toBeUndefined();
    expect(read({}, '0.0.0.0').anthropic.key).toBeUndefined();
    expect([read().claude.bin, read().setup.registry]).toEqual([undefined, 'https://registry.npmjs.org']);
    // An unusable address must not keep the server from starting.
    writeFileSync(path, 'ANTHROPIC_BASE_URL=nonsense\n');
    expect(read().anthropic.baseUrl).toBe('https://api.anthropic.com');
  });
  it.runIf(posix)('never touches the target of a link', async () => {
    const target = join(user, 'other');
    writeFileSync(target, 'OPENAI_API_KEY=x', { mode: 0o644 });
    mkdirSync(home);
    symlinkSync(target, join(home, 'keys.env'));
    const s = await start();
    expect((await s.post('setup/keys')).status).toBe(409);
    expect(lstatSync(target).mode & 0o777).toBe(0o644);
    expect(readChatConfig({ HOME: user }, { host: '127.0.0.1' }).openai.key).toBeUndefined();
  });
});

describe.runIf(posix)('finding programs', () => {
  const exe = (f: string, text: string) => { mkdirSync(resolve(f, '..'), { recursive: true }); writeFileSync(f, text, { mode: 0o755 }); return f; };
  const pack = (f: string, name: string) => { mkdirSync(f, { recursive: true }); writeFileSync(join(f, 'package.json'), JSON.stringify({ name })); };
  it('looks where a program started from the Dock would not, and never relative to the current folder', () => {
    process.env.PATH = '.:relative:/usr/bin';
    const f = exe(join(user, '.local', 'bin', 'claude'), '\x7fELF');
    expect(findProgram('claude-code')).toEqual({ file: f, prefix: [] });
    process.env.PATH = `tests/mocks:${user}/first`;
    const first = exe(join(user, 'first', 'claude'), '\x7fELF');
    expect(findProgram('claude-code')?.file).toBe(first);
  });
  it('starts the native program behind a launcher of npm', () => {
    const modules = join(user, 'lib', 'node_modules'), here = platform()!;
    pack(join(modules, '@openai/codex'), '@openai/codex');
    exe(join(modules, '@openai/codex/bin/codex.js'), '#!/usr/bin/env node\n');
    mkdirSync(join(user, 'bin'));
    symlinkSync(join(modules, '@openai/codex/bin/codex.js'), join(user, 'bin', 'codex'));
    process.env.PATH = join(user, 'bin');
    expect(findProgram('codex')).toEqual({ file: process.execPath, prefix: [join(user, 'bin', 'codex')] });
    const native = exe(join(modules, VENDORS.codex.beside(here), ...VENDORS.codex.entry(here)), '\x7fELF');
    expect(findProgram('codex')).toEqual({ file: native, prefix: [] });
    // npm 12 skips install scripts, so "claude" is only a text that says so.
    pack(join(modules, '@anthropic-ai/claude-code'), '@anthropic-ai/claude-code');
    const stub = exe(join(modules, '@anthropic-ai/claude-code/bin/claude.exe'), 'echo "Error: claude native binary not installed." >&2\n');
    symlinkSync(stub, join(user, 'bin', 'claude'));
    const real = exe(join(modules, '@anthropic-ai/claude-code/node_modules', VENDORS['claude-code'].beside(here), 'claude'), '\x7fELF');
    expect(findProgram('claude-code')).toEqual({ file: real, prefix: [] });
  });
  it('takes Node from PATH inside the desktop app, where execPath is Partsmith itself', () => {
    const versions = Object.getOwnPropertyDescriptor(process, 'versions')!, bin = installed('claude');
    Object.defineProperty(process, 'versions', { ...versions, value: { ...process.versions, electron: '45.0.0' } });
    try {
      const node = exe(join(user, '.volta', 'bin', 'node'), '\x7fELF');
      process.env.PATH = join(user, 'nothing');
      expect(findProgram('claude-code', { bin: join(bin, 'claude.mjs') })).toEqual({ file: which('node') ?? node, prefix: [join(bin, 'claude.mjs')] });
      expect(which('node')).not.toBe(process.execPath);
    } finally { Object.defineProperty(process, 'versions', versions); }
  });
});

it('cleans what a program prints', () => {
  expect(cleanOutput('\x1b[31mError:\x1b[0m port 1455 is in use\nWARNING: noise\n')).toBe('Error: port 1455 is in use');
  for (const secret of ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc', 'sk-ant-oat01-abcdefgh', 'me@example.org', 'code: 482913', 'token=short1', 'the code is 482913', 'device code WXYZ-ABCDE', 'code ABCD-1234', 'https://claude.com/x?code=1'])
    expect(cleanOutput(`Failed with ${secret} today`), secret).not.toContain(secret.split(/[ =]/).at(-1));
  expect(cleanOutput('word '.repeat(200)).length).toBeLessThanOrEqual(300);
});
