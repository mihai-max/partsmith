import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { attended, capture, desktopEnv, versionOf } from './cli.ts';
import { keysFile } from './keys.ts';
import { managedProgram, nativeProgram, ownFolder, VERSION, type LocalId } from './programs.ts';
import { download, find, unpack, type Found } from './registry.ts';
import { commandText, openTerminal, openText } from './terminal.ts';
import { clean, cleanOutput, SetupProblem, type LocalEngine, type Method, type Problem } from './types.ts';

export interface Job {
  engine: LocalId;
  action: 'install' | 'signin' | 'signout' | 'remove';
  phase: 'download' | 'check' | 'unpack' | 'waiting' | 'done' | 'failed' | 'cancelled';
  received?: number;
  total?: number;
  url?: string;
  problem?: Problem;
  message?: string;
}
interface Run { job: Job; owner: string; abort: AbortController; busy: boolean; done: Promise<void>; temp?: string }

export interface SetupConfig { home: string; registry: string; stallMs?: number; signInMs?: number; pollMs?: number }

/** The pages the vendors use for a sign-in. Only these reach the page as a link. */
const PAGES: Record<LocalId, string[]> = { 'claude-code': ['claude.com', 'claude.ai', 'platform.claude.com', 'console.anthropic.com'], codex: ['auth.openai.com'] };
const METHODS: Record<LocalId, Method[]> = { 'claude-code': ['subscription', 'console'], codex: ['chatgpt'] };

const engine = z.enum(['claude-code', 'codex']), method = z.enum(['subscription', 'console', 'chatgpt']).optional();
const Bodies = {
  offer: z.object({ engine }), start: z.object({ engine, method, action: z.enum(['install', 'signin', 'signout', 'remove']), version: z.string().max(60).optional() }),
  state: z.object({}), cancel: z.object({ engine }), terminal: z.object({ engine, method }), keys: z.object({}),
};
export type Answer = { status: number; body: object };
const no = (status: number, error: string): Answer => ({ status, body: { error } });
const HOUR = 3600_000, TEMP = '.tmp-';

/**
 * Installs, updates and removes the two programs and starts their own sign-in, each only after the user asked for it.
 * Partsmith never sees a password, a code or a token: the sign-in runs in the vendor's program and the vendor's page.
 */
export class Setup {
  private offers = new Map<LocalId, { found: Found; at: number }>();
  private runs = new Map<LocalId, Run>();
  /** `engine` gives the engines that are switched on; `changed` is called before the page can see that a job has ended. */
  constructor(private readonly o: SetupConfig, private readonly engine: (id: LocalId) => LocalEngine | undefined, private readonly changed: (id: LocalId) => void) {}

  /** `owner` stands for the tab that asks. */
  async handle(what: string, raw: unknown, owner: string): Promise<Answer> {
    if (!Object.hasOwn(Bodies, what)) return no(404, 'Not found.');
    const parsed = Bodies[what as keyof typeof Bodies].safeParse(raw);
    if (!parsed.success) return no(400, 'Invalid request.');
    if (what === 'state') return { status: 200, body: { jobs: [...this.runs.values()].map((r) => this.view(r, owner)) } };
    if (what === 'keys') try {
      const path = keysFile(this.o.home);
      return { status: 200, body: { path, opened: await openText(path) } };
    } catch (x) { return no(409, clean(String((x as Error).message))); }
    const b = parsed.data as z.infer<typeof Bodies.start>, id = b.engine, e = this.engine(id);
    if (!e) return no(403, 'This engine is not available here.');
    if (what === 'offer') return this.offer(e);
    if (what === 'cancel') {
      const run = this.runs.get(id);
      run?.abort.abort();
      // So that a new start right after this does not find the old job still tidying up.
      if (run) await Promise.race([run.done, new Promise((ok) => setTimeout(ok, 5000).unref())]);
      return { status: 200, body: {} };
    }
    const how = b.method ?? METHODS[id][0];
    if (!METHODS[id].includes(how)) return no(400, 'Unknown way to sign in.');
    const old = this.runs.get(id);
    if (what === 'terminal') return this.terminal(e, how, owner);
    if (old?.busy) return no(409, 'busy');
    if (b.action === 'install') {
      const offer = this.offers.get(id);
      // Only what the user has just seen: this version, with this checksum and size.
      if (!offer || offer.found.offer.version !== b.version || Date.now() - offer.at > HOUR) return no(400, 'offer');
      return this.begin(id, b.action, owner, { phase: 'download', received: 0, total: offer.found.offer.downloadBytes }, (r) => this.install(r, e, offer.found));
    }
    if (b.action === 'signin') return this.begin(id, b.action, owner, { phase: 'waiting' }, (r) => this.signIn(r, e, how));
    return this.begin(id, b.action, owner, { phase: 'check' }, (r) => (b.action === 'remove' ? this.remove(id, r.abort.signal) : this.signOut(r, e)));
  }

  /** The link to a sign-in goes only to the tab that started it. Someone else could finish it with an account of theirs. */
  private view(r: Run, owner: string): Job {
    const { url, ...job } = r.job;
    return url && r.owner === owner ? { ...job, url } : job;
  }

  private begin(id: LocalId, action: Job['action'], owner: string, first: Partial<Job> & Pick<Job, 'phase'>, work: (r: Run) => Promise<void>): Answer {
    const run: Run = { job: { engine: id, action, ...first }, owner, abort: new AbortController(), busy: true, done: Promise.resolve() };
    const end = (rest: Partial<Job>) => {
      delete run.job.url;
      this.changed(id);
      run.busy = false;
      Object.assign(run.job, rest);
    };
    run.done = work(run).then(() => end({ phase: 'done' }), (e) => end(run.abort.signal.aborted ? { phase: 'cancelled' } : { phase: 'failed', ...explain(e) }));
    this.runs.set(id, run);
    return { status: 202, body: { job: this.view(run, owner) } };
  }

  private async offer(e: LocalEngine): Promise<Answer> {
    try {
      // The program named in the settings always wins, so a second one would never be used.
      if (e.fixed) throw new SetupProblem('unsupported');
      const found = await find(e.id, this.o.registry, join(this.o.home, 'programs', e.id));
      this.offers.set(e.id, { found, at: Date.now() });
      return { status: 200, body: found.offer };
    } catch (x) {
      return no(502, x instanceof SetupProblem && x.problem === 'unsupported' ? 'unsupported' : 'network');
    }
  }

  private async install(run: Run, e: LocalEngine, f: Found): Promise<void> {
    const { job, abort: { signal } } = run, { version, downloadBytes, unpackedBytes } = f.offer;
    const base = ownFolder(this.o.home, 'programs', e.id);
    tidy(base);
    const disk = await statfs(base);
    if (disk.bavail * disk.bsize < downloadBytes + unpackedBytes + 100e6) throw new SetupProblem('space');
    const temp = (run.temp = mkdtempSync(join(base, TEMP)));
    try {
      const file = join(temp, 'package.tgz'), fresh = join(temp, version), all = AbortSignal.any([signal, AbortSignal.timeout(2 * HOUR)]);
      await download(f, file, all, this.o.stallMs ?? 60_000, (n) => { job.received = n; if (n >= downloadBytes) job.phase = 'check'; });
      signal.throwIfAborted();
      job.phase = 'unpack';
      mkdirSync(fresh, { mode: 0o700 });
      await unpack(f, file, fresh, all);
      discard(file);
      // The last check: does it start here? Only then does it get its name, and only then does the old one go.
      const p = nativeProgram(e.id, fresh), said = p && (await versionOf(p, e.env({ ...p, managed: true }), 120_000, signal));
      signal.throwIfAborted();
      if (said !== version) throw new SetupProblem('engine', 'The downloaded program does not start on this computer.');
      await alone(base, signal, async () => {
        const target = join(base, version), before = join(temp, 'before');
        if (existsSync(target)) await move(target, before);
        try {
          await move(fresh, target);
        } catch (x) {
          if (existsSync(before)) await move(before, target);
          throw x;
        }
        writeFileSync(join(temp, 'current'), `${version}\n`, { flag: 'wx', mode: 0o600 });
        await move(join(temp, 'current'), join(base, 'current'));
        for (const d of readdirSync(base)) if (VERSION.test(d) && d !== version) discard(join(base, d));
        if (!managedProgram(e.id, this.o.home)) throw new SetupProblem('engine', 'Another program changed the folder during the installation.');
      });
    } finally { await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {}); }
  }

  private async remove(id: LocalId, signal: AbortSignal): Promise<void> {
    if (!managedProgram(id, this.o.home)) throw new SetupProblem('engine', 'This program was not installed here.');
    const base = ownFolder(this.o.home, 'programs', id);
    await alone(base, signal, async () => {
      rmSync(join(base, 'current'), { force: true });
      for (const d of readdirSync(base)) if (VERSION.test(d)) discard(join(base, d));
      tidy(base);
    });
  }

  /** Starts the vendor's sign-in or, with `quietly`, only waits for one that runs in a terminal. */
  private async signIn(run: Run, e: LocalEngine, how: Method, quietly = false): Promise<void> {
    const p = e.program(), { job, abort } = run;
    if (!p) throw new SetupProblem('engine', 'The program is not installed.');
    const before = await e.account(p, abort.signal);
    abort.signal.throwIfAborted();
    // Nobody can tell from outside when an account is replaced by another one.
    if (quietly && before.signedIn !== false) return;
    const limit = new AbortController(), over = new AbortController();
    const timer = setTimeout(() => limit.abort(), this.o.signInMs ?? 600_000), stop = AbortSignal.any([abort.signal, limit.signal, over.signal]);
    let said = '';
    const program = quietly ? pause(stop) : attended(p, e.signIn(how), stop, { ...desktopEnv(), ...e.env(p) }, (text) => {
      said = (said + text).slice(-20_000);
      job.url ??= pageIn(said, e.id);
    });
    // The program may wait for a code although the browser has already done its part. Someone who changes the account is
    // signed in all the time, so there only the end of the program counts.
    const watch = async () => {
      while (before.signedIn === false && !stop.aborted) {
        await pause(stop, this.o.pollMs ?? 4000);
        if (stop.aborted || (await e.account(p, stop)).signedIn !== true) continue;
        if (!quietly) await Promise.race([program, new Promise((ok) => setTimeout(ok, 5000))]);
        return over.abort();
      }
    };
    try {
      const watching = watch().catch(() => {}), code = await program;
      if (over.signal.aborted) return;
      abort.signal.throwIfAborted();
      if (limit.signal.aborted) throw new SetupProblem('timeout');
      over.abort();
      await watching;
      const after = await e.account(p, abort.signal);
      abort.signal.throwIfAborted();
      if (code !== 0 || after.signedIn === false) throw new SetupProblem('engine', cleanOutput(said));
    } finally {
      clearTimeout(timer);
      over.abort();
    }
  }

  private async signOut(run: Run, e: LocalEngine): Promise<void> {
    const p = e.program();
    if (!p) throw new SetupProblem('engine', 'The program is not installed.');
    const { out } = await capture(p, e.signOut, e.env(p), 30_000, run.abort.signal);
    run.abort.signal.throwIfAborted();
    if ((await e.account(p)).signedIn) throw new SetupProblem('engine', cleanOutput(out));
  }

  /**
   * For a browser that does not come back, and for codes that have to be pasted: those go into the program's own prompt.
   * A job then watches for the result, so the page notices it like any other sign-in.
   */
  private async terminal(e: LocalEngine, how: Method, owner: string): Promise<Answer> {
    const p = e.program();
    if (!p) return no(404, 'The program is not installed.');
    // Look again after each wait: a second request may have started its own job, which would then run on unseen.
    for (let old; (old = this.runs.get(e.id))?.busy;) {
      if (old.job.action !== 'signin') return no(409, 'busy');
      old.abort.abort();
      await old.done;
    }
    this.begin(e.id, 'signin', owner, { phase: 'waiting' }, (r) => this.signIn(r, e, how, true));
    return { status: 200, body: { opened: await openTerminal(this.o.home, e.id, p, e.signIn(how)).catch(() => false), command: commandText(p, e.signIn(how)) } };
  }

  /** Nothing runs on after this, and no half-finished download stays. */
  close(): void {
    for (const r of this.runs.values()) {
      if (!r.busy) continue;
      r.abort.abort();
      if (r.temp) discard(r.temp);
    }
  }
}

/**
 * The vendor's page from the program's output, once its line is complete. An address that ends on a page with a code to
 * paste is left out: that code fits only into this very program, which has no terminal here. The terminal button is for that.
 */
export function pageIn(said: string, id: LocalId): string | undefined {
  for (const [text] of said.matchAll(/https:\/\/[^\s\u0000-\u0020"'<>\\^`{|}\u007f-\uffff]{1,4000}(?=\s)/g)) {
    const u = URL.parse(text);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port || !PAGES[id].includes(u.hostname)) continue;
    const back = u.searchParams.get('redirect_uri');
    if (back === null || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(back)) return u.href;
  }
  return undefined;
}

/** Until the signal, or for so many milliseconds. */
const pause = (stop: AbortSignal, ms?: number) => new Promise<null>((ok) => {
  if (stop.aborted) return ok(null);
  const timer = ms === undefined ? undefined : setTimeout(end, ms);
  function end() { clearTimeout(timer); stop.removeEventListener('abort', end); ok(null); }
  stop.addEventListener('abort', end);
});

/** Windows keeps a program that runs, and its virus scanner holds new files for a moment. */
async function move(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) try {
    return renameSync(from, to);
  } catch (e) {
    if (process.platform !== 'win32' || i > 40 || !/^(EPERM|EACCES|EBUSY)$/.test((e as NodeJS.ErrnoException).code ?? '')) throw e;
    await new Promise((ok) => setTimeout(ok, 250));
  }
}
/**
 * Two servers may share the folder, such as the desktop app and one from the command line. Without this, one of them could
 * delete the version that the other is just naming. It takes moments, so an old lock comes from a crash.
 */
async function alone(base: string, signal: AbortSignal, work: () => Promise<void>): Promise<void> {
  const lock = join(base, '.lock');
  for (;;) try {
    signal.throwIfAborted();
    mkdirSync(lock, { mode: 0o700 });
    break;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    if (Date.now() - (lstatSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > 60_000) discard(lock);
    else await pause(signal, 100);
  }
  try { await work(); } finally { discard(lock); }
}
/** What a crash has left behind. A younger folder may belong to another Partsmith that is installing right now. */
function tidy(base: string): void {
  for (const d of readdirSync(base)) if (d.startsWith(TEMP) && Date.now() - (lstatSync(join(base, d), { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > 6 * HOUR) discard(join(base, d));
}
/** Whatever cannot be deleted now goes with the next installation. Links are removed, not followed. */
function discard(path: string): void {
  try { rmSync(path, { recursive: true, force: true, maxRetries: 3 }); } catch { /* in use */ }
}

function explain(e: unknown): { problem: Problem; message?: string } {
  const code = String((e as NodeJS.ErrnoException)?.code ?? ''), message = clean(String((e as Error)?.message ?? '')).slice(0, 300);
  const problem: Problem = e instanceof SetupProblem ? e.problem : /^(ENOSPC|EDQUOT)$/.test(code) ? 'space' : /^(Timeout|Abort)Error$/.test((e as Error)?.name) ? 'timeout'
    : /^(ECONN|ENOTFOUND|EAI_|ETIMEDOUT|EHOST|ENET|EPIPE|CERT_|ERR_(TLS|SSL|PROXY|STREAM_PREMATURE)|HPE_|UNABLE_|SELF_SIGNED|DEPTH_ZERO)/.test(code) ? 'network' : 'engine';
  return { problem, ...(message ? { message } : {}) };
}
