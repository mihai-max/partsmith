import type { TriMesh } from './mesh';

export interface Grid { origin: [number, number, number]; h: [number, number, number]; n: [number, number, number] }

/** Which side of the edge a-b the point lies on. Both triangles at an edge get opposite answers, also for points on the edge. */
function side(ax: number, ay: number, bx: number, by: number, x: number, y: number): number {
  const swap = ax > bx || (ax === bx && ay > by);
  const v = swap ? (ax - bx) * (y - by) - (ay - by) * (x - bx) : (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  const s = v >= 0 ? 1 : -1;
  return swap ? -s : s;
}

/**
 * Fill fraction of every cell. Vertical sample lines (`sub` x `sub` per cell) are cut with the surface;
 * along each line the filled length is exact, so faces that line up with the grid give exactly 0 or 1.
 */
export function voxelise(m: TriMesh, g: Grid, sub = 4): Float32Array {
  const [nx, ny, nz] = g.n, [hx, hy, hz] = g.h, [ox, oy, oz] = g.origin;
  const part = new Float32Array(nx * ny * nz);
  const below = new Float32Array(nx * ny * (nz + 1));
  const { positions: p, indices: ix } = m;
  const dx = hx / sub, dy = hy / sub;
  const w = 1 / (sub * sub);
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2], bx = p[b], by = p[b + 1], bz = p[b + 2], cx = p[c], cy = p[c + 1], cz = p[c + 2];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area === 0) continue;
    const s = area > 0 ? 1 : -1;
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - ox) / dx - 0.5)), i1 = Math.min(nx * sub - 1, Math.floor((Math.max(ax, bx, cx) - ox) / dx - 0.5));
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - oy) / dy - 0.5)), j1 = Math.min(ny * sub - 1, Math.floor((Math.max(ay, by, cy) - oy) / dy - 0.5));
    for (let j = j0; j <= j1; j++) {
      const y = oy + (j + 0.5) * dy;
      for (let i = i0; i <= i1; i++) {
        const x = ox + (i + 0.5) * dx;
        if (side(ax, ay, bx, by, x, y) !== s || side(bx, by, cx, cy, x, y) !== s || side(cx, cy, ax, ay, x, y) !== s) continue;
        const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area, v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / area;
        const k = (az + u * (bz - az) + v * (cz - az) - oz) / hz;
        const col = ((i / sub) | 0) + nx * ((j / sub) | 0);
        const kk = Math.min(nz, Math.max(0, Math.floor(k + 1e-9)));
        // Everything under an upward face is inside, everything under a downward face is outside.
        if (kk < nz) part[col + nx * ny * kk] += s * w * Math.min(1, Math.max(0, k - kk));
        below[col + nx * ny * kk] += s * w;
      }
    }
  }
  for (let col = 0; col < nx * ny; col++) {
    let sum = below[col + nx * ny * nz];
    for (let k = nz - 1; k >= 0; k--) {
      const id = col + nx * ny * k;
      const f = part[id] + sum;
      sum += below[id];
      part[id] = f < 1e-4 ? 0 : f > 1 - 1e-4 ? 1 : f;
    }
  }
  return part;
}

/**
 * A grid that fits the bounds exactly, with nearly cubic cells of about `size`.
 * `even` rounds the counts to multiples of 4 or 8, so that coarser grids for multigrid line up with the bounds too.
 */
export function gridFor(min: ArrayLike<number>, max: ArrayLike<number>, size: number, even = false): Grid {
  const n = [0, 1, 2].map((a) => {
    const c = Math.max(1, Math.round((max[a] - min[a]) / size));
    const m = !even || c < 3 ? 1 : c < 24 ? 4 : 8;
    return Math.max(m, Math.round(c / m) * m);
  }) as Grid['n'];
  return { origin: [min[0], min[1], min[2]], n, h: [0, 1, 2].map((a) => (max[a] - min[a]) / n[a]) as Grid['h'] };
}

export interface Box { c: [number, number, number]; s: [number, number, number] }

/** Covers the filled cells with as few boxes as a greedy search finds. Sides follow the fill of the outer cells. */
export function boxes(f: Float32Array, g: Grid): Box[] {
  const [nx, ny, nz] = g.n;
  const id = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  const done = new Uint8Array(f.length);
  const free = (i: number, j: number, k: number) => f[id(i, j, k)] >= 0.5 && !done[id(i, j, k)];
  const out: Box[] = [];
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (!free(i, j, k)) continue;
        let a = i + 1, b = j + 1, c = k + 1;
        while (a < nx && free(a, j, k)) a++;
        const row = (y: number, z: number) => { for (let x = i; x < a; x++) if (!free(x, y, z)) return false; return true; };
        while (b < ny && row(b, k)) b++;
        const layer = (z: number) => { for (let y = j; y < b; y++) if (!row(y, z)) return false; return true; };
        while (c < nz && layer(c)) c++;
        const lo = [i, j, k], hi = [a, b, c];
        for (let z = k; z < c; z++) for (let y = j; y < b; y++) for (let x = i; x < a; x++) done[id(x, y, z)] = 1;
        const from = [0, 0, 0], to = [0, 0, 0];
        for (let ax = 0; ax < 3; ax++) {
          const mean = (at: number) => {
            if (at < 0 || at >= g.n[ax]) return 0;
            let s = 0, n = 0;
            const q = [0, 0, 0], u = (ax + 1) % 3, v = (ax + 2) % 3;
            q[ax] = at;
            for (q[u] = lo[u]; q[u] < hi[u]; q[u]++) for (q[v] = lo[v]; q[v] < hi[v]; q[v]++) (s += f[id(q[0], q[1], q[2])]), n++;
            return s / n;
          };
          const outer = (m: number) => (m < 0.5 ? m : 0);
          from[ax] = lo[ax] + (1 - mean(lo[ax])) - outer(mean(lo[ax] - 1));
          to[ax] = hi[ax] - (1 - mean(hi[ax] - 1)) + outer(mean(hi[ax]));
          if (to[ax] - from[ax] < 0.2) (from[ax] = lo[ax]), (to[ax] = hi[ax]);
        }
        out.push({
          c: [0, 1, 2].map((q) => g.origin[q] + ((from[q] + to[q]) / 2) * g.h[q]) as Box['c'],
          s: [0, 1, 2].map((q) => ((to[q] - from[q]) / 2) * g.h[q]) as Box['s'],
        });
      }
  return out;
}
