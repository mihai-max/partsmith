import { signal } from '@preact/signals';
import { db } from './db';
import { runTool } from './tools';

export type BridgeState = 'connecting' | 'waiting' | 'linked' | 'offline' | 'replaced';
export const bridge = signal<{ state: BridgeState; client?: string; at?: number; working?: string }>({ state: 'connecting' });
export const token = signal('');

export interface AppInfo { version: string; desktop: boolean; platform: 'mac' | 'windows' | 'linux' | 'other'; mcp: string }
/** What the server says about itself. In the desktop app the address for other programs is not the one of this page. */
export const app = signal<AppInfo | null>(null);
export async function loadApp(): Promise<void> {
  try {
    const r = await fetch('/app.json');
    if (r.ok) app.value = await r.json();
  } catch { /* the page then says that the server does not answer */ }
}

let secret = '';
let stream: AbortController | undefined;

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The same one-way derivation as on the server: the AI side never learns the tab's own secret. */
async function derive(s: string): Promise<string> {
  // crypto.subtle is missing on plain http with an IP address; the server then tells us nothing we need, so compute it here.
  const data = new TextEncoder().encode(`mcp\0${s}`);
  const hash = crypto.subtle ? new Uint8Array(await crypto.subtle.digest('SHA-256', data)) : sha256(data);
  return `psm_${b64(hash)}`;
}

export async function workspaceSecret(): Promise<string> {
  if (!secret) {
    secret = (await db.getSetting<string>('workspace').catch(() => undefined)) ?? '';
    if (!secret) await newKey(false);
    token.value = await derive(secret);
  }
  return secret;
}

export async function newKey(reconnect = true): Promise<void> {
  secret = `pst_${b64(crypto.getRandomValues(new Uint8Array(32)))}`;
  await db.setSetting('workspace', secret).catch(() => {});
  token.value = await derive(secret);
  bridge.value = { state: 'connecting' };
  if (reconnect) stream?.abort();
}

let wake = () => {};
/** Tries again at once, or takes the connection back from another tab. */
export function reconnect(): void {
  const { state } = bridge.value;
  if (state !== 'offline' && state !== 'replaced') return;
  bridge.value = { state: 'connecting' };
  if (state === 'replaced') void connect();
  else wake();
}

export async function connect(): Promise<void> {
  for (let wait = 1000; ; wait = Math.min(wait * 2, 30_000)) {
    const s = await workspaceSecret();
    stream = new AbortController();
    try {
      const r = await fetch('/bridge/open', { method: 'POST', headers: { Authorization: `Bearer ${s}` }, signal: stream.signal });
      if (!r.ok || !r.body) throw new Error(String(r.status));
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop()!;
        for (const line of lines) if (line) handle(JSON.parse(line), s);
        wait = 1000;
      }
    } catch { /* try again below */ }
    if (bridge.value.state === 'replaced') return;
    bridge.value = { ...bridge.value, state: 'offline', working: undefined };
    await new Promise<void>((ok) => {
      const timer = setTimeout(ok, wait);
      wake = () => { clearTimeout(timer); wait = 500; ok(); };
    });
  }
}

function handle(m: any, s: string): void {
  if (m.type === 'hello') bridge.value = { state: bridge.value.client ? 'linked' : 'waiting', client: bridge.value.client, at: bridge.value.at };
  else if (m.type === 'replaced') bridge.value = { state: 'replaced' };
  else if (m.type === 'client') bridge.value = { ...bridge.value, state: 'linked', client: String(m.client).slice(0, 60), at: Date.now() };
  else if (m.type === 'call') void answer(m, s);
}

async function answer(m: { id: string; tool: string; args: any }, s: string): Promise<void> {
  bridge.value = { ...bridge.value, state: 'linked', at: Date.now(), working: m.tool };
  const result = await runTool(m.tool, m.args ?? {});
  await fetch('/bridge/result', { method: 'POST', headers: { Authorization: `Bearer ${s}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: m.id, result }) }).catch(() => {});
  if (bridge.value.working === m.tool) bridge.value = { ...bridge.value, working: undefined, at: Date.now() };
}

/** SHA-256 for pages without crypto.subtle (plain http in a home network). */
export function sha256(data: Uint8Array): Uint8Array {
  const K: number[] = [], H: number[] = [];
  const frac = (x: number) => ((x - Math.floor(x)) * 2 ** 32) | 0;
  for (let c = 2; K.length < 64; c++) {
    let prime = true;
    for (let d = 2; d * d <= c; d++) if (c % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (H.length < 8) H.push(frac(Math.sqrt(c)));
    K.push(frac(Math.cbrt(c)));
  }
  const len = data.length;
  const m = new Uint8Array(((len + 72) >> 6) << 6);
  m.set(data);
  m[len] = 0x80;
  new DataView(m.buffer).setUint32(m.length - 4, len * 8);
  const w = new Int32Array(64), dv = new DataView(m.buffer);
  const rot = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < m.length; o += 64) {
    for (let i = 0; i < 64; i++) {
      if (i < 16) w[i] = dv.getInt32(o + i * 4);
      else {
        const a = w[i - 15], b = w[i - 2];
        w[i] = (w[i - 16] + (rot(a, 7) ^ rot(a, 18) ^ (a >>> 3)) + w[i - 7] + (rot(b, 17) ^ rot(b, 19) ^ (b >>> 10))) | 0;
      }
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => (H[i] = (H[i] + v) | 0));
  }
  const out = new Uint8Array(32);
  H.forEach((v, i) => new DataView(out.buffer).setInt32(i * 4, v));
  return out;
}
