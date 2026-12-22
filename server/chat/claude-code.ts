import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_SLUG } from '../../src/config.ts';
import { capture, childEnv, findProgram, jsonLines, type Finished } from './cli.ts';
import { retell, SHORT_PROMPT } from './prompt.ts';
import { clean, type ChatEvent, type Context, type Engine, type EngineInfo, type Memory, type ProblemCode, type Request } from './types.ts';

/**
 * The user's own, unmodified Claude Code, started in print mode on this computer. Partsmith never sees the login:
 * signing in happens in Claude Code itself. All built-in tools are off and only the workshop's MCP server is loaded,
 * so a turn can change the model in the tab and nothing else.
 */
export class ClaudeCode implements Engine {
  readonly id = 'claude-code' as const;
  constructor(private readonly o: { bin?: string; models: string[]; env?: Record<string, string> }) {}

  private program() { return findProgram('claude', '@anthropic-ai/claude-code', this.o.bin); }

  async info(): Promise<EngineInfo> {
    const base = { id: this.id, models: this.o.models };
    const p = this.program();
    if (!p) return { ...base, ready: false, problem: 'not-installed' };
    const { out } = await capture(p, ['auth', 'status'], childEnv(this.o.env ?? {}));
    try {
      if (JSON.parse(out.slice(out.indexOf('{'))).loggedIn === false) return { ...base, ready: false, problem: 'signin' };
    } catch { /* an older version without this command: the first message will tell */ }
    return { ...base, ready: true };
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
      const env = childEnv({
        WORKSHOP_KEY: c.mcp.key, MCP_TOOL_TIMEOUT: '300000', MAX_MCP_OUTPUT_TOKENS: '60000',
        // Without the first one, "@~/.ssh/id_rsa" in a message puts that file into the conversation, with all tools off.
        CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ...this.o.env,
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

  private async *turn(p: NonNullable<ReturnType<typeof findProgram>>, args: string[], text: string, r: Request, env: Record<string, string>, memory: Memory, c: Context): AsyncGenerator<ChatEvent, 'ok' | 'lost'> {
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
