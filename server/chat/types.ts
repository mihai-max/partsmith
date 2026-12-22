import type { ToolResult } from '../workspaces.ts';

export type ProblemCode = 'not-installed' | 'signin' | 'no-key' | 'key' | 'limit' | 'network' | 'engine' | 'unsafe';

export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; state: 'start' | 'done' | 'failed' }
  | { type: 'error'; code: ProblemCode; message: string }
  | { type: 'end'; reason: 'done' | 'limit' };

export interface Picture { mime: string; data: string }
export interface Request {
  text: string;
  pictures: Picture[];
  model: string;
  /** Earlier turns as plain text, used only when the engine has lost its own memory of them. */
  history: { role: 'user' | 'ai'; text: string }[];
}
export interface Context {
  signal: AbortSignal;
  /** Calls one of the workshop tools in the browser tab. */
  tool(name: string, args: unknown): Promise<ToolResult>;
  /** For engines that reach the tools over MCP themselves. */
  mcp: { url: string; key: string };
}
/** What an engine remembers between turns. Kept in memory by the server, never sent to the browser. */
export interface Memory { data?: unknown }

export type EngineId = 'claude-code' | 'codex' | 'anthropic' | 'openai';
export interface EngineInfo { id: EngineId; models: string[]; ready: boolean; problem?: ProblemCode; detail?: string }
export interface Engine {
  id: EngineId;
  info(): Promise<EngineInfo>;
  run(r: Request, memory: Memory, c: Context): AsyncGenerator<ChatEvent>;
}

export class ChatProblem extends Error {
  constructor(readonly code: ProblemCode, message: string) { super(message); }
}

/** Keeps keys out of messages, in case a provider repeats them. */
export function clean(message: string, secrets: (string | undefined)[] = []): string {
  let m = message;
  // Before anything else changes the text, or a key with an odd character in it would no longer match.
  for (const s of secrets) if (s && s.length > 6) m = m.split(s).join('***');
  return m.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/\b(sk-|psm_|pst_)[A-Za-z0-9_-]{8,}/g, '$1***').trim().slice(0, 500);
}
