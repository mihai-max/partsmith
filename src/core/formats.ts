import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { LIMITS } from '../config';
import type { TriMesh } from './mesh';

/** Readers here run inside the sandbox: every byte they see may be hostile. */

export interface NamedMesh {
  name: string;
  color?: string;
  mesh: { positions: Float32Array; indices: Uint32Array };
}

const HEADER = 84;

export function writeStl(parts: TriMesh[], title = 'mesh'): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.indices.length / 3;
  const out = new Uint8Array(HEADER + n * 50);
  out.set(strToU8(title.replace(/[^\x20-\x7e]/g, '?').slice(0, 70)));
  const dv = new DataView(out.buffer);
  dv.setUint32(80, n, true);
  let o = HEADER;
  for (const { positions: p, indices: ix } of parts)
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      for (const v of [nx, ny, nz]) { dv.setFloat32(o, v, true); o += 4; }
      for (const i of [a, b, c])
        for (let k = 0; k < 3; k++) { dv.setFloat32(o, p[i + k], true); o += 4; }
      o += 2;
    }
  return out;
}

export function readStl(bytes: Uint8Array, name: string): NamedMesh[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.length >= HEADER ? dv.getUint32(80, true) : -1;
  if (count >= 0 && bytes.length === HEADER + count * 50) {
    limitTriangles(count);
    const positions = new Float32Array(count * 9);
    for (let t = 0, o = HEADER; t < count; t++, o += 50)
      for (let k = 0; k < 9; k++) positions[t * 9 + k] = dv.getFloat32(o + 12 + k * 4, true);
    return [{ name, mesh: finish(positions, sequence(count * 3)) }];
  }
  const text = strFromU8(bytes);
  if (!/^\s*solid/i.test(text)) throw new Error('This is not a valid STL file.');
  const out: NamedMesh[] = [];
  for (const block of text.split(/^\s*endsolid.*$/im)) {
    const title = /^\s*solid[ \t]*([^\r\n]*)/i.exec(block)?.[1]?.trim();
    const nums: number[] = [];
    const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
    for (let m = re.exec(block); m; m = re.exec(block)) nums.push(+m[1], +m[2], +m[3]);
    if (!nums.length) continue;
    limitTriangles(nums.length / 9);
    out.push({ name: title || name, mesh: finish(Float32Array.from(nums), sequence(Math.floor(nums.length / 9) * 3)) });
  }
  if (!out.length) throw new Error('This STL file has no triangles.');
  return out;
}

export function readObj(text: string, name: string): NamedMesh[] {
  const v: number[] = [];
  const groups: { name: string; tri: number[] }[] = [];
  let cur: { name: string; tri: number[] } | undefined;
  let total = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('v ')) {
      const s = line.split(/\s+/);
      v.push(+s[1], +s[2], +s[3]);
    } else if (line.startsWith('o ') || line.startsWith('g ')) {
      cur = { name: line.slice(2).trim() || name, tri: [] };
      groups.push(cur);
    } else if (line.startsWith('f ')) {
      if (!cur) groups.push((cur = { name, tri: [] }));
      const ids = line.slice(2).trim().split(/\s+/).map((s) => {
        const i = parseInt(s, 10);
        return i < 0 ? v.length / 3 + i : i - 1;
      });
      for (let k = 1; k + 1 < ids.length; k++) cur.tri.push(ids[0], ids[k], ids[k + 1]);
      limitTriangles((total += ids.length - 2));
    }
  }
  const all = Float32Array.from(v);
  const out = groups.filter((g) => g.tri.length).map((g) => ({ name: g.name, mesh: finish(...compact(all, g.tri)) }));
  if (!out.length) throw new Error('This OBJ file has no faces.');
  return out;
}

const esc = (s: string) =>
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v: number) => (Math.round(v * 1e5) / 1e5).toString();

export function write3mf(parts: { name: string; color: string; mesh: TriMesh }[], title: string, app: string): Uint8Array {
  const colors = [...new Set(parts.map((p) => p.color.toUpperCase()))];
  const chunks: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n`,
    `<metadata name="Title">${esc(title)}</metadata><metadata name="Application">${esc(app)}</metadata>\n<resources>\n<basematerials id="1">`,
    ...colors.map((c) => `<base name="${c}" displaycolor="${c}FF"/>`),
    `</basematerials>\n`,
  ];
  parts.forEach((part, i) => {
    const { positions: p, indices: ix } = part.mesh;
    chunks.push(`<object id="${i + 2}" type="model" name="${esc(part.name)}" partnumber="${esc(part.name)}" pid="1" pindex="${colors.indexOf(part.color.toUpperCase())}"><mesh><vertices>`);
    for (let k = 0; k < p.length; k += 3) chunks.push(`<vertex x="${num(p[k])}" y="${num(p[k + 1])}" z="${num(p[k + 2])}"/>`);
    chunks.push('</vertices><triangles>');
    for (let k = 0; k < ix.length; k += 3) chunks.push(`<triangle v1="${ix[k]}" v2="${ix[k + 1]}" v3="${ix[k + 2]}"/>`);
    chunks.push('</triangles></mesh></object>\n');
  });
  chunks.push('</resources>\n<build>', ...parts.map((_, i) => `<item objectid="${i + 2}"/>`), '</build>\n</model>');
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
    ),
    '3D/3dmodel.model': strToU8(chunks.join('')),
  });
}

/** Unzip with a cap on the declared and the real size, so a zip bomb fails early. */
export function safeUnzip(bytes: Uint8Array, wanted: (name: string) => boolean, maxBytes: number = LIMITS.unzippedBytes): Record<string, Uint8Array> {
  let total = 0, files = 0;
  return unzipSync(bytes, {
    filter: (f) => {
      if (!wanted(f.name)) return false;
      // Stored entries are copied by their packed size, whatever size they declare, and entries may overlap.
      total += f.compression === 0 ? Math.max(f.size, f.originalSize) : f.originalSize;
      if (++files > 5000 || total > maxBytes) throw new Error('This archive is too large when unpacked.');
      return true;
    },
  });
}

const UNITS: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
type Attrs = Record<string, string>;

/** A small tag scanner. It knows no DTDs or entities beyond the predefined ones, so XXE does not apply. */
function* tags(xml: string): Generator<{ name: string; close: boolean; self: boolean; attrs: Attrs }> {
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const attrs: Attrs = {};
    if (m[3]) for (const a of m[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = unesc(a[2] ?? a[3]);
    yield { name: m[2].replace(/^.*:/, ''), close: !!m[1], self: !!m[4], attrs };
  }
}
const unesc = (s: string) =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (_, d, h, n) =>
    n ? { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[n.toLowerCase() as 'amp']! : String.fromCodePoint(Math.min(0x10ffff, d ? +d : parseInt(h, 16))));

type M34 = number[];
const IDENT: M34 = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const parseM = (s?: string): M34 => {
  const m = s?.trim().split(/\s+/).map(Number);
  return m?.length === 12 && m.every(Number.isFinite) ? m : IDENT;
};
/** Row vectors, as 3MF defines them: result applies `a` first, then `b`. */
const mulM = (a: M34, b: M34): M34 => {
  const r: M34 = [];
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 3; j++) r.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j] + (i === 3 ? b[9 + j] : 0));
  return r;
};

export function read3mf(bytes: Uint8Array, name: string): NamedMesh[] {
  const files = safeUnzip(bytes, (n) => /\.model$/i.test(n));
  interface Obj { name?: string; color?: string; v: number[]; t: number[]; comps: { path: string; id: string; m: M34 }[] }
  const objects = new Map<string, Obj>();
  const items: { path: string; id: string; m: M34 }[] = [];
  let scale = 1, triangles = 0;
  for (const [file, data] of Object.entries(files)) {
    const path = '/' + file.replace(/^\/+/, '');
    const palettes = new Map<string, string[]>();
    let palette: string[] | undefined, cur: Obj | undefined;
    for (const { name: tag, close, attrs } of tags(strFromU8(data))) {
      if (close) {
        if (tag === 'object') cur = undefined;
        continue;
      }
      if (tag === 'vertex' && cur) cur.v.push(+attrs.x, +attrs.y, +attrs.z);
      else if (tag === 'triangle' && cur) {
        cur.t.push(+attrs.v1, +attrs.v2, +attrs.v3);
        limitTriangles(++triangles);
        if (!cur.color && attrs.pid) cur.color = palettes.get(attrs.pid)?.[+(attrs.p1 ?? 0)];
      } else if (tag === 'model') {
        if (/3dmodel\.model$/i.test(file) || !items.length) scale = UNITS[attrs.unit ?? 'millimeter'] ?? 1;
      } else if (tag === 'basematerials' || tag === 'colorgroup') palettes.set(attrs.id, (palette = []));
      else if (tag === 'base') palette?.push((attrs.displaycolor ?? '').slice(0, 7));
      else if (tag === 'color') palette?.push((attrs.color ?? '').slice(0, 7));
      else if (tag === 'object') {
        cur = { name: attrs.name, color: palettes.get(attrs.pid)?.[+(attrs.pindex ?? 0)], v: [], t: [], comps: [] };
        objects.set(`${path}#${attrs.id}`, cur);
      } else if (tag === 'component' && cur) cur.comps.push({ path: attrs['p:path'] ?? path, id: attrs.objectid, m: parseM(attrs.transform) });
      else if (tag === 'item') items.push({ path: attrs['p:path'] ?? path, id: attrs.objectid, m: parseM(attrs.transform) });
    }
  }
  const out: NamedMesh[] = [];
  // Components can refer to the same object again and again, so a tiny file can describe an endless model.
  let placed = 0, visits = 0;
  const walk = (path: string, id: string, m: M34, label: string | undefined, depth: number) => {
    const o = objects.get(`${path}#${id}`);
    if (!o || depth > 16 || out.length >= LIMITS.parts) return;
    if (++visits > 100_000) throw new Error('This 3MF file is nested too deeply.');
    limitTriangles((placed += o.t.length / 3));
    const title = o.name || label;
    if (o.t.length) {
      const pos = new Float32Array(o.v.length);
      for (let i = 0; i < pos.length; i += 3) {
        const x = o.v[i], y = o.v[i + 1], z = o.v[i + 2];
        for (let j = 0; j < 3; j++) pos[i + j] = (x * m[j] + y * m[3 + j] + z * m[6 + j] + m[9 + j]) * scale;
      }
      const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
      const ix = Uint32Array.from(o.t);
      if (det < 0) for (let i = 0; i < ix.length; i += 3) [ix[i], ix[i + 1]] = [ix[i + 1], ix[i]];
      out.push({ name: title || name, color: o.color, mesh: finish(pos, ix) });
    }
    for (const c of o.comps) walk(c.path, c.id, mulM(c.m, m), title, depth + 1);
  };
  if (items.length) for (const it of items) walk(it.path, it.id, it.m, undefined, 0);
  else for (const k of objects.keys()) walk(...(k.split('#') as [string, string]), IDENT, undefined, 0);
  if (!out.length) throw new Error('This 3MF file has no printable objects.');
  return out;
}

function limitTriangles(n: number): void {
  if (n > LIMITS.triangles) throw new Error(`The mesh has more than ${LIMITS.triangles.toLocaleString('en')} triangles.`);
}
const sequence = (n: number) => Uint32Array.from({ length: n }, (_, i) => i);

function compact(all: Float32Array, tri: number[]): [Float32Array, Uint32Array] {
  const map = new Map<number, number>();
  const pos: number[] = [];
  const ix = Uint32Array.from(tri, (i) => {
    if (!(i >= 0 && i * 3 + 2 < all.length)) throw new Error('The file refers to a vertex that does not exist.');
    let j = map.get(i);
    if (j === undefined) {
      map.set(i, (j = map.size));
      pos.push(all[i * 3], all[i * 3 + 1], all[i * 3 + 2]);
    }
    return j;
  });
  return [Float32Array.from(pos), ix];
}

function finish(positions: Float32Array, indices: Uint32Array): { positions: Float32Array; indices: Uint32Array } {
  const n = positions.length / 3;
  for (const i of indices) if (!(i < n)) throw new Error('The file refers to a vertex that does not exist.');
  for (const v of positions) if (!Number.isFinite(v) || Math.abs(v) > 1e6) throw new Error('The file has invalid coordinates.');
  return { positions, indices };
}
