import type { ToolResult } from '../workspaces.ts';
import type { LocalId, Program } from './programs.ts';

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
export interface EngineInfo {
  id: EngineId; models: string[]; ready: boolean; problem?: ProblemCode; detail?: string;
  version?: string;
  /** Partsmith's own copy of the program, which it can update and remove. */
  managed?: boolean;
  /** The kind of account in one word, such as max or console. Never a name or an address. */
  account?: string;
}
export interface Engine {
  id: EngineId;
  info(): Promise<EngineInfo>;
  run(r: Request, memory: Memory, c: Context): AsyncGenerator<ChatEvent>;
}

/** An engine that is a program on this computer, with its own sign-in. */
export interface LocalEngine extends Engine {
  id: LocalId;
  program(): Program | undefined;
  /** Named in the settings (CLAUDE_BIN, CODEX_BIN), so it wins over everything Partsmith could install. */
  fixed: boolean;
  env(p: Program, extra?: Record<string, string>): Record<string, string>;
  /** Asks the program. `signedIn` is undefined when it gives no clear answer. */
  account(p: Program, signal?: AbortSignal): Promise<{ signedIn?: boolean; account?: string }>;
  /** The program's own commands. */
  signIn(method: Method): string[];
  signOut: string[];
}
export type Method = 'subscription' | 'console' | 'chatgpt';

export class ChatProblem extends Error {
  constructor(readonly code: ProblemCode, message: string) { super(message); }
}

export type Problem = 'network' | 'integrity' | 'space' | 'unsupported' | 'timeout' | 'engine';
/** Why an installation or a sign-in did not work. */
export class SetupProblem extends Error {
  constructor(readonly problem: Problem, message = '') { super(message); }
}

/** Keeps keys out of messages, in case a provider repeats them. */
export function clean(message: string, secrets: (string | undefined)[] = []): string {
  let m = message;
  // Before anything else changes the text, or a key with an odd character in it would no longer match.
  for (const s of secrets) if (s && s.length > 6) m = m.split(s).join('***');
  return m.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/\b(sk-|psm_|pst_)[A-Za-z0-9_-]{8,}/g, '$1***').trim().slice(0, 500);
}

/** For what a program prints around a sign-in. Beyond keys, this drops addresses, e-mail addresses and anything that looks like a code. */
export function cleanOutput(text: string): string {
  const plain = text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '');
  const last = plain.split(/[\r\n]+/).map((l) => l.trim()).filter((l) => l && !/:\/\/|paste code|^WARNING/i.test(l)).slice(-3).join(' ');
  return clean(last.replace(/\S+@\S+/g, '***').replace(/\b(code|token|key|secret|state)\b(["']?\s*(?:[:=]|is\b)?\s*)(?=\S*\d)\S{5,}/gi, '$1$2***').replace(/[\w+/=.~%#-]{20,}|\b[A-Z0-9]{4,}(-[A-Z0-9]{4,})+\b|\b\d{6,}\b/g, '***')).slice(0, 300);
}
