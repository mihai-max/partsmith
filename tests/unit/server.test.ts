import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request, type IncomingMessage, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BODY, LEFTOVER, readConfig } from '../../server/env.ts';
import { createApp } from '../../server/index.ts';
import { deriveToken, type Workspaces } from '../../server/workspaces.ts';

const PUBLIC = 'https://parts.example.org';
let root: string, server: Server, workspaces: Workspaces, port: number;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'server-test-'));
  const dir = join(root, 'static');
  mkdirSync(dir);
  writeFileSync(join(root, 'secret.txt'), 'TOP SECRET');
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>App</title>');
  writeFileSync(join(dir, 'sandbox.html'), `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'"><title>Sandbox</title>`);
  ({ server, workspaces } = createApp(readConfig({ PUBLIC_URL: PUBLIC, PORT: '0' }), dir));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  workspaces.closeAll();
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  rmSync(root, { recursive: true, force: true });
});

interface Reply { status: number; headers: IncomingMessage['headers']; text: string; json: any }
interface Options { method?: string; headers?: Record<string, string>; body?: string }

/** fetch() cannot set Host and tidies up paths, so requests are made by hand. */
function send(path: string, { method = 'GET', headers = {}, body }: Options = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (c) => (text += c)).on('error', reject).on('end', () => {
        let json: any;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode!, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}
const post = (path: string, value: unknown, headers: Record<string, string> = {}) =>
  send(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(value) });
const newSecret = () => `pst_${randomBytes(32).toString('base64url')}`;
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function callTool(token: string, name = 'get_references', args: object = {}): Promise<any> {
  const r = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    { ...bearer(token), Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' });
  expect(r.status).toBe(200);
  const message = r.json ?? JSON.parse(/^data: ?(\{.*)$/m.exec(r.text)![1]);
  expect(message.error).toBeUndefined();
  return message.result;
}

interface Tab { next(type: string): Promise<any>; ended: Promise<void>; close(): void }
function openTab(secret: string): Promise<Tab> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/bridge/open', method: 'POST', headers: bearer(secret), agent: false }, (res) => {
      if (res.statusCode !== 200) return reject(new Error(String(res.statusCode)));
      const seen: any[] = [];
      let buffer = '', wake = () => {};
      const ended = new Promise<void>((ok) => res.on('close', ok));
      res.on('error', () => {});
      res.setEncoding('utf8').on('data', (c) => {
        const lines = (buffer += c).split('\n');
        buffer = lines.pop()!;
        for (const l of lines) if (l) seen.push(JSON.parse(l));
        wake();
      });
      const next = async (type: string) => {
        for (;;) {
          const i = seen.findIndex((m) => m.type === type);
          if (i >= 0) return seen.splice(i, 1)[0];
          await new Promise<void>((ok) => (wake = ok));
        }
      };
      const tab: Tab = { next, ended, close: () => req.destroy() };
      next('hello').then(() => resolve(tab), reject);
    });
    req.on('error', reject);
    req.end();
  });
}

describe('host and origin', () => {
  it.each(['evil.example', 'localhost.evil.example', 'evil@localhost', 'localhost/x', '127.0.0.1"x'])('refuses the host %j', async (Host) => {
    for (const path of ['/', '/healthz', '/mcp']) expect((await send(path, { headers: { Host } })).status).toBe(403);
  });
  it.each(['127.0.0.1:8080', '192.168.1.20', '[::1]:8080', 'localhost:1234', 'parts.example.org', 'PARTS.example.org:443'])('accepts the host %s', async (Host) => {
    expect((await send('/healthz', { headers: { Host } })).status).toBe(200);
  });
  it.each(['/mcp', '/bridge/open', '/bridge/result', '/oauth/approve'])('checks the origin on %s', async (path) => {
    const Host = '192.168.1.20:8080';
    for (const Origin of ['https://evil.example', 'null', 'http://192.168.1.20:9999'])
      expect((await post(path, {}, { Host, Origin })).status).toBe(403);
    // These pass the origin check and then fail for the missing token.
    for (const Origin of ['http://192.168.1.20:8080', PUBLIC])
      expect((await post(path, {}, { Host, Origin })).status).toBe(401);
  });
});

describe('tokens', () => {
  it.each([undefined, 'x', 'psm_short', `psm_${'a'.repeat(44)}`, newSecret()])('asks for a token on /mcp, given %s', async (t) => {
    const r = await post('/mcp', {}, t ? bearer(t) : {});
    expect(r.status).toBe(401);
    expect(r.headers['www-authenticate']).toBe(`Bearer resource_metadata="${PUBLIC}/.well-known/oauth-protected-resource/mcp"`);
  });
  it('says that no tab is connected for an unknown token', async () => {
    const r = await callTool(deriveToken(newSecret()));
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('No browser tab is connected');
  });
  it('does not accept the AI token in place of the tab secret', async () => {
    const token = deriveToken(newSecret());
    for (const path of ['/bridge/open', '/bridge/result', '/oauth/approve']) expect((await post(path, {}, bearer(token))).status).toBe(401);
  });
  it('is not locked for everyone by a flood of invented tokens', async () => {
    const { server: s } = createApp(readConfig({ PORT: '0' }), join(root, 'static'));
    const status = (token: string) => new Promise<number>((resolve) => {
      const req: any = { method: 'GET', url: '/mcp', headers: { host: 'localhost', authorization: `Bearer ${token}` }, socket: {}, resume() {}, complete: true };
      const res: any = { headersSent: false, on() {}, once() {}, write: () => true, destroy() {}, end() { resolve(this.status); }, writeHead(n: number) { this.status = n; return this; } };
      s.emit('request', req, res);
    });
    const last = await Promise.all(Array.from({ length: 20_050 }, (_, i) => status(`psm_${String(i).padStart(43, '0')}`)));
    expect(last.at(-1)).not.toBe(429);
  });
});

describe('limits', () => {
  it('refuses large bodies with an answer', async () => {
    const big = (n: number) => 'x'.repeat(n + 1);
    expect((await post('/mcp', big(BODY.mcp), bearer(deriveToken(newSecret())))).status).toBe(413);
    expect((await post('/oauth/register', big(BODY.small))).status).toBe(413);
    expect((await send('/oauth/token', { method: 'POST', body: big(BODY.small) })).status).toBe(413);
  });
  it('counts bodies without a declared length', async () => {
    const r = await send('/oauth/token', { method: 'POST', headers: { 'Transfer-Encoding': 'chunked' }, body: 'x'.repeat(BODY.small + 1) });
    expect(r.status).toBe(413);
  });
  /**
   * Declares a body, sends the start of it, and goes on with the rest only after the answer has arrived. What counts is how
   * much the server has read: some systems call data sent that only waits in a buffer.
   */
  const upload = async (declared: number, rest: number) => {
    let answer = '', error: string | undefined;
    const peer = new Promise<Socket>((ok) => server.once('connection', ok));
    const socket = connect(port, '127.0.0.1', () => socket.write(`POST /oauth/token HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: ${declared}\r\n\r\n${'x'.repeat(1000)}`));
    const closed = new Promise<void>((ok) => socket.on('close', () => ok()));
    socket.setEncoding('utf8').on('data', (c) => {
      if (!answer) setTimeout(() => socket.write('x'.repeat(rest)), 100);
      answer += c;
    });
    socket.on('error', (e: NodeJS.ErrnoException) => (error = e.code));
    const s = await peer;
    await Promise.all([closed, new Promise<void>((ok) => (s.destroyed ? ok() : s.once('close', () => ok())))]);
    return { answer, error, read: s.bytesRead };
  };
  it('answers a refused body at once and does not cut off a sender that is still busy', async () => {
    const r = await upload(1_000_000, 999_000);
    expect(r.answer).toMatch(/^HTTP\/1\.1 413 /);
    expect(r.answer).toContain('{"error":"Too large."}');
    expect(r.error).toBeUndefined();
    expect(r.read).toBeGreaterThan(1_000_000);
  });
  it('stops reading a refused body after a while', async () => {
    const many = await upload(LEFTOVER.bytes * 3, LEFTOVER.bytes * 3 - 1000);
    expect(many.answer).toMatch(/^HTTP\/1\.1 413 /);
    expect(many.read).toBeGreaterThan(LEFTOVER.bytes);
    expect(many.read).toBeLessThan(LEFTOVER.bytes * 2);
    const t0 = Date.now(), silent = await upload(1_000_000, 10);
    expect(silent.answer).toMatch(/^HTTP\/1\.1 413 /);
    expect(Date.now() - t0).toBeLessThan(LEFTOVER.ms + 3000);
  }, 20_000);
  it('does not read results for a workspace that waits for nothing', async () => {
    expect((await post('/bridge/result', 'x'.repeat(100_000), bearer(newSecret()))).status).toBe(404);
  });
});

describe('static files', () => {
  it.each(['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt', '//../secret.txt', '/x/../../secret.txt', '//', '/index.html%00.txt'])('has no way out through %s', async (path) => {
    const r = await send(path);
    expect([400, 404]).toContain(r.status);
    expect(r.text).not.toContain('TOP SECRET');
  });
  it('sends security headers with the app', async () => {
    const { status, headers } = await send('/');
    expect(status).toBe(200);
    const csp = headers['content-security-policy'];
    for (const rule of ["default-src 'none'", "script-src 'self';", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'"]) expect(csp).toContain(rule);
    expect(headers).toMatchObject({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin' });
  });
  it('keeps the sandbox page in a sandbox when it is opened directly', async () => {
    expect((await send('/sandbox.html')).headers['content-security-policy']).toBe("default-src 'none'; connect-src 'none'; sandbox allow-scripts; frame-ancestors 'self'");
  });
});

describe('oauth', () => {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const register = (uri: string, client_name = 'Test') => post('/oauth/register', { client_name, redirect_uris: [uri] });
  const ask = (client_id: string, redirect_uri: string) => ({ response_type: 'code', client_id, redirect_uri, code_challenge: challenge, code_challenge_method: 'S256', state: 's&1' });
  const redeem = (f: Record<string, string>) => send('/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', ...f }).toString() });
  const CALLBACK = 'https://ai.example/callback';

  async function login(redirect = CALLBACK) {
    const secret = newSecret();
    const client_id = (await register(CALLBACK)).json.client_id as string;
    const r = await post('/oauth/approve', ask(client_id, redirect), bearer(secret));
    expect(r.status).toBe(200);
    const url = new URL(r.json.redirect);
    return { secret, url, form: { code: url.searchParams.get('code')!, client_id, redirect_uri: redirect, code_verifier: verifier } };
  }

  it.each(['http://ai.example/cb', 'javascript:alert(1)', 'data:text/html,x', 'https://ai.example/cb#x', 'https://a:b@ai.example/', 'http://localhost.evil.example/', 'nonsense'])('does not register %s', async (uri) => {
    expect((await register(uri)).status).toBe(400);
  });
  it('gives out the token of the workspace, once', async () => {
    const { secret, url, form } = await login();
    expect(url.origin + url.pathname).toBe(CALLBACK);
    expect(url.searchParams.get('state')).toBe('s&1');
    expect(url.searchParams.get('iss')).toBe(PUBLIC);
    const r = await redeem(form);
    expect(r.json).toEqual({ access_token: deriveToken(secret), token_type: 'Bearer' });
    expect(r.headers['cache-control']).toBe('no-store');
    expect((await redeem(form)).json).toEqual({ error: 'invalid_grant' });
  });
  it.each([['code_verifier', 'a'.repeat(43)], ['code_verifier', ''], ['redirect_uri', 'https://ai.example/other'], ['client_id', 'c1.e30']])('fails with a wrong %s (%s)', async (field, value) => {
    const { form } = await login();
    expect((await redeem({ ...form, [field]: value })).json).toEqual({ error: 'invalid_grant' });
    // A failed attempt uses the code up.
    expect((await redeem(form)).status).toBe(400);
  });
  it('lets only loopback redirects change the port', async () => {
    const check = async (registered: string, given: string) => (await post('/oauth/check', ask((await register(registered)).json.client_id, given))).status;
    expect(await check('http://127.0.0.1:1000/cb', 'http://127.0.0.1:2000/cb')).toBe(200);
    expect(await check('http://127.0.0.1:1000/cb', 'http://127.0.0.1:2000/other')).toBe(400);
    expect(await check('http://127.0.0.1:1000/cb', 'http://localhost:1000/cb')).toBe(400);
    expect(await check(CALLBACK, 'https://ai.example:444/callback')).toBe(400);
  });
  it('cleans the client name, also in a client id made by hand', async () => {
    const id = `c1.${Buffer.from(JSON.stringify({ name: 'Good\u202e\u200b\nName', redirects: [CALLBACK] })).toString('base64url')}`;
    expect((await post('/oauth/check', ask(id, CALLBACK))).json).toEqual({ name: 'GoodName', host: 'ai.example' });
  });
});

describe('bridge', () => {
  it('passes good results on and replaces bad ones', async () => {
    const secret = newSecret(), tab = await openTab(secret);
    const ask = async (result: unknown) => {
      const answer = callTool(deriveToken(secret));
      const { id } = await tab.next('call');
      expect((await post('/bridge/result', { id, result }, bearer(newSecret()))).status).toBe(404);
      expect((await post('/bridge/result', { id, result }, bearer(secret))).status).toBe(200);
      return answer;
    };
    expect((await ask({ content: [{ type: 'text', text: 'fine' }] })).content[0].text).toBe('fine');
    for (const bad of [null, { content: [] }, { content: [{ type: 'text', text: 'x'.repeat(400_001) }] }, { content: [{ type: 'image', data: '<svg>', mimeType: 'image/svg+xml' }] }]) {
      const r = await ask(bad);
      expect(r.isError).toBe(true);
      expect(r.content).toEqual([{ type: 'text', text: 'The tab sent an answer the server could not read.' }]);
    }
    tab.close();
  });
  it('lets a second tab with the same secret take over', async () => {
    const secret = newSecret(), first = await openTab(secret);
    const waiting = callTool(deriveToken(secret));
    await first.next('call');
    const second = await openTab(secret);
    await first.next('replaced');
    await first.ended;
    expect((await waiting).isError).toBe(true);
    const answer = callTool(deriveToken(secret));
    const { id } = await second.next('call');
    await post('/bridge/result', { id, result: { content: [{ type: 'text', text: 'second' }] } }, bearer(secret));
    expect((await answer).content[0].text).toBe('second');
    second.close();
  });
});
