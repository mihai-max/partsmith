import { mkdir, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SetupProblem } from './types.ts';

const BLOCK = 512, FILES = 5000;
const bad = (why: string) => new SetupProblem('integrity', `The package is not as expected: ${why}.`);

/** Hands out a stream in pieces of the size asked for. */
class Reader {
  private rest: Buffer = Buffer.alloc(0);
  private readonly from: AsyncIterator<Buffer>;
  constructor(stream: AsyncIterable<Buffer>) { this.from = stream[Symbol.asyncIterator](); }
  /** At least one byte and at most `most`, or nothing at the end. */
  async some(most: number): Promise<Buffer> {
    while (!this.rest.length) {
      const n = await this.from.next();
      if (n.done) return this.rest;
      this.rest = n.value;
    }
    const part = this.rest.subarray(0, most);
    this.rest = this.rest.subarray(part.length);
    return part;
  }
  async exactly(n: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    for (let left = n; left; left -= parts.at(-1)!.length) {
      parts.push(await this.some(left));
      if (!parts.at(-1)!.length) throw bad('it ends too early');
    }
    return Buffer.concat(parts);
  }
}

const text = (b: Buffer) => { const end = b.indexOf(0); return b.toString('utf8', 0, end < 0 ? b.length : end); };
function octal(b: Buffer): number {
  const m = /^ *([0-7]{1,11})[ \0]*$/.exec(b.toString('latin1'));
  if (!m) throw bad('a number is not valid');
  return parseInt(m[1], 8);
}

/**
 * The path below the target, without the folder "package" that npm puts around everything. Refuses whatever could lead
 * outside or mean something special, by the rules of all systems together, so that a test on one covers the others.
 */
export function safePath(name: string): string[] {
  const parts = name.replace(/\/$/, '').split('/');
  const odd = (p: string) => !p || /^\.\.?$|[\u0000-\u001f\u007f\\:*?"<>|]|[. ]$|^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(p);
  if (name.length > 400 || parts.length > 20 || parts.some(odd)) throw bad('it holds an unsafe path');
  return parts.slice(1);
}

/**
 * Unpacks a tar stream into an empty folder of ours. An npm package holds only files, so everything else ends the
 * installation: links, devices, sparse files, paths that lead away. No file is written twice, and nothing in it is run.
 */
export async function untar(stream: AsyncIterable<Buffer>, into: string, most: number): Promise<void> {
  const r = new Reader(stream);
  let left = most, files = 0, long: string | undefined;
  for (;;) {
    const h = await r.exactly(BLOCK);
    if (h.every((b) => b === 0)) {
      // The end. Some padding is normal, a stream without an end is not.
      for (let more = 0, b = h; b.length; more += b.length) if ((b = await r.some(BLOCK * 100)).length && more > 1e6) throw bad('it goes on after its end');
      return;
    }
    const sum = h.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0);
    if (sum !== octal(h.subarray(148, 156))) throw bad('a header is damaged');
    const type = String.fromCharCode(h[156] || 48), size = octal(h.subarray(124, 136)), padding = (BLOCK - (size % BLOCK)) % BLOCK;
    if (++files > FILES) throw bad('it holds too many files');
    if (type === 'x' || type === 'g') {
      if (size > 65_536) throw bad('a header is too long');
      const path = attribute(await r.exactly(size), 'path');
      if (type === 'x') long = path;
      await r.exactly(padding);
      continue;
    }
    const prefix = h.toString('latin1', 257, 262) === 'ustar' ? text(h.subarray(345, 500)) : '';
    const parts = safePath(long ?? (prefix ? `${prefix}/` : '') + text(h.subarray(0, 100)));
    long = undefined;
    if (type === '5' && !size) {
      await mkdir(join(into, ...parts), { recursive: true, mode: 0o700 });
      continue;
    }
    if (type !== '0') throw bad('it holds something other than files');
    if (!parts.length) throw bad('it holds an unsafe path');
    if ((left -= size) < 0) throw bad('it unpacks to more than announced');
    const to = join(into, ...parts), name = parts.at(-1)!;
    // Programs have no ending, or .exe on Windows. The packages also mark libraries and JSON files as executable.
    const runs = (octal(h.subarray(100, 108)) & 0o100) !== 0 && /^[^.]+(\.exe)?$/i.test(name);
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    // "wx" never follows a link and never replaces a file, also where Name and name are the same.
    const f = await open(to, 'wx', runs ? 0o700 : 0o600);
    try {
      for (let n = size; n;) {
        const part = await r.some(n);
        if (!part.length) throw bad('it ends too early');
        await f.writeFile(part);
        n -= part.length;
      }
      await f.sync();
    } finally { await f.close(); }
    await r.exactly(padding);
  }
}

/** One value from the "length key=value\n" records of a pax header. */
function attribute(b: Buffer, key: string): string | undefined {
  let found: string | undefined;
  for (let at = 0; at < b.length;) {
    const n = Number(/^(\d{1,6}) /.exec(b.toString('latin1', at, at + 8))?.[1]);
    if (!n || at + n > b.length) throw bad('a header is damaged');
    const record = b.toString('utf8', at + String(n).length + 1, at + n - 1), eq = record.indexOf('=');
    if (record.slice(0, eq) === 'size') throw bad('a file is too large');
    if (record.slice(0, eq) === key) found = record.slice(eq + 1);
    at += n;
  }
  return found;
}
