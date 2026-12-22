import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readConfig } from '../../server/env.ts';
import { createApp } from '../../server/index.ts';
import type { Workspaces } from '../../server/workspaces.ts';

const KEY = randomBytes(32).toString('base64url');
const SECRET = `pst_${randomBytes(32).toString('base64url')}`;
const TOKEN = `psm_${createHash('sha256').update(`mcp\0${SECRET}`).digest('base64url')}`;
const HELLO = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
let root: string, server: Server, workspaces: Workspaces, port: number;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'window-key-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>App</title>');
  writeFileSync(join(root, 'assets/app.js'), '1');
  writeFileSync(join(root, 'sandbox.html'), `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><title>Sandbox</title>`);
  ({ server, workspaces } = createApp(readConfig({ PORT: '0' }), root, undefined, { windowKey: KEY }));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  workspaces.closeAll();
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  rmSync(root, { recursive: true, force: true });
});

interface Reply { status: number; headers: IncomingHttpHeaders; text: string }
/** By hand, because fetch() tidies up paths and cannot send a header twice. With `first`, it does not wait for the end. */
function send(method: string, path: string, headers: Record<string, string | string[]> = {}, body?: string, first = false): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      let text = '';
      const done = () => resolve({ status: res.statusCode!, headers: res.headers, text });
      res.setEncoding('utf8').on('data', (c) => { text += c; if (first) { done(); req.destroy(); } }).on('error', () => {}).on('end', done);
    });
    req.on('error', reject);
    req.end(body);
  });
}
const mine = { 'x-partsmith-window': KEY };

describe('the server of the desktop app', () => {
  const paths = [
    ['GET', '/'], ['HEAD', '/'], ['GET', '/index.html'], ['GET', '/sandbox.html'], ['GET', '/assets/app.js'], ['GET', '/app.json'], ['GET', '/nothing'],
    ['POST', '/bridge/open'], ['POST', '/bridge/result'], ['POST', '/chat/engines'], ['POST', '/chat/send'], ['POST', '/chat/setup/state'], ['POST', '/chat/setup/start'],
    ['GET', '/mcp/'], ['GET', '//mcp'], ['GET', '/MCP'], ['GET', '/healthz/../'], ['GET', '/mcp/../app.json'], ['GET', '/mcp/%2e%2e/app.json'], ['GET', '/healthz%2f..%2fapp.json'], ['OPTIONS', '/chat/send'],
  ];
  const wrong: Record<string, Record<string, string | string[]>> = {
    none: {}, empty: { 'x-partsmith-window': '' }, short: { 'x-partsmith-window': KEY.slice(0, -1) }, long: { 'x-partsmith-window': `${KEY}x` },
    'other case': { 'x-partsmith-window': KEY.toUpperCase() }, twice: { 'x-partsmith-window': [KEY, KEY] }, 'as a token': { authorization: `Bearer ${KEY}` }, 'a real secret': { authorization: `Bearer ${SECRET}` },
  };
  it.each(Object.keys(wrong))('hides everything from others, key: %s', async (k) => {
    for (const [method, path] of paths) {
      const r = await send(method, path, { ...wrong[k], 'content-type': 'application/json' }, method === 'POST' ? '{}' : undefined);
      expect([method, path, r.status]).toEqual([method, path, 404]);
      if (method !== 'HEAD') expect(r.text).toBe('{"error":"Not found."}');
    }
  });

  it('does not take the key from the address', async () => {
    expect((await send('GET', `/app.json?x-partsmith-window=${KEY}`)).status).toBe(404);
  });

  it('answers the window', async () => {
    expect((await send('GET', '/', mine)).text).toContain('<title>App</title>');
    const info = JSON.parse((await send('GET', '/app.json', mine)).text);
    expect(info).toMatchObject({ desktop: true, mcp: `http://127.0.0.1:${port}/mcp` });
    expect((await send('POST', '/bridge/open', { ...mine, authorization: `Bearer ${SECRET}` }, undefined, true)).text).toContain('hello');
    expect((await send('POST', '/chat/engines', { ...mine, authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, '{}')).status).toBe(200);
  });

  it('still wants the secret and the right origin from the window', async () => {
    expect((await send('POST', '/bridge/open', mine)).status).toBe(401);
    expect((await send('POST', '/bridge/open', { ...mine, origin: 'https://example.org', authorization: `Bearer ${SECRET}` })).status).toBe(403);
  });

  it('has no OAuth, not even for the window', async () => {
    for (const [method, path] of [['GET', '/.well-known/oauth-protected-resource/mcp'], ['GET', '/.well-known/oauth-authorization-server'], ['POST', '/oauth/register'], ['GET', '/oauth/authorize'], ['POST', '/oauth/token']])
      expect([path, (await send(method, path, mine)).status]).toEqual([path, 404]);
  });

  it('leaves /mcp and /healthz open, with their own rules', async () => {
    expect((await send('GET', '/healthz')).text).toBe('{"ok":true}');
    const none = await send('POST', '/mcp');
    expect([none.status, none.headers['www-authenticate']]).toEqual([401, 'Bearer']);
    const ai = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    const ok = await send('POST', '/mcp', ai, HELLO);
    expect([ok.status, /serverInfo/.test(ok.text)]).toEqual([200, true]);
    expect((await send('POST', '/mcp', { ...ai, origin: 'https://example.org' }, HELLO)).status).toBe(403);
    expect((await send('POST', '/mcp', { ...ai, host: 'evil.example.org' }, HELLO)).status).toBe(403);
  });

  it('refuses to start with a weak key', () => {
    for (const windowKey of ['', 'short']) expect(() => createApp(readConfig({ PORT: '0' }), root, undefined, { windowKey })).toThrow('too short');
  });
});

describe('the normal server', () => {
  it('says that it is not the desktop app', async () => {
    const { server: s } = createApp(readConfig({ PORT: '0' }), root);
    await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
    const at = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    expect(await (await fetch(`${at}/app.json`)).json()).toMatchObject({ desktop: false, mcp: `${at}/mcp` });
    s.closeAllConnections();
    await new Promise((ok) => s.close(ok));
  });
});
