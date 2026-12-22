/** A small bounding volume hierarchy for ray queries against one triangle mesh. */
export class Bvh {
  private order: Uint32Array;
  private box: Float32Array;
  private info: Int32Array;
  private count = 0;

  constructor(private p: ArrayLike<number>, private ix: ArrayLike<number>) {
    const n = ix.length / 3;
    this.order = Uint32Array.from({ length: n }, (_, i) => i);
    this.box = new Float32Array(Math.max(1, 2 * n) * 6);
    this.info = new Int32Array(Math.max(1, 2 * n) * 2);
    const c = new Float32Array(n * 3);
    for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) c[t * 3 + k] = (p[ix[t * 3] * 3 + k] + p[ix[t * 3 + 1] * 3 + k] + p[ix[t * 3 + 2] * 3 + k]) / 3;
    if (n) this.build(0, n, c);
  }

  private build(from: number, to: number, c: Float32Array): number {
    const id = this.count++;
    const b = this.box.subarray(id * 6, id * 6 + 6);
    b.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = from; i < to; i++) {
      const t = this.order[i];
      for (let k = 0; k < 3; k++) {
        for (let v = 0; v < 3; v++) {
          const x = this.p[this.ix[t * 3 + v] * 3 + k];
          if (x < b[k]) b[k] = x;
          if (x > b[k + 3]) b[k + 3] = x;
        }
        lo[k] = Math.min(lo[k], c[t * 3 + k]);
        hi[k] = Math.max(hi[k], c[t * 3 + k]);
      }
    }
    const ext = [0, 1, 2].map((k) => hi[k] - lo[k]);
    const axis = ext[0] > ext[1] ? (ext[0] > ext[2] ? 0 : 2) : ext[1] > ext[2] ? 1 : 2;
    if (to - from <= 4 || ext[axis] <= 0) {
      this.info[id * 2] = -from - 1;
      this.info[id * 2 + 1] = to - from;
      return id;
    }
    const part = this.order.slice(from, to).sort((a, d) => c[a * 3 + axis] - c[d * 3 + axis]);
    this.order.set(part, from);
    const mid = (from + to) >> 1;
    this.build(from, mid, c);
    this.info[id * 2] = this.build(mid, to, c);
    return id;
  }

  /** Nearest hit with a surface that faces along the ray, that is, where the ray leaves the solid. */
  exit(o: number[], d: number[], tMin: number, tMax = Infinity): { t: number; tri: number } | null {
    const inv = [1 / d[0], 1 / d[1], 1 / d[2]];
    let best = tMax, tri = -1;
    const stack = [0];
    while (stack.length) {
      const id = stack.pop()!;
      let near = tMin, far = best;
      for (let k = 0; k < 3; k++) {
        const a = (this.box[id * 6 + k] - 1e-5 - o[k]) * inv[k], b = (this.box[id * 6 + k + 3] + 1e-5 - o[k]) * inv[k];
        const lo = Math.min(a, b), hi = Math.max(a, b);
        if (lo > near) near = lo;
        if (hi < far) far = hi;
      }
      if (!(near <= far)) continue;
      const first = this.info[id * 2];
      if (first >= 0) {
        stack.push(first, id + 1);
        continue;
      }
      for (let i = -first - 1; i < -first - 1 + this.info[id * 2 + 1]; i++) {
        const t = this.order[i];
        const h = this.hit(o, d, t);
        if (h > tMin && h < best) {
          best = h;
          tri = t;
        }
      }
    }
    return tri < 0 ? null : { t: best, tri };
  }

  private hit(o: number[], d: number[], t: number): number {
    const p = this.p, a = this.ix[t * 3] * 3, b = this.ix[t * 3 + 1] * 3, c = this.ix[t * 3 + 2] * 3;
    const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
    const e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
    const qx = d[1] * e2z - d[2] * e2y, qy = d[2] * e2x - d[0] * e2z, qz = d[0] * e2y - d[1] * e2x;
    const det = e1x * qx + e1y * qy + e1z * qz;
    // det < 0 means the triangle normal points along the ray: an exit.
    if (det > -1e-12) return -1;
    const f = 1 / det;
    const sx = o[0] - p[a], sy = o[1] - p[a + 1], sz = o[2] - p[a + 2];
    const u = f * (sx * qx + sy * qy + sz * qz);
    if (u < -1e-7 || u > 1 + 1e-7) return -1;
    const rx = sy * e1z - sz * e1y, ry = sz * e1x - sx * e1z, rz = sx * e1y - sy * e1x;
    const v = f * (d[0] * rx + d[1] * ry + d[2] * rz);
    if (v < -1e-7 || u + v > 1 + 1e-7) return -1;
    return f * (e2x * rx + e2y * ry + e2z * rz);
  }
}
