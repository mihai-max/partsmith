import { signal } from '@preact/signals';
import { workspaceSecret } from './bridge';
import { chatFocus, choose, engines, loadEngines } from './chat';

/** Installing Claude Code and Codex and signing in. The server does the work; this file asks for it and follows it. */
export type LocalId = 'claude-code' | 'codex';
export type Method = 'subscription' | 'console' | 'chatgpt';
export type Action = 'install' | 'signin' | 'signout' | 'remove';
export interface Offer { version: string; package: string; host: string; downloadBytes: number; unpackedBytes: number; folder: string }
export interface Job {
  engine: LocalId;
  action: Action;
  phase: 'download' | 'check' | 'unpack' | 'waiting' | 'done' | 'failed' | 'cancelled';
  received?: number;
  total?: number;
  url?: string;
  problem?: string;
  message?: string;
}
export type Trouble = 'network' | 'integrity' | 'space' | 'unsupported' | 'timeout' | 'install' | 'signin' | 'signinTimeout' | 'signout' | 'remove' | 'server' | 'many' | 'away' | 'offer' | 'lost';
export interface Flow {
  job?: Job;
  offer?: Offer | 'looking';
  /** The version is already the one that npm offers. */
  current?: boolean;
  trouble?: { kind: Trouble; detail?: string };
  /** The sign-in runs in a terminal window. */
  terminal?: boolean;
  /** The sign-in command to copy, when no terminal could be opened. */
  command?: string;
  /** A request is on its way. */
  sent?: boolean;
}

const LOCAL: LocalId[] = ['claude-code', 'codex'];
export const flows = signal<Record<LocalId, Flow>>({ 'claude-code': {}, codex: {} });
const change = (id: LocalId, f: Flow) => { flows.value = { ...flows.value, [id]: { ...flows.value[id], ...f } }; };
const reset = (id: LocalId, f: Flow = {}) => { flows.value = { ...flows.value, [id]: f }; };
export const running = (j?: Job): boolean => !!j && !['done', 'failed', 'cancelled'].includes(j.phase);

/** Status 0 means that the server did not answer. */
async function post(what: string, body: object): Promise<{ status: number; body: any }> {
  try {
    const r = await fetch(`/chat/setup/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await workspaceSecret()}` }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: {} };
  }
}
const refused = (status: number): Trouble => (status === 0 ? 'server' : status === 429 ? 'many' : status === 403 ? 'away' : 'install');

/** Asks npm for version and size. Nothing is downloaded. */
export async function look(id: LocalId): Promise<void> {
  reset(id, { offer: 'looking' });
  const r = await post('offer', { engine: id });
  if (flows.value[id].offer !== 'looking') return; // the person has gone back meanwhile
  if (r.status !== 200) return reset(id, { trouble: { kind: r.status === 502 ? (r.body.error === 'unsupported' ? 'unsupported' : 'network') : refused(r.status) } });
  const e = engines.value?.find((x) => x.id === id);
  reset(id, e?.ready && e.version === r.body.version ? { current: true } : { offer: r.body });
}
export const dismiss = (id: LocalId): void => reset(id);

export async function begin(id: LocalId, action: Action, more: { version?: string; method?: Method } = {}): Promise<void> {
  if (flows.value[id].sent) return;
  if (more.method) remember(id, more.method);
  change(id, { sent: true, trouble: undefined, command: undefined, current: undefined });
  turn++;
  const r = await post('start', { engine: id, action, ...more });
  if (r.status === 202) reset(id, { job: r.body.job });
  else if (r.status === 409) reset(id); // one runs already, for example from another tab: follow that one
  else if (r.body.error === 'offer') {
    await look(id);
    if (typeof flows.value[id].offer === 'object') change(id, { trouble: { kind: 'offer' } });
    return;
  } else return change(id, { sent: false, trouble: { kind: refused(r.status) } });
  turn++;
  void poll();
}

export async function cancel(id: LocalId): Promise<void> {
  change(id, { sent: true });
  const r = await post('cancel', { engine: id });
  change(id, { sent: false, ...(r.status === 200 ? {} : { trouble: { kind: refused(r.status) } }) });
  void poll();
}

/** For a browser that does not come back, and for codes: those belong into the program's own prompt, never into this page. */
export async function inTerminal(id: LocalId, method?: Method): Promise<void> {
  if (flows.value[id].sent) return;
  if (method) remember(id, method);
  turn++;
  clearTimeout(timer);
  change(id, { sent: true, trouble: undefined });
  const r = await post('terminal', { engine: id, method: method ?? remembered(id) });
  turn++;
  if (r.status === 200) reset(id, { job: { engine: id, action: 'signin', phase: 'waiting' }, ...(r.body.opened ? { terminal: true } : { command: String(r.body.command) }) });
  else change(id, { sent: false, trouble: { kind: r.status === 404 ? 'signin' : refused(r.status) } });
  void poll();
}

export async function openKeys(): Promise<{ path?: string; opened?: boolean; trouble?: string }> {
  const r = await post('keys', {});
  return r.status === 200 ? { path: String(r.body.path), opened: r.body.opened === true } : { trouble: r.status === 409 ? String(r.body.error) : refused(r.status) };
}

/** The terminal needs to know which account was chosen, also after a reload. */
const remember = (id: LocalId, m: Method) => { try { sessionStorage.setItem(`signin-${id}`, m); } catch { /* storage is off */ } };
function remembered(id: LocalId): Method | undefined {
  try { return (sessionStorage.getItem(`signin-${id}`) as Method | null) ?? undefined; } catch { return undefined; }
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** Goes up with every request that changes a job, so that an older answer about the state is recognised and dropped. */
let turn = 0, asking = false;
const any = () => LOCAL.some((id) => running(flows.value[id].job));

/** Asks for the state while a job runs and somebody can see it. Also called once at the start, to find a job from before a reload. */
export async function poll(): Promise<void> {
  clearTimeout(timer);
  if (asking || document.hidden) return;
  asking = true;
  const mine = turn, r = await post('state', {});
  asking = false;
  if (mine !== turn) return any() ? void poll() : undefined;
  if (r.status === 200) for (const id of LOCAL) take(id, (r.body.jobs as Job[]).find((j) => j.engine === id));
  if (any()) timer = setTimeout(poll, r.status === 200 ? 700 : 3000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && any()) void poll(); });

function take(id: LocalId, next?: Job): void {
  const before = flows.value[id].job;
  if (running(next)) return void change(id, { job: next });
  if (!running(before)) return; // an old result, which was shown when it was new
  if (!next) {
    reset(id, { trouble: { kind: 'lost' } });
    return void loadEngines();
  }
  void finish(id, next);
}

async function finish(id: LocalId, job: Job): Promise<void> {
  if (job.phase !== 'done') {
    reset(id, { job, ...(job.phase === 'failed' ? { trouble: { kind: kind(job), detail: job.message } } : {}) });
    return loadEngines();
  }
  const wasReady = engines.value?.find((e) => e.id === id)?.ready;
  change(id, { job, command: undefined });
  await loadEngines();
  if (flows.value[id].job === job) reset(id);
  if (engines.value?.find((e) => e.id === id)?.ready && (job.action === 'signin' || (job.action === 'install' && !wasReady))) {
    choose(id);
    chatFocus.value++;
  }
}

function kind({ action, problem }: Job): Trouble {
  if (action === 'signin') return problem === 'timeout' ? 'signinTimeout' : 'signin';
  if (action !== 'install') return action;
  return problem && ['network', 'integrity', 'space', 'unsupported', 'timeout'].includes(problem) ? (problem as Trouble) : 'install';
}
