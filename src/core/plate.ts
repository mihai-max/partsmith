import type { Vec3 } from '../shared/types';
import { qRot, type Quat } from './kinematics';
import { bounds } from './mesh';

type M = { positions: Float32Array; indices: Uint32Array };

/** Turns parts as suggested, puts them on z = 0 and sets them side by side in rows. */
export function layOnPlate<T extends { mesh: M }>(parts: T[], turns: Quat[], bed: Vec3, gap = 5): T[] {
  const turned = parts.map((part, i) => {
    const src = part.mesh.positions, out = new Float32Array(src.length);
    for (let k = 0; k < src.length; k += 3) out.set(qRot(turns[i], [src[k], src[k + 1], src[k + 2]]), k);
    const b = bounds(out);
    return { part, out, b, w: b.max[0] - b.min[0], d: b.max[1] - b.min[1] };
  });
  let x = 0, y = 0, row = 0;
  const placed = new Map<T, T>();
  for (const t of [...turned].sort((a, b) => b.d - a.d)) {
    if (x > 0 && x + t.w > bed[0]) (x = 0), (y += row + gap), (row = 0);
    for (let k = 0; k < t.out.length; k += 3) {
      t.out[k] += x - t.b.min[0];
      t.out[k + 1] += y - t.b.min[1];
      t.out[k + 2] -= t.b.min[2];
    }
    x += t.w + gap;
    row = Math.max(row, t.d);
    placed.set(t.part, { ...t.part, mesh: { positions: t.out, indices: t.part.mesh.indices } });
  }
  return parts.map((p) => placed.get(p)!);
}
