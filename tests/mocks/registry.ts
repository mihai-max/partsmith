import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { platform, VENDORS, type LocalId } from '../../server/chat/programs.ts';

/** A tiny stand-in for registry.npmjs.org with one version of each program. Its packages hold the stand-ins from this folder. */
export interface Entry { name: string; data?: string | Buffer; type?: string; mode?: number; link?: string }

const octal = (n: number, width: number) => `${n.toString(8).padStart(width - 1, '0')}\0`;
export function header(e: Entry): Buffer {
  const h = Buffer.alloc(512), size = e.data ? Buffer.byteLength(e.data) : 0;
  // As npm does it: a long path is cut at a slash, and its front part goes into the field at 345.
  let cut = e.name.length > 100 ? e.name.indexOf('/', e.name.length - 101) : -1;
  if (cut < 0) cut = 0;
  h.write(cut ? e.name.slice(cut + 1) : e.name, 0, 100, 'utf8');
  h.write(octal(e.mode ?? 0o644, 8) + octal(0, 8) + octal(0, 8) + octal(size, 12) + octal(0, 12), 100, 'latin1');
  h.write(e.type ?? '0', 156, 'latin1');
  h.write(e.link ?? '', 157, 100, 'utf8');
  h.write('ustar\x0000', 257, 'latin1');
  if (cut) h.write(e.name.slice(0, cut), 345, 155, 'utf8');
  h.fill(' ', 148, 156);
  h.write(octal(h.reduce((a, b) => a + b, 0), 7), 148, 'latin1');
  return h;
}
export function tar(entries: Entry[]): Buffer {
  const parts = entries.flatMap((e) => {
    const data = Buffer.from(e.data ?? '');
    return [header(e), data, Buffer.alloc((512 - (data.length % 512)) % 512)];
  });
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

/** The files of a good package, signed out as a new installation is. */
export function program(id: LocalId, version: string): Entry[] {
  const v = VENDORS[id], at = v.entry(platform()!), folder = ['package', ...at.slice(0, -1)].join('/');
  return [
    { name: ['package', ...at].join('/'), data: readFileSync(join(import.meta.dirname, `fake-${v.name}.mjs`)), mode: 0o755 },
    { name: 'package/package.json', data: JSON.stringify({ name: v.native(version, platform()!).name, version, type: 'module' }) },
    { name: `${folder}/VERSION`, data: version }, { name: `${folder}/SIGNED_OUT`, data: '\n' },
  ];
}

export interface Shape {
  version?: Partial<Record<LocalId, string>>;
  /** Changes the files, the finished tarball or the metadata, to act like a broken or hostile registry. */
  entries?: (e: Entry[], id: LocalId) => Entry[];
  served?: (tgz: Buffer) => Buffer;
  dist?: (d: { tarball: string; integrity: string; unpackedSize: number }) => object;
  /** Milliseconds between pieces of the tarball. Zero sends it at once. */
  pause?: number;
}

export function mockRegistry(port = 0, shape: Shape = {}): Promise<{ server: Server; url: string; seen: string[] }> {
  const seen: string[] = [];
  const version = (id: LocalId) => shape.version?.[id] ?? (id === 'codex' ? '0.990.0' : '9.9.1');
  const pack = (id: LocalId) => {
    const all = program(id, version(id)), entries = shape.entries?.(all, id) ?? all;
    return { tgz: gzipSync(tar(entries)), unpackedSize: entries.reduce((n, e) => n + Buffer.byteLength(e.data ?? ''), 0) };
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = decodeURIComponent(req.url!), here = platform()!, json = (v: unknown) => void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(v));
    seen.push(`${req.method} ${path}${req.headers.range ? ` ${req.headers.range}` : ''}`);
    for (const id of Object.keys(VENDORS) as LocalId[]) {
      const v = VENDORS[id], native = v.native(version(id), here), file = `/${native.name}/-/${id}-${native.version}.tgz`;
      if (path === `/${v.pkg}/latest`) return json({ name: v.pkg, version: version(id), dist: {} });
      if (path === `/${native.name}/${native.version}`) {
        const { tgz, unpackedSize } = pack(id), dist = { tarball: `http://${req.headers.host}${file}`, integrity: `sha512-${createHash('sha512').update(tgz).digest('base64')}`, unpackedSize };
        return json({ ...native, dist: shape.dist?.(dist) ?? dist });
      }
      if (path === file) {
        const { tgz } = pack(id);
        if (req.headers.range) return void res.writeHead(206, { 'Content-Range': `bytes 0-0/${tgz.length}`, 'Content-Length': 1 }).end(tgz.subarray(0, 1));
        return void send(res, shape.served?.(tgz) ?? tgz, shape.pause ?? 0);
      }
    }
    res.writeHead(404).end('{}');
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({ server, seen, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` })));
}
async function send(res: ServerResponse, data: Buffer, pause: number): Promise<void> {
  res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
  for (let i = 0; i < data.length && !res.destroyed; i += 1024) {
    res.write(data.subarray(i, i + 1024));
    if (pause) await new Promise((ok) => setTimeout(ok, pause));
  }
  res.end();
}
