import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { beforeAll, describe, expect, it } from 'vitest';
import { massProperties } from '../../src/core/mesh';
import { simulate, type MotionInput } from '../../src/core/motion';
import type { ModelData } from '../../src/shared/types';
import { build, manifoldModule } from './kernel-env';
import { measured } from './measure';

let mj: any;
beforeAll(async () => {
  const req = createRequire(import.meta.url);
  mj = await ((await import('@mujoco/mujoco')).default as any)({ wasmBinary: readFileSync(req.resolve('@mujoco/mujoco/mujoco.wasm')) });
});
const input = (m: ModelData, o: Partial<MotionInput> = {}): MotionInput => ({
  parts: m.parts.map((p) => ({ name: p.name, positions: p.mesh.positions, indices: p.mesh.indices, collision: p.collision, density: 1.24 })),
  joints: m.joints, held: m.ground, seconds: 3, fps: 60, gravity: true, floor: true, drives: {}, start: {}, drop: 0, ...o,
});
const run = (m: ModelData, o?: Partial<MotionInput>) => simulate(input(m, o), mj, manifoldModule);

/** Period from zero crossings, interpolated between frames. */
function period(v: Float32Array, fps: number): number {
  const up: number[] = [];
  for (let i = 1; i < v.length; i++) if (v[i - 1] < 0 && v[i] >= 0) up.push((i - v[i] / (v[i] - v[i - 1])) / fps);
  return (up.at(-1)! - up[0]) / (up.length - 1);
}

describe('motion against theory', () => {
  it('physical pendulum: a bar on a pin', async () => {
    const L = 180, w = 12, t = 6;
    const m = await build(`export default (p, k) => ({ ground: ['Frame'], parts: [
      { name: 'Frame', shape: k.box({ size: [20, 20, 20], at: [-10, 20, 300] }) },
      { name: 'Bar', shape: k.box({ size: [${w}, ${t}, ${L}], at: [${-w / 2}, ${-t / 2}, ${300 - L}] }) } ],
      joints: [{ type: 'hinge', name: 'Pin', parent: 'Frame', child: 'Bar', origin: [0, 0, 300], axis: [0, 1, 0] }] })`);
    const start = 5;
    const r = run(m, { seconds: 20, fps: 240, start: { Pin: start }, damping: 0, floor: false, stepMs: 0.5 });
    // T = 2 pi sqrt(I / (m g d)) with I = m (L^2 + w^2) / 12 + m d^2 and d = L / 2, times the finite-angle correction.
    const d = L / 2000, I = ((L / 1000) ** 2 + (w / 1000) ** 2) / 12 + d * d;
    const a = (start * Math.PI) / 180;
    const T = 2 * Math.PI * Math.sqrt(I / (9.81 * d)) * (1 + a ** 2 / 16);
    const got = period(r.traces[0].values, 240);
    measured(`Pendulum period: simulated ${got.toFixed(5)} s, theory ${T.toFixed(5)} s, error ${((got / T - 1) * 100).toFixed(3)} %`);
    expect(Math.abs(got / T - 1)).toBeLessThan(0.002);
  });
  it('gear ratio follows the tooth counts', async () => {
    const m = await build(`export default (p, k) => { const g = k.gearPair({ teeth: [14, 40], module: 1.5, width: 6, bore: 4 });
      return { ground: ['Plate'], parts: [ { name: 'Plate', shape: k.box({ size: [120, 80, 4], at: [-30, -40, -6] }) }, { name: 'Small', shape: g.a }, { name: 'Large', shape: g.b } ],
      joints: [ { type: 'hinge', name: 'In', parent: 'Plate', child: 'Small', origin: g.aCenter, axis: [0, 0, 1] }, { type: 'hinge', name: 'Out', parent: 'Plate', child: 'Large', origin: g.bCenter, axis: [0, 0, 1] }, { type: 'gear', name: 'Mesh', driver: 'In', driven: 'Out', ratio: g.ratio } ] }; }`);
    const r = run(m, { drives: { In: 60 }, seconds: 5 });
    const [a, b] = r.traces.map((t) => t.values.at(-1)!);
    const ratio = b / a, want = -14 / 40;
    measured(`Gear 14:40: simulated ratio ${ratio.toFixed(5)}, from teeth ${want.toFixed(5)}, error ${((ratio / want - 1) * 100).toFixed(4)} %`);
    expect(Math.abs(ratio / want - 1)).toBeLessThan(0.001);
    const speed = a / 5 / 6;
    measured(`Motor at 60 rpm: simulated ${speed.toFixed(3)} rpm`);
    expect(speed).toBeCloseTo(60, 0);
  });
  it('free fall and rest on the floor', async () => {
    const m = await build("export default (p, k) => ({ parts: [{ name: 'Cube', shape: k.box({ size: [20, 20, 20] }) }] })");
    const r = run(m, { drop: 100, seconds: 1.5, fps: 200 });
    const z = (k: number) => r.poses[k * 7 + 2];
    // 0.1 s of free fall is 49.05 mm.
    expect(100 - z(20)).toBeCloseTo(49.05, 0);
    expect(Math.abs(z(r.frames - 1))).toBeLessThan(0.2);
    expect(r.tilt).toBeLessThan(1);
    expect(r.masses[0]).toBeCloseTo(8 * 1.24, 3);
  });
  it('a joint stops at its limit and a slide moves in millimetres', async () => {
    const m = await build(`export default (p, k) => ({ ground: ['Rail'], parts: [ { name: 'Rail', shape: k.box({ size: [100, 10, 5] }) }, { name: 'Sled', shape: k.box({ size: [10, 10, 5], at: [0, 0, 6] }) } ], joints: [{ type: 'slide', name: 'Slide', parent: 'Rail', child: 'Sled', axis: [1, 0, 0], range: [0, 60] }] })`);
    const r = run(m, { drives: { Slide: 40 }, seconds: 3 });
    const v = r.traces[0].values;
    expect(v[60]).toBeCloseTo(40, 0);
    expect(v.at(-1)!).toBeCloseTo(60, 0);
  });
});

describe('the examples move', () => {
  const load = (f: string) => build(readFileSync(`src/examples/${f}.js`, 'utf8'));
  it('the lid opens against gravity and the box stays on the floor', async () => {
    const m = await load('hinged-box');
    const r = run(m, { drives: { 'Lid hinge': 12 }, seconds: 2 });
    const v = r.traces.find((t) => t.joint === 'Lid hinge')!.values;
    expect(v.at(-1)!).toBeGreaterThan(105);
    expect(r.unstable).toBe(false);
    expect(Math.abs(massProperties(m.parts[0].mesh).volume)).toBeGreaterThan(0);
    const box = (k: number, c: number) => r.poses[(k * r.poses.length) / r.frames / 7 * 7 + c];
    expect(Math.abs(box(0, 2))).toBeLessThan(0.5);
  });
  it('the snail rolls when pushed and its shell turns by the gear ratio', async () => {
    const m = await load('push-snail');
    const r = run(m, { push: { direction: [-1, 0, 0], speed: 400 }, seconds: 1.5 });
    const t = Object.fromEntries(r.traces.map((x) => [x.joint, x.values.at(-1)!]));
    expect(r.travel[0]).toBeLessThan(-60);
    expect(t['Shell turns'] / t['Rear axle turns']).toBeCloseTo(-14 / 40, 2);
    // Rolling without slip: the way equals angle times radius.
    const way = (Math.abs(t['Rear axle turns']) * Math.PI) / 180 * 19;
    measured(`Rolling snail: travelled ${(-r.travel[0]).toFixed(1)} mm, wheel angle x radius ${way.toFixed(1)} mm`);
    expect(way / -r.travel[0]).toBeCloseTo(1, 0.8);
    expect(r.tilt).toBeLessThan(5);
  });
});
