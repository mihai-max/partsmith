import { createHash, randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import * as z from 'zod';

/**
 * A browser tab holds a random secret and keeps a stream open. An AI client holds a token
 * that is derived from that secret with a one-way function: it can drive the tab, but it
 * cannot pose as the tab. The server stores neither, only a hash while the tab is connected.
 */
const SECRET = /^pst_[A-Za-z0-9_-]{43}$/;
const TOKEN = /^psm_[A-Za-z0-9_-]{43}$/;
const sha = (s: string) => createHash('sha256').update(s).digest('base64url');
export const hashToken = sha;

export const deriveToken = (secret: string) => `psm_${sha(`mcp\0${secret}`)}`;
export const isSecret = (s: string | undefined): s is string => !!s && SECRET.test(s);
export const isToken = (s: string | undefined): s is string => !!s && TOKEN.test(s);

export const ToolResult = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.union([
    z.object({ type: z.literal('text'), text: z.string().max(400_000) }),
    z.object({ type: z.literal('image'), data: z.string().max(8_000_000).regex(/^[A-Za-z0-9+/]+=*$/), mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']) }),
  ])).min(1).max(20),
});
export type ToolResult = z.infer<typeof ToolResult>;

interface Pending { resolve(r: ToolResult): void; timer: NodeJS.Timeout }
interface Tab { res: ServerResponse; pending: Map<string, Pending>; beat: NodeJS.Timeout }

const text = (t: string, isError = false): ToolResult => ({ isError, content: [{ type: 'text', text: t }] });

export class Workspaces {
  private tabs = new Map<string, Tab>();
  constructor(private readonly max: number) {}

  get size(): number { return this.tabs.size; }

  open(secret: string, res: ServerResponse): boolean {
    const key = sha(deriveToken(secret));
    const old = this.tabs.get(key);
    if (!old && this.tabs.size >= this.max) return false;
    if (old) this.drop(key, old, 'replaced');
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const tab: Tab = { res, pending: new Map(), beat: setInterval(() => res.write('{"type":"ping"}\n'), 15_000) };
    this.tabs.set(key, tab);
    res.write('{"type":"hello"}\n');
    res.on('close', () => {
      if (this.tabs.get(key) === tab) this.drop(key, tab);
    });
    return true;
  }

  private drop(key: string, tab: Tab, why?: string): void {
    clearInterval(tab.beat);
    this.tabs.delete(key);
    for (const p of tab.pending.values()) {
      clearTimeout(p.timer);
      p.resolve(text('The browser tab was closed or reloaded while it worked on this. Ask the user to keep it open, then try again.', true));
    }
    tab.pending.clear();
    if (why) tab.res.end(`{"type":"${why}"}\n`);
  }

  /** The AI side. `notice` tells the tab that a client is present, without a tool call. */
  notice(token: string, client: string): void {
    this.tabs.get(sha(token))?.res.write(`${JSON.stringify({ type: 'client', client })}\n`);
  }

  call(token: string, tool: string, args: unknown, timeoutMs: number, url: string): Promise<ToolResult> {
    const tab = this.tabs.get(sha(token));
    if (!tab) return Promise.resolve(text(`No browser tab is connected. Ask the user to open ${url} in the browser they connected from and to keep that tab open, then try again. If they pressed "New key" since, they have to connect you again.`, true));
    if (tab.pending.size >= 8) return Promise.resolve(text('The tab is still busy with earlier requests. Wait for them to finish.', true));
    return new Promise((resolve) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        tab.pending.delete(id);
        resolve(text(`The tab did not answer within ${Math.round(timeoutMs / 1000)} seconds. It may be in the background on a phone or asleep.`, true));
      }, timeoutMs);
      tab.pending.set(id, { resolve, timer });
      tab.res.write(`${JSON.stringify({ type: 'call', id, tool, args })}\n`);
    });
  }

  waiting(secret: string): boolean {
    return !!this.tabs.get(sha(deriveToken(secret)))?.pending.size;
  }

  /** The tab side answers. Returns false for unknown ids. */
  settle(secret: string, id: string, result: unknown): boolean {
    const tab = this.tabs.get(sha(deriveToken(secret)));
    const p = tab?.pending.get(id);
    if (!tab || !p) return false;
    tab.pending.delete(id);
    clearTimeout(p.timer);
    const parsed = ToolResult.safeParse(result);
    p.resolve(parsed.success ? parsed.data : text('The tab sent an answer the server could not read.', true));
    return true;
  }

  closeAll(): void {
    for (const [k, t] of this.tabs) this.drop(k, t, 'bye');
  }
}
