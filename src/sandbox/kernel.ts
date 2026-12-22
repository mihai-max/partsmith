import * as acorn from 'acorn';
import { LIMITS } from '../config';
import { read3mf, readObj, readStl, type NamedMesh } from '../core/formats';
import { gearOutline, type GearSpec } from '../core/gear';
import { bounds, massProperties, segmentMesh, weld } from '../core/mesh';
import type {
  AssemblyStep, AssetRef, EvalOutcome, Joint, LoadCaseSpec, MeshData, ModelData, ModelError,
  ParamDef, ParamValue, PartData, Process, Purchase, Vec3,
} from '../shared/types';
import { countAllocations, resetHeapCount, type Counted } from './heap-guard';

type Replicad = typeof import('replicad');
type Shape3D = import('replicad').Shape3D;
type AnyShape = import('replicad').AnyShape;
type MeshShape = import('replicad').MeshShape;

/** An imported mesh that is not a closed solid. It can be shown and checked, but not cut or joined. */
class RawMesh {
  constructor(readonly positions: Float32Array, readonly indices: Uint32Array) {}
}

type KernelShape = Shape3D | MeshShape | RawMesh;
interface ImportedPart { name: string; color?: string; shape: KernelShape }

export interface KernelDeps {
  replicad: Replicad;
  oc: any;
  manifold: any;
  /** Turns source text into a module namespace. The worker uses a blob URL, tests use a data URL. */
  loadModule(code: string): Promise<Record<string, unknown>>;
  heapBytes(): number;
  /** Called right before and after model code runs, to switch the allocation guard on and off. */
  guard?(on: boolean): void;
}

class BuildError extends Error {
  constructor(readonly phase: ModelError['phase'], message: string, readonly line?: number, readonly column?: number) {
    super(message);
  }
}

const VIEW = { tolerance: 0.08, angularTolerance: 0.22 };
const FINE = { tolerance: 0.01, angularTolerance: 0.09 };
const PALETTE = ['#4C6EB1', '#E0A030', '#5B9A7A', '#B8574B', '#8A7FB5', '#5FA3B5', '#C08457', '#7D8A94'];

export class Kernel {
  private assets = new Map<string, ImportedPart[]>();
  private current: { name: string; color: string; shape: KernelShape }[] = [];
  private kit: Record<string, unknown>;

  constructor(private d: KernelDeps) {
    d.replicad.setOC(d.oc);
    d.replicad.setManifold(d.manifold);
    keepOriginals(d.replicad);
    this.kit = this.makeKit();
  }

  async setAssets(assets: AssetRef[]): Promise<void> {
    this.assets.clear();
    for (const a of assets) this.assets.set(a.name, await this.readAsset(a));
  }

  private async readAsset(a: AssetRef): Promise<ImportedPart[]> {
    if (a.bytes.length > LIMITS.importBytes) throw new Error('This file is too large.');
    const base = a.name.replace(/\.[^.]+$/, '');
    const ext = a.name.split('.').pop()!.toLowerCase();
    if (ext === 'step' || ext === 'stp') {
      const shape = await this.d.replicad.importSTEP(new Blob([a.bytes as BlobPart]));
      const solids = (shape as any).solids as Shape3D[];
      const list = solids.length ? solids : [shape as Shape3D];
      const names = stepNames(a.bytes);
      return list.map((s, i) => ({
        name: names.length === list.length ? names[i] : list.length > 1 ? `${base} ${i + 1}` : base,
        shape: s,
      }));
    }
    let meshes: NamedMesh[];
    if (ext === 'stl') meshes = readStl(a.bytes, base);
    else if (ext === 'obj') meshes = readObj(new TextDecoder().decode(a.bytes), base);
    else if (ext === '3mf') meshes = read3mf(a.bytes, base);
    else throw new Error(`Files of type .${ext} cannot be imported. Use STEP, STL, 3MF or OBJ.`);
    return meshes.map((m) => ({ name: m.name, color: m.color, shape: this.meshToShape(m.mesh) }));
  }

  private meshToShape(m: { positions: Float32Array; indices: Uint32Array }): KernelShape {
    const w = weld(m, 1e-5 * Math.max(1, Math.max(...m.positions.subarray(0, 300).map(Math.abs))));
    try {
      const mesh = new this.d.manifold.Mesh({ numProp: 3, vertProperties: w.positions, triVerts: w.indices });
      mesh.merge();
      const man = new this.d.manifold.Manifold(mesh);
      if (man.status() === 'NoError' && !man.isEmpty() && man.volume() > 0) return new this.d.replicad.MeshShape(man);
    } catch {
      /* not a closed solid: keep it as it is */
    }
    return new RawMesh(w.positions, w.indices);
  }

  async evaluate(code: string, values: Record<string, ParamValue>): Promise<EvalOutcome> {
    const t0 = performance.now();
    let counted: Counted | undefined;
    try {
      if (code.length > LIMITS.codeChars) throw new BuildError('syntax', 'The model code is too long.');
      counted = countAllocations(code, checkSyntax(code));
      resetHeapCount();
      this.d.guard?.(true);
      let raw: any, params: ParamDef[];
      try {
        const mod = await this.d.loadModule(counted.code);
        const build = mod.default;
        if (typeof build !== 'function') throw new BuildError('syntax', 'The code must have "export default function build(p, k)".');
        params = readParams(mod.params, values);
        raw = await build(Object.fromEntries(params.map((p) => [p.key, p.value])), this.kit);
      } finally {
        this.d.guard?.(false);
      }
      const model = this.collect(raw, params);
      model.buildMs = performance.now() - t0;
      model.heapBytes = this.d.heapBytes();
      return { ok: true, model };
    } catch (e) {
      return { ok: false, error: this.describe(e, code, counted) };
    }
  }

  private describe(e: unknown, code: string, counted?: Counted): ModelError {
    const at = locate(e, code);
    if (at && counted) at.column = counted.column(at.line, at.column);
    if (e instanceof BuildError) return { message: e.message, phase: e.phase, line: e.line ?? at?.line, column: e.column ?? at?.column };
    if (typeof WebAssembly !== 'undefined' && 'Exception' in WebAssembly && e instanceof (WebAssembly as any).Exception) {
      let detail = '';
      try {
        const m = this.d.oc.getExceptionMessage?.(e);
        detail = Array.isArray(m) ? m.filter(Boolean).join(': ') : String(m ?? '');
      } catch { /* no detail available */ }
      return {
        phase: 'kernel',
        message: `The geometry kernel rejected an operation${detail ? ` (${detail})` : ''}. Usual causes: a fillet or chamfer larger than the edge allows, a shell thicker than the body, or a boolean between shapes that only touch.`,
        ...at,
      };
    }
    const message = e instanceof Error ? `${e.name === 'Error' ? '' : e.name + ': '}${e.message}` : String(e);
    return { phase: 'build', message: message.slice(0, 2000), ...at };
  }

  private collect(raw: any, params: ParamDef[]): ModelData {
    const fail = (m: string): never => { throw new BuildError('result', m); };
    if (Array.isArray(raw)) raw = { parts: raw };
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.parts)) fail('build() must return { parts: [...] }.');
    if (!raw.parts.length) fail('build() returned no parts.');
    if (raw.parts.length > LIMITS.parts) fail(`build() returned more than ${LIMITS.parts} parts.`);
    const warnings: string[] = [];
    const names = new Set<string>();
    this.current = [];
    const parts: PartData[] = raw.parts.map((p: any, i: number) => {
      const name = String(p?.name ?? '').trim().slice(0, 80) || `Part ${i + 1}`;
      if (names.has(name)) fail(`Two parts are called "${name}". Every part needs its own name.`);
      names.add(name);
      const shape = p?.shape;
      if (!shape) fail(`Part "${name}" has no shape.`);
      const color = /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : PALETTE[i % PALETTE.length];
      const m = this.toMesh(shape, name, VIEW);
      if (!m.mesh.indices.length) fail(`Part "${name}" is empty. A cut may have removed everything.`);
      if (m.bodies > 1) warnings.push(`Part "${name}" consists of ${m.bodies} separate bodies that do not touch.`);
      if (!m.valid) warnings.push(`Part "${name}" is not a closed solid.`);
      if (m.volume <= 1e-6 && m.valid) fail(`Part "${name}" has no volume.`);
      this.current.push({ name, color, shape });
      const process: Process = ['print', 'cut', 'buy'].includes(p.process) ? p.process : 'print';
      return {
        name, color, process, kind: m.kind, mesh: m.mesh,
        material: String(p.material ?? (process === 'cut' ? 'Plywood' : process === 'buy' ? '' : 'PLA')).slice(0, 60),
        note: String(p.note ?? '').slice(0, 1000),
        collision: ['auto', 'hull', 'boxes', 'none'].includes(p.collision) ? p.collision : 'auto',
        volume: m.volume, area: m.area, ...bounds(m.mesh.positions), faceCount: m.faceCount,
      } satisfies PartData;
    });
    const ref = (v: unknown, where: string): string => {
      const n = String(v ?? '');
      return names.has(n) ? n : fail(`${where} refers to a part "${n}" that does not exist. Parts: ${[...names].join(', ')}.`);
    };
    const joints = readJoints(raw.joints, ref, fail);
    const steps: AssemblyStep[] = (Array.isArray(raw.steps) ? raw.steps : []).slice(0, 100).map((s: any, i: number) => ({
      title: String(s?.title ?? `Step ${i + 1}`).slice(0, 120),
      text: String(s?.text ?? '').slice(0, 2000),
      parts: (Array.isArray(s?.parts) ? s.parts : []).map((n: unknown) => ref(n, `Step ${i + 1}`)),
      from: s?.from ? vec(s.from, `Step ${i + 1} "from"`) : undefined,
    }));
    const buy: Purchase[] = (Array.isArray(raw.buy) ? raw.buy : []).slice(0, 100).map((b: any) => ({
      name: String(b?.name ?? '').slice(0, 120), qty: Math.max(1, Math.round(Number(b?.qty) || 1)), note: String(b?.note ?? '').slice(0, 400),
    })).filter((b: Purchase) => b.name);
    let loadCase: LoadCaseSpec | undefined;
    if (raw.loadCase) {
      const l = raw.loadCase;
      const pts = (v: any, w: string): Vec3[] => (Array.isArray(v?.[0]) ? v : [v]).map((q: any) => vec(q, w));
      loadCase = { part: ref(l.part, 'loadCase'), fixedNear: pts(l.fixedNear, 'loadCase.fixedNear'), loadedNear: pts(l.loadedNear, 'loadCase.loadedNear'), force: vec(l.force, 'loadCase.force') };
    }
    const ground = (Array.isArray(raw.ground) ? raw.ground : raw.ground ? [raw.ground] : []).map((g: unknown) => ref(g, 'ground'));
    return { params, parts, joints, steps, buy, ground, loadCase, warnings, heapBytes: 0, buildMs: 0 };
  }

  private toMesh(shape: any, name: string, q: { tolerance: number; angularTolerance: number }) {
    const r = this.d.replicad;
    if (shape instanceof RawMesh) {
      const mesh = segmentMesh(shape.positions, shape.indices);
      const mp = massProperties(mesh);
      return { kind: 'mesh' as const, mesh, volume: Math.abs(mp.volume), area: mp.area, valid: false, bodies: 1, faceCount: maxFace(mesh) };
    }
    if (shape instanceof r.MeshShape) {
      const man = (shape as any).wrapped;
      const raw = man.getMesh();
      const np = raw.numProp;
      const pos = new Float32Array((raw.vertProperties.length / np) * 3);
      for (let i = 0; i < pos.length / 3; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = raw.vertProperties[i * np + k];
      const mesh = segmentMesh(pos, Uint32Array.from(raw.triVerts));
      const bodies = man.decompose().length;
      return { kind: 'mesh' as const, mesh, volume: man.volume(), area: man.surfaceArea(), valid: true, bodies, faceCount: maxFace(mesh) };
    }
    if (typeof shape?.mesh !== 'function') throw new BuildError('result', `Part "${name}": "shape" is not a 3D shape. A drawing or sketch must be extruded first.`);
    if (typeof shape.solids === 'undefined' || !shape.solids.length) throw new BuildError('result', `Part "${name}" has no solid body. It may be an open surface or an empty result of a cut.`);
    const bigger = Math.max(1, diagonalOf(shape) / 250);
    const m = shape.mesh({ tolerance: q.tolerance * bigger, angularTolerance: q.angularTolerance });
    const faceOf = new Uint32Array(m.triangles.length / 3);
    m.faceGroups.forEach((g: any, i: number) => faceOf.fill(i, g.start / 3, (g.start + g.count) / 3));
    const lines = shape.meshEdges({ tolerance: q.tolerance * bigger, angularTolerance: q.angularTolerance }).lines;
    const mesh: MeshData = {
      positions: Float32Array.from(m.vertices), normals: Float32Array.from(m.normals), indices: Uint32Array.from(m.triangles),
      faceOf, edges: Float32Array.from(lines),
    };
    return {
      kind: 'solid' as const, mesh, volume: r.measureVolume(shape), area: r.measureArea(shape), valid: true,
      bodies: shape.solids.length, faceCount: m.faceGroups.length,
    };
  }

  /** Finer triangles of the current parts, for export. */
  fineMeshes(): { name: string; color: string; mesh: { positions: Float32Array; indices: Uint32Array } }[] {
    return this.current.map((p) => {
      const m = this.toMesh(p.shape, p.name, FINE).mesh;
      return { name: p.name, color: p.color, mesh: weld(m, 1e-4) };
    });
  }

  async exportStep(which: number[]): Promise<{ bytes: Uint8Array; faceted: string[] }> {
    const faceted: string[] = [];
    const shapes: { shape: AnyShape; name: string; color: string }[] = [];
    for (const i of which) {
      const p = this.current[i];
      if (!p) continue;
      let shape: any = p.shape;
      if (shape instanceof RawMesh) throw new Error(`"${p.name}" is not a closed solid, so it cannot be written to STEP.`);
      if (shape instanceof this.d.replicad.MeshShape) {
        shape = this.facetedSolid(shape, p.name);
        faceted.push(p.name);
      }
      shapes.push({ shape, name: p.name, color: p.color });
    }
    const blob = this.d.replicad.exportSTEP(shapes as any, { unit: 'MM', modelUnit: 'MM' });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), faceted };
  }

  /** A solid with one flat face per flat region of the mesh. Curves stay facets. */
  private facetedSolid(mesh: any, name: string): AnyShape {
    if (mesh.numTri() > 6000) throw new Error(`"${name}" is a mesh with ${mesh.numTri()} triangles, too many for STEP. Export it as STL or 3MF.`);
    const r = this.d.replicad;
    const m = mesh.wrapped.getMesh();
    const at = (i: number): Vec3 => [m.vertProperties[i * m.numProp], m.vertProperties[i * m.numProp + 1], m.vertProperties[i * m.numProp + 2]];
    const faces = [];
    for (let t = 0; t < m.triVerts.length; t += 3) faces.push(r.makePolygon([at(m.triVerts[t]), at(m.triVerts[t + 1]), at(m.triVerts[t + 2])]));
    const solid = r.makeSolid(faces);
    try {
      return solid.clone().simplify();
    } catch {
      return solid;
    }
  }

  private makeKit(): Record<string, unknown> {
    const r = this.d.replicad;
    const { setOC: _a, getOC: _b, setManifold: _c, getManifold: _d, ...rest } = r as any;
    const place = (s: any, axis: string = 'Z', at: Vec3 = [0, 0, 0]) => {
      if (axis === 'X') s = s.rotate(90, [0, 0, 0], [0, 1, 0]);
      else if (axis === 'Y') s = s.rotate(-90, [0, 0, 0], [1, 0, 0]);
      else if (axis !== 'Z') throw new Error('axis must be "X", "Y" or "Z".');
      return s.translate(at);
    };
    const pos = (v: number, what: string) => {
      if (!(v > 0) || !Number.isFinite(v)) throw new Error(`${what} must be greater than 0, got ${v}.`);
      return v;
    };
    const isMesh = (s: any) => s instanceof r.MeshShape;
    const same = (a: any, b: any): [any, any] => {
      if (a instanceof RawMesh || b instanceof RawMesh) throw new Error('This imported mesh is not a closed solid, so it cannot be cut or joined.');
      if (isMesh(a) === isMesh(b)) return [a, b];
      return [isMesh(a) ? a : a.meshShape(FINE), isMesh(b) ? b : b.meshShape(FINE)];
    };
    const list = (v: any): any[] => (Array.isArray(v) ? v.flat() : [v]);

    const box = (o: { size: Vec3; at?: Vec3; center?: string; round?: number }) => {
      const [w, d, h] = o.size;
      pos(w, 'box width'); pos(d, 'box depth'); pos(h, 'box height');
      const at = o.at ?? [0, 0, 0];
      const c = o.center ?? '';
      const rad = o.round ?? 0;
      if (rad * 2 >= Math.min(w, d)) throw new Error(`box round ${rad} is too large for ${w} x ${d}.`);
      const s: any = rad > 0 ? (r.drawRoundedRectangle(w, d, rad).sketchOnPlane('XY') as any).extrude(h) : r.makeBaseBox(w, d, h);
      return s.translate([at[0] + (c.includes('x') ? 0 : w / 2), at[1] + (c.includes('y') ? 0 : d / 2), at[2] - (c.includes('z') ? h / 2 : 0)]);
    };
    const cylinder = (o: { r: number; h: number; at?: Vec3; axis?: string }) =>
      place(r.makeCylinder(pos(o.r, 'cylinder r'), pos(o.h, 'cylinder h')), o.axis, o.at);
    const cone = (o: { r1: number; r2: number; h: number; at?: Vec3; axis?: string }) => {
      const pen = r.draw([0, 0]).lineTo([Math.max(o.r1, 0.001), 0]).lineTo([Math.max(o.r2, 0.001), pos(o.h, 'cone h')]).lineTo([0, o.h]).close();
      return place((pen.sketchOnPlane('XZ') as any).revolve(), o.axis, o.at);
    };
    const tube = (o: { r: number; inner: number; h: number; at?: Vec3; axis?: string }) => {
      if (!(o.inner < o.r)) throw new Error('tube inner radius must be smaller than r.');
      const d = r.drawCircle(pos(o.r, 'tube r')).cut(r.drawCircle(pos(o.inner, 'tube inner')));
      return place((d.sketchOnPlane('XY') as any).extrude(pos(o.h, 'tube h')), o.axis, o.at);
    };
    const prism = (o: { points: [number, number][]; h: number; plane?: string; at?: Vec3 }) => {
      if (!Array.isArray(o.points) || o.points.length < 3) throw new Error('prism needs at least three points.');
      let pen: any = r.draw(o.points[0]);
      for (const q of o.points.slice(1)) pen = pen.lineTo(q);
      return pen.close().sketchOnPlane(o.plane ?? 'XY').extrude(o.h).translate(o.at ?? [0, 0, 0]);
    };
    const gear = (o: GearSpec & { width: number; bore?: number; at?: Vec3; axis?: string; phase?: number }) => {
      const g = gearOutline(o);
      const [f0, f1, f2, f3] = g.flank;
      const P = (rr: number, a: number): [number, number] => [rr * Math.cos(a), rr * Math.sin(a)];
      let pen: any = r.draw(P(f0.r, -f0.a));
      for (let i = 0; i < o.teeth; i++) {
        const c = i * g.toothAngle;
        if (f1.r > f0.r + 1e-6) pen = pen.lineTo(P(f1.r, c - f1.a));
        pen = pen.threePointsArcTo(P(f3.r, c - f3.a), P(f2.r, c - f2.a));
        pen = pen.threePointsArcTo(P(f3.r, c + f3.a), P(f3.r, c));
        pen = pen.threePointsArcTo(P(f1.r, c + f1.a), P(f2.r, c + f2.a));
        if (f1.r > f0.r + 1e-6) pen = pen.lineTo(P(f0.r, c + f0.a));
        const next = c + g.toothAngle - f0.a;
        if (i < o.teeth - 1) pen = pen.threePointsArcTo(P(f0.r, next), P(f0.r, (c + f0.a + next) / 2));
        else pen = pen.threePointsArcTo(P(f0.r, -f0.a), P(f0.r, (c + f0.a + next) / 2));
      }
      let d: any = pen.close();
      if (o.bore) d = d.cut(r.drawCircle(o.bore / 2));
      let s: any = d.sketchOnPlane('XY').extrude(pos(o.width, 'gear width'));
      if (o.phase) s = s.rotate(o.phase, [0, 0, 0], [0, 0, 1]);
      return place(s, o.axis, o.at);
    };
    const gearPair = (o: { teeth: [number, number]; module: number; width: number; bore?: number | [number, number]; at?: Vec3; axis?: string; direction?: number; backlash?: number }) => {
      const [za, zb] = o.teeth;
      const distance = ((za + zb) * o.module) / 2;
      const dir = o.direction ?? 0;
      const [ba, bb] = Array.isArray(o.bore) ? o.bore : [o.bore, o.bore];
      const base = { module: o.module, width: o.width, backlash: o.backlash };
      const a = gear({ ...base, teeth: za, bore: ba, phase: dir });
      // The second gear needs a gap, not a tooth, where it faces the first.
      const b = gear({ ...base, teeth: zb, bore: bb, phase: dir + (zb % 2 === 0 ? 180 / zb : 0) }) as any;
      const rad = (dir * Math.PI) / 180;
      const off: Vec3 = [distance * Math.cos(rad), distance * Math.sin(rad), 0];
      const at = o.at ?? [0, 0, 0];
      const m = o.axis ?? 'Z';
      const turn = (v: Vec3): Vec3 => (m === 'X' ? [v[2], v[1], -v[0]] : m === 'Y' ? [v[0], v[2], -v[1]] : v);
      const t = turn(off);
      const bAt: Vec3 = [at[0] + t[0], at[1] + t[1], at[2] + t[2]];
      return { a: place(a, m, at), b: place(b, m, bAt), aCenter: at, bCenter: bAt, distance, ratio: -za / zb };
    };
    const cut = (a: any, ...b: any[]) => list(b).reduce((s, t) => { const [x, y] = same(s, t); return x.cut(y); }, a);
    const fuse = (...a: any[]) => list(a).reduce((s, t) => { const [x, y] = same(s, t); return x.fuse(y); });
    const intersect = (a: any, b: any) => { const [x, y] = same(a, b); return x.intersect(y); };
    const imported = (name: string) => {
      const p = this.assets.get(name);
      if (!p) throw new Error(`There is no imported file "${name}". Files: ${[...this.assets.keys()].join(', ') || 'none'}.`);
      return p.map((q) => ({ ...q }));
    };
    return { ...rest, box, cylinder, cone, tube, prism, gear, gearPair, cut, fuse, intersect, imported };
  }
}

/**
 * In replicad, moving a shape deletes the original. Model code that uses one shape twice
 * would then fail with "This object has been deleted", so every move works on a copy here.
 */
function keepOriginals(r: Replicad): void {
  const proto = (r as any).Shape.prototype;
  if (proto.keepsOriginals) return;
  proto.keepsOriginals = true;
  for (const name of ['translate', 'translateX', 'translateY', 'translateZ', 'rotate', 'mirror', 'scale']) {
    const original = proto[name];
    proto[name] = function (this: any, ...args: unknown[]) {
      return original.apply(this.clone(), args);
    };
  }
}

function maxFace(m: MeshData): number {
  let n = 0;
  for (const f of m.faceOf) if (f >= n) n = f + 1;
  return n;
}

function diagonalOf(shape: any): number {
  const b = shape.boundingBox;
  return Math.hypot(b.width, b.height, b.depth);
}

function stepNames(bytes: Uint8Array): string[] {
  const text = new TextDecoder('latin1').decode(bytes);
  const out: string[] = [];
  for (const m of text.matchAll(/=\s*PRODUCT\s*\(\s*'((?:[^']|'')*)'/g)) out.push(m[1].replace(/''/g, "'").replace(/\\X2\\([0-9A-F]+)\\X0\\/g, (_, h: string) => h.match(/.{4}/g)?.map((c) => String.fromCharCode(parseInt(c, 16))).join('') ?? '').slice(0, 80));
  return out;
}

function vec(v: any, where: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x)))
    throw new BuildError('result', `${where} must be a list of three numbers.`);
  return [v[0], v[1], v[2]];
}

function readJoints(raw: any, ref: (v: unknown, where: string) => string, fail: (m: string) => never): Joint[] {
  const names = new Set<string>();
  const list = (Array.isArray(raw) ? raw : []).slice(0, 200);
  const out: Joint[] = list.map((j: any, i: number): Joint => {
    const name = String(j?.name ?? `Joint ${i + 1}`).slice(0, 80);
    if (names.has(name)) fail(`Two joints are called "${name}".`);
    names.add(name);
    const where = `Joint "${name}"`;
    if (j?.type === 'gear') {
      const ratio = Number(j.ratio);
      if (!Number.isFinite(ratio) || ratio === 0) fail(`${where} needs a ratio, for example -12/36.`);
      return { type: 'gear', name, driver: String(j.driver), driven: String(j.driven), ratio };
    }
    const parent = ref(j?.parent, where), child = ref(j?.child, where);
    if (parent === child) fail(`${where} connects a part to itself.`);
    if (j.type === 'fixed') return { type: 'fixed', name, parent, child };
    if (j.type !== 'hinge' && j.type !== 'slide') fail(`${where} has the unknown type "${j?.type}". Use hinge, slide, fixed or gear.`);
    const axis = vec(j.axis, `${where} axis`);
    const l = Math.hypot(...axis);
    if (l < 1e-9) fail(`${where} has a zero axis.`);
    const range = Array.isArray(j.range) && j.range.length === 2 ? ([Number(j.range[0]), Number(j.range[1])] as [number, number]) : undefined;
    if (range && !(range[0] <= range[1])) fail(`${where} has a range that runs backwards.`);
    return {
      type: j.type, name, parent, child, origin: vec(j.origin ?? [0, 0, 0], `${where} origin`),
      axis: [axis[0] / l, axis[1] / l, axis[2] / l], range,
      speed: Number.isFinite(Number(j.speed)) && j.speed !== undefined ? Number(j.speed) : undefined,
      friction: Number(j.friction) > 0 ? Number(j.friction) : undefined,
    };
  });
  const movable = new Set(out.filter((j) => j.type === 'hinge' || j.type === 'slide').map((j) => j.name));
  for (const j of out)
    if (j.type === 'gear') for (const n of [j.driver, j.driven]) if (!movable.has(n)) fail(`Gear "${j.name}" refers to a joint "${n}" that is not a hinge or slide.`);
  return out;
}

export function readParams(raw: any, values: Record<string, ParamValue>): ParamDef[] {
  if (raw === undefined) return [];
  if (!raw || typeof raw !== 'object') throw new BuildError('params', '"params" must be an object.');
  return Object.entries(raw).slice(0, 100).map(([key, d]: [string, any]) => {
    if (d === null || typeof d !== 'object') d = { value: d };
    const label = String(d.label ?? key).slice(0, 80);
    const group = d.group ? String(d.group).slice(0, 60) : undefined;
    const given = Object.hasOwn(values, key) ? values[key] : undefined;
    if (typeof d.value === 'boolean') return { key, label, group, type: 'boolean' as const, value: typeof given === 'boolean' ? given : d.value };
    if (Array.isArray(d.options)) {
      const options = d.options.map(String).slice(0, 50);
      const value = options.includes(String(given)) ? String(given) : String(d.value);
      return { key, label, group, type: 'choice' as const, options, value };
    }
    const base = Number(d.value);
    if (!Number.isFinite(base)) throw new BuildError('params', `Parameter "${key}" needs a number, true/false or a list of options.`);
    const min = Number.isFinite(Number(d.min)) && d.min !== undefined ? Number(d.min) : Math.min(0, base * 2);
    const max = Number.isFinite(Number(d.max)) && d.max !== undefined ? Number(d.max) : Math.max(1, base * 2);
    if (min > max) throw new BuildError('params', `Parameter "${key}" has min above max.`);
    const step = Number(d.step) > 0 ? Number(d.step) : 1;
    const v = typeof given === 'number' && Number.isFinite(given) ? given : base;
    return { key, label, group, type: 'number' as const, min, max, step, unit: d.unit === undefined ? 'mm' : String(d.unit).slice(0, 12), value: Math.min(max, Math.max(min, v)) };
  });
}

function checkSyntax(code: string): acorn.Program {
  try {
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true }) as any;
    for (const n of ast.body)
      if (n.type === 'ImportDeclaration' || ((n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') && n.source))
        throw new BuildError('syntax', 'Imports are not available. Everything is on the second argument of build(p, k).', n.loc.start.line, n.loc.start.column + 1);
    return ast;
  } catch (e: any) {
    if (e instanceof BuildError) throw e;
    throw new BuildError('syntax', String(e.message).replace(/\s*\(\d+:\d+\)$/, ''), e.loc?.line, e.loc ? e.loc.column + 1 : undefined);
  }
}

/** Finds the first stack frame that lies in the model code. */
function locate(e: unknown, code: string): { line: number; column: number } | undefined {
  const stack = e && typeof e === 'object' && 'stack' in e ? String((e as any).stack) : '';
  const lines = code.split('\n').length;
  for (const m of stack.matchAll(/(?:blob:|data:text\/javascript)[^\s)]*?:(\d+):(\d+)/g)) {
    const line = +m[1];
    if (line <= lines) return { line, column: +m[2] };
  }
  return undefined;
}
