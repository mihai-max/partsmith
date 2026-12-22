import { spawnSync } from 'node:child_process';
import { accessSync, chmodSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { APP_SLUG } from '../../src/config.ts';

/** The two engines that are programs on this computer. */
export type LocalId = 'claude-code' | 'codex';
/** `managed`: the copy that Partsmith installed, so Partsmith updates and removes it. */
export interface Program { file: string; prefix: string[]; managed?: boolean }

const WINDOWS = process.platform === 'win32', EXE = WINDOWS ? '.exe' : '';
const TRIPLES: Record<string, string> = {
  'linux-x64': 'x86_64-unknown-linux-musl', 'linux-arm64': 'aarch64-unknown-linux-musl', 'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin', 'win32-x64': 'x86_64-pc-windows-msvc', 'win32-arm64': 'aarch64-pc-windows-msvc',
};
/** Codex has one static build for every Linux. */
const plain = (platform: string) => platform.replace(/-musl$/, '');

/** How each vendor publishes the program on npm. Both have a small main package and one large package per platform. */
export const VENDORS: Record<LocalId, {
  name: string; pkg: string;
  /** The platform package as npm knows it. */
  native(version: string, platform: string): { name: string; version: string };
  /** The folder it gets next to the main package. */
  beside(platform: string): string;
  /** The program inside it. */
  entry(platform: string): string[];
}> = {
  'claude-code': {
    name: 'claude', pkg: '@anthropic-ai/claude-code', native: (version, p) => ({ name: `@anthropic-ai/claude-code-${p}`, version }),
    beside: (p) => `@anthropic-ai/claude-code-${p}`, entry: () => [`claude${EXE}`],
  },
  codex: {
    name: 'codex', pkg: '@openai/codex', native: (version, p) => ({ name: '@openai/codex', version: `${version}-${plain(p)}` }),
    beside: (p) => `@openai/codex-${plain(p)}`, entry: (p) => ['vendor', TRIPLES[plain(p)], 'bin', `codex${EXE}`],
  },
};
/** Keeps Claude Code from updating the copy that Partsmith installed. Codex does not know them. */
export const OWN_COPY = { DISABLE_UPDATES: '1', DISABLE_AUTOUPDATER: '1' };
export const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(-[0-9A-Za-z.-]{0,40}[0-9A-Za-z])?$/;

let known: string | undefined | null = null;
/** This computer in the words of npm, such as linux-x64-musl. Undefined where the vendors have no program. */
export function platform(): string | undefined {
  if (known !== null) return known;
  let cpu: string = process.arch;
  // An Intel build of Partsmith on an Apple processor. Rosetta does not run every Intel program.
  if (process.platform === 'darwin' && cpu === 'x64' && spawnSync('/usr/sbin/sysctl', ['-n', 'sysctl.proc_translated'], { encoding: 'utf8' }).stdout?.trim() === '1') cpu = 'arm64';
  const key = `${process.platform}-${cpu}`;
  return (known = key in TRIPLES ? key + (musl() ? '-musl' : '') : undefined);
}
function musl(): boolean {
  if (process.platform !== 'linux' || !process.report) return false;
  Object.assign(process.report, { excludeNetwork: true }); // or it looks up the names of all open connections
  const header = (process.report.getReport() as { header?: Record<string, unknown> }).header;
  return !!header && !header.glibcVersionRuntime;
}

export const homeFolder = (): string => join(homedir(), `.${APP_SLUG}`);
const mine = (s: Stats) => WINDOWS || s.uid === process.getuid!();

/**
 * Makes a folder inside ours and returns its path. Every step must be a real folder of this user: a link planted there
 * would send a program, or the removal of an old one, to another place. Only ~/.partsmith itself may be a link.
 */
export function ownFolder(home: string, ...parts: string[]): string {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  let dir = realpathSync(home);
  for (const part of ['', ...parts]) {
    dir = join(dir, part);
    if (part && !lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 });
    const s = lstatSync(dir);
    if (!s.isDirectory() || !mine(s)) throw new Error(`${dir} is not a folder of yours.`);
    if (!WINDOWS && s.mode & 0o077) chmodSync(dir, 0o700);
  }
  return dir;
}

/** Our own copy, named by the file "current". That file is written last, so an unfinished install never counts. */
export function managedProgram(id: LocalId, home: string): { program: Program; version: string } | undefined {
  try {
    const base = join(realpathSync(home), 'programs', id), version = readFileSync(join(base, 'current'), 'utf8').trim();
    if (!VERSION.test(version)) return undefined;
    const file = join(base, version, ...VENDORS[id].entry(platform()!)), s = lstatSync(file);
    // No link on the way, and nobody else could have changed it.
    if (realpathSync(file) !== file || !s.isFile() || !mine(s) || (!WINDOWS && s.mode & 0o022)) return undefined;
    const p = launch(id, file);
    return p && { program: { ...p, managed: true }, version };
  } catch { return undefined; }
}

/** The program in an unpacked platform package. */
export function nativeProgram(id: LocalId, folder: string): Program | undefined {
  const file = join(folder, ...VENDORS[id].entry(platform()!));
  return usable(file) ? launch(id, file) : undefined;
}

/** PATH, and the usual places that are missing there when an app was started from the Dock or a desktop menu. Read anew each time. */
export function searchPath(): string[] {
  const h = homedir(), e = process.env;
  const usual = WINDOWS
    ? [join(h, '.local', 'bin'), e.APPDATA && join(e.APPDATA, 'npm'), join(h, '.bun', 'bin'), e.LOCALAPPDATA && join(e.LOCALAPPDATA, 'pnpm'), e.LOCALAPPDATA && join(e.LOCALAPPDATA, 'Volta', 'bin'), e.ProgramFiles && join(e.ProgramFiles, 'nodejs')]
    : [...['.local/bin', '.claude/local', '.npm-global/bin', '.bun/bin', '.volta/bin', '.local/share/pnpm', 'Library/pnpm', '.asdf/shims', '.local/share/mise/shims'].map((d) => join(h, d)), '/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin', '/usr/bin', '/bin'];
  // A relative entry would depend on the folder Partsmith was started in.
  return [...new Set([...(e.PATH ?? e.Path ?? '').split(delimiter), ...usual])].filter((d): d is string => !!d && isAbsolute(d));
}

const usable = (f: string): boolean => {
  try {
    if (!statSync(f).isFile()) return false;
    if (!WINDOWS) accessSync(f, constants.X_OK);
    return true;
  } catch { return false; }
};
export const which = (name: string): string | undefined => searchPath().map((d) => join(d, name + EXE)).find(usable);

/**
 * Finds a program without ever using a shell: the one named in the settings, then our own copy, then what the user
 * installed. On Windows, npm installs a .cmd file that Node must not start directly, so the real program is read from the package.
 */
export function findProgram(id: LocalId, o: { bin?: string; home?: string } = {}): Program | undefined {
  const { name, pkg } = VENDORS[id];
  if (o.bin) return usable(resolve(o.bin)) ? launch(id, resolve(o.bin)) : undefined;
  const own = o.home && managedProgram(id, o.home);
  if (own) return own.program;
  for (const dir of searchPath()) {
    const files = [join(dir, name + EXE)];
    const home = join(dir, 'node_modules', ...pkg.split('/'));
    if (WINDOWS && existsSync(join(dir, `${name}.cmd`))) try {
      const bin = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8')).bin, target = typeof bin === 'string' ? bin : bin?.[name];
      if (target) files.push(join(home, target));
    } catch { /* not from npm */ }
    for (const f of files) {
      const p = usable(f) ? launch(id, f) : undefined;
      if (p) return p;
    }
  }
  return undefined;
}

/** How to start a file: native programs as they are, a launcher of npm by the program behind it, other scripts with Node. */
function launch(id: LocalId, file: string): Program | undefined {
  const real = realpathSync(file), head = start(real);
  const script = /\.(c|m)?js$/.test(real) || /^#![^\n]*\bnode\b/.test(head);
  if (!script && /^(\x7fELF|MZ|\xcf\xfa\xed\xfe|\xca\xfe\xba\xbe|#!)/.test(head)) return { file, prefix: [] };
  const inside = behind(id, real);
  if (inside) return { file: inside, prefix: [] };
  if (!script) return { file, prefix: [] };
  // Inside the desktop app, process.execPath is Partsmith and would open a second window.
  const node = process.versions.electron ? which('node') : process.execPath;
  return node ? { file: node, prefix: [file] } : undefined;
}
function start(file: string): string {
  try {
    const fd = openSync(file, 'r'), b = Buffer.alloc(200);
    try { return b.toString('latin1', 0, readSync(fd, b)); } finally { closeSync(fd); }
  } catch { return ''; }
}
/** The native program that belongs to a launcher inside an npm package. npm may have skipped the script that puts it in place. */
function behind(id: LocalId, launcher: string): string | undefined {
  const { pkg, beside, entry } = VENDORS[id], here = platform();
  for (let dir = dirname(launcher), i = 0; here && i < 4; dir = dirname(dir), i++) {
    let name: unknown;
    try { name = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name; } catch { continue; }
    if (name !== pkg) return undefined;
    return [join(dir, 'node_modules', beside(here)), join(dir, '..', '..', beside(here)), dir].map((d) => join(d, ...entry(here))).find((f) => f !== launcher && usable(f));
  }
  return undefined;
}
