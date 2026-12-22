import { describe, expect, it } from 'vitest';
import { gearOutline } from '../../src/core/gear';
import { edgeReport, massProperties, segmentMesh, weld } from '../../src/core/mesh';
import { build, kernel } from './kernel-env';

const one = (expr: string) => `export default (p, k) => ({ parts: [{ name: 'A', shape: ${expr} }] });`;
const near = (a: number, b: number, rel = 1e-6) => expect(Math.abs(a - b) / Math.abs(b), `${a} vs ${b}`).toBeLessThan(rel);

describe('geometry against hand-calculated values', () => {
  it('plate with rounded corners and a hole', async () => {
    // 40 x 30 x 20 minus the four corners (4 - pi) r^2, minus the bore.
    const m = await build(one('k.box({ size: [40, 30, 20], round: 3 }).cut(k.cylinder({ r: 5, h: 30, at: [20, 15, -5] }))'));
    near(m.parts[0].volume, (40 * 30 - (4 - Math.PI) * 9 - Math.PI * 25) * 20);
    expect(m.parts[0].min).toEqual([0, 0, 0]);
    expect(m.parts[0].max.map((v) => Math.round(v * 1e4) / 1e4)).toEqual([40, 30, 20]);
  });
  it('cone frustum, tube and prism', async () => {
    near((await build(one('k.cone({ r1: 10, r2: 4, h: 15 })'))).parts[0].volume, (Math.PI * 15 * (100 + 40 + 16)) / 3);
    near((await build(one('k.tube({ r: 10, inner: 7, h: 12, axis: "X" })'))).parts[0].volume, Math.PI * (100 - 49) * 12);
    const p = (await build(one('k.prism({ points: [[0, 0], [30, 0], [0, 40]], h: 5, plane: "YZ" })'))).parts[0];
    near(p.volume, (30 * 40 * 5) / 2);
    expect(p.max.map(Math.round)).toEqual([5, 30, 40]);
  });
  it('hollow box from shell', async () => {
    near((await build(one('k.makeBaseBox(50, 40, 30).shell(2, (f) => f.inPlane("XY", 30))'))).parts[0].volume, 50 * 40 * 30 - 46 * 36 * 28);
  });
  it('axis helpers put cylinders where they say', async () => {
    for (const [axis, max] of [['X', [21, 7, 8]], ['Y', [6, 22, 8]], ['Z', [6, 7, 23]]] as const) {
      const p = (await build(one(`k.cylinder({ r: 5, h: 20, at: [1, 2, 3], axis: '${axis}' })`))).parts[0];
      expect(p.max.map((v) => Math.round(v))).toEqual(max);
    }
  });
  it('a gear lies between its root and tip cylinders and has the right pitch', async () => {
    const o = gearOutline({ teeth: 24, module: 2 });
    expect(o.pitchRadius).toBe(24);
    expect(o.tipRadius).toBe(26);
    // Tooth thickness at the pitch circle is half the pitch minus half the backlash.
    const p = (await build(one('k.gear({ teeth: 24, module: 2, width: 10, backlash: 0 })'))).parts[0];
    expect(p.volume).toBeGreaterThan(Math.PI * 21.5 ** 2 * 10);
    expect(p.volume).toBeLessThan(Math.PI * 26 ** 2 * 10);
    // For an involute gear with equal addendum the solid is close to the pitch cylinder.
    near(p.volume, Math.PI * 24 ** 2 * 10, 0.04);
  });
  it('meshing gears do not overlap', async () => {
    for (const [a, b] of [[12, 36], [13, 27], [20, 21]]) {
      const m = await build(`export default (p, k) => { const g = k.gearPair({ teeth: [${a}, ${b}], module: 1.5, width: 5, direction: 33 }); const x = k.intersect(g.a, g.b); return { parts: [{ name: 'A', shape: g.a }, { name: 'B', shape: g.b }], buy: [{ name: 'overlap ' + k.measureVolume(x).toFixed(3) }] }; }`);
      expect(parseFloat(m.buy[0].name.slice(8)), `${a}:${b}`).toBeLessThan(0.05);
    }
  });
  it('mass properties match a box', () => {
    const s = [10, 20, 30];
    const v: number[] = [];
    for (let i = 0; i < 8; i++) v.push(5 + (i & 1) * s[0], 7 + ((i >> 1) & 1) * s[1], 9 + (i >> 2) * s[2]);
    const m = massProperties({ positions: v, indices: [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5] });
    near(m.volume, 6000);
    near(m.inertia[0], (6000 * (400 + 900)) / 12);
    near(m.inertia[2], (6000 * (100 + 400)) / 12);
    expect(m.centroid.map((x) => Math.round(x * 1e6) / 1e6)).toEqual([10, 17, 24]);
  });
  it('meshes for display are closed', async () => {
    const m = await build(one('k.fuse(k.box({ size: [40, 30, 20], round: 3 }), k.cylinder({ r: 6, h: 30, at: [20, 15, 10] })).fillet(1)'));
    const w = weld(m.parts[0].mesh, 1e-4);
    expect(edgeReport(w.indices, w.positions.length / 3)).toEqual({ open: 0, nonManifold: 0, flipped: 0 });
    near(massProperties(w).volume, m.parts[0].volume, 0.005);
  });
  it('splits meshes into faces at creases', async () => {
    const m = await build(one('k.cylinder({ r: 10, h: 10 })'));
    const w = weld(m.parts[0].mesh);
    const s = segmentMesh(w.positions, w.indices);
    expect(new Set(s.faceOf).size).toBe(3);
  });
});

describe('errors that go back to the AI', () => {
  const fail = async (code: string) => {
    const r = await (await kernel()).evaluate(code, {});
    if (r.ok) throw new Error('should fail');
    return r.error;
  };
  it('names the line of a syntax error', async () => expect(await fail('export default (p, k) => {\n  const a = ;\n}')).toMatchObject({ phase: 'syntax', line: 2 }));
  it('refuses imports', async () => expect((await fail("import x from 'y';\nexport default () => 1")).message).toContain('Imports are not available'));
  it('explains kernel failures', async () => expect(await fail(one('k.box({ size: [10, 10, 10] }).fillet(50)'))).toMatchObject({ phase: 'kernel' }));
  it('names unknown parts in joints', async () => expect((await fail("export default (p, k) => ({ parts: [{ name: 'A', shape: k.box({ size: [1, 1, 1] }) }], joints: [{ type: 'hinge', name: 'j', parent: 'A', child: 'B', axis: [0, 0, 1] }] })")).message).toContain('"B" that does not exist'));
  it('refuses flat drawings and empty results', async () => {
    expect((await fail(one('k.drawCircle(5)'))).message).toContain('must be extruded');
    expect((await fail(one('k.box({ size: [5, 5, 5] }).cut(k.box({ size: [9, 9, 9], at: [-1, -1, -1] }))'))).phase).toBe('result');
  });
  it('clamps parameters and ignores unknown values', async () => {
    const m = await build("export const params = { a: { label: 'A', value: 10, min: 5, max: 20 } }; export default (p, k) => ({ parts: [{ name: 'A', shape: k.box({ size: [p.a, 1, 1] }) }] })", { a: 999, __proto__: 1 });
    expect(m.parts[0].max[0]).toBeCloseTo(20);
  });
});
