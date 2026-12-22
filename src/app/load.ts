import { signal } from '@preact/signals';
import type { FeaInput, FeaResult } from '../core/fea';
import { guessMaterial, MATERIALS } from '../core/materials';
import { faceNear, faceTriangles, type FaceRef } from '../core/pick';
import type { ModelData, Vec3 } from '../shared/types';
import { ahead, analyse, runCheck } from './analysis';
import { model, project, revision, stage } from './store';

export type Direction = 'down' | 'up' | 'left' | 'right' | 'front' | 'back' | 'press' | 'pull' | 'free';
export type Layers = 'z' | 'best' | 'x' | 'y' | 'none';
export interface LoadSettings {
  held: FaceRef[]; loaded: FaceRef[]; newton: number; direction: Direction; vector?: Vec3;
  whole: boolean; material: string; infill: number; skin: number; layers: Layers; detail: 'quick' | 'normal' | 'fine';
}
export const DETAIL = { quick: 12_000, normal: 45_000, fine: 140_000 };
const VEC: Record<string, Vec3> = { down: [0, 0, -1], up: [0, 0, 1], left: [-1, 0, 0], right: [1, 0, 0], front: [0, -1, 0], back: [0, 1, 0] };

export const load = signal<LoadSettings | null>(null);
export const loadRun = signal<{ key: string; result: FeaResult; parts: number[]; agree: number; newton: number } | null>(null);
export const loadBusy = signal<number | null>(null);
export const loadError = signal('');
export const loadKey = () => `${project.value?.id}/${revision.value}`;

export function startSettings(m: ModelData): LoadSettings {
  const c = m.loadCase;
  const only = c ? m.parts.findIndex((p) => p.name === c.part) : 0;
  const mat = guessMaterial(m.parts[only].material, m.parts[only].process);
  const size = c ? Math.hypot(...c.force) : 20;
  return {
    held: c?.fixedNear.map((p) => faceNear(m, p, only)) ?? [], loaded: c?.loadedNear.map((p) => faceNear(m, p, only)) ?? [],
    newton: Math.round(size * 10) / 10 || 20, direction: c ? named(c.force) : 'down', vector: c?.force, whole: false,
    material: mat.id, infill: mat.printed ? 30 : 100, skin: 1.2, layers: mat.printed ? 'z' : 'none', detail: 'normal',
  };
}
function named(f: Vec3): Direction {
  const l = Math.hypot(...f);
  return (Object.entries(VEC).find(([, v]) => (v[0] * f[0] + v[1] * f[1] + v[2] * f[2]) / l > 0.999)?.[0] as Direction) ?? 'free';
}

export function forceOf(m: ModelData, s: LoadSettings): Vec3 {
  let d: Vec3 = VEC[s.direction] ?? [0, 0, -1];
  if (s.direction === 'press' || s.direction === 'pull') {
    const n = faceTriangles(m, s.loaded).normal, k = s.direction === 'press' ? -1 : 1;
    d = [n[0] * k, n[1] * k, n[2] * k];
  } else if (s.direction === 'free' && s.vector) {
    const l = Math.hypot(...s.vector) || 1;
    d = [s.vector[0] / l, s.vector[1] / l, s.vector[2] / l];
  }
  return [d[0] * s.newton, d[1] * s.newton, d[2] * s.newton];
}

export const runLoad = (s: LoadSettings) => ahead(() => calculate(s));
async function calculate(s: LoadSettings): Promise<NonNullable<typeof loadRun.value>> {
  const m = model.value;
  if (!m) throw new Error('No model is open.');
  const key = loadKey();
  loadError.value = '';
  loadBusy.value = 0;
  try {
    if (!s.held.length) throw new Error('no-support');
    if (!s.loaded.length) throw new Error('no-load');
    const touched = [...new Set([...s.held, ...s.loaded].map((f) => f.part))];
    const parts = s.whole || touched.length > 1 ? m.parts.map((_, i) => i) : touched;
    const best = s.layers === 'best' ? await runCheck() : null;
    const bodies: FeaInput['bodies'] = parts.map((i) => {
      const p = m.parts[i];
      // The chosen material applies to the tested part. In an assembly every part keeps its own.
      const mat = parts.length === 1 ? MATERIALS.find((x) => x.id === s.material)! : guessMaterial(p.material, p.process);
      const up = !mat.printed || s.layers === 'none' ? null : s.layers === 'x' ? [1, 0, 0] : s.layers === 'y' ? [0, 1, 0] : best ? best.parts[i].best.up : [0, 0, 1];
      return { positions: p.mesh.positions, normals: p.mesh.normals, indices: p.mesh.indices, E: mat.E, nu: mat.nu, strength: mat.strength, layer: mat.layer, up: up as Vec3 | null, infill: mat.printed ? s.infill / 100 : 1, skin: s.skin };
    });
    const input: FeaInput = { bodies, fixed: faceTriangles(m, s.held).tri, loaded: faceTriangles(m, s.loaded).tri, force: forceOf(m, s), cells: DETAIL[s.detail] };
    // A second, coarser run costs little and shows how far the grid can be trusted.
    const rough = await analyse<FeaResult>('stress', { ...input, cells: input.cells / 5 }, (v) => (loadBusy.value = v * 0.15));
    const result = await analyse<FeaResult>('stress', input, (v) => (loadBusy.value = 0.15 + v * 0.85));
    if (key !== loadKey()) throw new Error('The model changed during the calculation.');
    const agree = Math.max(Math.abs(rough.maxShift / result.maxShift - 1), Math.abs(rough.worst.use / result.worst.use - 1)) * 100;
    return (loadRun.value = { key, result, parts, agree, newton: s.newton });
  } catch (e) {
    loadError.value = (e as Error).message;
    throw e;
  } finally {
    loadBusy.value = null;
  }
}

export type Shown = 'stress' | 'use' | 'shift';
const RAMP = [[235, 238, 250], [190, 199, 238], [137, 150, 218], [84, 97, 186], [44, 52, 143], [22, 26, 84]];
const OVER = [196, 40, 28];
export const OVER_CSS = `rgb(${OVER.join()})`;
export function ramp(t: number): [number, number, number] {
  const x = Math.min(0.9999, Math.max(0, t)) * (RAMP.length - 1), i = Math.floor(x), f = x - i;
  return [0, 1, 2].map((k) => RAMP[i][k] + (RAMP[i + 1][k] - RAMP[i][k]) * f) as [number, number, number];
}
const linear = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

/** Top end of the colour scale for each view. */
export function scaleOf(r: FeaResult, shown: Shown): number {
  return shown === 'stress' ? r.peak.stress : shown === 'shift' ? r.maxShift : Math.min(1, Math.max(r.worst.use, 0.02));
}

export function paint(shown: Shown, exaggerate: number): void {
  const run = loadRun.value;
  if (!run || !stage.viewer) return;
  const top = scaleOf(run.result, shown);
  stage.viewer.showFields(run.result.fields.map((f, i) => {
    const n = f.stress.length, colors = new Float32Array(n * 3);
    for (let v = 0; v < n; v++) {
      const value = shown === 'stress' ? f.stress[v] : shown === 'use' ? f.use[v] : Math.hypot(f.shift[v * 3], f.shift[v * 3 + 1], f.shift[v * 3 + 2]);
      const c = f.use[v] >= 1 && shown !== 'shift' ? OVER : ramp(value / top);
      for (let k = 0; k < 3; k++) colors[v * 3 + k] = linear(c[k]);
    }
    return { part: run.parts[i], positions: f.positions, normals: f.normals, indices: f.indices, shift: f.shift, colors };
  }));
  stage.viewer.setExaggeration(exaggerate);
}
/** A factor that makes the movement visible: about 6 % of the model size. */
export function goodFactor(r: FeaResult): number {
  const b = stage.viewer?.bounds;
  if (!b || !r.maxShift) return 1;
  const raw = (Math.hypot(...b.max.map((v, i) => v - b.min[i])) * 0.06) / r.maxShift;
  const p = 10 ** Math.floor(Math.log10(raw));
  return Math.max(1, Math.round(raw / p) * p);
}
