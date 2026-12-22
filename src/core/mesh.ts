import type { MeshData, Vec3 } from '../shared/types';

export interface TriMesh {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}

export function bounds(positions: ArrayLike<number>): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = positions[i + a];
      if (v < min[a]) min[a] = v;
      if (v > max[a]) max[a] = v;
    }
  }
  return { min, max };
}

export interface MassProperties {
  volume: number;
  area: number;
  centroid: Vec3;
  /** Inertia tensor about the centroid for unit density: xx yy zz xy xz yz. */
  inertia: [number, number, number, number, number, number];
}

/** Exact integrals over the enclosed volume (divergence theorem on each triangle). */
export function massProperties(m: TriMesh): MassProperties {
  const { positions: p, indices: ix } = m;
  const b = bounds(p);
  const ox = (b.min[0] + b.max[0]) / 2, oy = (b.min[1] + b.max[1]) / 2, oz = (b.min[2] + b.max[2]) / 2;
  let vol = 0, area = 0, cx = 0, cy = 0, cz = 0;
  let xx = 0, yy = 0, zz = 0, xy = 0, xz = 0, yz = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, bb = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const ax = p[a] - ox, ay = p[a + 1] - oy, az = p[a + 2] - oz;
    const bx = p[bb] - ox, by = p[bb + 1] - oy, bz = p[bb + 2] - oz;
    const gx = p[c] - ox, gy = p[c + 1] - oy, gz = p[c + 2] - oz;
    const nx = (by - ay) * (gz - az) - (bz - az) * (gy - ay);
    const ny = (bz - az) * (gx - ax) - (bx - ax) * (gz - az);
    const nz = (bx - ax) * (gy - ay) - (by - ay) * (gx - ax);
    area += Math.hypot(nx, ny, nz) / 2;
    const d = ax * (by * gz - bz * gy) - ay * (bx * gz - bz * gx) + az * (bx * gy - by * gx);
    vol += d / 6;
    const sx = ax + bx + gx, sy = ay + by + gy, sz = az + bz + gz;
    cx += (d * sx) / 24; cy += (d * sy) / 24; cz += (d * sz) / 24;
    const f = d / 120;
    xx += f * (ax * ax + bx * bx + gx * gx + sx * sx);
    yy += f * (ay * ay + by * by + gy * gy + sy * sy);
    zz += f * (az * az + bz * bz + gz * gz + sz * sz);
    xy += f * (ax * ay + bx * by + gx * gy + sx * sy);
    xz += f * (ax * az + bx * bz + gx * gz + sx * sz);
    yz += f * (ay * az + by * bz + gy * gz + sy * sz);
  }
  if (vol === 0) return { volume: 0, area, centroid: [ox, oy, oz], inertia: [0, 0, 0, 0, 0, 0] };
  cx /= vol; cy /= vol; cz /= vol;
  xx -= vol * cx * cx; yy -= vol * cy * cy; zz -= vol * cz * cz;
  xy -= vol * cx * cy; xz -= vol * cx * cz; yz -= vol * cy * cz;
  return {
    volume: vol,
    area,
    centroid: [cx + ox, cy + oy, cz + oz],
    inertia: [yy + zz, xx + zz, xx + yy, -xy, -xz, -yz],
  };
}

/** Merge vertices closer than `tol`. Returns compact positions and indices without degenerate triangles. */
export function weld(m: TriMesh, tol = 1e-4): { positions: Float32Array; indices: Uint32Array; map: Uint32Array } {
  const { positions: p, indices: ix } = m;
  const n = p.length / 3;
  const map = new Uint32Array(n);
  const cells = new Map<string, number[]>();
  const out: number[] = [];
  const inv = 1 / (tol * 2);
  for (let i = 0; i < n; i++) {
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    const gx = Math.floor(x * inv), gy = Math.floor(y * inv), gz = Math.floor(z * inv);
    let found = -1;
    search: for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++) {
          const cell = cells.get(`${gx + a},${gy + b},${gz + c}`);
          if (!cell) continue;
          for (const j of cell) {
            if (Math.abs(out[j * 3] - x) <= tol && Math.abs(out[j * 3 + 1] - y) <= tol && Math.abs(out[j * 3 + 2] - z) <= tol) {
              found = j;
              break search;
            }
          }
        }
    if (found < 0) {
      found = out.length / 3;
      out.push(x, y, z);
      const key = `${gx},${gy},${gz}`;
      const cell = cells.get(key);
      if (cell) cell.push(found);
      else cells.set(key, [found]);
    }
    map[i] = found;
  }
  const tri: number[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const a = map[ix[t]], b = map[ix[t + 1]], c = map[ix[t + 2]];
    if (a !== b && b !== c && a !== c) tri.push(a, b, c);
  }
  return { positions: Float32Array.from(out), indices: Uint32Array.from(tri), map };
}

export interface EdgeReport {
  open: number;
  nonManifold: number;
  flipped: number;
}

/** Every edge of a closed solid is used exactly once in each direction. */
export function edgeReport(indices: ArrayLike<number>, vertexCount: number): EdgeReport {
  const seen = new Map<number, number>();
  const key = (a: number, b: number) => a * vertexCount + b;
  for (let t = 0; t < indices.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const k = key(indices[t + e], indices[t + ((e + 1) % 3)]);
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
  let open = 0, nonManifold = 0, flipped = 0;
  for (const [k, count] of seen) {
    const a = Math.floor(k / vertexCount), b = k % vertexCount;
    const back = seen.get(key(b, a)) ?? 0;
    if (count === 1 && back === 0) open++;
    else if (count + back > 2 && count !== back) nonManifold++;
    else if (count === 2 && back === 0) flipped++;
  }
  return { open, nonManifold, flipped };
}

/**
 * Split a triangle soup into regions separated by creases, so that imported meshes
 * have pickable faces and visible edges like solids do.
 */
export function segmentMesh(positions: Float32Array, indices: Uint32Array, creaseDeg = 28): MeshData {
  const w = weld({ positions, indices }, Math.max(1e-5, diagonal(positions) * 1e-6));
  const tri = w.indices, p = w.positions;
  const nt = tri.length / 3;
  const fn = new Float32Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    fn[t * 3] = nx / l; fn[t * 3 + 1] = ny / l; fn[t * 3 + 2] = nz / l;
  }
  const nv = p.length / 3;
  const edgeTri = new Map<number, number[]>();
  for (let t = 0; t < nt; t++)
    for (let e = 0; e < 3; e++) {
      const a = tri[t * 3 + e], b = tri[t * 3 + ((e + 1) % 3)];
      const k = a < b ? a * nv + b : b * nv + a;
      const l = edgeTri.get(k);
      if (l) l.push(t);
      else edgeTri.set(k, [t]);
    }
  const parent = new Int32Array(nt).map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const cos = Math.cos((creaseDeg * Math.PI) / 180);
  const edges: number[] = [];
  for (const [k, l] of edgeTri) {
    const a = Math.floor(k / nv), b = k % nv;
    let sharp = l.length !== 2;
    if (!sharp) {
      const [s, t] = l;
      const d = fn[s * 3] * fn[t * 3] + fn[s * 3 + 1] * fn[t * 3 + 1] + fn[s * 3 + 2] * fn[t * 3 + 2];
      if (d >= cos) parent[find(s)] = find(t);
      else sharp = true;
    }
    if (sharp) edges.push(p[a * 3], p[a * 3 + 1], p[a * 3 + 2], p[b * 3], p[b * 3 + 1], p[b * 3 + 2]);
  }
  const ids = new Map<number, number>();
  const faceOf = new Uint32Array(nt);
  for (let t = 0; t < nt; t++) {
    const r = find(t);
    let id = ids.get(r);
    if (id === undefined) ids.set(r, (id = ids.size));
    faceOf[t] = id;
  }
  // One vertex per (region, position) pair, with normals averaged inside the region.
  const vmap = new Map<number, number>();
  const pos: number[] = [], nor: number[] = [];
  const outIx = new Uint32Array(nt * 3);
  for (let t = 0; t < nt; t++)
    for (let e = 0; e < 3; e++) {
      const v = tri[t * 3 + e];
      const k = faceOf[t] * nv + v;
      let id = vmap.get(k);
      if (id === undefined) {
        id = pos.length / 3;
        vmap.set(k, id);
        pos.push(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]);
        nor.push(0, 0, 0);
      }
      nor[id * 3] += fn[t * 3]; nor[id * 3 + 1] += fn[t * 3 + 1]; nor[id * 3 + 2] += fn[t * 3 + 2];
      outIx[t * 3 + e] = id;
    }
  for (let i = 0; i < nor.length; i += 3) {
    const l = Math.hypot(nor[i], nor[i + 1], nor[i + 2]) || 1;
    nor[i] /= l; nor[i + 1] /= l; nor[i + 2] /= l;
  }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nor), indices: outIx, faceOf, edges: Float32Array.from(edges) };
}

export function diagonal(positions: ArrayLike<number>): number {
  const { min, max } = bounds(positions);
  return Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
}
