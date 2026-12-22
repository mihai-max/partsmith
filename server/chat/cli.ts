import { spawn, type ChildProcess } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import type { Socket } from 'node:net';
import { basename, delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { homeFolder, ownFolder, searchPath, type Program } from './programs.ts';

const WINDOWS = process.platform === 'win32';

/**
 * The program gets a short list of variables. API keys are left out on purpose: with a key in its environment,
 * the program would bill the key instead of using the login the user chose.
 */
const PASS = /^(PATH|PATHEXT|HOME|USER|LOGNAME|USERNAME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|LANG|LC_\w+|TZ|SHELL|XDG_\w+|CLAUDE_CONFIG_DIR|CODEX_HOME|HTTPS?_PROXY|ALL_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR))$/i;
export function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && PASS.test(k)) env[k] = v;
  // A launcher may start with "#!/usr/bin/env node", and an app from the Dock does not have Node on its PATH.
  if (!WINDOWS) env.PATH = [...searchPath(), ...(process.versions.electron ? [] : [dirname(process.execPath)])].join(delimiter);
  const direct = [process.env.NO_PROXY ?? process.env.no_proxy, '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');
  return { ...env, NO_PROXY: direct, no_proxy: direct, ...extra };
}

/** What a program needs on Linux to open the user's browser. Only sign-ins, the terminal and the text editor get it. */
export function desktopEnv(): Record<string, string> {
  const pass = /^(DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|BROWSER|DESKTOP_SESSION|GNOME_DESKTOP_SESSION_ID|KDE_\w+|GDK_BACKEND|QT_QPA_PLATFORM|MOZ_ENABLE_WAYLAND|WSL_\w+|WSLENV)$/;
  return process.platform === 'linux' ? Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && pass.test(e[0]))) : {};
}

/** An empty folder of our own, so that the program finds no project files or instructions of yours, nor of someone who planted a link. */
export const workDir = (): string => ownFolder(homeFolder(), 'chat');

/** With the full path, because Windows looks for a bare name in the current folder first. */
export const system32 = (name: string) => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name);

/** Sends a signal to what a program started. False when nobody is left. */
type Signal = (s: NodeJS.Signals) => boolean;
const running = new Map<ChildProcess, Signal>();
const group = (p: ChildProcess): Signal => (s) => { try { return process.kill(-p.pid!, s); } catch { return false; } };

export function stopTree(p: ChildProcess): void {
  if (!p.pid) return;
  if (WINDOWS) {
    if (p.exitCode !== null || p.signalCode !== null) return;
    spawn(system32('taskkill.exe'), ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => p.kill());
    return;
  }
  const signal = running.get(p) ?? group(p);
  // To the whole group, even when the program itself has ended: a helper may live on and keep the output open.
  if (signal('SIGTERM')) setTimeout(() => signal('SIGKILL'), 3000).unref();
}
export const stopAllPrograms = (): void => [...running.keys()].forEach(stopTree);
// The programs have a process group of their own, so they would outlive a server that ends early.
if (!WINDOWS) process.on('exit', () => running.forEach((signal, p) => p.pid && signal('SIGKILL')));

export interface Finished { code: number | null; stderr: string }
/** Runs a program and yields its output line by line as JSON. Lines that are not JSON are skipped. */
export async function* jsonLines(p: Program, args: string[], input: string, env: Record<string, string>, signal: AbortSignal, end: Finished): AsyncGenerator<any> {
  const child = spawn(p.file, [...p.prefix, ...args], { cwd: workDir(), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !WINDOWS });
  running.set(child, group(child));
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
export function capture(p: Program, args: string[], env: Record<string, string>, ms = 20_000, signal?: AbortSignal): Promise<{ code: number | null; out: string }> {
  return new Promise((ok) => {
    const child = spawn(p.file, [...p.prefix, ...args], { cwd: workDir(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !WINDOWS });
    let out = '';
    running.set(child, group(child));
    const stop = () => stopTree(child), timer = setTimeout(stop, ms);
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    const end = (code: number | null) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); running.delete(child); ok({ code, out }); };
    const add = (d: Buffer) => (out = (out + d).slice(-60_000));
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.on('error', () => end(null));
    child.on('close', end);
  });
}

export const versionOf = async (p: Program, env: Record<string, string>, ms?: number, signal?: AbortSignal): Promise<string | undefined> => {
  const { code, out } = await capture(p, ['--version'], env, ms, signal);
  return code === 0 ? /\b\d+\.\d+\.\d+(-[\w.]+)?/.exec(out.replace(/^WARNING.*$/gm, ''))?.[0] : undefined;
};

/**
 * Runs the program's own sign-in, which opens the user's browser. On Linux, a browser that was not open yet becomes part of
 * the program's process group and holds its output. So this stops only the program and its helpers, never the browser,
 * and waits for the program to exit, not for its output to end.
 */
export function attended(p: Program, args: string[], signal: AbortSignal, env: Record<string, string>, said: (text: string) => void): Promise<number | null> {
  return new Promise((ok) => {
    // The input stays open and empty: a program that offers to read a code from it must not take its end for an answer.
    const child = spawn(p.file, [...p.prefix, ...args], { cwd: workDir(), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !WINDOWS });
    running.set(child, process.platform === 'linux' ? members(child, new Set([p.file, ...p.prefix].flatMap((f) => [basename(f), target(f)]).concat('node', 'bun', 'claude', 'codex'))) : group(child));
    const stop = () => stopTree(child);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    let over = false;
    const end = (code: number | null) => {
      if (over) return;
      over = true;
      signal.removeEventListener('abort', stop);
      stopTree(child);
      running.delete(child);
      // A browser may go on writing to these. They must not keep the server alive or fill up.
      for (const s of [child.stdout, child.stderr]) s.removeAllListeners('data').resume(), (s as Socket).unref();
      ok(code);
    };
    child.stdin.on('error', () => {});
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', said);
    child.on('error', () => end(null));
    child.on('close', end);
    child.on('exit', (code) => setTimeout(end, 500, code));
  });
}
/** The name behind a link: Claude Code's own installer makes "claude" a link to a file called like its version. */
const target = (f: string) => { try { return basename(realpathSync(f)); } catch { return basename(f); } };
/** The program itself, and those in its process group that run one of these programs. */
const members = (p: ChildProcess, names: Set<string>): Signal => (s) => {
  let any = false;
  for (const pid of readdirSync('/proc')) if (/^\d+$/.test(pid)) try {
    // "pid (name) state parent group …", where the name may hold anything.
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'), of = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2]);
    if (of === p.pid && (Number(pid) === p.pid || names.has(basename(readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ''))))) any = process.kill(Number(pid), s) || any;
  } catch { /* it has just ended, or belongs to someone else */ }
  return any;
};
