import { spawn } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { APP_NAME } from '../../src/config.ts';
import { childEnv, desktopEnv, system32 } from './cli.ts';
import { OWN_COPY, ownFolder, which, type LocalId, type Program } from './programs.ts';

type Start = { file: string; args: string[]; verbatim?: boolean };
const sh = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
/** PowerShell takes typographic quotes for plain ones. */
const ps = (s: string) => (/^[\w:.\\/-]+$/.test(s) ? s : `'${s.replace(/['\u2018-\u201b]/g, '$&$&')}'`);

/** The command as a person can paste it: for PowerShell on Windows, for any other shell elsewhere. */
export function commandText(p: Program, args: string[], system: NodeJS.Platform = process.platform): string {
  const words = [p.file, ...p.prefix, ...args].map(system === 'win32' ? ps : sh).join(' ');
  return system === 'win32' && words.startsWith("'") ? `& ${words}` : words;
}

/** A small script for macOS and Linux. Terminals disagree about how they take a command, but all of them take one path. */
export function script(p: Program, args: string[]): string {
  // A terminal that was open already does not get our variables, and then the program would sign in somewhere else.
  const places = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME'].filter((n) => process.env[n]).map((n) => `export ${n}=${sh(process.env[n]!)}\n`).join('') + (p.managed ? Object.entries(OWN_COPY).map(([k, v]) => `export ${k}=${v}\n`).join('') : '');
  return `#!/bin/sh\n# Written by ${APP_NAME}. It starts the program's own sign-in and nothing else.\n${places}${commandText(p, args, 'linux')}\nprintf '\\nPress Enter to close this window. ${APP_NAME} notices by itself when you are signed in. '\nread -r _\n`;
}

/** cmd.exe has no safe way to quote every path, so one with unusual characters is not opened, and the user copies the command. */
export function windowsStart(p: Program, args: string[], cmd = system32('cmd.exe')): Start | undefined {
  const files = [p.file, ...p.prefix];
  if (/\s/.test(cmd) || ![cmd, ...files].every((f) => /^[A-Za-z]:\\[\p{L}\p{N} \\._()+~#$@'-]*$/u.test(f)) || !args.every((a) => /^[a-z-]+$/.test(a))) return undefined;
  const line = [...files.map((f) => `"${f}"`), ...args].join(' ');
  return { file: cmd, args: ['/d', '/s', '/c', `"start "${APP_NAME}" ${cmd} /d /s /k "${line}""`], verbatim: true };
}

const LINUX: [string, ...string[]][] = [
  ['xdg-terminal-exec'], ['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['ptyxis', '--'], ['kgx', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['mate-terminal', '-x'],
  ['tilix', '-e'], ['terminator', '-x'], ['kitty'], ['alacritty', '-e'], ['foot'], ['wezterm', 'start', '--'], ['xterm', '-e'],
];

/** Opens the system's terminal with the program's own sign-in. False when there is none. */
export async function openTerminal(home: string, id: LocalId, p: Program, args: string[]): Promise<boolean> {
  if (process.platform === 'win32') {
    const s = windowsStart(p, args);
    return !!s && starts(s, p.managed && OWN_COPY);
  }
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  const file = join(ownFolder(home, 'signin'), `${id}.command`);
  rmSync(file, { force: true });
  writeFileSync(file, script(p, args), { flag: 'wx', mode: 0o700 });
  if (process.platform === 'darwin') return starts({ file: '/usr/bin/open', args: ['-a', 'Terminal', file] });
  for (const [name, ...first] of LINUX) {
    const terminal = which(name);
    if (terminal && (await starts({ file: terminal, args: [...first, file] }))) return true;
  }
  return false;
}

/** Opens a text file in the editor the system uses for text. */
export async function openText(file: string): Promise<boolean> {
  if (process.platform === 'win32') return starts({ file: system32('notepad.exe'), args: [file] });
  if (process.platform === 'darwin') return starts({ file: '/usr/bin/open', args: ['-t', file] });
  const open = process.env.DISPLAY || process.env.WAYLAND_DISPLAY ? which('xdg-open') : undefined;
  return !!open && starts({ file: open, args: [file] });
}

/**
 * Starts something that belongs to the user from then on, so it outlives Partsmith. Helpers such as "open" end at once
 * and say with their exit code whether it worked; a terminal that is still there after a moment has worked too.
 */
function starts({ file, args, verbatim }: Start, more: Record<string, string> | false = {}): Promise<boolean> {
  return new Promise((ok) => {
    const p = spawn(file, args, { cwd: homedir(), env: childEnv({ ...desktopEnv(), ...more }), stdio: 'ignore', detached: process.platform !== 'win32', windowsVerbatimArguments: verbatim });
    const timer = setTimeout(ok, 1500, true);
    p.on('error', () => (clearTimeout(timer), ok(false)));
    p.on('exit', (code) => (clearTimeout(timer), ok(code === 0)));
    p.unref();
  });
}
