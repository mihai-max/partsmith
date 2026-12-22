import { chmodSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { APP_NAME } from '../../src/config.ts';
import { ownFolder } from './programs.ts';

/** ~/.partsmith/keys.env: a place for API keys that a person can open in a text editor. The page never sees what is in it. */
const NAMES = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODELS', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODELS', 'OPENAI_VISION'];
const TEMPLATE = `# API keys for the chat in ${APP_NAME}.
# Take away the "#" in front of a line, fill it in and save. Then choose "Check again" in ${APP_NAME}.
# Only you can read this file, and only the ${APP_NAME} on this computer uses it. Do not send it to anyone.

# Anthropic API: https://platform.claude.com/settings/keys
# ANTHROPIC_API_KEY=
# ANTHROPIC_MODELS=claude-opus-5-6,claude-sonnet-5-6,claude-haiku-5-5

# OpenAI API, or anything that speaks the same language, such as Ollama on this computer
# OPENAI_API_KEY=
# OPENAI_BASE_URL=http://127.0.0.1:11434/v1
# OPENAI_MODELS=
`;

/** Undefined when there is no file, and also for a link: this may change the mode, and must do that to no other file. */
function regular(file: string): boolean | undefined {
  const s = lstatSync(file, { throwIfNoEntry: false });
  if (!s?.isFile()) return s ? false : undefined;
  if (process.platform !== 'win32' && s.mode & 0o077 && s.uid === process.getuid!()) chmodSync(file, 0o600);
  return s.size < 65_536;
}

export function readKeys(home: string): Record<string, string> {
  try {
    const file = join(home, 'keys.env');
    if (!regular(file)) return {};
    return Object.fromEntries(Object.entries(parseEnv(readFileSync(file, 'utf8'))).filter((e): e is [string, string] => NAMES.includes(e[0]) && !!e[1]?.trim()));
  } catch { return {}; }
}

/** Returns the path, after writing the template if the file is missing. */
export function keysFile(home: string): string {
  const file = join(ownFolder(home), 'keys.env'), there = regular(file);
  if (there === undefined) writeFileSync(file, TEMPLATE, { flag: 'wx', mode: 0o600 });
  else if (!there) throw new Error(`${file} is not a normal file.`);
  return file;
}
