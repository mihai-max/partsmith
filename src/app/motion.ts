import { signal } from '@preact/signals';
import { LIMITS } from '../config';
import { isMove, makeTree, poses, qRot, withGears } from '../core/kinematics';
import { fillFactor, guessMaterial } from '../core/materials';
import type { MotionInput, MotionResult } from '../core/motion';
import type { ModelData, Vec3 } from '../shared/types';
import { ahead } from './analysis';
import { model, project, revision, stage } from './store';
import { Sandbox } from './sandbox-host';

const sandbox = new Sandbox('motion');

export interface MotionSettings { gravity: boolean; hold: boolean; seconds: number; drop: number; pushOn: boolean; pushDir: string; pushSpeed: number; motors: Record<string, { on: boolean; speed: number }> }
export const defaults = (m: ModelData): MotionSettings => ({
  gravity: true, hold: m.ground.length > 0, seconds: 3, drop: 0, pushOn: false, pushDir: '-x', pushSpeed: 300,
  motors: Object.fromEntries(m.joints.filter(isMove).map((j) => [j.name, { on: j.speed !== undefined, speed: j.speed ?? (j.type === 'hinge' ? 20 : 20) }])),
});
export const settings = signal<MotionSettings | null>(null);
export const run = signal<{ key: string; result: MotionResult } | null>(null);
export const running = signal(false);
export const runError = signal('');
export const frame = signal(0);
export const playing = signal(false);

export const motionKey = () => `${project.value?.id}/${revision.value}`;
const DIR: Record<string, Vec3> = { '-x': [-1, 0, 0], '+x': [1, 0, 0], '-y': [0, -1, 0], '+y': [0, 1, 0] };

/** Printed parts are mostly air: assume a 0.9 mm skin and 20 % infill for their weight. */
export function densityOf(p: ModelData['parts'][number]): number {
  const mat = guessMaterial(p.material, p.process);
  return mat.density * (mat.printed ? fillFactor(p.volume, p.area, 0.9, 0.2) : 1);
}

export async function simulate(s: MotionSettings, extra: Partial<MotionInput> = {}): Promise<MotionResult> {
  const m = model.value;
  if (!m) throw new Error('No model is open.');
  const key = motionKey();
  stop();
  running.value = true;
  runError.value = '';
  try {
    const roots = makeTree(m.parts.map((p) => p.name), m.joints).parent.flatMap((p, i) => (p < 0 ? [m.parts[i].name] : []));
    const input: MotionInput = {
      parts: m.parts.map((p) => ({ name: p.name, positions: p.mesh.positions, indices: p.mesh.indices, collision: p.collision, density: densityOf(p) })),
      joints: m.joints, held: s.hold ? (m.ground.length ? m.ground : roots.slice(0, 1)) : [], seconds: s.seconds, fps: 60, gravity: s.gravity, floor: true,
      drives: Object.fromEntries(Object.entries(s.motors).filter(([, v]) => v.on && v.speed).map(([k, v]) => [k, v.speed])),
      start: {}, drop: s.hold ? 0 : s.drop, push: s.pushOn && !s.hold ? { direction: DIR[s.pushDir], speed: s.pushSpeed } : undefined, ...extra,
    };
    const result = await ahead(() => sandbox.call<MotionResult>('simulate', input, LIMITS.analysisMs));
    if (key !== motionKey()) throw new Error('The model changed during the simulation.');
    run.value = { key, result };
    stage.viewer?.include(...sweptBounds(m, result));
    return result;
  } catch (e) {
    runError.value = (e as Error).message;
    throw e;
  } finally {
    running.value = false;
  }
}

/** The space the corners of all parts pass through during the simulation. */
function sweptBounds(m: ModelData, r: MotionResult): [Vec3, Vec3] {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < r.frames; k += 6)
    m.parts.forEach((p, i) => {
      const o = (k * m.parts.length + i) * 7, q = [r.poses[o + 3], r.poses[o + 4], r.poses[o + 5], r.poses[o + 6]] as [number, number, number, number];
      for (let c = 0; c < 8; c++) {
        const v = qRot(q, [c & 1 ? p.max[0] : p.min[0], c & 2 ? p.max[1] : p.min[1], c & 4 ? p.max[2] : p.min[2]]);
        for (let a = 0; a < 3; a++) (min[a] = Math.min(min[a], v[a] + r.poses[o + a])), (max[a] = Math.max(max[a], v[a] + r.poses[o + a]));
      }
    });
  return [min, max];
}

export function showFrame(k: number): void {
  const r = run.value?.result;
  if (!r) return;
  frame.value = Math.max(0, Math.min(r.frames - 1, Math.round(k)));
  stage.viewer?.setPoses(r.poses, frame.value * (r.poses.length / r.frames));
}

let raf = 0;
export function play(): void {
  const r = run.value?.result;
  if (!r) return;
  cancelAnimationFrame(raf);
  playing.value = true;
  let from = frame.value >= r.frames - 1 ? 0 : frame.value;
  const t0 = performance.now() - (from / r.fps) * 1000;
  const tick = () => {
    if (!playing.value) return;
    const k = ((performance.now() - t0) / 1000) * r.fps;
    showFrame(k);
    if (k >= r.frames - 1) playing.value = false;
    else raf = requestAnimationFrame(tick);
  };
  tick();
}
export function stop(): void {
  playing.value = false;
  cancelAnimationFrame(raf);
}
export function rest(): void {
  stop();
  frame.value = 0;
  stage.viewer?.setPoses(null);
}

/** Moves joints by hand, without physics. */
export function pose(values: Record<string, number>): void {
  const m = model.value;
  if (!m) return;
  const tree = makeTree(m.parts.map((p) => p.name), m.joints);
  const all = poses(tree, withGears(m.joints, values));
  stage.viewer?.setPoses(Float32Array.from(all.flatMap((q) => [...q.p, ...q.q])));
}
