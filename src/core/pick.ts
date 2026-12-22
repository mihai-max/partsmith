import type { ModelData, Vec3 } from '../shared/types';

export interface FaceRef { part: number; face: number }

/** Squared distance from a point to a triangle (Ericson, Real-Time Collision Detection, 5.1.5). */
function distance(p: number[], a: number[], b: number[], c: number[]): number {
  const sub = (x: number[], y: number[]) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]], dot = (x: number[], y: number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const mix = (x: number[], u: number[], s: number, v: number[] = [0, 0, 0], r = 0) => [0, 1, 2].map((k) => x[k] + u[k] * s + v[k] * r);
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const to = (q: number[]) => { const d = sub(p, q); return dot(d, d); };
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return to(a);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return to(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return to(mix(a, ab, d1 / (d1 - d3)));
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return to(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return to(mix(a, ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return to(mix(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))));
  const s = 1 / (va + vb + vc);
  return to(mix(a, ab, vb * s, ac, vc * s));
}

/** The face closest to a point, on one part or on any. */
export function faceNear(m: ModelData, at: Vec3, only?: number): FaceRef {
  let best = Infinity;
  const out: FaceRef = { part: only ?? 0, face: 0 };
  m.parts.forEach((part, i) => {
    if (only !== undefined && i !== only) return;
    const { positions: p, indices: ix, faceOf } = part.mesh;
    const v = (k: number) => [p[ix[k] * 3], p[ix[k] * 3 + 1], p[ix[k] * 3 + 2]];
    for (let t = 0; t < faceOf.length; t++) {
      const d = distance(at, v(t * 3), v(t * 3 + 1), v(t * 3 + 2));
      if (d < best - 1e-9) (best = d), (out.part = i), (out.face = faceOf[t]);
    }
  });
  return out;
}

/** Corner coordinates of all triangles on the given faces, and their mean normal. */
export function faceTriangles(m: ModelData, faces: FaceRef[]): { tri: Float32Array; normal: Vec3; centre: Vec3 } {
  const out: number[] = [];
  const n = [0, 0, 0], c = [0, 0, 0];
  let area = 0;
  for (const f of faces) {
    const { positions: p, indices: ix, faceOf } = m.parts[f.part].mesh;
    for (let t = 0; t < faceOf.length; t++) {
      if (faceOf[t] !== f.face) continue;
      const v = [0, 1, 2].map((k) => [0, 1, 2].map((q) => p[ix[t * 3 + k] * 3 + q]));
      out.push(...v[0], ...v[1], ...v[2]);
      const u = [0, 1, 2].map((q) => v[1][q] - v[0][q]), w = [0, 1, 2].map((q) => v[2][q] - v[0][q]);
      const x = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], a = Math.hypot(...x) / 2;
      area += a;
      for (let q = 0; q < 3; q++) (n[q] += x[q] / 2), (c[q] += (a * (v[0][q] + v[1][q] + v[2][q])) / 3);
    }
  }
  const l = Math.hypot(...n) || 1;
  return { tri: Float32Array.from(out), normal: [n[0] / l, n[1] / l, n[2] / l], centre: [c[0] / (area || 1), c[1] / (area || 1), c[2] / (area || 1)] };
}
