import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_SLUG } from '../../src/config.ts';
import { capture, childEnv, jsonLines, versionOf, type Finished } from './cli.ts';
import { findProgram, OWN_COPY, type Program } from './programs.ts';
import { retell, SHORT_PROMPT } from './prompt.ts';
import { clean, type ChatEvent, type Context, type EngineInfo, type LocalEngine, type Memory, type Method, type ProblemCode, type Request } from './types.ts';

/**
 * The user's own, unmodified Claude Code, started in print mode on this computer. Partsmith never sees the login:
 * signing in happens in Claude Code itself. All built-in tools are off and only the workshop's MCP server is loaded,
 * so a turn can change the model in the tab and nothing else.
 */
export class ClaudeCode implements LocalEngine {
  readonly id = 'claude-code' as const;
  readonly signOut = ['auth', 'logout'];
  constructor(private readonly o: { bin?: string; models: string[]; env?: Record<string, string>; home?: string }) {}

  program() { return findProgram(this.id, this.o); }
  get fixed() { return !!this.o.bin; }
  /** Our own copy is updated by Partsmith alone, after asking. Claude Code has a documented switch for that. */
  env(p: Program, extra: Record<string, string> = {}) { return childEnv({ ...(p.managed ? OWN_COPY : {}), ...extra, ...this.o.env }); }
  signIn(method: Method) { return ['auth', 'login', ...(method === 'console' ? ['--console'] : [])]; }

  async account(p: Program, signal?: AbortSignal): Promise<{ signedIn?: boolean; account?: string }> {
    const { out } = await capture(p, ['auth', 'status'], this.env(p), undefined, signal);
    try {
      const s = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
      if (typeof s.loggedIn !== 'boolean') return {};
      // The answer also holds a name and an e-mail address. Only one of these words leaves this function.
      const plan = /^[a-z]{2,16}$/.exec(String(s.subscriptionType ?? '').toLowerCase())?.[0];
      const kind = plan ?? ({ 'claude.ai': 'subscription', api_key: 'console', api_key_helper: 'api-key', oauth_token: 'token', third_party: 'third-party' } as Record<string, string>)[s.authMethod];
      return { signedIn: s.loggedIn, ...(s.loggedIn && kind ? { account: kind } : {}) };
    } catch { return {}; /* an older version without this command: the first message will tell */ }
  }

  async info(): Promise<EngineInfo> {
    const base = { id: this.id, models: this.o.models };
    const p = this.program();
    if (!p) return { ...base, ready: false, problem: 'not-installed' };
    const [version, { signedIn, account }] = await Promise.all([versionOf(p, this.env(p)), this.account(p)]);
    const more = { ...(version ? { version } : {}), ...(p.managed ? { managed: true } : {}), ...(account ? { account } : {}) };
    return signedIn === false ? { ...base, ...more, ready: false, problem: 'signin' } : { ...base, ...more, ready: true };
  }

  async *run(r: Request, memory: Memory, c: Context): AsyncGenerator<ChatEvent> {
    const p = this.program();
    if (!p) return yield { type: 'error', code: 'not-installed', message: '' };
    const dir = mkdtempSync(join(tmpdir(), `${APP_SLUG}-`));
    try {
      // The key stays out of the file and out of the command line; the program reads it from its environment.
      writeFileSync(join(dir, 'mcp.json'), JSON.stringify({ mcpServers: { [APP_SLUG]: { type: 'http', url: c.mcp.url, headers: { Authorization: 'Bearer ${WORKSHOP_KEY}' } } } }), { mode: 0o600 });
      writeFileSync(join(dir, 'prompt.txt'), SHORT_PROMPT, { mode: 0o600 });
      const args = [
        '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
        '--tools', '', '--strict-mcp-config', '--mcp-config', join(dir, 'mcp.json'), '--allowedTools', `mcp__${APP_SLUG}__*`,
        '--permission-mode', 'dontAsk', '--setting-sources', '', '--disable-slash-commands', '--system-prompt-file', join(dir, 'prompt.txt'),
        ...(r.model && r.model !== 'default' ? ['--model', r.model] : []),
      ];
      const env = this.env(p, {
        WORKSHOP_KEY: c.mcp.key, MCP_TOOL_TIMEOUT: '300000', MAX_MCP_OUTPUT_TOKENS: '60000',
        // Without the first one, "@~/.ssh/id_rsa" in a message puts that file into the conversation, with all tools off.
        CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      });
      const known = memory.data as string | undefined;
      const result = yield* this.turn(p, [...args, ...(known ? ['--resume', known] : [])], known ? r.text : retell(r.history, r.text), r, env, memory, c);
      if (result === 'lost') {
        memory.data = undefined;
        yield* this.turn(p, args, retell(r.history, r.text), r, env, memory, c);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private async *turn(p: Program, args: string[], text: string, r: Request, env: Record<string, string>, memory: Memory, c: Context): AsyncGenerator<ChatEvent, 'ok' | 'lost'> {
    const message = { type: 'user', message: { role: 'user', content: [...r.pictures.map((x) => ({ type: 'image', source: { type: 'base64', media_type: x.mime, data: x.data } })), { type: 'text', text }] } };
    const end: Finished = { code: null, stderr: '' };
    let finished = false, streamed = false, checked = false;
    for await (const m of jsonLines(p, args, `${JSON.stringify(message)}\n`, env, c.signal, end)) {
      if (m.type === 'system' && m.subtype === 'init') {
        const extra = Array.isArray(m.tools) ? m.tools.map(String).filter((t: string) => !t.startsWith(`mcp__${APP_SLUG}__`)) : [];
        // A future version might ignore an option above. Better no chat than a chat with a shell.
        if (extra.length || !Array.isArray(m.tools)) return yield { type: 'error', code: 'unsafe', message: extra.slice(0, 5).join(', ') }, 'ok';
        checked = true;
        memory.data = m.session_id;
      } else if (!checked && ['stream_event', 'assistant', 'user'].includes(m.type)) {
        return yield { type: 'error', code: 'unsafe', message: '' }, 'ok';
      } else if (m.type === 'stream_event' && !m.parent_tool_use_id) {
        const e = m.event;
        if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') (streamed = true), yield { type: 'text', text: e.delta.text };
        else if (e?.type === 'content_block_start' && e.content_block?.type === 'text' && streamed) yield { type: 'text', text: '\n\n' };
        else if (e?.type === 'content_block_start' && e.content_block?.type === 'tool_use') yield { type: 'tool', id: e.content_block.id, name: short(e.content_block.name), state: 'start' };
      } else if (m.type === 'user' && Array.isArray(m.message?.content)) {
        for (const x of m.message.content) if (x.type === 'tool_result') yield { type: 'tool', id: x.tool_use_id, name: '', state: x.is_error ? 'failed' : 'done' };
      } else if (m.type === 'result') {
        finished = true;
        const said = String(m.result ?? (Array.isArray(m.errors) ? m.errors.join(' ') : ''));
        if (m.is_error && /No conversation found/i.test(said + end.stderr)) return 'lost';
        if (m.is_error) yield { type: 'error', ...sort(said || end.stderr) };
        else yield { type: 'end', reason: 'done' };
      }
    }
    if (!finished && /No conversation found/i.test(end.stderr)) return 'lost';
    if (!finished && !c.signal.aborted) yield { type: 'error', ...sort(end.stderr) };
    return 'ok';
  }
}

const short = (name: string) => name.replace(/^mcp__[^_]+__/, '');
function sort(message: string): { code: ProblemCode; message: string } {
  const code: ProblemCode = /\/login|not logged in|log ?in again|authenticat|invalid api key|oauth/i.test(message) ? 'signin' : /limit|quota|credit|overloaded|429|529/i.test(message) ? 'limit' : /ENOTFOUND|ECONN|network|timed? ?out|fetch failed/i.test(message) ? 'network' : 'engine';
  return { code, message: clean(message) };
}
