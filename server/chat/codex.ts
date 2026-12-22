import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_SLUG } from '../../src/config.ts';
import { capture, childEnv, jsonLines, versionOf, type Finished } from './cli.ts';
import { findProgram, type Program } from './programs.ts';
import { retell, SHORT_PROMPT } from './prompt.ts';
import { clean, type ChatEvent, type Context, type EngineInfo, type LocalEngine, type Memory, type ProblemCode, type Request } from './types.ts';

/** Codex features that reach beyond this chat. All are switched off if the installed version has them. */
const OFF = ['shell_tool', 'unified_exec', 'view_image', 'apps', 'plugins', 'remote_plugin', 'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'image_generation', 'multi_agent', 'goals', 'hooks', 'tool_suggest', 'memories', 'skill_mcp_dependency_install'];

/** The user's own Codex, started with `codex exec` on this computer. Same idea as with Claude Code. */
export class Codex implements LocalEngine {
  readonly id = 'codex' as const;
  private features?: { of: string; off: string[] };
  readonly signOut = ['logout'];
  constructor(private readonly o: { bin?: string; models: string[]; env?: Record<string, string>; args?: string[]; home?: string }) {}

  program() { return findProgram(this.id, this.o); }
  get fixed() { return !!this.o.bin; }
  env(_: Program, extra: Record<string, string> = {}) { return childEnv({ ...extra, ...this.o.env }); }
  signIn() { return ['login']; }

  async account(p: Program, signal?: AbortSignal): Promise<{ signedIn?: boolean; account?: string }> {
    const { out } = await capture(p, ['login', 'status'], this.env(p), undefined, signal);
    if (/not logged in/i.test(out)) return { signedIn: false };
    const by = /logged in using (chatgpt|an api key|access token)/i.exec(out)?.[1].toLowerCase();
    return by ? { signedIn: true, account: by === 'chatgpt' ? by : by === 'an api key' ? 'api-key' : 'token' } : {};
  }

  /** Codex refuses unknown feature names, so ask it which ones it knows, and ask again after an update. */
  private async switches(p: Program, again = false): Promise<string[]> {
    const of = [p.file, ...p.prefix].join(' ');
    if (again || this.features?.of !== of) {
      const { out } = await capture(p, ['features', 'list'], this.env(p));
      const known = new Set(out.split('\n').filter((l) => !/\bremoved\b/.test(l)).map((l) => l.trim().split(/\s+/)[0]));
      this.features = { of, off: OFF.filter((f) => known.has(f)) };
    }
    return this.features!.off;
  }

  async info(): Promise<EngineInfo> {
    const base = { id: this.id, models: this.o.models };
    const p = this.program();
    if (!p) return { ...base, ready: false, problem: 'not-installed' };
    const off = await this.switches(p, true);
    const [version, { signedIn, account }] = await Promise.all([versionOf(p, this.env(p)), this.account(p)]);
    const more = { ...(version ? { version } : {}), ...(p.managed ? { managed: true } : {}), ...(account ? { account } : {}) };
    if (!off.includes('shell_tool')) return { ...base, ...more, ready: false, problem: 'unsafe', detail: 'shell_tool' };
    return signedIn === false && !this.o.args ? { ...base, ...more, ready: false, problem: 'signin' } : { ...base, ...more, ready: true };
  }

  async *run(r: Request, memory: Memory, c: Context): AsyncGenerator<ChatEvent> {
    const p = this.program();
    if (!p) return yield { type: 'error', code: 'not-installed', message: '' };
    const off = await this.switches(p);
    if (!off.includes('shell_tool')) return yield { type: 'error', code: 'unsafe', message: 'shell_tool' };
    const dir = mkdtempSync(join(tmpdir(), `${APP_SLUG}-`));
    try {
      const pictures = r.pictures.map((x, i) => {
        const f = join(dir, `picture-${i}.${x.mime.split('/')[1]}`);
        writeFileSync(f, Buffer.from(x.data, 'base64'), { mode: 0o600 });
        return f;
      });
      const set = (key: string, value: unknown) => ['-c', `${key}=${typeof value === 'string' ? toml(value) : value}`];
      const args = [
        '--json', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
        ...off.flatMap((f) => ['--disable', f]),
        ...set('sandbox_mode', 'read-only'), ...set('approval_policy', 'never'), ...set('web_search', 'disabled'), ...set('developer_instructions', SHORT_PROMPT),
        // No AGENTS.md from the folders above ours, which Codex reads when the home folder is a Git repository.
        ...set('project_doc_max_bytes', 0),
        ...set(`mcp_servers.${APP_SLUG}`, new Raw(`{url=${toml(c.mcp.url)},bearer_token_env_var="WORKSHOP_KEY",tool_timeout_sec=300,required=true,default_tools_approval_mode="approve"}`)),
        ...(r.model && r.model !== 'default' ? ['-m', r.model] : []), ...pictures.flatMap((f) => ['-i', f]), ...(this.o.args ?? []),
      ];
      const env = this.env(p, { WORKSHOP_KEY: c.mcp.key });
      const known = memory.data as string | undefined;
      const result = known ? yield* this.turn(p, ['exec', 'resume', ...args, '--', known, '-'], r.text, env, memory, c) : 'lost';
      if (result === 'lost') {
        memory.data = undefined;
        yield* this.turn(p, ['exec', ...args, '--', '-'], retell(r.history, r.text), env, memory, c);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private async *turn(p: Program, args: string[], text: string, env: Record<string, string>, memory: Memory, c: Context): AsyncGenerator<ChatEvent, 'ok' | 'lost'> {
    const end: Finished = { code: null, stderr: '' };
    let finished = false, spoke = false, last = '';
    for await (const m of jsonLines(p, args, text, env, c.signal, end)) {
      if (m.type === 'thread.started') memory.data = m.thread_id;
      else if (m.type === 'item.started' || m.type === 'item.completed') {
        const i = m.item ?? {}, done = m.type === 'item.completed';
        const foreign = beyond(i);
        if (foreign) return yield { type: 'error', code: 'unsafe', message: foreign }, 'ok';
        if (i.type === 'mcp_tool_call') yield { type: 'tool', id: i.id, name: String(i.tool), state: !done ? 'start' : i.error || i.status === 'failed' || i.result?.isError || i.result?.is_error ? 'failed' : 'done' };
        else if (i.type === 'agent_message' && done) (yield { type: 'text', text: (spoke ? '\n\n' : '') + i.text }), (spoke = true);
        else if (i.type === 'error' && i.severity !== 'warning') last = String(i.message);
      } else if (m.type === 'error') last = String(m.message ?? '');
      else if (m.type === 'turn.failed') (finished = true), yield { type: 'error', ...sort(String(m.error?.message ?? last)) };
      else if (m.type === 'turn.completed') (finished = true), yield { type: 'end', reason: 'done' };
    }
    if (finished || c.signal.aborted) return 'ok';
    if (/no (rollout|session|thread|conversation)|not found/i.test(end.stderr) && args[1] === 'resume') return 'lost';
    yield { type: 'error', ...sort(last || end.stderr) };
    return 'ok';
  }
}

/**
 * Names what a step did beyond this chat, in case a version brings a tool that the switches above do not cover.
 * "codex" is the name Codex itself uses when it lists what our server offers.
 */
function beyond(i: any): string {
  if (i.type === 'command_execution' || i.type === 'web_search' || (i.type === 'file_change' && i.status === 'completed')) return i.type;
  return i.type === 'mcp_tool_call' && i.server !== APP_SLUG && i.server !== 'codex' ? clean(String(i.server)).slice(0, 60) : '';
}

class Raw { constructor(private readonly s: string) {} toString() { return this.s; } }
/** A TOML basic string. JSON escapes are valid TOML apart from \/ (never written by JSON.stringify) and DEL. */
const toml = (s: string) => JSON.stringify(s).replace(/\u007f/g, '\\u007F');
function sort(message: string): { code: ProblemCode; message: string } {
  const text = message.replace(/^WARNING.*$/gm, '').replace(/^\s*Error:\s*/gm, '').trim();
  const code: ProblemCode = /not logged in|codex login|log ?in again|401|unauthori[sz]ed|token.*(expired|invalid)/i.test(text) ? 'signin' : /usage limit|rate limit|quota|429/i.test(text) ? 'limit' : /connect|network|timed? ?out|dns/i.test(text) ? 'network' : 'engine';
  return { code, message: clean(text) };
}
