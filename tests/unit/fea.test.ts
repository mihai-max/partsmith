import { describe, expect, it } from 'vitest';
import { makeElement, refine, solve, type FeaBody, type FeaInput } from '../../src/core/fea';
import type { ModelData } from '../../src/shared/types';
import { build } from './kernel-env';
import { measured } from './measure';

type Body = FeaInput['bodies'][number];
const steel = { E: 210000, nu: 0.3, strength: 235, layer: 1, up: null, infill: 1, skin: 1 } as const;
const body = (m: ModelData, i = 0, o: Partial<FeaBody> = {}): Body => ({ ...steel, positions: m.parts[i].mesh.positions, normals: m.parts[i].mesh.normals, indices: m.parts[i].mesh.indices, ...o });
/** Triangles whose three corners satisfy a condition. */
const pick = (b: Body, f: (x: number, y: number, z: number) => boolean) => {
  const out: number[] = [];
  for (let t = 0; t < b.indices.length; t += 3) {
    const v = [0, 1, 2].flatMap((k) => [0, 1, 2].map((q) => b.positions[b.indices[t + k] * 3 + q]));
    if ([0, 1, 2].every((k) => f(v[k * 3], v[k * 3 + 1], v[k * 3 + 2]))) out.push(...v);
  }
  return Float32Array.from(out);
};
const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;
const one = (s: string) => `export default (p, k) => ({ parts: [{ name: 'A', shape: ${s} }] })`;
const pct = (a: number, b: number) => (a / b - 1) * 100;

describe('element', () => {
  it('has exactly the six rigid motions as zero-energy modes', () => {
    const h = [2, 3, 1.5], { K } = makeElement(h, 0.3);
    const node = (i: number) => [(i & 1) * h[0], ((i >> 1) & 1) * h[1], (i >> 2) * h[2]];
    const modes = [0, 1, 2].map((d) => (_: number[]) => [0, 1, 2].map((k) => (k === d ? 1 : 0)));
    const rot = [(p: number[]) => [0, -p[2], p[1]], (p: number[]) => [p[2], 0, -p[0]], (p: number[]) => [-p[1], p[0], 0]];
    for (const f of [...modes, ...rot]) {
      const u = Array.from({ length: 8 }, (_, i) => f(node(i))).flat();
      for (let r = 0; r < 24; r++) expect(Math.abs(u.reduce((s, v, c) => s + K[r * 24 + c] * v, 0))).toBeLessThan(1e-10);
    }
    // A stretch must cost energy.
    const u = Array.from({ length: 8 }, (_, i) => [node(i)[0], 0, 0]).flat();
    expect(u.reduce((s, v, r) => s + v * u.reduce((t, w, c) => t + K[r * 24 + c] * w, 0), 0)).toBeGreaterThan(1);
  });
});

describe('stress against textbook formulas', () => {
  it('cantilever beam: deflection F L^3 / (3 E I) and bending stress', async () => {
    const L = 200, b = 10, h = 10, F = 100;
    const m = await build(one(`k.box({ size: [${L}, ${b}, ${h}] })`));
    const B = body(m);
    const I = (b * h ** 3) / 12, want = (F * L ** 3) / (3 * steel.E * I);
    // The shear part that the slender-beam formula leaves out: F L / (k G A), about 0.2 % here.
    const G = steel.E / (2 * 1.3), shear = (F * L) / ((5 / 6) * G * b * h);
    let last = 0;
    for (const cells of [640, 5000, 40000]) {
      const r = solve({ bodies: [B], fixed: pick(B, (x) => near(x, 0)), loaded: pick(B, (x) => near(x, L)), force: [0, 0, -F], cells });
      const tip = -r.loadShift[2];
      const across = Math.round(h / r.cell[2]);
      measured(`Cantilever 200x10x10 steel, ${across} cells over the height: tip ${tip.toFixed(5)} mm, FL^3/(3EI) ${want.toFixed(5)} mm, error ${pct(tip, want).toFixed(2)} % (with shear term ${pct(tip, want + shear).toFixed(2)} %), ${r.iterations} iterations`);
      expect(r.reaction[2]).toBeCloseTo(F, 1);
      last = tip;
      if (cells === 40000) {
        // Bending stress on the top face in the middle, away from both ends.
        const f = r.fields[0];
        let s = 0, n = 0;
        for (let v = 0; v < f.stress.length; v++) if (near(f.positions[v * 3 + 2], h) && Math.abs(f.positions[v * 3] - L / 2) < 2) (s += f.stress[v]), n++;
        const M = F * (L / 2), sigma = (M * (h / 2)) / I;
        measured(`Cantilever bending stress at half length: ${(s / n).toFixed(2)} MPa, theory ${sigma.toFixed(2)} MPa, error ${pct(s / n, sigma).toFixed(2)} %`);
        expect(Math.abs(pct(s / n, sigma))).toBeLessThan(2);
      }
    }
    expect(Math.abs(pct(last, want))).toBeLessThan(1);
    expect(Math.abs(pct(last, want + shear))).toBeLessThan(0.5);
  });

  it('bar in tension: stress F / A and stretch F L / (E A), square and round', async () => {
    for (const [name, shape, A] of [['square', 'k.box({ size: [20, 20, 100], center: "xy" })', 400], ['round', 'k.cylinder({ r: 10, h: 100 })', Math.PI * 100]] as const) {
      const m = await build(one(shape));
      const B = body(m);
      const F = 5000;
      const r = solve({ bodies: [B], fixed: pick(B, (_x, _y, z) => near(z, 0)), loaded: pick(B, (_x, _y, z) => near(z, 100)), force: [0, 0, F], cells: 40000 });
      const f = r.fields[0];
      let s = 0, n = 0;
      for (let v = 0; v < f.stress.length; v++) if (Math.abs(f.positions[v * 3 + 2] - 50) < 10) (s += f.stress[v]), n++;
      const stretch = (F * 100) / (steel.E * A);
      measured(`Tension, ${name} bar: stress ${(s / n).toFixed(3)} MPa, F/A ${(F / A).toFixed(3)} MPa, error ${pct(s / n, F / A).toFixed(2)} %; stretch error ${pct(r.loadShift[2], stretch).toFixed(2)} %`);
      expect(Math.abs(pct(s / n, F / A))).toBeLessThan(name === 'square' ? 0.5 : 2);
      expect(Math.abs(pct(r.loadShift[2], stretch))).toBeLessThan(name === 'square' ? 1 : 2);
    }
  });

  it('a slanted cantilever that does not line up with the grid', async () => {
    const L = 160, F = 50;
    const m = await build(one(`k.box({ size: [${L}, 10, 12] }).rotate(-27, [0, 0, 0], [0, 1, 0])`));
    const B = body(m);
    const a = (27 * Math.PI) / 180, ax = [Math.cos(a), 0, Math.sin(a)], up = [-Math.sin(a), 0, Math.cos(a)];
    const along = (x: number, z: number) => x * ax[0] + z * ax[2];
    const r = solve({ bodies: [B], fixed: pick(B, (x, _y, z) => near(along(x, z), 0)), loaded: pick(B, (x, _y, z) => near(along(x, z), L)), force: up.map((v) => -v * F) as [number, number, number], cells: 60000 });
    const tip = -(r.loadShift[0] * up[0] + r.loadShift[2] * up[2]);
    const want = (F * L ** 3) / (3 * steel.E * ((10 * 12 ** 3) / 12));
    measured(`Cantilever at 27 degrees to the grid: tip ${tip.toFixed(5)} mm, theory ${want.toFixed(5)} mm, error ${pct(tip, want).toFixed(2)} %`);
    expect(Math.abs(pct(tip, want))).toBeLessThan(5);
  });

  it('plate with a hole: stress rises about threefold at the edge', async () => {
    const m = await build(one('k.box({ size: [100, 200, 4], center: "xy" }).cut(k.cylinder({ r: 5, h: 10, at: [0, 0, -3] }))'));
    const B = body(m);
    const F = 4000;
    const r = solve({ bodies: [B], fixed: pick(B, (_x, y) => near(y, -100)), loaded: pick(B, (_x, y) => near(y, 100)), force: [0, F, 0], cells: 160000 });
    // Heywood: net-section factor for d/w = 0.1 is 2 + (1 - d/w)^3 = 2.73, on the net stress F / ((w - d) t).
    const want = 2.73 * (F / (90 * 4));
    measured(`Plate with hole, peak: ${r.peak.stress.toFixed(1)} MPa, theory ${want.toFixed(1)} MPa, error ${pct(r.peak.stress, want).toFixed(1)} % (cells of ${r.cell[0].toFixed(2)} mm, hole of 10 mm, ${r.cellCount} cells, ${r.iterations} iterations)`);
    expect(Math.hypot(r.peak.at[0], r.peak.at[1])).toBeLessThan(6);
    expect(Math.abs(pct(r.peak.stress, want))).toBeLessThan(15);
  });
});

describe('print settings and mistakes', () => {
  const setup = async (o: Partial<FeaBody>): Promise<FeaInput> => {
    const m = await build(one('k.box({ size: [100, 20, 20] })'));
    const B = body(m, 0, { E: 2800, nu: 0.35, strength: 48, layer: 0.55, skin: 1.2, ...o });
    return { bodies: [B], fixed: pick(B, (x) => near(x, 0)), loaded: pick(B, (x) => near(x, 100)), force: [0, 0, -50], cells: 20000 };
  };
  it('less infill bends more, but far less than in proportion', async () => {
    const full = solve(await setup({ infill: 1 })), some = solve(await setup({ infill: 0.2 }));
    const ratio = some.maxShift / full.maxShift;
    // A 1.2 mm skin around a 20 mm square core alone has 40 % of the bending stiffness: 1 - (17.6 / 20)^4.
    const skinOnly = 1 / (1 - (17.6 / 20) ** 4);
    measured(`20 % infill, 1.2 mm skin: bends ${ratio.toFixed(2)} times as much as solid (skin alone: ${skinOnly.toFixed(2)}), ${full.iterations} and ${some.iterations} iterations`);
    expect(ratio).toBeGreaterThan(1.8);
    expect(ratio).toBeLessThan(skinOnly * 1.15);
  });
  it('layers across the pull are weaker than layers along it', async () => {
    const along = solve(await setup({ up: [0, 0, 1] })), across = solve(await setup({ up: [1, 0, 0] }));
    expect(across.worst.use / along.worst.use).toBeCloseTo(1 / 0.55, 1);
    expect(across.worst.layer).toBe(true);
  });
  it('explains missing supports and loads on supports', async () => {
    const s = await setup({});
    expect(() => solve({ ...s, fixed: new Float32Array() })).toThrow('no-support');
    expect(() => solve({ ...s, loaded: s.fixed })).toThrow('load-on-support');
    expect(() => solve({ ...s, force: [0, 0, 0] })).toThrow('no-load');
  });
  it('refining a surface keeps its area', async () => {
    const m = await build(one('k.cylinder({ r: 10, h: 50 })'));
    const area = (p: Float32Array, ix: Uint32Array) => { let s = 0; for (let t = 0; t < ix.length; t += 3) { const [a, b, c] = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3]; const u = [0, 1, 2].map((k) => p[b + k] - p[a + k]), v = [0, 1, 2].map((k) => p[c + k] - p[a + k]); s += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2; } return s; };
    const x = m.parts[0].mesh, y = refine(x, 3);
    expect(y.indices.length).toBeGreaterThan(x.indices.length * 4);
    expect(area(y.positions, y.indices)).toBeCloseTo(area(x.positions, x.indices), 1);
  });
});
