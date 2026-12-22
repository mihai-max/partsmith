import type { Joint, Vec3 } from '../shared/types';
import { Bvh } from './bvh';
import { isMove, makeTree, matrix, poses, rigidGroups, withGears, type Quat } from './kinematics';
import { bounds, edgeReport, weld } from './mesh';

export interface CheckPart { name: string; process: string; positions: Float32Array; indices: Uint32Array; faceOf: Uint32Array }
export interface CheckInput {
  parts: CheckPart[];
  joints: Joint[];
  bed: Vec3;
  minWall: number;
  minGap: number;
  overhangDeg: number;
}
export interface Orientation { up: Vec3; quat: Quat; overhang: number; contact: number; size: Vec3; fits: boolean }
export interface PartCheck {
  name: string;
  process: string;
  closed: boolean;
  openEdges: number;
  wall: { min: number; at: Vec3; share: number; faces: number[] } | null;
  asModelled: Orientation;
  best: Orientation;
  /** Faces that need support when printed as suggested. */
  overhangFaces: number[];
}
export interface PairCheck { a: string; b: string; gap: number; overlap: number; moving: boolean }
export interface SweepHit { joint: string; at: number; a: string; b: string; overlap: number }
export interface CheckResult { parts: PartCheck[]; pairs: PairCheck[]; sweep: SweepHit[]; swept: string[] }

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (v: Vec3): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

/** The shortest rotation that turns `up` to +Z. */
export function turnUp(up: Vec3): Quat {
  if (up[2] < -0.999999) return [0, 1, 0, 0];
  const q: Quat = [1 + up[2], up[1], -up[0], 0];
  const l = Math.hypot(...q);
  return [q[0] / l, q[1] / l, q[2] / l, 0];
}

interface Tris { n: Float32Array; area: Float32Array }
function triangles(p: ArrayLike<number>, ix: ArrayLike<number>): Tris {
  const c = ix.length / 3;
  const n = new Float32Array(c * 3), area = new Float32Array(c);
  for (let t = 0; t < c; t++) {
    const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, d = ix[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[d] - p[a], vy = p[d + 1] - p[a + 1], vz = p[d + 2] - p[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const l = Math.hypot(x, y, z);
    area[t] = l / 2;
    if (l) n.set([x / l, y / l, z / l], t * 3);
  }
  return { n, area };
}

export function orient(p: ArrayLike<number>, ix: ArrayLike<number>, tr: Tris, up: Vec3, bed: Vec3, limitDeg: number): Orientation & { faces: number[] } {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const h = p[i] * up[0] + p[i + 1] * up[1] + p[i + 2] * up[2];
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  }
  // A face at exactly the limit prints; allow half a degree for rounding.
  const steep = -Math.cos(((limitDeg - 0.5) * Math.PI) / 180);
  let overhang = 0, contact = 0;
  const tris: number[] = [];
  for (let t = 0; t < tr.area.length; t++) {
    const d = tr.n[t * 3] * up[0] + tr.n[t * 3 + 1] * up[1] + tr.n[t * 3 + 2] * up[2];
    if (d > steep) continue;
    let top = -Infinity;
    for (let v = 0; v < 3; v++) {
      const i = ix[t * 3 + v] * 3;
      top = Math.max(top, p[i] * up[0] + p[i + 1] * up[1] + p[i + 2] * up[2] - lo);
    }
    if (top < 0.05) contact += tr.area[t];
    else {
      overhang += tr.area[t];
      tris.push(t);
    }
  }
  const quat = turnUp(up);
  // Footprint along the turned X and Y axes.
  const min = [Infinity, Infinity], max = [-Infinity, -Infinity];
  const [w, x, y] = quat;
  const r0: Vec3 = [1 - 2 * y * y, 2 * x * y, 2 * y * w], r1: Vec3 = [2 * x * y, 1 - 2 * x * x, -2 * x * w];
  for (let i = 0; i < p.length; i += 3) {
    const a = p[i] * r0[0] + p[i + 1] * r0[1] + p[i + 2] * r0[2], b = p[i] * r1[0] + p[i + 1] * r1[1] + p[i + 2] * r1[2];
    min[0] = Math.min(min[0], a); max[0] = Math.max(max[0], a);
    min[1] = Math.min(min[1], b); max[1] = Math.max(max[1], b);
  }
  const size: Vec3 = [max[0] - min[0], max[1] - min[1], hi - lo];
  const e = 1e-3;
  const fits = size[2] <= bed[2] + e && ((size[0] <= bed[0] + e && size[1] <= bed[1] + e) || (size[1] <= bed[0] + e && size[0] <= bed[1] + e));
  return { up, quat, overhang, contact, size, fits, faces: tris };
}

function candidates(tr: Tris): Vec3[] {
  const bins: { n: Vec3; area: number }[] = [];
  for (let t = 0; t < tr.area.length; t++) {
    const n: Vec3 = [tr.n[t * 3], tr.n[t * 3 + 1], tr.n[t * 3 + 2]];
    const b = bins.find((x) => dot(x.n, n) > 0.9998);
    if (b) b.area += tr.area[t];
    else if (bins.length < 600) bins.push({ n, area: tr.area[t] });
  }
  const out: Vec3[] = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
  // A flat face goes down onto the bed.
  for (const b of bins.sort((a, c) => c.area - a.area).slice(0, 14)) {
    const up: Vec3 = [-b.n[0], -b.n[1], -b.n[2]];
    if (!out.some((o) => dot(o, up) > 0.9998)) out.push(norm(up));
  }
  return out;
}

function checkPart(part: CheckPart, o: CheckInput): PartCheck {
  const { positions: p, indices: ix } = part;
  const tr = triangles(p, ix);
  const w = weld(part, 1e-3);
  const e = edgeReport(w.indices, w.positions.length / 3);
  const openEdges = e.open + e.nonManifold + e.flipped;

  // Wall thickness: shoot rays inwards from points spread over the surface.
  const bvh = new Bvh(p, ix);
  const total = tr.area.reduce((a, b) => a + b, 0);
  const want = 4000;
  let carry = 0, samples = 0, thin = 0, min = Infinity;
  let at: Vec3 = [0, 0, 0];
  const thinFaces = new Map<number, number>();
  const hits: { t: number; at: Vec3 }[] = [];
  for (let t = 0; t < tr.area.length; t++) {
    carry += (tr.area[t] / total) * want;
    const n = [tr.n[t * 3], tr.n[t * 3 + 1], tr.n[t * 3 + 2]];
    for (let s = 0; carry >= 1; carry--, s++) {
      // A low-discrepancy point in the triangle.
      let u = (0.5 + s * 0.7548776662466927) % 1, v = (0.5 + s * 0.5698402909980532) % 1;
      if (u + v > 1) (u = 1 - u), (v = 1 - v);
      const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3;
      const q = [0, 1, 2].map((k) => p[a + k] + u * (p[b + k] - p[a + k]) + v * (p[c + k] - p[a + k]));
      const h = bvh.exit([q[0] - n[0] * 1e-3, q[1] - n[1] * 1e-3, q[2] - n[2] * 1e-3], [-n[0], -n[1], -n[2]], 0);
      samples++;
      if (!h) continue;
      // Only opposite surfaces form a wall. Near a sharp edge the ray hits a slanted face and means nothing.
      const facing = -(n[0] * tr.n[h.tri * 3] + n[1] * tr.n[h.tri * 3 + 1] + n[2] * tr.n[h.tri * 3 + 2]);
      if (facing < 0.8) continue;
      const d = h.t + 1e-3;
      hits.push({ t: d, at: q as Vec3 });
      if (d < o.minWall) {
        thin++;
        thinFaces.set(part.faceOf[t], (thinFaces.get(part.faceOf[t]) ?? 0) + 1);
      }
    }
  }
  // One stray sample is noise. Take the third smallest value.
  hits.sort((a, b) => a.t - b.t);
  const pick = hits[Math.min(2, hits.length - 1)];
  if (pick) (min = pick.t), (at = pick.at);

  let best: ReturnType<typeof orient> | undefined, bestCost = Infinity;
  const L = Math.cbrt(total);
  for (const up of candidates(tr)) {
    const c = orient(p, ix, tr, up, o.bed, o.overhangDeg);
    const foot = c.size[0] * c.size[1];
    const cost = 2 * c.overhang + 0.4 * c.size[2] * L + 5 * Math.max(0, 0.12 * foot - c.contact) + (c.fits ? 0 : 1e9);
    if (cost < bestCost - 1e-6) (bestCost = cost), (best = c);
  }
  const now = orient(p, ix, tr, [0, 0, 1], o.bed, o.overhangDeg);
  const strip = ({ faces: _f, ...rest }: ReturnType<typeof orient>): Orientation => rest;
  return {
    name: part.name, process: part.process, closed: openEdges === 0, openEdges,
    wall: Number.isFinite(min) ? { min, at, share: samples ? thin / samples : 0, faces: [...thinFaces].filter(([, c]) => c >= 2).map(([f]) => f) } : null,
    asModelled: strip(now), best: strip(best!), overhangFaces: [...new Set(best!.faces.map((t) => part.faceOf[t]))],
  };
}

export function runChecks(o: CheckInput, manifold: any, progress: (v: number) => void = () => {}): CheckResult {
  const parts = o.parts.map((p, i) => {
    const r = checkPart(p, o);
    progress((0.6 * (i + 1)) / o.parts.length);
    return r;
  });
  const names = o.parts.map((p) => p.name);
  const solids = o.parts.map((p) => {
    try {
      const w = weld(p, 1e-4);
      const mesh = new manifold.Mesh({ numProp: 3, vertProperties: w.positions, triVerts: w.indices });
      mesh.merge();
      const m = new manifold.Manifold(mesh);
      return m.status() === 'NoError' && !m.isEmpty() ? m : null;
    } catch {
      return null;
    }
  });
  const box = o.parts.map((p) => bounds(p.positions));
  const group = rigidGroups(names, o.joints);
  const pairs: PairCheck[] = [];
  const reach = 2;
  const base = new Map<string, number>();
  for (let a = 0; a < names.length; a++)
    for (let b = a + 1; b < names.length; b++) {
      if (!solids[a] || !solids[b]) continue;
      if ([0, 1, 2].some((k) => box[a].min[k] - reach > box[b].max[k] || box[b].min[k] - reach > box[a].max[k])) continue;
      const x = solids[a].intersect(solids[b]);
      const overlap = Math.max(0, x.volume());
      x.delete();
      const gap = overlap > 1e-3 ? 0 : solids[a].minGap(solids[b], reach);
      base.set(`${a}|${b}`, overlap);
      if (gap < reach) pairs.push({ a: names[a], b: names[b], gap, overlap, moving: group[a] !== group[b] });
    }
  progress(0.75);

  // Move every joint through its range and look for collisions on the way.
  const sweep: SweepHit[] = [], swept: string[] = [];
  const tree = makeTree(names, o.joints);
  const driven = new Set(o.joints.flatMap((j) => (j.type === 'gear' ? [j.driven] : [])));
  const moving = o.joints.filter(isMove).filter((j) => !driven.has(j.name));
  moving.forEach((j, n) => {
    swept.push(j.name);
    const [lo, hi] = j.range ?? (j.type === 'hinge' ? [0, 360] : [0, 0]);
    const steps = 14;
    const seen = new Set<string>();
    for (let s = 0; s <= steps; s++) {
      const v = lo + ((hi - lo) * s) / steps;
      if (!v) continue;
      const pose = poses(tree, withGears(o.joints, { [j.name]: v }));
      const placed = solids.map((m, i) => (m && (pose[i].q[0] !== 1 || pose[i].p.some((c) => c !== 0)) ? m.transform(matrix(pose[i])) : m));
      for (let a = 0; a < names.length; a++)
        for (let b = a + 1; b < names.length; b++) {
          const key = `${a}|${b}`;
          if (!placed[a] || !placed[b] || seen.has(key) || group[a] === group[b]) continue;
          if (placed[a] === solids[a] && placed[b] === solids[b]) continue;
          const A = placed[a].boundingBox(), B = placed[b].boundingBox();
          if ([0, 1, 2].some((k) => A.min[k] > B.max[k] || B.min[k] > A.max[k])) continue;
          const x = placed[a].intersect(placed[b]);
          const overlap = x.volume();
          x.delete();
          // Curves are drawn as short straight lines, so round parts that turn in each other graze by tiny amounts.
          const small = Math.min(solids[a].volume(), solids[b].volume());
          if (overlap > (base.get(key) ?? 0) + Math.max(0.6, small * 2e-4)) {
            seen.add(key);
            sweep.push({ joint: j.name, at: v, a: names[a], b: names[b], overlap });
          }
        }
      placed.forEach((m, i) => m && m !== solids[i] && m.delete());
    }
    progress(0.75 + (0.25 * (n + 1)) / moving.length);
  });
  solids.forEach((m) => m?.delete());
  return { parts, pairs, sweep, swept };
}
