import type { Joint, Vec3 } from '../shared/types';

export type Quat = [number, number, number, number]; // w x y z
export interface Pose { p: Vec3; q: Quat }
export type MoveJoint = Extract<Joint, { type: 'hinge' | 'slide' }>;
export type TreeJoint = Extract<Joint, { parent: string }>;

export const qMul = (a: Quat, b: Quat): Quat => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];
export const qRot = (q: Quat, v: Vec3): Vec3 => {
  const [w, x, y, z] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
};
export const qAxis = (axis: Vec3, rad: number): Quat => {
  const s = Math.sin(rad / 2);
  return [Math.cos(rad / 2), axis[0] * s, axis[1] * s, axis[2] * s];
};
export const compose = (a: Pose, b: Pose): Pose => {
  const r = qRot(a.q, b.p);
  return { p: [a.p[0] + r[0], a.p[1] + r[1], a.p[2] + r[2]], q: qMul(a.q, b.q) };
};
export const IDENTITY: Pose = { p: [0, 0, 0], q: [1, 0, 0, 0] };

export const isMove = (j: Joint): j is MoveJoint => j.type === 'hinge' || j.type === 'slide';

export interface Tree {
  /** Joint that carries each part, or undefined for a root. */
  carrier: (TreeJoint | undefined)[];
  /** Part indices, parents before children. */
  order: number[];
  parent: number[];
  /** Joints that would close a loop. They are not part of the tree. */
  loops: TreeJoint[];
}

export function makeTree(names: string[], joints: Joint[]): Tree {
  const at = new Map(names.map((n, i) => [n, i]));
  const carrier: (TreeJoint | undefined)[] = names.map(() => undefined);
  const parent = names.map(() => -1);
  const loops: TreeJoint[] = [];
  const root = (i: number) => { while (parent[i] >= 0) i = parent[i]; return i; };
  for (const j of joints) {
    if (j.type === 'gear') continue;
    const p = at.get(j.parent), c = at.get(j.child);
    if (p === undefined || c === undefined) continue;
    if (carrier[c] || root(p) === c) loops.push(j);
    else {
      carrier[c] = j;
      parent[c] = p;
    }
  }
  const order: number[] = [];
  const visit = (i: number) => {
    order.push(i);
    parent.forEach((p, c) => p === i && visit(c));
  };
  parent.forEach((p, i) => p < 0 && visit(i));
  return { carrier, order, parent, loops };
}

/** Joint values with gears applied: setting one joint also turns everything geared to it. */
export function withGears(joints: Joint[], values: Record<string, number>): Record<string, number> {
  const out = { ...values };
  const gears = joints.filter((j) => j.type === 'gear');
  for (let pass = 0; pass <= gears.length; pass++)
    for (const g of gears) {
      if (out[g.driver] !== undefined && out[g.driven] === undefined) out[g.driven] = out[g.driver] * g.ratio;
      else if (out[g.driven] !== undefined && out[g.driver] === undefined) out[g.driver] = out[g.driven] / g.ratio;
    }
  return out;
}

/** Where every part is for given joint values (degrees and millimetres), relative to the modelled position. */
export function poses(tree: Tree, values: Record<string, number>): Pose[] {
  const out: Pose[] = tree.parent.map(() => IDENTITY);
  for (const i of tree.order) {
    const base = tree.parent[i] < 0 ? IDENTITY : out[tree.parent[i]];
    const j = tree.carrier[i];
    const v = j && isMove(j) ? values[j.name] ?? 0 : 0;
    if (!j || !isMove(j) || !v) out[i] = base;
    else if (j.type === 'slide') out[i] = compose(base, { p: [j.axis[0] * v, j.axis[1] * v, j.axis[2] * v], q: [1, 0, 0, 0] });
    else {
      const q = qAxis(j.axis, (v * Math.PI) / 180);
      const r = qRot(q, j.origin);
      out[i] = compose(base, { p: [j.origin[0] - r[0], j.origin[1] - r[1], j.origin[2] - r[2]], q });
    }
  }
  return out;
}

/** Column-major 4x4 matrix, as manifold and three.js use it. */
export function matrix({ p, q: [w, x, y, z] }: Pose): number[] {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
    p[0], p[1], p[2], 1,
  ];
}

/** Groups of parts that never move relative to each other. */
export function rigidGroups(names: string[], joints: Joint[]): number[] {
  const g = names.map((_, i) => i);
  const find = (i: number): number => (g[i] === i ? i : (g[i] = find(g[i])));
  const at = new Map(names.map((n, i) => [n, i]));
  for (const j of joints) if (j.type === 'fixed') g[find(at.get(j.parent)!)] = find(at.get(j.child)!);
  return names.map((_, i) => find(i));
}
