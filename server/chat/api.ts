import * as z from 'zod';
import { TOOLS } from '../tools.ts';
import type { ToolResult } from '../workspaces.ts';
import { ChatProblem, clean, type ProblemCode } from './types.ts';

export const ROUNDS = 40;

/** The same tools that MCP clients get, as plain JSON schemas. */
export const SCHEMAS = TOOLS.map((t) => {
  const { $schema: _s, ...schema } = z.toJSONSchema(t.input, { io: 'input' }) as Record<string, unknown>;
  return { name: t.name, description: t.description, schema };
});

/** Yields the `data:` payloads of a server-sent event stream. */
export async function* events(r: Response): AsyncGenerator<any> {
  let buffer = '';
  for await (const chunk of r.body!.pipeThrough(new TextDecoderStream()) as any as AsyncIterable<string>) {
    buffer += chunk;
    if (buffer.length > 20_000_000) throw new ChatProblem('engine', 'The answer was too long.');
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop()!;
    for (const l of lines) {
      if (!l.startsWith('data:')) continue;
      const d = l.slice(5).trim();
      if (!d || d === '[DONE]') continue;
      try { yield JSON.parse(d); } catch { /* a broken line is skipped */ }
    }
  }
}

export async function post(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal, secret?: string): Promise<Response> {
  let r: Response;
  try {
    // Redirects are refused: they could carry the key to another host.
    r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal, redirect: 'error' });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new ChatProblem('network', clean(String((e as any)?.cause?.message ?? (e as Error).message), [secret]));
  }
  if (r.ok && r.body) return r;
  const text = (await r.text().catch(() => '')).slice(0, 4000);
  let message = text;
  try { const j = JSON.parse(text); message = String(j.error?.message ?? j.message ?? j.error ?? text); } catch { /* plain text */ }
  const code: ProblemCode = r.status === 401 || r.status === 403 ? 'key' : r.status === 429 || r.status === 529 ? 'limit' : 'engine';
  throw new ChatProblem(code, clean(`${r.status}: ${message}`, [secret]));
}

export const textOf = (r: ToolResult) => r.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');

/** Arguments the model wrote. The page checks types only loosely, so the schema is applied here, as MCP does. */
export function parseArgs(name: string, raw: unknown): { ok: true; args: unknown } | { ok: false; message: string } {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return { ok: false, message: `There is no tool "${name}".` };
  let v = raw;
  if (typeof raw === 'string') try { v = JSON.parse(raw || '{}'); } catch { return { ok: false, message: 'The arguments are not valid JSON.' }; }
  const p = t.input.safeParse(v);
  return p.success ? { ok: true, args: p.data } : { ok: false, message: `Invalid arguments: ${z.prettifyError(p.error)}` };
}
export const failed = (message: string): ToolResult => ({ isError: true, content: [{ type: 'text', text: message }] });
