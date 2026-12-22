import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import * as z from 'zod';
import { APP_SLUG } from '../../src/config.ts';
import { TOOLS } from '../tools.ts';
import { deriveToken, hashToken, type Workspaces } from '../workspaces.ts';
import { Anthropic } from './anthropic.ts';
import { ClaudeCode } from './claude-code.ts';
import { stopAllPrograms } from './cli.ts';
import { Codex } from './codex.ts';
import { readKeys } from './keys.ts';
import { OpenAiCompatible } from './openai.ts';
import { homeFolder } from './programs.ts';
import { Setup, type Answer, type SetupConfig } from './setup.ts';
import { ChatProblem, clean, type ChatEvent, type Engine, type EngineId, type EngineInfo, type LocalEngine, type Memory } from './types.ts';

export interface ChatConfig {
  /** True only when the server listens on this computer alone and has no public address. */
  local: boolean;
  engines: EngineId[];
  claude: { bin?: string; models: string[]; env?: Record<string, string> };
  codex: { bin?: string; models: string[]; env?: Record<string, string>; args?: string[] };
  anthropic: { key?: string; baseUrl: string; models: string[] };
  openai: { key?: string; baseUrl?: string; models: string[]; vision: boolean };
  setup: SetupConfig;
  /** Reads keys.env again. Undefined when nothing has changed in it. */
  reread?: () => Pick<ChatConfig, 'anthropic' | 'openai'> | undefined;
}

const list = (v: string | undefined, d: string) => (v?.trim() ? v : d).split(',').map((s) => s.trim()).filter(Boolean);
function address(v: string | undefined, name: string): string | undefined {
  if (!v?.trim()) return undefined;
  const u = new URL(v);
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new Error(`${name} must be a plain http or https address.`);
  return u.href.replace(/\/+$/, '');
}

export function readChatConfig(env: NodeJS.ProcessEnv, server: { host: string; publicUrl?: URL }): ChatConfig {
  const all: EngineId[] = ['claude-code', 'codex', 'anthropic', 'openai'];
  const wanted = list(env.CHAT_ENGINES, all.join(','));
  for (const w of wanted) if (w !== 'none' && !all.includes(w as EngineId)) throw new Error(`CHAT_ENGINES knows ${all.join(', ')} and none, not "${w}".`);
  const local = ['127.0.0.1', '::1', 'localhost'].includes(server.host) && !server.publicUrl;
  const user = process.platform === 'win32' ? env.USERPROFILE : env.HOME, home = user ? join(user, `.${APP_SLUG}`) : homeFolder();
  // Not on a shared server, where every visitor could spend the keys: there they must be set on purpose.
  let text = '', keys: Record<string, string> = {};
  const read = () => {
    keys = local ? readKeys(home) : {};
    return text !== (text = JSON.stringify(keys));
  };
  read();
  const apis = () => {
    // The real environment wins, also with an empty value.
    try { return readApis({ ...keys, ...env }); } catch (e) {
      const own = readApis(env);
      console.error(`keys.env is ignored: ${(e as Error).message}`);
      return own;
    }
  };
  return {
    local, engines: all.filter((e) => wanted.includes(e)),
    claude: { bin: env.CLAUDE_BIN, models: list(env.CLAUDE_CODE_MODELS, 'default,opus,sonnet,haiku') },
    codex: { bin: env.CODEX_BIN, models: list(env.CODEX_MODELS, 'default') },
    ...apis(),
    setup: { home, registry: registry(env.PROGRAM_REGISTRY) },
    reread: () => (read() ? apis() : undefined),
  };
}
function readApis(env: NodeJS.ProcessEnv): Pick<ChatConfig, 'anthropic' | 'openai'> {
  const openaiKey = env.OPENAI_API_KEY?.trim() || undefined;
  return {
    anthropic: { key: env.ANTHROPIC_API_KEY?.trim() || undefined, baseUrl: address(env.ANTHROPIC_BASE_URL, 'ANTHROPIC_BASE_URL') ?? 'https://api.anthropic.com', models: list(env.ANTHROPIC_MODELS, 'claude-opus-5-6,claude-sonnet-5-6,claude-haiku-5-5') },
    openai: { key: openaiKey, baseUrl: address(env.OPENAI_BASE_URL, 'OPENAI_BASE_URL') ?? (openaiKey ? 'https://api.openai.com/v1' : undefined), models: list(env.OPENAI_MODELS, ''), vision: env.OPENAI_VISION !== '0' },
  };
}
/** Where programs come from. Only for tests and company mirrors, and only from the server's settings. */
function registry(v: string | undefined): string {
  const url = address(v, 'PROGRAM_REGISTRY') ?? 'https://registry.npmjs.org';
  if (!/^https:|^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(url)) throw new Error('PROGRAM_REGISTRY must use https, except on this computer.');
  return url;
}

const Body = z.object({
  chat: z.string().regex(/^[A-Za-z0-9_-]{6,40}$/), engine: z.enum(['claude-code', 'codex', 'anthropic', 'openai']), model: z.string().max(200),
  text: z.string().min(1).max(40_000),
  pictures: z.array(z.object({ mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']), data: z.string().max(8_000_000).regex(/^[A-Za-z0-9+/]+=*$/) })).max(6).default([]),
  history: z.array(z.object({ role: z.enum(['user', 'ai']), text: z.string().max(20_000) })).max(40).default([]),
});

const TURN_MS = 20 * 60_000;
/** A model that keeps calling tools without getting anywhere must not run on at your expense. */
const MAX_TOOL_CALLS = 80;
/** Characters kept for all conversations together. They hold pictures, and anyone who can open the page can start one. */
const MEMORY_MAX = 100_000_000;
const weigh = (v: unknown): number => (typeof v === 'string' ? v.length : v && typeof v === 'object' ? Object.values(v).reduce((n: number, x) => n + weigh(x), 8) : 8);

export class Chat {
  private engines: Map<EngineId, Engine>;
  private memory = new Map<string, { m: Memory; at: number }>();
  private active = new Map<string, AbortController>();
  private seen = new Map<EngineId, { at: number; info: Promise<EngineInfo> }>();
  private readonly installer: Setup;

  constructor(private readonly cfg: ChatConfig, private readonly workspaces: Workspaces) {
    const { home } = cfg.setup;
    const make: Record<EngineId, () => Engine> = {
      'claude-code': () => new ClaudeCode({ ...cfg.claude, home }), codex: () => new Codex({ ...cfg.codex, home }), anthropic: () => new Anthropic(cfg.anthropic), openai: () => new OpenAiCompatible(cfg.openai),
    };
    this.engines = new Map(cfg.engines.map((e) => [e, make[e]()]));
    this.installer = new Setup(cfg.setup, (id) => this.engines.get(id) as LocalEngine | undefined, (id) => this.seen.delete(id));
  }

  /**
   * The command-line programs run with your account on this computer. They are offered only to a browser on the same
   * computer, and never through a proxy, so nobody else can spend your subscription. Many proxies add no header of
   * their own but pass on the host name, so that has to be this computer as well.
   */
  private allowed(id: EngineId, req: IncomingMessage): boolean {
    if (id !== 'claude-code' && id !== 'codex') return true;
    const from = req.socket.remoteAddress ?? '';
    const proxied = Object.keys(req.headers).some((h) => h === 'forwarded' || h === 'via' || h.startsWith('x-forwarded-') || h === 'x-real-ip' || h.startsWith('cf-'));
    return this.cfg.local && !proxied && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '') && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(from);
  }

  /** Installing and signing in. The same rule as for using the programs, whatever the request is. */
  async setup(req: IncomingMessage, what: string, secret: string, body: unknown): Promise<Answer> {
    if (!this.allowed('claude-code', req)) return { status: 403, body: { error: 'This is possible only on the computer that runs the server.' } };
    return this.installer.handle(what, body, hashToken(secret));
  }

  /** Takes over keys that the user has just written into keys.env. */
  private takeKeys(): void {
    const next = this.cfg.reread?.();
    if (!next) return;
    Object.assign(this.cfg, next);
    if (this.engines.has('anthropic')) this.engines.set('anthropic', new Anthropic(next.anthropic));
    if (this.engines.has('openai')) this.engines.set('openai', new OpenAiCompatible(next.openai));
  }

  async list(req: IncomingMessage, fresh: boolean): Promise<EngineInfo[]> {
    if (fresh) this.takeKeys();
    return Promise.all([...this.engines].filter(([id]) => this.allowed(id, req)).map(([id, e]) => {
      const known = this.seen.get(id);
      if (known && !fresh && Date.now() - known.at < 60_000) return known.info;
      const info = e.info().catch((): EngineInfo => ({ id, models: [], ready: false, problem: 'engine' }));
      this.seen.set(id, { at: Date.now(), info });
      return info;
    }));
  }

  async send(req: IncomingMessage, res: ServerResponse, secret: string, raw: unknown, mcpUrl: string): Promise<void> {
    const parsed = Body.safeParse(raw);
    const answer = (status: number, error: string) => void res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error }));
    if (!parsed.success) return answer(400, 'Invalid message.');
    const b = parsed.data, engine = this.engines.get(b.engine);
    if (!engine || !this.allowed(b.engine, req)) return answer(403, 'This engine is not available here.');
    // Before the first wait: someone who leaves while an engine is being checked must not start a turn.
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    const info = (await this.list(req, false)).find((i) => i.id === b.engine);
    if (abort.signal.aborted) return;
    // Model names go into a command line or a request, so only listed ones pass. An endpoint that did not tell its models may still answer.
    const listed = info?.models ?? [], program = b.engine === 'claude-code' || b.engine === 'codex';
    if ((listed.length || program) && !listed.includes(b.model)) return answer(400, 'Unknown model.');
    const token = deriveToken(secret);
    if (this.active.has(token)) return answer(409, 'busy');
    if ([...this.active].length >= 8) return answer(503, 'Too many chats at once.');

    this.active.set(token, abort);
    const timer = setTimeout(() => abort.abort(), TURN_MS);
    // A tool can take minutes. After a stop nobody waits for it, and the place is free again.
    const stopped = new Promise<never>((_, no) => abort.signal.addEventListener('abort', () => no(abort.signal.reason), { once: true }));
    stopped.catch(() => {});
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' });
    res.flushHeaders();
    const write = (e: ChatEvent | { type: 'ping' }) => { if (!res.writableEnded) res.write(`${JSON.stringify(e)}\n`); };
    const beat = setInterval(() => write({ type: 'ping' }), 15_000);
    try {
      const memory = this.recall(`${token}/${b.chat}/${b.engine}`);
      const run = engine.run({ text: b.text, pictures: b.pictures, model: b.model, history: b.history }, memory, {
        signal: abort.signal, mcp: { url: mcpUrl, key: token },
        tool: (name, args) => {
          const t = TOOLS.find((x) => x.name === name)!;
          return Promise.race([this.workspaces.call(token, name, args, t.timeoutMs, mcpUrl.replace(/\/mcp$/, '')), stopped]);
        },
      });
      let tools = 0;
      for await (const e of run) {
        write(e);
        if (e.type === 'tool' && e.state === 'start' && ++tools > MAX_TOOL_CALLS) {
          write({ type: 'end', reason: 'limit' });
          break;
        }
        if (e.type === 'error' && e.code === 'signin') this.seen.delete(b.engine);
      }
    } catch (e) {
      const message = clean(String((e as Error)?.message ?? 'Unknown error'), [this.cfg.anthropic.key, this.cfg.openai.key]);
      if (!abort.signal.aborted) write({ type: 'error', code: e instanceof ChatProblem ? e.code : 'engine', message });
    } finally {
      clearTimeout(timer);
      clearInterval(beat);
      this.active.delete(token);
      this.forget();
      res.end();
    }
  }

  /** Drops the oldest conversations when all together are too large. The browser then tells them again. */
  private forget(): void {
    let left = MEMORY_MAX;
    for (const [k, v] of [...this.memory].reverse()) if ((left -= weigh(v.m.data)) < 0) this.memory.delete(k);
  }

  private recall(key: string): Memory {
    const now = Date.now();
    for (const [k, v] of this.memory) if (now - v.at > 12 * 3600_000 || this.memory.size > 60) this.memory.delete(k);
    const known = this.memory.get(key) ?? { m: {}, at: now };
    this.memory.delete(key);
    known.at = now;
    this.memory.set(key, known);
    return known.m;
  }

  close(): void {
    for (const a of this.active.values()) a.abort();
    this.installer.close();
    stopAllPrograms();
  }
}
