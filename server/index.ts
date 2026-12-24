import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME, APP_VERSION } from '../src/config.ts';
import { Chat, readChatConfig, type ChatConfig } from './chat/index.ts';
import { BODY, hostAllowed, LEFTOVER, originAllowed, readConfig, type ServerConfig } from './env.ts';
import { mcpHandler } from './mcp.ts';
import { checkRequest, Codes, metadata, register } from './oauth.ts';
import { StaticFiles } from './static.ts';
import { hashToken, isSecret, isToken, Workspaces } from './workspaces.ts';

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function body(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new HttpError(413, 'Too large.');
  // Keep the socket open when we stop early, so that the client still gets the answer.
  for await (const c of req.iterator({ destroyOnReturn: false })) {
    if ((size += c.length) > limit) throw new HttpError(413, 'Too large.');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
async function json(req: IncomingMessage, limit: number): Promise<any> {
  // A cross-site form cannot send this type, so it always triggers a CORS preflight, which we never grant.
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Send JSON.');
  try {
    return JSON.parse((await body(req, limit)).toString('utf8'));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, 'Invalid JSON.');
  }
}
const bearer = (req: IncomingMessage) => /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];

/**
 * A token bucket per key, least recently used first. A full map drops the oldest key. It must not
 * refuse new ones: tokens are free to invent, so that would let anyone lock everybody out.
 */
class RateLimit {
  private seen = new Map<string, { n: number; at: number }>();
  constructor(private readonly perMinute: number) {}
  ok(key: string): boolean {
    const now = Date.now();
    for (const [k, v] of this.seen) {
      if (now - v.at <= 60_000 && this.seen.size < 20_000) break;
      this.seen.delete(k);
    }
    const s = this.seen.get(key) ?? { n: this.perMinute, at: now };
    s.n = Math.min(this.perMinute, s.n + ((now - s.at) / 60_000) * this.perMinute) - 1;
    s.at = now;
    this.seen.delete(key);
    this.seen.set(key, s);
    return s.n >= 0;
  }
}

/** Hashing first makes both sides equally long, and the comparison takes the same time for every wrong key. */
const digest = (s: string) => createHash('sha256').update(s).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));
const PLATFORM: Partial<Record<NodeJS.Platform, string>> = { darwin: 'mac', win32: 'windows', linux: 'linux' };

/**
 * With `windowKey` the server belongs to the window of the desktop app: only /mcp and /healthz answer to others. No other
 * program, account or website on this computer reaches the page, the chat or the bridge, or learns that they exist.
 */
export function createApp(cfg: ServerConfig, dir: string, chatConfig: ChatConfig = readChatConfig({ CHAT_ENGINES: 'none' }, cfg), { windowKey }: { windowKey?: string } = {}): { server: Server; workspaces: Workspaces; chat: Chat } {
  if (windowKey !== undefined && windowKey.length < 32) throw new Error('The window key is too short.');
  const files = new StaticFiles(dir);
  const workspaces = new Workspaces(cfg.maxTabs);
  const mcp = mcpHandler(workspaces);
  const chat = new Chat(chatConfig, workspaces);
  const codes = new Codes();
  const perToken = new RateLimit(240), oauthLimit = new RateLimit(60), chatLimit = new RateLimit(30), setupLimit = new RateLimit(20);
  const reply = (res: ServerResponse, status: number, value: object, extra: Record<string, string> = {}) =>
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra }).end(JSON.stringify(value));

  /**
   * Answers while the body is still arriving. Closing at once would make the system reset the connection, and the sender
   * could lose the answer, on Windows above all. So the answer goes out complete, some of the rest is read and dropped,
   * and only then the connection ends. Without "close" node would keep reading without a limit.
   */
  function refuse(req: IncomingMessage, res: ServerResponse, status: number, value: object): void {
    const text = JSON.stringify(value);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Connection: 'close' }).write(text);
    let left = LEFTOVER.bytes;
    const done = () => {
      clearTimeout(timer);
      req.off('data', drop);
      res.end();
    };
    const drop = (c: Buffer) => { if ((left -= c.length) < 0) done(); };
    const timer = setTimeout(done, LEFTOVER.ms).unref();
    req.on('data', drop).once('end', done).once('error', done).once('close', done);
  }

  const server = createServer((req, res) => {
    route(req, res).catch((e) => {
      if (res.headersSent) return res.destroy();
      const known = e instanceof HttpError;
      // Bodies and headers hold tokens and private designs, so only the kind of error is logged.
      if (!known) console.error(`${req.method} ${String(req.url).split('?')[0]}: ${e?.name ?? 'Error'}`);
      const status = known ? e.status : 500, value = { error: known ? e.message : 'Internal error.' };
      if (req.complete) reply(res, status, value);
      else refuse(req, res, status, value);
    });
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 20_000;

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const hostHeader = req.headers.host ?? '';
    if (!hostAllowed(cfg, req.headers.host)) throw new HttpError(403, `This host name is not allowed. Set PUBLIC_URL or ALLOWED_HOSTS on the server.`);
    if (!URL.canParse(req.url ?? '/', 'http://x')) throw new HttpError(400, 'Invalid address.');
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const base = cfg.publicUrl?.origin ?? `http://${hostHeader}`;
    if (windowKey && path !== '/mcp' && path !== '/healthz' && (!same(String(req.headers['x-partsmith-window'] ?? ''), windowKey) || /^\/(oauth|\.well-known)(\/|$)/.test(path))) throw new HttpError(404, 'Not found.');
    const dynamic = path === '/mcp' || path.startsWith('/bridge/') || path.startsWith('/chat/') || path.startsWith('/oauth/');
    if (dynamic && path !== '/oauth/authorize' && !originAllowed(cfg, req.headers.origin, hostHeader)) throw new HttpError(403, 'This origin is not allowed.');

    if (path === '/mcp') return serveMcp(req, res, base);
    if (path === '/healthz') return void reply(res, 200, { ok: true });
    if (path === '/app.json' && req.method === 'GET') {
      const a = server.address();
      const mcp = windowKey && a && typeof a === 'object' ? `http://127.0.0.1:${a.port}/mcp` : `${base}/mcp`;
      return void reply(res, 200, { version: APP_VERSION, desktop: !!windowKey, platform: PLATFORM[process.platform] ?? 'other', mcp });
    }

    if (path === '/bridge/open' || path === '/bridge/result') {
      if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
      const secret = bearer(req);
      if (!isSecret(secret)) throw new HttpError(401, 'Unknown workspace.');
      if (path === '/bridge/open') {
        req.resume();
        if (!workspaces.open(secret, res)) throw new HttpError(503, 'Too many open tabs on this server.');
        return;
      }
      // Checked before the body: secrets are free to invent and results may be large.
      if (!workspaces.waiting(secret)) throw new HttpError(404, 'Nothing is waiting for an answer.');
      const m = await json(req, BODY.result);
      if (typeof m?.id !== 'string') throw new HttpError(400, 'Missing id.');
      return void reply(res, workspaces.settle(secret, m.id, m.result) ? 200 : 404, {});
    }

    if (path === '/chat/engines' || path === '/chat/send') {
      if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
      const secret = bearer(req);
      if (!isSecret(secret)) throw new HttpError(401, 'Unknown workspace.');
      const m = await json(req, path === '/chat/send' ? BODY.result : BODY.small);
      if (path === '/chat/send' && !chatLimit.ok(req.socket.remoteAddress ?? '')) throw new HttpError(429, 'Too many messages. Wait a minute.');
      if (path === '/chat/engines') return void reply(res, 200, { engines: await chat.list(req, m?.fresh === true) });
      const a = server.address();
      const port = a && typeof a === 'object' ? a.port : cfg.port;
      return chat.send(req, res, secret, m, `http://${cfg.host.includes(':') ? `[${cfg.host}]` : cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host}:${port}/mcp`);
    }

    if (path.startsWith('/chat/setup/')) {
      if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
      const secret = bearer(req);
      if (!isSecret(secret)) throw new HttpError(401, 'Unknown workspace.');
      const what = path.slice('/chat/setup/'.length), m = await json(req, BODY.small);
      // The page asks for the state all the time, and stopping must always work. The rest starts something.
      if (!['state', 'cancel'].includes(what) && !setupLimit.ok(req.socket.remoteAddress ?? '')) throw new HttpError(429, 'Too many requests. Wait a minute.');
      const r = await chat.setup(req, what, secret, m);
      return void reply(res, r.status, r.body);
    }

    if (path.startsWith('/.well-known/oauth-protected-resource')) return void reply(res, 200, metadata.resource(base));
    if (path.startsWith('/.well-known/oauth-authorization-server')) return void reply(res, 200, metadata.server(base));
    if (path.startsWith('/oauth/')) {
      if (!oauthLimit.ok(req.socket.remoteAddress ?? '')) throw new HttpError(429, 'Too many requests.');
      if (path === '/oauth/register' && req.method === 'POST') {
        const r = register(await json(req, BODY.small));
        return void reply(res, r.status, r.body);
      }
      if (path === '/oauth/token' && req.method === 'POST') {
        const r = codes.redeem(new URLSearchParams((await body(req, BODY.small)).toString('utf8')));
        return void reply(res, r.status, r.body);
      }
      if (path === '/oauth/authorize' && req.method === 'GET') {
        // The consent page is part of the app. It shows what the server confirms, not what the link claims.
        if (files.serve(req, res, '/index.html')) return;
      }
      if (path === '/oauth/check' && req.method === 'POST') {
        const ok = checkRequest(await json(req, BODY.small), `${base}/mcp`);
        if (!ok) throw new HttpError(400, 'invalid_request');
        return void reply(res, 200, { name: ok.client.name, host: new URL(ok.request.redirect_uri).host });
      }
      if (path === '/oauth/approve' && req.method === 'POST') {
        const secret = bearer(req);
        if (!isSecret(secret)) throw new HttpError(401, 'Unknown workspace.');
        const ok = checkRequest(await json(req, BODY.small), `${base}/mcp`);
        if (!ok) throw new HttpError(400, 'invalid_request');
        return void reply(res, 200, { redirect: codes.issue(secret, ok.request, base) });
      }
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && files.serve(req, res, path === '/' ? '/index.html' : path)) return;
    throw new HttpError(404, 'Not found.');
  }

  async function serveMcp(req: IncomingMessage, res: ServerResponse, base: string): Promise<void> {
    const token = bearer(req);
    if (!isToken(token)) {
      req.resume();
      return void reply(res, 401, { error: 'invalid_token' }, { 'WWW-Authenticate': windowKey ? 'Bearer' : `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
    }
    if (!perToken.ok(hashToken(token))) throw new HttpError(429, 'Too many requests.');
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && k !== 'authorization') headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const hasBody = req.method === 'POST';
    const raw = hasBody ? await body(req, BODY.mcp) : undefined;
    const request = new Request(`${base}/mcp`, { method: req.method, headers, body: raw as any, signal: abort.signal });
    if (raw && raw.length < 20_000) {
      let name: unknown;
      try { name = JSON.parse(raw.toString('utf8'))?.params?.clientInfo?.name; } catch { /* the handler reports it */ }
      if (typeof name === 'string' && name) workspaces.notice(token, name.slice(0, 60));
    }
    const r = await mcp.fetch(request, { authInfo: { token, clientId: 'workspace', scopes: [], extra: { url: base } } });
    res.writeHead(r.status, { ...Object.fromEntries(r.headers), 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' });
    if (r.body) for await (const chunk of r.body as any) {
      // After a disconnect neither event below would ever fire.
      if (res.destroyed) break;
      if (!res.write(chunk) && !res.destroyed) await new Promise((ok) => (res.once('drain', ok), res.once('close', ok)));
    }
    res.end();
  }

  return { server, workspaces, chat };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const cfg = readConfig();
  const dir = process.env.STATIC_DIR ?? join(dirname(fileURLToPath(import.meta.url)), import.meta.filename.endsWith('.ts') ? '../dist' : '../dist');
  const { server, workspaces, chat } = createApp(cfg, dir, readChatConfig(process.env, cfg));
  server.listen(cfg.port, cfg.host, () => {
    const a = server.address();
    const port = typeof a === 'object' && a ? a.port : cfg.port;
    console.log(`${APP_NAME} is running at ${cfg.publicUrl?.origin ?? `http://${cfg.host.includes(':') ? `[${cfg.host}]` : cfg.host === '0.0.0.0' ? 'localhost' : cfg.host}:${port}`}`);
  });
  // SIGHUP comes when the terminal window is closed.
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(s, () => {
      chat.close();
      workspaces.closeAll();
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    });
}
