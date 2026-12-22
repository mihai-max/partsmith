import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { APP_SLUG } from '../../src/config.ts';
import { platform, VENDORS, VERSION, type LocalId } from './programs.ts';
import { SetupProblem } from './types.ts';
import { untar } from './untar.ts';

/** What the user agrees to. */
export interface Offer {
  engine: LocalId;
  version: string;
  /** Name and version of the exact package, as `npm view` takes it. */
  package: string;
  host: string;
  downloadBytes: number;
  unpackedBytes: number;
  folder: string;
}
export interface Found { offer: Offer; tarball: URL; sha512: string }

/** Several times today's sizes. Above this, something is wrong with the answer. */
const MOST = { download: 1.5e9, unpacked: 4e9 };

/**
 * node:https and not fetch, because its agent can use HTTPS_PROXY and NO_PROXY without another package. Node knows this
 * option from 22.21 and 24.5 on; older versions connect directly. Redirects are not followed: npm does not send any.
 */
function get(url: URL, signal: AbortSignal, headers: Record<string, string> = {}): Promise<http.IncomingMessage> {
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((ok, no) => {
    lib.get(url, { agent: new lib.Agent({ proxyEnv: process.env }), signal, headers: { 'User-Agent': APP_SLUG, ...headers } }, ok).on('error', no);
  });
}
const refused = (url: URL, r: http.IncomingMessage) => (r.destroy(), new SetupProblem('network', `${url.host} answered with status ${r.statusCode}.`));

async function manifest(base: URL, name: string, version: string, signal: AbortSignal): Promise<any> {
  const url = new URL(`${name}/${version}`, base), r = await get(url, signal, { Accept: 'application/json' });
  if (r.statusCode !== 200) throw refused(url, r);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of r) {
    if ((size += c.length) > 4_000_000) throw new SetupProblem('network', 'The answer is too long.');
    chunks.push(c);
  }
  const m = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (m?.name !== name || !VERSION.test(m.version) || (version !== 'latest' && m.version !== version)) throw new SetupProblem('network', `${url.host} described another package.`);
  return m;
}

/** Asks npm for the newest version and its package for this computer. Downloads nothing else. */
export async function find(engine: LocalId, registry: string, folder: string): Promise<Found> {
  const here = platform(), v = VENDORS[engine];
  if (!here) throw new SetupProblem('unsupported', `${process.platform} ${process.arch}`);
  const base = new URL(`${registry.replace(/\/+$/, '')}/`), signal = AbortSignal.timeout(20_000);
  const { version } = await manifest(base, v.pkg, 'latest', signal);
  const native = v.native(version, here), { dist } = await manifest(base, native.name, native.version, signal);
  const tarball = URL.parse(String(dist?.tarball)), sha512 = /(?:^|\s)sha512-([A-Za-z0-9+/]{86}==)(?:\s|$)/.exec(String(dist?.integrity))?.[1], unpackedBytes = dist?.unpackedSize;
  // The file must come from the host the user is told about, and nothing is installed that cannot be checked.
  if (!tarball?.href.startsWith(base.href) || !sha512 || !Number.isSafeInteger(unpackedBytes) || unpackedBytes < 1 || unpackedBytes > MOST.unpacked) throw new SetupProblem('network', `${base.host} gave an answer that cannot be checked.`);
  const downloadBytes = await size(tarball, signal);
  return { offer: { engine, version, package: `${native.name}@${native.version}`, host: base.host, downloadBytes, unpackedBytes, folder: join(folder, version) }, tarball, sha512 };
}
/** npm does not name the size of the file, so ask for its first byte: the answer says "bytes 0-0/<size>". */
async function size(url: URL, signal: AbortSignal): Promise<number> {
  const r = await get(url, signal, { Range: 'bytes=0-0' });
  if (r.statusCode !== 206 && r.statusCode !== 200) throw refused(url, r);
  const n = Number(r.statusCode === 206 ? /\/(\d+)$/.exec(r.headers['content-range'] ?? '')?.[1] : r.headers['content-length']);
  r.destroy();
  if (!Number.isSafeInteger(n) || n < 1 || n > MOST.download) throw new SetupProblem('network', `${url.host} did not say how large the file is.`);
  return n;
}

/** Downloads the package that was offered, and compares it with the checksum npm gave for it. */
export async function download(f: Found, to: string, signal: AbortSignal, stallMs: number, got: (bytes: number) => void): Promise<void> {
  const stall = new AbortController(), hash = createHash('sha512'), most = f.offer.downloadBytes + 65_536;
  let timer: NodeJS.Timeout | undefined, received = 0;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => stall.abort(), stallMs); };
  alive();
  try {
    const both = AbortSignal.any([signal, stall.signal]), r = await get(f.tarball, both);
    if (r.statusCode !== 200) throw refused(f.tarball, r);
    await pipeline(r, async function* (from: AsyncIterable<Buffer>) {
      for await (const c of from) {
        alive();
        if ((received += c.length) > most) throw new SetupProblem('integrity', 'The file is larger than announced.');
        hash.update(c);
        got(received);
        yield c;
      }
    }, createWriteStream(to, { flags: 'wx', mode: 0o600 }), { signal: both });
  } catch (e) {
    throw stall.signal.aborted ? new SetupProblem('timeout', `Nothing arrived for ${Math.round(stallMs / 1000)} seconds.`) : e;
  } finally { clearTimeout(timer); }
  if (hash.digest('base64') !== f.sha512) throw new SetupProblem('integrity', 'The checksum does not match the one from npm.');
}

/** Unpacks a checked package into an empty folder. */
export async function unpack(f: Found, file: string, into: string, signal: AbortSignal): Promise<void> {
  let writing: Promise<void> | undefined;
  try {
    await pipeline(createReadStream(file, { highWaterMark: 1 << 20 }), createGunzip({ chunkSize: 1 << 20 }), (plain) => (writing = untar(plain as AsyncIterable<Buffer>, into, f.offer.unpackedBytes)), { signal });
  } catch (e) {
    // After a cancel it may be in the middle of a file, and would make folders again that the caller has just removed.
    await writing?.catch(() => {});
    // The folder was empty, so a name that is taken stands twice in the package.
    throw /^(Z_|EEXIST|ENOTDIR|EISDIR)/.test((e as NodeJS.ErrnoException)?.code ?? '') ? new SetupProblem('integrity', 'The package is damaged.') : e;
  }
}
