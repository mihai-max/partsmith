export type Vec3 = [number, number, number];

export type ParamValue = number | boolean | string;

export interface ParamDef {
  key: string;
  label: string;
  type: 'number' | 'boolean' | 'choice';
  value: ParamValue;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  group?: string;
  options?: string[];
}

export type Process = 'print' | 'cut' | 'buy';

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Face index of the B-rep (or of a detected flat region) for every triangle. */
  faceOf: Uint32Array;
  /** Feature edges as line segments: x1 y1 z1 x2 y2 z2 ... */
  edges: Float32Array;
}

export interface PartData {
  name: string;
  color: string;
  process: Process;
  material: string;
  note: string;
  kind: 'solid' | 'mesh';
  collision: 'auto' | 'hull' | 'boxes' | 'none';
  /** mm3 and mm2; exact for solids, from the triangles for meshes. */
  volume: number;
  area: number;
  min: Vec3;
  max: Vec3;
  faceCount: number;
  mesh: MeshData;
}

export type Joint =
  | {
      type: 'hinge' | 'slide';
      name: string;
      parent: string;
      child: string;
      origin: Vec3;
      axis: Vec3;
      /** Degrees for hinges, millimetres for slides. */
      range?: [number, number];
      /** Default motor speed: rpm for hinges, mm/s for slides. */
      speed?: number;
      friction?: number;
    }
  | { type: 'fixed'; name: string; parent: string; child: string }
  | { type: 'gear'; name: string; driver: string; driven: string; ratio: number };

export interface AssemblyStep {
  title: string;
  text: string;
  parts: string[];
  from?: Vec3;
}

export interface Purchase {
  name: string;
  qty: number;
  note: string;
}

export interface LoadCaseSpec {
  part: string;
  /** A point on or near the face, in model coordinates. */
  fixedNear: Vec3[];
  loadedNear: Vec3[];
  force: Vec3;
}

export interface ModelData {
  params: ParamDef[];
  parts: PartData[];
  joints: Joint[];
  steps: AssemblyStep[];
  buy: Purchase[];
  ground: string[];
  loadCase?: LoadCaseSpec;
  warnings: string[];
  /** Kernel heap after the run, used to decide when to recycle the worker. */
  heapBytes: number;
  buildMs: number;
}

export interface AssetRef {
  name: string;
  bytes: Uint8Array;
}

export interface ModelError {
  message: string;
  line?: number;
  column?: number;
  phase: 'syntax' | 'params' | 'build' | 'result' | 'kernel' | 'timeout' | 'memory' | 'internal';
}

export type EvalOutcome = { ok: true; model: ModelData } | { ok: false; error: ModelError };
