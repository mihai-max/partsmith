import type { AssemblyStep, ModelData, PartData } from '../shared/types';
import { makeTree } from './kinematics';

export interface PartGroup { parts: number[]; first: PartData }

/** Equal parts appear once with a count: same process, colour, volume, surface and size. */
export function groupParts(m: ModelData): PartGroup[] {
  const out = new Map<string, PartGroup>();
  m.parts.forEach((p, i) => {
    const size = p.max.map((v, k) => v - p.min[k]).sort((a, b) => a - b).map((v) => v.toFixed(1)).join();
    const key = [p.process, p.material, p.color, p.note, size, p.volume.toPrecision(5), p.area.toPrecision(5)].join('|');
    const g = out.get(key);
    if (g) g.parts.push(i);
    else out.set(key, { parts: [i], first: p });
  });
  return [...out.values()];
}

/** The steps of the model, or a simple order from the base outwards when it has none. */
export function assemblySteps(m: ModelData, text: (part: string, parent: string | null) => { title: string; text: string }): AssemblyStep[] {
  if (m.steps.length) {
    const used = new Set(m.steps.flatMap((s) => s.parts));
    const rest = m.parts.filter((p) => !used.has(p.name)).map((p) => p.name);
    // Parts that no step mentions are there from the start.
    return rest.length ? m.steps.map((s, i) => (i ? s : { ...s, parts: [...rest, ...s.parts] })) : m.steps;
  }
  const tree = makeTree(m.parts.map((p) => p.name), m.joints);
  return tree.order.map((i) => ({ ...text(m.parts[i].name, tree.parent[i] < 0 ? null : m.parts[tree.parent[i]].name), parts: [m.parts[i].name] }));
}
