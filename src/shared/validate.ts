import { LIMITS } from '../config';
import type { AssemblyStep, Joint, LoadCaseSpec, MeshData, ModelData, ModelError, ParamDef, PartData, Purchase, Vec3 } from './types';

/**
 * Everything that comes out of the sandbox is rebuilt here field by field.
 * Model code can replace any function in its worker, so nothing it sends is taken on trust.
 */
class Bad extends Error {}
const bad = (what: string): never => { throw new Bad(`The sandbox returned an invalid ${what}.`); };

const str = (v: unknown, max: number, what: string): string => (typeof v === 'string' ? v.slice(0, max) : bad(what));
const num = (v: unknown, what: string, lo = -1e9, hi = 1e9): number => (typeof v === 'number' && v >= lo && v <= hi ? v : bad(what));
const vec = (v: unknown, what: string): Vec3 => (Array.isArray(v) && v.length === 3 ? [num(v[0], what), num(v[1], what), num(v[2], what)] : bad(what));
const list = (v: unknown, max: number, what: string): any[] => (Array.isArray(v) && v.length <= max ? v : bad(what));
const oneOf = <T extends string>(v: unknown, o: readonly T[], what: string): T => (o.includes(v as T) ? (v as T) : bad(what));
// The type check matters: test() alone would also accept ['#ffffff'].
const color = (v: unknown): string => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : bad('colour'));

function floats(v: unknown, what: string, multiple: number): Float32Array {
  if (!(v instanceof Float32Array) || v.length % multiple) return bad(what);
  for (let i = 0; i < v.length; i++) if (!(Math.abs(v[i]) < 1e7)) bad(what);
  return v;
}
function uints(v: unknown, what: string, below: number): Uint32Array {
  if (!(v instanceof Uint32Array)) return bad(what);
  for (let i = 0; i < v.length; i++) if (v[i] >= below) bad(what);
  return v;
}

export function checkMesh(m: any): MeshData {
  const positions = floats(m?.positions, 'mesh', 3);
  const normals = floats(m.normals, 'mesh', 3);
  if (normals.length !== positions.length) bad('mesh');
  const indices = uints(m.indices, 'mesh', positions.length / 3);
  if (indices.length % 3) bad('mesh');
  const faceOf = uints(m.faceOf, 'mesh', 10_000_000);
  if (faceOf.length !== indices.length / 3) bad('mesh');
  return { positions, normals, indices, faceOf, edges: floats(m.edges, 'mesh', 6) };
}

export function checkModel(raw: any): ModelData {
  if (!raw || typeof raw !== 'object') bad('model');
  let triangles = 0;
  const names = new Set<string>();
  const parts: PartData[] = list(raw.parts, LIMITS.parts, 'part list').map((p) => {
    const mesh = checkMesh(p.mesh);
    if ((triangles += mesh.indices.length / 3) > LIMITS.triangles) throw new Bad('The model has too many triangles.');
    const name = str(p.name, 80, 'part name');
    if (!name || names.has(name)) bad('part name');
    names.add(name);
    return {
      name, mesh,
      color: color(p.color),
      process: oneOf(p.process, ['print', 'cut', 'buy'] as const, 'process'),
      material: str(p.material, 60, 'material'), note: str(p.note, 1000, 'note'),
      kind: oneOf(p.kind, ['solid', 'mesh'] as const, 'kind'),
      collision: oneOf(p.collision, ['auto', 'hull', 'boxes', 'none'] as const, 'collision'),
      volume: num(p.volume, 'volume', 0, 1e15), area: num(p.area, 'area', 0, 1e15),
      min: vec(p.min, 'bounds'), max: vec(p.max, 'bounds'), faceCount: num(p.faceCount, 'face count', 0, 1e7),
    };
  });
  if (!parts.length) bad('part list');
  const ref = (v: unknown): string => (names.has(v as string) ? (v as string) : bad('part reference'));
  const joints: Joint[] = list(raw.joints, 200, 'joint list').map((j): Joint => {
    const name = str(j.name, 80, 'joint name');
    if (j.type === 'gear') return { type: 'gear', name, driver: str(j.driver, 80, 'gear'), driven: str(j.driven, 80, 'gear'), ratio: num(j.ratio, 'gear ratio', -1e4, 1e4) };
    if (j.type === 'fixed') return { type: 'fixed', name, parent: ref(j.parent), child: ref(j.child) };
    return {
      type: oneOf(j.type, ['hinge', 'slide'] as const, 'joint'), name, parent: ref(j.parent), child: ref(j.child),
      origin: vec(j.origin, 'joint'), axis: vec(j.axis, 'joint'),
      range: j.range === undefined ? undefined : [num(j.range?.[0], 'joint range', -1e6, 1e6), num(j.range?.[1], 'joint range', -1e6, 1e6)],
      speed: j.speed === undefined ? undefined : num(j.speed, 'joint speed', -1e5, 1e5),
      friction: j.friction === undefined ? undefined : num(j.friction, 'joint friction', 0, 1e5),
    };
  });
  const steps: AssemblyStep[] = list(raw.steps, 100, 'step list').map((s) => ({
    title: str(s.title, 120, 'step'), text: str(s.text, 2000, 'step'), parts: list(s.parts, LIMITS.parts, 'step').map(ref),
    from: s.from === undefined ? undefined : vec(s.from, 'step'),
  }));
  const buy: Purchase[] = list(raw.buy, 100, 'shopping list').map((b) => ({ name: str(b.name, 120, 'item'), qty: num(b.qty, 'item', 1, 1e5), note: str(b.note, 400, 'item') }));
  const l = raw.loadCase;
  const loadCase: LoadCaseSpec | undefined = l === undefined ? undefined : {
    part: ref(l.part), force: vec(l.force, 'load'),
    fixedNear: list(l.fixedNear, 50, 'load').map((v) => vec(v, 'load')), loadedNear: list(l.loadedNear, 50, 'load').map((v) => vec(v, 'load')),
  };
  return {
    params: checkParams(raw.params), parts, joints, steps, buy, loadCase,
    ground: list(raw.ground, LIMITS.parts, 'ground list').map(ref),
    warnings: list(raw.warnings, 500, 'warning').map((w) => str(w, 400, 'warning')),
    heapBytes: num(raw.heapBytes, 'heap size', 0, 1e11), buildMs: num(raw.buildMs, 'time', 0, 1e9),
  };
}

function checkParams(raw: unknown): ParamDef[] {
  return list(raw, 100, 'parameter list').map((p) => {
    const base = { key: str(p.key, 80, 'parameter'), label: str(p.label, 80, 'parameter'), group: p.group === undefined ? undefined : str(p.group, 60, 'parameter') };
    if (p.type === 'boolean') return { ...base, type: 'boolean', value: p.value === true };
    if (p.type === 'choice') return { ...base, type: 'choice', value: str(p.value, 80, 'parameter'), options: list(p.options, 50, 'parameter').map((o) => str(o, 80, 'parameter')) };
    if (p.type !== 'number') bad('parameter');
    return { ...base, type: 'number', value: num(p.value, 'parameter'), min: num(p.min, 'parameter'), max: num(p.max, 'parameter'), step: num(p.step, 'parameter', 1e-6, 1e9), unit: str(p.unit, 12, 'parameter') };
  });
}

export function checkError(raw: any): ModelError {
  return {
    message: typeof raw?.message === 'string' ? raw.message.slice(0, 2000) : 'Unknown error',
    phase: (['syntax', 'params', 'build', 'result', 'kernel', 'timeout', 'memory', 'internal'] as const).find((p) => p === raw?.phase) ?? 'internal',
    line: Number.isInteger(raw?.line) && raw.line > 0 ? raw.line : undefined,
    column: Number.isInteger(raw?.column) && raw.column > 0 ? raw.column : undefined,
  };
}

export function checkSimpleMeshes(raw: unknown): { name: string; color: string; mesh: { positions: Float32Array; indices: Uint32Array } }[] {
  return list(raw, LIMITS.parts, 'mesh list').map((p) => {
    const positions = floats(p?.mesh?.positions, 'mesh', 3);
    return { name: str(p.name, 80, 'part name'), color: color(p.color), mesh: { positions, indices: uints(p.mesh.indices, 'mesh', positions.length / 3) } };
  });
}

export function checkBytes(raw: unknown): Uint8Array {
  return raw instanceof Uint8Array ? raw : bad('file');
}
