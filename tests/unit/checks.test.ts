import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runChecks, turnUp, type CheckInput } from '../../src/core/checks';
import { qRot } from '../../src/core/kinematics';
import type { ModelData, Vec3 } from '../../src/shared/types';
import { build, manifoldModule } from './kernel-env';

const input = (m: ModelData, o: Partial<CheckInput> = {}): CheckInput => ({
  parts: m.parts.map((p) => ({ name: p.name, process: p.process, positions: p.mesh.positions, indices: p.mesh.indices, faceOf: p.mesh.faceOf })),
  joints: m.joints, bed: [220, 220, 250], minWall: 1.2, minGap: 0.2, overhangDeg: 45, ...o,
});
const check = async (code: string, o?: Partial<CheckInput>) => { const m = await build(code); return { m, r: runChecks(input(m, o), manifoldModule) }; };
const one = (s: string) => `export default (p, k) => ({ parts: [{ name: 'A', shape: ${s} }] })`;

describe('printability', () => {
  it('measures wall thickness', async () => {
    for (const t of [0.8, 1.6, 3]) {
      const { r } = await check(one(`k.box({ size: [40, 30, 20] }).cut(k.box({ size: [${40 - 2 * t}, ${30 - 2 * t}, 20], at: [${t}, ${t}, 3] }))`));
      expect(r.parts[0].wall!.min).toBeCloseTo(Math.min(t, 3), 2);
      expect(r.parts[0].wall!.share > 0).toBe(t < 1.2);
    }
    const { r } = await check(one('k.tube({ r: 12, inner: 11, h: 20 })'));
    expect(r.parts[0].wall!.min).toBeCloseTo(1, 1);
  });
  it('finds overhangs and their area', async () => {
    // A mushroom: disc r 20 on a stem r 5. The ring below the disc hangs free.
    const { r } = await check(one('k.fuse(k.cylinder({ r: 5, h: 21 }), k.cylinder({ r: 20, h: 5, at: [0, 0, 20] }))'));
    expect(r.parts[0].asModelled.overhang).toBeCloseTo(Math.PI * (400 - 25), -1);
    // Upside down it prints without support.
    expect(r.parts[0].best.up[2]).toBeCloseTo(-1);
    expect(r.parts[0].best.overhang).toBeCloseTo(0);
  });
  it('accepts 45 degree slopes and rejects 60 degree ones', async () => {
    const wedge = (dx: number) => one(`k.prism({ plane: 'XZ', h: 20, points: [[0, 0], [10, 0], [${10 + dx}, 10], [${10 + dx}, 12], [0, 12]] })`);
    expect((await check(wedge(10))).r.parts[0].asModelled.overhang).toBe(0);
    expect((await check(wedge(17.3))).r.parts[0].asModelled.overhang).toBeGreaterThan(100);
  });
  it('checks the bed in all orientations', async () => {
    const long = one('k.box({ size: [240, 20, 10] })');
    expect((await check(long)).r.parts[0].asModelled.fits).toBe(false);
    expect((await check(long)).r.parts[0].best.fits).toBe(true);
    expect((await check(long, { bed: [180, 180, 180] })).r.parts[0].best.fits).toBe(false);
  });
  it('reports open meshes', async () => {
    const m = await build(one('k.box({ size: [10, 10, 10] })'));
    m.parts[0].mesh.indices = m.parts[0].mesh.indices.slice(3);
    m.parts[0].mesh.faceOf = m.parts[0].mesh.faceOf.slice(1);
    expect(runChecks(input(m), manifoldModule).parts[0]).toMatchObject({ closed: false, openEdges: 3 });
  });
  it('turnUp points the chosen direction at the ceiling', () => {
    for (const u of [[1, 0, 0], [0, -1, 0], [0, 0, -1], [0.6, 0, 0.8], [0.48, 0.6, -0.64]] as Vec3[]) qRot(turnUp(u), u).forEach((v, i) => expect(v).toBeCloseTo([0, 0, 1][i], 6));
  });
});

describe('fits and collisions', () => {
  it('measures the gap between a shaft and its bore', async () => {
    const { r } = await check("export default (p, k) => ({ parts: [{ name: 'Block', shape: k.box({ size: [20, 20, 10], center: 'xy' }).cut(k.cylinder({ r: 5.3, h: 30, at: [0, 0, -5] })) }, { name: 'Shaft', shape: k.cylinder({ r: 5, h: 30, at: [0, 0, -10] }) }], joints: [{ type: 'hinge', name: 'j', parent: 'Block', child: 'Shaft', axis: [0, 0, 1] }] })");
    expect(r.pairs).toHaveLength(1);
    expect(r.pairs[0].moving).toBe(true);
    expect(r.pairs[0].gap).toBeGreaterThan(0.2);
    expect(r.pairs[0].gap).toBeLessThan(0.31);
    expect(r.sweep).toEqual([]);
  });
  it('finds overlapping parts', async () => {
    const { r } = await check("export default (p, k) => ({ parts: [{ name: 'A', shape: k.box({ size: [10, 10, 10] }) }, { name: 'B', shape: k.box({ size: [10, 10, 10], at: [9, 0, 0] }) }] })");
    expect(r.pairs[0].overlap).toBeCloseTo(100, 3);
  });
  it('finds a lid that hits something on its way', async () => {
    const { r } = await check("export default (p, k) => ({ parts: [{ name: 'Base', shape: k.box({ size: [50, 50, 5] }) }, { name: 'Post', shape: k.box({ size: [10, 50, 40], at: [-30, 0, 0] }) }, { name: 'Flap', shape: k.box({ size: [40, 40, 3], at: [2, 5, 6] }) }], joints: [{ type: 'fixed', name: 'f', parent: 'Base', child: 'Post' }, { type: 'hinge', name: 'Flap hinge', parent: 'Base', child: 'Flap', origin: [0, 0, 7], axis: [0, -1, 0], range: [0, 180] }] })");
    expect(r.sweep).toHaveLength(1);
    expect(r.sweep[0]).toMatchObject({ joint: 'Flap hinge', a: 'Post', b: 'Flap' });
    expect(r.sweep[0].at).toBeGreaterThan(90);
  });
  it('the examples have no open meshes, no overlaps and no collisions', async () => {
    for (const f of ['hinged-box', 'push-snail', 'wall-bracket', 'phone-stand', 'pencil-box']) {
      const { r } = await check(readFileSync(`src/examples/${f}.js`, 'utf8'));
      expect(r.parts.every((p) => p.closed), f).toBe(true);
      expect(r.pairs.filter((p) => p.overlap > 0.5), f).toEqual([]);
      expect(r.sweep, f).toEqual([]);
    }
  });
});
