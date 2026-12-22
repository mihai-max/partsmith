import type { TriMesh } from './mesh';
import { bounds } from './mesh';
import { gridFor, voxelise, type Grid } from './voxel';

/**
 * Linear static finite elements on a voxel grid.
 *
 * Elements are 8-node bricks with incompatible modes (Taylor, Beresford, Wilson 1976), which
 * bend correctly even when a wall is only one or two cells thick. All cells have the same shape,
 * so one element matrix serves the whole model and nothing is assembled: the conjugate gradient
 * solver multiplies cell by cell, with a multigrid cycle as preconditioner.
 */
export interface FeaBody extends TriMesh {
  E: number;
  nu: number;
  strength: number;
  /** Strength between printed layers as a share, 1 if not printed. */
  layer: number;
  /** Direction in which the layers are stacked. */
  up: [number, number, number] | null;
  /** 0..1. Below 1 the core behind the skin is sparse. */
  infill: number;
  /** Solid skin in mm (walls, top and bottom). */
  skin: number;
}
export interface FeaInput {
  bodies: (FeaBody & { normals: ArrayLike<number> })[];
  /** Triangles as 9 numbers each. */
  fixed: Float32Array;
  loaded: Float32Array;
  /** Total force in N. */
  force: [number, number, number];
  /** Wanted number of filled cells. */
  cells: number;
  tolerance?: number;
}
export interface Field {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  shift: Float32Array;
  /** Von Mises stress in MPa. */
  stress: Float32Array;
  /** Stress as a share of what the material holds, layers included. 1 means it fails. */
  use: Float32Array;
}
export interface FeaResult {
  fields: Field[];
  cell: [number, number, number];
  cellCount: number;
  iterations: number;
  residual: number;
  maxShift: number;
  /** Mean displacement of the loaded faces, in mm. */
  loadShift: [number, number, number];
  peak: { stress: number; at: [number, number, number]; body: number };
  worst: { use: number; at: [number, number, number]; body: number; layer: boolean };
  /** Highest use within one cell of a held or loaded face, where the model exaggerates. */
  edgeUse: number;
  /** Mean number of cells across the walls. */
  across: number;
  reaction: [number, number, number];
}

// ---------- element ----------

function invert(a: Float64Array, n: number): Float64Array {
  const m = a.slice(), inv = new Float64Array(n * n);
  for (let i = 0; i < n; i++) inv[i * n + i] = 1;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r * n + c]) > Math.abs(m[p * n + c])) p = r;
    for (let k = 0; k < n; k++) {
      [m[c * n + k], m[p * n + k]] = [m[p * n + k], m[c * n + k]];
      [inv[c * n + k], inv[p * n + k]] = [inv[p * n + k], inv[c * n + k]];
    }
    const d = 1 / m[c * n + c];
    for (let k = 0; k < n; k++) (m[c * n + k] *= d), (inv[c * n + k] *= d);
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r * n + c];
      if (f) for (let k = 0; k < n; k++) (m[r * n + k] -= f * m[c * n + k]), (inv[r * n + k] -= f * inv[c * n + k]);
    }
  }
  return inv;
}

/** Corner signs in the order x fastest, then y, then z. */
const CORNER = Array.from({ length: 8 }, (_, i) => [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]);

/** Strain matrix (6 x 33) at a point: 24 nodal and 9 internal unknowns. Order xx yy zz xy yz zx. */
function strainMatrix(h: ArrayLike<number>, x: number, y: number, z: number): Float64Array {
  const B = new Float64Array(6 * 33);
  const put = (col: number, dx: number, dy: number, dz: number) => {
    B[0 * 33 + col] = dx; B[1 * 33 + col + 1] = dy; B[2 * 33 + col + 2] = dz;
    B[3 * 33 + col] = dy; B[3 * 33 + col + 1] = dx;
    B[4 * 33 + col + 1] = dz; B[4 * 33 + col + 2] = dy;
    B[5 * 33 + col] = dz; B[5 * 33 + col + 2] = dx;
  };
  CORNER.forEach(([a, b, c], i) => put(i * 3, (a * (1 + b * y) * (1 + c * z)) / 4 / h[0], (b * (1 + a * x) * (1 + c * z)) / 4 / h[1], (c * (1 + a * x) * (1 + b * y)) / 4 / h[2]));
  put(24, (-4 * x) / h[0], 0, 0);
  put(27, 0, (-4 * y) / h[1], 0);
  put(30, 0, 0, (-4 * z) / h[2]);
  return B;
}

export function elasticity(nu: number): Float64Array {
  const D = new Float64Array(36), c = 1 / ((1 + nu) * (1 - 2 * nu));
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) D[i * 6 + j] = c * (i === j ? 1 - nu : nu);
  for (let i = 3; i < 6; i++) D[i * 6 + i] = 1 / (2 * (1 + nu));
  return D;
}

export interface Element {
  /** 24 x 24 stiffness for E = 1. */
  K: Float64Array;
  /** Strain at each of the 8 corners from the 24 displacements: 8 x 6 x 24. */
  corner: Float64Array;
}

export function makeElement(h: ArrayLike<number>, nu: number): Element {
  const D = elasticity(nu), g = 1 / Math.sqrt(3), full = new Float64Array(33 * 33), det = (h[0] * h[1] * h[2]) / 8;
  for (const [a, b, c] of CORNER) {
    const B = strainMatrix(h, a * g, b * g, c * g);
    const DB = new Float64Array(6 * 33);
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) if (D[i * 6 + j]) for (let k = 0; k < 33; k++) DB[i * 33 + k] += D[i * 6 + j] * B[j * 33 + k];
    for (let i = 0; i < 6; i++) for (let r = 0; r < 33; r++) if (B[i * 33 + r]) for (let k = 0; k < 33; k++) full[r * 33 + k] += det * B[i * 33 + r] * DB[i * 33 + k];
  }
  // Eliminate the 9 internal unknowns.
  const aa = new Float64Array(81);
  for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) aa[i * 9 + j] = full[(24 + i) * 33 + 24 + j];
  const inv = invert(aa, 9);
  const back = new Float64Array(9 * 24); // internal = -inv * Kau * u
  for (let i = 0; i < 9; i++) for (let k = 0; k < 24; k++) for (let j = 0; j < 9; j++) back[i * 24 + k] -= inv[i * 9 + j] * full[(24 + j) * 33 + k];
  const K = new Float64Array(576);
  for (let r = 0; r < 24; r++)
    for (let c = 0; c < 24; c++) {
      let v = full[r * 33 + c];
      for (let i = 0; i < 9; i++) v += full[r * 33 + 24 + i] * back[i * 24 + c];
      K[r * 24 + c] = v;
    }
  for (let r = 0; r < 24; r++) for (let c = 0; c < r; c++) K[r * 24 + c] = K[c * 24 + r] = (K[r * 24 + c] + K[c * 24 + r]) / 2;
  const corner = new Float64Array(8 * 6 * 24);
  CORNER.forEach(([a, b, c], n) => {
    const B = strainMatrix(h, a, b, c);
    for (let i = 0; i < 6; i++)
      for (let k = 0; k < 24; k++) {
        let v = B[i * 33 + k];
        for (let j = 0; j < 9; j++) v += B[i * 33 + 24 + j] * back[j * 24 + k];
        corner[(n * 6 + i) * 24 + k] = v;
      }
  });
  return { K, corner };
}

/** Largest eigenvalue of D^-1 K for one cell. It bounds the same value for the whole model, whatever the mix of cells. */
function jacobiBound(K: Float64Array): number {
  let x = Float64Array.from({ length: 24 }, (_, i) => Math.sin(1 + i * i)), l = 1;
  for (let k = 0; k < 400; k++) {
    const y = new Float64Array(24);
    for (let r = 0; r < 24; r++) {
      for (let c = 0; c < 24; c++) y[r] += K[r * 24 + c] * x[c];
      y[r] /= K[r * 25];
    }
    l = Math.hypot(...y);
    x = y.map((v) => v / l);
  }
  return l;
}

// ---------- one grid level ----------

class Level {
  readonly nodes: Int32Array; // 8 node numbers per cell
  readonly lattice: Int32Array; // lattice point -> node number or -1
  readonly count: number;
  readonly cells: Int32Array;
  readonly fixed: Uint8Array; // per degree of freedom
  readonly diag: Float64Array;
  /** `step` is 2 for axes that were halved from the finer level, 1 for axes that are already one cell thin. */
  constructor(readonly n: [number, number, number], readonly E: Float32Array, readonly K: Float64Array, readonly h: number[], readonly step: number[] = [1, 1, 1]) {
    const [nx, ny, nz] = n, px = nx + 1, py = ny + 1;
    const cells: number[] = [];
    for (let i = 0; i < E.length; i++) if (E[i] > 0) cells.push(i);
    this.cells = Int32Array.from(cells);
    this.lattice = new Int32Array(px * py * (nz + 1)).fill(-1);
    this.nodes = new Int32Array(cells.length * 8);
    let count = 0;
    cells.forEach((c, e) => {
      const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
      for (let v = 0; v < 8; v++) {
        const p = i + (v & 1) + px * (j + ((v >> 1) & 1) + py * (k + (v >> 2)));
        if (this.lattice[p] < 0) this.lattice[p] = count++;
        this.nodes[e * 8 + v] = this.lattice[p];
      }
    });
    this.count = count;
    this.fixed = new Uint8Array(count * 3);
    this.diag = new Float64Array(count * 3);
    for (let e = 0; e < cells.length; e++) {
      const s = E[cells[e]];
      for (let v = 0; v < 8; v++) for (let d = 0; d < 3; d++) this.diag[this.nodes[e * 8 + v] * 3 + d] += s * K[(v * 3 + d) * 25];
    }
  }

  /** y = K x with held unknowns taken out. */
  multiply(x: Float64Array, y: Float64Array): void {
    y.fill(0);
    const { nodes, cells, E, K, fixed } = this;
    const u = new Float64Array(24);
    for (let e = 0, q = 0; e < cells.length; e++, q += 8) {
      const s = E[cells[e]];
      for (let v = 0; v < 8; v++) {
        const a = nodes[q + v] * 3;
        u[v * 3] = x[a]; u[v * 3 + 1] = x[a + 1]; u[v * 3 + 2] = x[a + 2];
      }
      for (let v = 0, r = 0; v < 8; v++) {
        const a = nodes[q + v] * 3;
        for (let d = 0; d < 3; d++, r += 24) {
          let t = 0;
          for (let c = 0; c < 24; c += 4) t += K[r + c] * u[c] + K[r + c + 1] * u[c + 1] + K[r + c + 2] * u[c + 2] + K[r + c + 3] * u[c + 3];
          y[a + d] += s * t;
        }
      }
    }
    for (let i = 0; i < fixed.length; i++) if (fixed[i]) y[i] = 0;
  }
}

class Multigrid {
  private r: Float64Array[] = [];
  private x: Float64Array[] = [];
  private t: Float64Array[] = [];
  private map: { from: Int32Array; to: Int32Array; w: Float32Array }[] = [];
  private chol?: { L: Float64Array; free: Int32Array };
  /** Upper end of the spectrum that the smoother has to damp, per level. */
  private readonly top: number[];

  constructor(readonly levels: Level[]) {
    this.top = levels.map((l) => jacobiBound(l.K) * 1.02);
    for (let l = 0; l < levels.length; l++) {
      const n = levels[l].count * 3;
      this.r.push(new Float64Array(n));
      this.x.push(new Float64Array(n));
      this.t.push(new Float64Array(n));
      if (l + 1 < levels.length) this.map.push(this.transfer(levels[l], levels[l + 1]));
    }
    this.factor(levels.at(-1)!);
  }

  /** Trilinear weights between a fine and a coarse lattice. */
  private transfer(f: Level, c: Level) {
    const from: number[] = [], to: number[] = [], w: number[] = [];
    const fx = f.n[0] + 1, fy = f.n[1] + 1, cx = c.n[0] + 1, cy = c.n[1] + 1;
    f.lattice.forEach((node, p) => {
      if (node < 0) return;
      const i = p % fx, j = Math.floor(p / fx) % fy, k = Math.floor(p / (fx * fy));
      const [sx, sy, sz] = c.step;
      const lo = (v: number, s: number) => (s === 2 ? v >> 1 : v), hi = (v: number, s: number) => (s === 2 ? (v + 1) >> 1 : v);
      for (let a = lo(i, sx); a <= hi(i, sx); a++)
        for (let b = lo(j, sy); b <= hi(j, sy); b++)
          for (let d = lo(k, sz); d <= hi(k, sz); d++) {
            const q = c.lattice[a + cx * (b + cy * d)];
            if (q === undefined || q < 0) continue;
            from.push(node); to.push(q);
            w.push((sx === 2 && i & 1 ? 0.5 : 1) * (sy === 2 && j & 1 ? 0.5 : 1) * (sz === 2 && k & 1 ? 0.5 : 1));
          }
    });
    return { from: Int32Array.from(from), to: Int32Array.from(to), w: Float32Array.from(w) };
  }

  /** Dense Cholesky factor of the coarsest level, if it is small enough. */
  private factor(L: Level): void {
    const free: number[] = [];
    L.fixed.forEach((f, i) => !f && free.push(i));
    const n = free.length;
    if (!n || n > 1500) return;
    const at = new Int32Array(L.fixed.length).fill(-1);
    free.forEach((f, i) => (at[f] = i));
    const A = new Float64Array(n * n);
    for (let e = 0; e < L.cells.length; e++)
      for (let r = 0; r < 24; r++) {
        const a = at[L.nodes[e * 8 + ((r / 3) | 0)] * 3 + (r % 3)];
        if (a >= 0) for (let c = 0; c < 24; c++) {
          const b = at[L.nodes[e * 8 + ((c / 3) | 0)] * 3 + (c % 3)];
          if (b >= 0) A[a * n + b] += L.E[L.cells[e]] * L.K[r * 24 + c];
        }
      }
    let top = 0;
    for (let i = 0; i < n; i++) top = Math.max(top, A[i * n + i]);
    for (let i = 0; i < n; i++) A[i * n + i] += top * 1e-9;
    for (let j = 0; j < n; j++) {
      for (let k = 0; k < j; k++) {
        const v = A[j * n + k];
        if (v) for (let i = j; i < n; i++) A[i * n + j] -= A[i * n + k] * v;
      }
      const d = A[j * n + j];
      if (!(d > 0)) return;
      const s = 1 / Math.sqrt(d);
      for (let i = j; i < n; i++) A[i * n + j] *= s;
    }
    this.chol = { L: A, free: Int32Array.from(free) };
  }

  apply(b: Float64Array, z: Float64Array): void {
    this.r[0].set(b);
    this.cycle(0);
    z.set(this.x[0]);
  }

  /** Chebyshev iteration on the upper part of the spectrum. Unlike plain damping it is safe for every Poisson ratio. */
  private smooth(l: number, sweeps: number, zero: boolean, span = 6): void {
    const L = this.levels[l], x = this.x[l], r = this.r[l], t = this.t[l], d = (this.d[l] ??= new Float64Array(x.length));
    const hi = this.top[l], lo = hi / span, mid = (hi + lo) / 2, half = (hi - lo) / 2, sigma = mid / half;
    let rho = 1 / sigma;
    for (let s = 0; s < sweeps; s++) {
      const fresh = zero && s === 0;
      if (!fresh) L.multiply(x, t);
      const next = 1 / (2 * sigma - rho);
      const a = s ? next * rho : 0, b = s ? (2 * next) / half : 1 / mid;
      if (s) rho = next;
      for (let i = 0; i < x.length; i++) {
        if (L.fixed[i]) { x[i] = 0; continue; }
        d[i] = a * d[i] + (b * (r[i] - (fresh ? 0 : t[i]))) / L.diag[i];
        x[i] = (fresh ? 0 : x[i]) + d[i];
      }
    }
  }
  private d: Float64Array[] = [];

  private cycle(l: number): void {
    const L = this.levels[l];
    if (l === this.levels.length - 1) {
      if (!this.chol) return this.smooth(l, 40, true, 400);
      const { L: A, free } = this.chol, n = free.length, y = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        let v = this.r[l][free[i]];
        for (let k = 0; k < i; k++) v -= A[i * n + k] * y[k];
        y[i] = v / A[i * n + i];
      }
      for (let i = n - 1; i >= 0; i--) {
        let v = y[i];
        for (let k = i + 1; k < n; k++) v -= A[k * n + i] * y[k];
        y[i] = v / A[i * n + i];
      }
      this.x[l].fill(0);
      for (let i = 0; i < n; i++) this.x[l][free[i]] = y[i];
      return;
    }
    this.smooth(l, 3, true);
    const t = this.t[l], x = this.x[l], r = this.r[l], C = this.levels[l + 1], rc = this.r[l + 1], xc = this.x[l + 1], m = this.map[l];
    L.multiply(x, t);
    rc.fill(0);
    for (let q = 0; q < m.from.length; q++) {
      const a = m.from[q] * 3, b = m.to[q] * 3, w = m.w[q];
      for (let d = 0; d < 3; d++) if (!L.fixed[a + d]) rc[b + d] += w * (r[a + d] - t[a + d]);
    }
    for (let i = 0; i < rc.length; i++) if (C.fixed[i]) rc[i] = 0;
    this.cycle(l + 1);
    for (let q = 0; q < m.from.length; q++) {
      const a = m.from[q] * 3, b = m.to[q] * 3, w = m.w[q];
      for (let d = 0; d < 3; d++) if (!L.fixed[a + d]) x[a + d] += w * xc[b + d];
    }
    this.smooth(l, 3, false);
  }
}

// ---------- model ----------

/** Distance in cells to the nearest empty cell, in the city-block metric corrected towards Euclid by two sweeps. */
function depth(fill: Float32Array, n: [number, number, number], h: ArrayLike<number>): Float32Array {
  const [nx, ny, nz] = n, d = new Float32Array(fill.length);
  const steps: [number, number, number, number][] = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) if (a || b || c) steps.push([a, b, c, Math.hypot(a * h[0], b * h[1], c * h[2])]);
  const back = steps.filter(([a, b, c]) => c < 0 || (c === 0 && (b < 0 || (b === 0 && a < 0)))), ahead = steps.filter((s) => !back.includes(s));
  const out = Math.min(h[0], h[1], h[2]);
  const pass = (list: typeof steps, k: number, j: number, i: number) => {
    const id = i + nx * (j + ny * k);
    if (fill[id] < 0.5) return void (d[id] = 0);
    let v = d[id];
    for (const [a, b, c, w] of list) {
      const x = i + a, y = j + b, z = k + c;
      const o = x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz ? w : d[x + nx * (y + ny * z)] + w;
      if (o < v) v = o;
    }
    d[id] = v;
  };
  d.fill(1e9);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) pass(back, k, j, i);
  for (let k = nz - 1; k >= 0; k--) for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) pass(ahead, k, j, i);
  for (let i = 0; i < d.length; i++) d[i] = Math.max(0, d[i] - out / 2);
  return d;
}

function* samples(tri: Float32Array, step: number): Generator<{ p: number[]; n: number[]; area: number }> {
  for (let t = 0; t < tri.length; t += 9) {
    const a = tri.subarray(t, t + 3), b = tri.subarray(t + 3, t + 6), c = tri.subarray(t + 6, t + 9);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(x[0], x[1], x[2]);
    if (!l) continue;
    const longest = Math.max(Math.hypot(...u), Math.hypot(...v), Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]));
    const m = Math.min(400, Math.max(1, Math.ceil(longest / step)));
    const nor = x.map((q) => q / l), area = l / 2 / (m * m);
    for (let i = 0; i < m; i++)
      for (let j = 0; j < m - i; j++)
        for (let k = 0; k < (j < m - i - 1 ? 2 : 1); k++) {
          const s = (i + (k ? 2 : 1) / 3) / m, r = (j + (k ? 2 : 1) / 3) / m;
          yield { p: [0, 1, 2].map((q) => a[q] + s * u[q] + r * v[q]), n: nor, area };
        }
  }
}

/** Splits long triangle edges at their middle until none is longer than `max`. Neighbours split alike, so no gaps open. */
export function refine(m: TriMesh & { normals: ArrayLike<number> }, max: number, limit = 400_000): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const p = Array.from(m.positions), n = Array.from(m.normals);
  let tri = Array.from(m.indices);
  const mids = new Map<number, number>();
  for (let round = 0; round < 12; round++) {
    const count = p.length / 3;
    mids.clear();
    const mid = (a: number, b: number): number => {
      const len = Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
      if (len <= max) return -1;
      const k = a < b ? a * count + b : b * count + a;
      let i = mids.get(k);
      if (i === undefined) {
        mids.set(k, (i = p.length / 3));
        for (let q = 0; q < 3; q++) p.push((p[a * 3 + q] + p[b * 3 + q]) / 2);
        const x = [0, 1, 2].map((q) => n[a * 3 + q] + n[b * 3 + q]), l = Math.hypot(...x) || 1;
        n.push(x[0] / l, x[1] / l, x[2] / l);
      }
      return i;
    };
    const next: number[] = [];
    let split = false;
    for (let t = 0; t < tri.length; t += 3) {
      const a = tri[t], b = tri[t + 1], c = tri[t + 2];
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      const code = (ab >= 0 ? 1 : 0) | (bc >= 0 ? 2 : 0) | (ca >= 0 ? 4 : 0);
      if (code) split = true;
      if (code === 0) next.push(a, b, c);
      else if (code === 1) next.push(a, ab, c, ab, b, c);
      else if (code === 2) next.push(a, b, bc, a, bc, c);
      else if (code === 4) next.push(a, b, ca, b, c, ca);
      else if (code === 3) next.push(ab, b, bc, a, ab, bc, a, bc, c);
      else if (code === 6) next.push(bc, c, ca, a, b, bc, a, bc, ca);
      else if (code === 5) next.push(a, ab, ca, ab, b, c, ab, c, ca);
      else next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    tri = next;
    if (!split || tri.length / 3 > limit) break;
  }
  return { positions: Float32Array.from(p), normals: Float32Array.from(n), indices: Uint32Array.from(tri) };
}

export class FeaError extends Error {}

export function solve(o: FeaInput, progress: (v: number) => void = () => {}): FeaResult {
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], volume = 0, area = 0;
  for (const b of o.bodies) {
    const q = bounds(b.positions);
    min = min.map((v, i) => Math.min(v, q.min[i]));
    max = max.map((v, i) => Math.max(v, q.max[i]));
    for (let t = 0; t < b.indices.length; t += 3) {
      const [i, j, k] = [b.indices[t] * 3, b.indices[t + 1] * 3, b.indices[t + 2] * 3], p = b.positions;
      const u = [p[j] - p[i], p[j + 1] - p[i + 1], p[j + 2] - p[i + 2]], v = [p[k] - p[i], p[k + 1] - p[i + 1], p[k + 2] - p[i + 2]];
      const x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      area += Math.hypot(...x) / 2;
      volume += (p[i] * x[0] + p[i + 1] * x[1] + p[i + 2] * x[2]) / 6;
    }
  }
  if (!(volume > 0)) throw new FeaError('no-volume');
  const span = Math.max(...max.map((v, i) => v - min[i]));
  // Keep the whole grid within memory for thin shapes in a large box.
  const size = Math.max(Math.cbrt(volume / o.cells), Math.cbrt(max.reduce((a, v, i) => a * (v - min[i]), 1) / 5e6), span / 600);
  const g: Grid = gridFor(min, max, size, true);
  const [nx, ny, nz] = g.n, h = g.h;
  const E0 = Math.max(...o.bodies.map((b) => b.E));
  const E = new Float32Array(nx * ny * nz), fill = new Float32Array(E.length), owner = new Uint8Array(E.length), solid = new Float32Array(E.length);
  const hm = Math.cbrt(h[0] * h[1] * h[2]);
  o.bodies.forEach((b, i) => {
    const f = voxelise(b, g, 4);
    const sparse = b.infill < 0.999;
    const deep = sparse ? depth(f, g.n, h) : null;
    // Open lattice: stiffness falls with the square of the fill.
    const core = b.infill ** 2;
    for (let c = 0; c < f.length; c++) {
      if (f[c] <= 0) continue;
      const s = deep ? Math.min(1, Math.max(0, (b.skin - (deep[c] - hm / 2)) / hm)) : 1;
      E[c] += (f[c] * (s + (1 - s) * core) * b.E) / E0;
      if (f[c] > fill[c]) (owner[c] = i), (solid[c] = s);
      fill[c] = Math.max(fill[c], f[c]);
    }
  });
  for (let c = 0; c < E.length; c++) if (fill[c] < 0.04) E[c] = 0;
  progress(0.1);

  // Where a point on a surface acts: the four nodes of the nearest filled cell on the side of the surface.
  const cellAt = (p: number[], n: number[]): { cell: number; axis: number; out: number } | null => {
    const axis = [0, 1, 2].reduce((a, k) => (Math.abs(n[k]) / h[k] > Math.abs(n[a]) / h[a] ? k : a), 0);
    for (const back of [0.05, 0.5, 1, 1.5]) {
      const q = [0, 1, 2].map((k) => Math.min(g.n[k] - 1, Math.max(0, Math.floor((p[k] - n[k] * back * h[k] - g.origin[k]) / h[k]))));
      const c = q[0] + nx * (q[1] + ny * q[2]);
      if (E[c] > 0 && fill[c] > 0.3) return { cell: c, axis, out: n[axis] > 0 ? 1 : 0 };
    }
    return null;
  };
  const el = makeElement(h, o.bodies[0].nu);

  // Keep only what hangs together with a held face.
  const start: number[] = [];
  for (const s of samples(o.fixed, hm / 2)) {
    const c = cellAt(s.p, s.n);
    if (c) start.push(c.cell);
  }
  if (!start.length) throw new FeaError('no-support');
  const reach = new Uint8Array(E.length);
  const stack = [...new Set(start)];
  stack.forEach((c) => (reach[c] = 1));
  while (stack.length) {
    const c = stack.pop()!, i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
    const go = (x: number, y: number, z: number) => {
      if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
      const q = x + nx * (y + ny * z);
      if (E[q] > 0 && !reach[q]) (reach[q] = 1), stack.push(q);
    };
    go(i - 1, j, k); go(i + 1, j, k); go(i, j - 1, k); go(i, j + 1, k); go(i, j, k - 1); go(i, j, k + 1);
  }
  for (let c = 0; c < E.length; c++) if (!reach[c]) E[c] = 0;

  // Element matrices scale with E0 only at the end; E is relative.
  const levels = [new Level(g.n, E, el.K, [...h])];
  while (levels.length < 9) {
    const f = levels.at(-1)!;
    if (f.count * 3 <= 1200) break;
    // Halve only the axes that still have cells to merge, so that thin plates keep their thickness.
    const step = f.n.map((v) => (v > 1 ? 2 : 1));
    if (!step.includes(2)) break;
    const n = f.n.map((v, a) => Math.ceil(v / step[a])) as [number, number, number];
    const size = f.h.map((v, a) => v * step[a]);
    const e = new Float32Array(n[0] * n[1] * n[2]), share = 1 / (step[0] * step[1] * step[2]);
    for (const c of f.cells) {
      const i = c % f.n[0], j = Math.floor(c / f.n[0]) % f.n[1], k = Math.floor(c / (f.n[0] * f.n[1]));
      e[Math.floor(i / step[0]) + n[0] * (Math.floor(j / step[1]) + n[1] * Math.floor(k / step[2]))] += f.E[c] * share;
    }
    levels.push(new Level(n, e, makeElement(size, o.bodies[0].nu).K, size, step));
  }
  const top = levels[0];

  const corners = (cell: number, axis: number, out: number) => {
    const i = cell % nx, j = Math.floor(cell / nx) % ny, k = Math.floor(cell / (nx * ny));
    const list: { node: number; o: number[] }[] = [];
    for (let v = 0; v < 8; v++) {
      const d = [v & 1, (v >> 1) & 1, v >> 2];
      if (d[axis] === out) list.push({ node: top.lattice[i + d[0] + (nx + 1) * (j + d[1] + (ny + 1) * (k + d[2]))], o: [i + d[0], j + d[1], k + d[2]] });
    }
    return list;
  };
  const held = new Set<number>();
  for (const s of samples(o.fixed, hm / 2)) {
    const c = cellAt(s.p, s.n);
    if (c) for (const { node } of corners(c.cell, c.axis, c.out)) held.add(node);
  }
  for (const n of held) for (let d = 0; d < 3; d++) top.fixed[n * 3 + d] = 1;
  if (held.size < 3) throw new FeaError('no-support');

  const f = new Float64Array(top.count * 3), weight = new Float64Array(top.count);
  let loadArea = 0;
  for (const s of samples(o.loaded, hm / 3)) {
    const c = cellAt(s.p, s.n);
    if (!c) continue;
    loadArea += s.area;
    for (const { node, o: at } of corners(c.cell, c.axis, c.out)) {
      let w = s.area;
      for (let k = 0; k < 3; k++) if (k !== c.axis) w *= Math.max(0, 1 - Math.abs((s.p[k] - g.origin[k]) / h[k] - at[k]));
      weight[node] += w;
    }
  }
  if (!loadArea) throw new FeaError('no-load');
  const sum = weight.reduce((a, b) => a + b, 0);
  for (let n = 0; n < top.count; n++) for (let d = 0; d < 3; d++) f[n * 3 + d] = top.fixed[n * 3 + d] ? 0 : (o.force[d] * weight[n]) / sum / E0;
  if (!f.some((v) => v !== 0)) throw new FeaError(o.force.some((v) => v !== 0) ? 'load-on-support' : 'no-load');

  // Held points on the coarse grids: where the fine grid holds the same or a directly adjacent point.
  for (let l = 0; l + 1 < levels.length; l++) {
    const a = levels[l], b = levels[l + 1];
    a.lattice.forEach((node, p) => {
      if (node < 0 || !a.fixed[node * 3]) return;
      const i = p % (a.n[0] + 1), j = Math.floor(p / (a.n[0] + 1)) % (a.n[1] + 1), k = Math.floor(p / ((a.n[0] + 1) * (a.n[1] + 1)));
      const [sx, sy, sz] = b.step;
      if ((i % sx) + (j % sy) + (k % sz) > 1) return;
      const q = b.lattice[Math.floor(i / sx) + (b.n[0] + 1) * (Math.floor(j / sy) + (b.n[1] + 1) * Math.floor(k / sz))];
      if (q >= 0) for (let d = 0; d < 3; d++) b.fixed[q * 3 + d] = 1;
    });
  }
  const mg = new Multigrid(levels);
  progress(0.2);

  // Flexible conjugate gradients.
  const N = f.length, u = new Float64Array(N), r = f.slice(), z = new Float64Array(N), p = new Float64Array(N), Ap = new Float64Array(N), rOld = new Float64Array(N);
  const dot = (a: Float64Array, b: Float64Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const norm0 = Math.sqrt(dot(f, f)), tol = o.tolerance ?? 1e-6;
  let rz = 0, it = 0, res = 1;
  for (; it < 600 && res > tol; it++) {
    mg.apply(r, z);
    const rzNew = dot(r, z);
    let beta = 0;
    if (it) {
      let s = 0;
      for (let i = 0; i < N; i++) s += z[i] * (r[i] - rOld[i]);
      beta = Math.max(0, s / rz);
    }
    rz = rzNew;
    for (let i = 0; i < N; i++) p[i] = z[i] + beta * p[i];
    top.multiply(p, Ap);
    const alpha = dot(r, p) / dot(p, Ap);
    if (!Number.isFinite(alpha)) throw new FeaError('no-solution');
    rOld.set(r);
    for (let i = 0; i < N; i++) (u[i] += alpha * p[i]), (r[i] -= alpha * Ap[i]);
    res = Math.sqrt(dot(r, r)) / norm0;
    progress(0.2 + 0.65 * Math.min(1, Math.log(Math.max(res, tol)) / Math.log(tol)));
  }
  if (res > tol * 100) throw new FeaError('no-solution');

  // Reactions: what the held nodes push back.
  const reaction: [number, number, number] = [0, 0, 0];
  {
    const free = top.fixed.slice();
    top.fixed.fill(0);
    top.multiply(u, Ap);
    top.fixed.set(free);
    for (let i = 0; i < N; i++) if (free[i]) reaction[i % 3] += Ap[i] * E0;
  }

  // Strains at the nodes, averaged over the cells around them, weighted by fill.
  const strain = new Float64Array(top.count * 6), sw = new Float64Array(top.count);
  const ue = new Float64Array(24);
  for (let e = 0; e < top.cells.length; e++) {
    const c = top.cells[e], w = fill[c] ** 2;
    for (let v = 0; v < 8; v++) for (let d = 0; d < 3; d++) ue[v * 3 + d] = u[top.nodes[e * 8 + v] * 3 + d];
    for (let v = 0; v < 8; v++) {
      const n = top.nodes[e * 8 + v];
      sw[n] += w;
      for (let i = 0; i < 6; i++) {
        let s = 0;
        const row = (v * 6 + i) * 24;
        for (let k = 0; k < 24; k++) s += el.corner[row + k] * ue[k];
        strain[n * 6 + i] += w * s;
      }
    }
  }
  for (let n = 0; n < top.count; n++) for (let i = 0; i < 6; i++) strain[n * 6 + i] /= sw[n] || 1;
  progress(0.9);

  // Bring the fields back onto the surfaces.
  const D = elasticity(o.bodies[0].nu);
  const near = new Uint8Array(top.count);
  weight.forEach((w, n) => w > 0 && (near[n] = 1));
  held.forEach((n) => (near[n] = 1));
  const result: FeaResult = {
    fields: [], cell: [h[0], h[1], h[2]], cellCount: top.cells.length, iterations: it, residual: res, maxShift: 0, loadShift: [0, 0, 0],
    peak: { stress: 0, at: [0, 0, 0], body: 0 }, worst: { use: 0, at: [0, 0, 0], body: 0, layer: false }, edgeUse: 0, across: (2 * volume) / area / hm, reaction,
  };
  const edge = { stress: 0, use: 0, at: [0, 0, 0] as [number, number, number], body: 0, layer: false };
  o.bodies.forEach((b, bi) => {
    const m = refine(b, Math.max(hm * 1.6, span / 220));
    const count = m.positions.length / 3;
    const shift = new Float32Array(count * 3), stress = new Float32Array(count), use = new Float32Array(count);
    const eps = new Float64Array(6), sig = new Float64Array(6);
    for (let v = 0; v < count; v++) {
      const q = [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]];
      const w = [0, 1, 2].map((k) => Math.min(g.n[k], Math.max(0, (q[k] - g.origin[k]) / h[k])));
      const base = w.map((x, k) => Math.min(g.n[k] - 1, Math.floor(x)));
      let total = 0, close = 0, best = -1, bestD = Infinity;
      eps.fill(0);
      const d = [0, 0, 0];
      const add = (n: number, k: number) => {
        total += k;
        close += k * near[n];
        for (let i = 0; i < 6; i++) eps[i] += k * strain[n * 6 + i];
        for (let i = 0; i < 3; i++) d[i] += k * u[n * 3 + i];
      };
      for (let c = 0; c < 8; c++) {
        const a = [base[0] + (c & 1), base[1] + ((c >> 1) & 1), base[2] + (c >> 2)];
        const n = top.lattice[a[0] + (nx + 1) * (a[1] + (ny + 1) * a[2])];
        if (n < 0) continue;
        const k = a.reduce((s, x, i) => s * Math.max(0, 1 - Math.abs(w[i] - x)), 1);
        if (k > 0) add(n, k);
        const dist = Math.hypot(...a.map((x, i) => x - w[i]));
        if (dist < bestD) (bestD = dist), (best = n);
      }
      if (total < 1e-6) {
        if (best < 0) continue; // a body that is not connected to a held face
        add(best, 1);
      }
      for (let i = 0; i < 6; i++) eps[i] /= total;
      for (let i = 0; i < 3; i++) shift[v * 3 + i] = d[i] / total;
      sig.fill(0);
      for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) sig[i] += b.E * D[i * 6 + j] * eps[j];
      const [xx, yy, zz, xy, yz, zx] = sig;
      const vm = Math.sqrt(0.5 * ((xx - yy) ** 2 + (yy - zz) ** 2 + (zz - xx) ** 2) + 3 * (xy * xy + yz * yz + zx * zx));
      stress[v] = vm;
      let share = vm / b.strength, byLayer = false;
      if (b.up && b.layer < 1) {
        const [a, c, e] = b.up;
        const t = [xx * a + xy * c + zx * e, xy * a + yy * c + yz * e, zx * a + yz * c + zz * e];
        const pull = t[0] * a + t[1] * c + t[2] * e;
        const shear2 = Math.max(0, t[0] ** 2 + t[1] ** 2 + t[2] ** 2 - pull * pull);
        const across = Math.sqrt(Math.max(0, pull) ** 2 + 3 * shear2) / (b.strength * b.layer);
        if (across > share) (share = across), (byLayer = true);
      }
      use[v] = share;
      const len = Math.hypot(shift[v * 3], shift[v * 3 + 1], shift[v * 3 + 2]);
      if (len > result.maxShift) result.maxShift = len;
      const at: [number, number, number] = [q[0], q[1], q[2]];
      if (close / total > 0.02) {
        if (vm > edge.stress) edge.stress = vm;
        if (share > edge.use) Object.assign(edge, { use: share, at, body: bi, layer: byLayer });
      } else {
        if (vm > result.peak.stress) result.peak = { stress: vm, at, body: bi };
        if (share > result.worst.use) result.worst = { use: share, at, body: bi, layer: byLayer };
      }
    }
    result.fields.push({ ...m, shift, stress, use });
  });
  result.edgeUse = edge.use;
  if (!result.peak.stress) (result.peak = { stress: edge.stress, at: edge.at, body: edge.body }), (result.worst = { use: edge.use, at: edge.at, body: edge.body, layer: edge.layer });
  for (let n = 0; n < top.count; n++) for (let d = 0; d < 3; d++) result.loadShift[d] += (u[n * 3 + d] * weight[n]) / sum;
  progress(1);
  return result;
}
