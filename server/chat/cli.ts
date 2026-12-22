import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { APP_SLUG } from '../../src/config.ts';

export interface Program { file: string; prefix: string[] }
const WINDOWS = process.platform === 'win32';

/**
 * Finds an installed program without ever using a shell. On Windows, npm installs a .cmd file that Node must not
 * start directly, so the real program behind it is read from the package.
 */
export function findProgram(name: string, pkg: string, override?: string): Program | undefined {
  const usable = (f: string) => {
    try {
      if (!statSync(f).isFile()) return false;
      if (!WINDOWS) accessSync(f, constants.X_OK);
      return true;
    } catch { return false; }
  };
  const start = (f: string): Program => (/\.(c|m)?js$/.test(f) ? { file: process.execPath, prefix: [f] } : { file: f, prefix: [] });
  if (override) return usable(resolve(override)) ? start(resolve(override)) : undefined;
  const dirs = [...(process.env.PATH ?? process.env.Path ?? '').split(delimiter), join(homedir(), '.local', 'bin')].filter(Boolean);
  for (const dir of dirs) {
    if (!WINDOWS) {
      if (usable(join(dir, name))) return start(join(dir, name));
      continue;
    }
    if (usable(join(dir, `${name}.exe`))) return start(join(dir, `${name}.exe`));
    const home = join(dir, 'node_modules', ...pkg.split('/'));
    if (existsSync(join(dir, `${name}.cmd`)) && existsSync(join(home, 'package.json'))) {
      const bin = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8')).bin;
      const target = join(home, typeof bin === 'string' ? bin : bin?.[name] ?? '');
      if (extname(target) && usable(target)) return start(target);
    }
  }
  return undefined;
}

/**
 * The program gets a short list of variables. API keys are left out on purpose: with a key in its environment,
 * the program would bill the key instead of using the login the user chose.
 */
const PASS = /^(PATH|PATHEXT|HOME|USER|LOGNAME|USERNAME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|LANG|LC_\w+|TZ|SHELL|XDG_\w+|CLAUDE_CONFIG_DIR|CODEX_HOME|HTTPS?_PROXY|ALL_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR))$/i;
export function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && PASS.test(k)) env[k] = v;
  const direct = [process.env.NO_PROXY ?? process.env.no_proxy, '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');
  return { ...env, NO_PROXY: direct, no_proxy: direct, ...extra };
}

/** An empty folder of our own, so that the program finds no project files or instructions of yours. */
export function workDir(): string {
  const dir = join(homedir(), `.${APP_SLUG}`, 'chat');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function stopTree(p: ChildProcess): void {
  if (!p.pid) return;
  if (WINDOWS) {
    if (p.exitCode !== null || p.signalCode !== null) return;
    spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => p.kill());
    return;
  }
  // To the whole group, even when the program itself has ended: a helper may live on and keep the output open.
  if (signalGroup(p, 'SIGTERM')) setTimeout(() => signalGroup(p, 'SIGKILL'), 3000).unref();
}
/** False when nobody is left in the group. */
function signalGroup(p: ChildProcess, s: NodeJS.Signals): boolean {
  try { return process.kill(-p.pid!, s); } catch { return false; }
}

const running = new Set<ChildProcess>();
export const stopAllPrograms = (): void => running.forEach(stopTree);
// The programs have a process group of their own, so they would outlive a server that ends early.
if (!WINDOWS) process.on('exit', () => running.forEach((p) => p.pid && signalGroup(p, 'SIGKILL')));

export interface Finished { code: number | null; stderr: string }
/** Runs a program and yields its output line by line as JSON. Lines that are not JSON are skipped. */
export async function* jsonLines(p: Program, args: string[], input: string, env: Record<string, string>, signal: AbortSignal, end: Finished): AsyncGenerator<any> {
  const child = spawn(p.file, [...p.prefix, ...args], { cwd: workDir(), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !WINDOWS });
  running.add(child);
  const stop = () => stopTree(child);
  signal.addEventListener('abort', stop, { once: true });
  const closed = new Promise<void>((ok) => {
    child.on('error', (e) => { end.stderr += String(e.message); ok(); });
    child.on('close', (code) => { end.code = code; ok(); });
  });
  child.stderr.on('data', (d) => (end.stderr = (end.stderr + d).slice(-4000)));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  try {
    if (signal.aborted) stop();
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (!line.startsWith('{')) continue;
      let v: any;
      try { v = JSON.parse(line); } catch { continue; }
      yield v;
    }
    await closed;
  } finally {
    signal.removeEventListener('abort', stop);
    stopTree(child);
    running.delete(child);
  }
}

/** Runs a short command and returns what it prints. */
export function capture(p: Program, args: string[], env: Record<string, string>, ms = 20_000): Promise<{ code: number | null; out: string }> {
  return new Promise((ok) => {
    const child = spawn(p.file, [...p.prefix, ...args], { cwd: workDir(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !WINDOWS });
    let out = '';
    running.add(child);
    const timer = setTimeout(() => stopTree(child), ms);
    const end = (code: number | null) => { clearTimeout(timer); running.delete(child); ok({ code, out }); };
    const add = (d: Buffer) => (out = (out + d).slice(-60_000));
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.on('error', () => end(null));
    child.on('close', end);
  });
}
