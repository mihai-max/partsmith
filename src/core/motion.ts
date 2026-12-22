import type { Joint, Vec3 } from '../shared/types';
import { isMove, makeTree, rigidGroups, type MoveJoint, type TreeJoint } from './kinematics';
import { bounds, massProperties } from './mesh';
import { boxes, gridFor, voxelise } from './voxel';

export interface MotionPart {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
  collision: 'auto' | 'hull' | 'boxes' | 'none';
  /** Effective density in g/cm3, infill included. */
  density: number;
}
export interface MotionInput {
  parts: MotionPart[];
  joints: Joint[];
  /** Parts that do not move at all. */
  held: string[];
  seconds: number;
  fps: number;
  gravity: boolean;
  floor: boolean;
  /** Motors by joint name: rpm for hinges, mm/s for slides. */
  drives: Record<string, number>;
  /** Start values by joint name: degrees or mm. */
  start: Record<string, number>;
  push?: { direction: Vec3; speed: number };
  drop: number;
  /** 0 turns off the small default friction in joints, for comparisons with theory. */
  damping?: number;
  stepMs?: number;
}
export interface Trace { joint: string; unit: '°' | 'mm'; values: Float32Array }
export interface MotionResult {
  fps: number;
  frames: number;
  /** frames x parts x 7: position in mm, quaternion w x y z. */
  poses: Float32Array;
  traces: Trace[];
  touches: { a: string; b: string; at: number }[];
  /** Largest turn of a free base away from upright, in degrees, at the end. */
  tilt: number;
  travel: Vec3;
  masses: number[];
  unstable: boolean;
}

const f = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(9)).toString() : '0');
const v3 = (v: ArrayLike<number>, s = 1) => `${f(v[0] * s)} ${f(v[1] * s)} ${f(v[2] * s)}`;
const MM = 1e-3;

export interface BuiltModel { xml: string; free: number[]; moves: MoveJoint[]; masses: number[] }

/** Writes the MuJoCo model. Lengths become metres, masses kilograms. Bodies are numbered, so no user text enters the XML. */
export function toMjcf(o: MotionInput, manifold: any, skipPairs: [number, number][] = []): BuiltModel {
  const names = o.parts.map((p) => p.name);
  const tree = makeTree(names, o.joints);
  const held = new Set(o.held.map((n) => names.indexOf(n)));
  const moves = o.joints.filter(isMove);
  const jid = (name: string) => `j${moves.findIndex((m) => m.name === name)}`;
  const lowest = Math.min(...o.parts.map((p) => bounds(p.positions).min[2]));
  const masses: number[] = [];
  const free: number[] = [];

  const geoms = o.parts.map((p) => {
    const mp = massProperties(p);
    const rho = p.density * 1e-6; // kg per mm3
    masses.push(Math.abs(mp.volume) * rho);
    const mass = Math.max(1e-7, Math.abs(mp.volume) * rho);
    const I = mp.inertia.map((x) => Math.abs(rho) * Math.sign(mp.volume || 1) * x * 1e-6);
    const least = Math.max(1e-13, (I[0] + I[1] + I[2]) * 1e-6);
    const inertial = `<inertial pos="${v3(mp.centroid, MM)}" mass="${f(mass)}" fullinertia="${[I[0] + least, I[1] + least, I[2] + least, I[3], I[4], I[5]].map(f).join(' ')}"/>`;
    if (p.collision === 'none') return { inertial, mesh: '', geom: '' };
    const { min, max } = bounds(p.positions);
    let hull: any = null;
    const pts: Vec3[] = [];
    const every = Math.max(1, Math.floor(p.positions.length / 3 / 20000));
    for (let i = 0; i < p.positions.length; i += 3 * every) pts.push([p.positions[i], p.positions[i + 1], p.positions[i + 2]]);
    try { hull = manifold.Manifold.hull(pts); } catch { /* flat or broken: use boxes */ }
    const solid = hull && !hull.isEmpty() ? Math.abs(mp.volume) / hull.volume() : 0;
    if (hull && (p.collision === 'hull' || (p.collision === 'auto' && solid > 0.8))) {
      const m = hull.getMesh();
      const vert: string[] = [];
      for (let i = 0; i < m.vertProperties.length; i += m.numProp) vert.push(v3([m.vertProperties[i], m.vertProperties[i + 1], m.vertProperties[i + 2]], MM));
      hull.delete();
      const i = masses.length - 1;
      return { inertial, mesh: `<mesh name="m${i}" vertex="${vert.join(' ')}"/>`, geom: `<geom type="mesh" mesh="m${i}"/>` };
    }
    hull?.delete();
    // Hollow and bent shapes: many small boxes. Coarsen until the count is reasonable.
    let list: ReturnType<typeof boxes> = [];
    for (let cells = 26; cells >= 8; cells -= 6) {
      const g = gridFor(min, max, Math.max(...max.map((x, k) => x - min[k])) / cells);
      list = boxes(voxelise(p, g, 4), g);
      if (list.length <= 260) break;
    }
    return { inertial, mesh: '', geom: list.map((b) => `<geom type="box" pos="${v3(b.c, MM)}" size="${v3(b.s, MM)}"/>`).join('') };
  });

  const joint = (j: MoveJoint) => {
    const k = j.type === 'hinge' ? 1 : MM;
    const range = j.range && j.range[1] - j.range[0] < 1e5 ? ` limited="true" range="${f(j.range[0] * k)} ${f(j.range[1] * k)}"` : '';
    return `<joint name="${jid(j.name)}" type="${j.type}" axis="${v3(j.axis)}" pos="${v3(j.origin, MM)}"${range}${j.friction ? ` frictionloss="${f(j.friction * MM)}"` : ''}/>`;
  };
  const body = (i: number): string => {
    const j = tree.carrier[i];
    const isFree = !j && !held.has(i);
    if (isFree) free.push(i);
    const kids = tree.parent.map((p, c) => (p === i ? body(c) : '')).join('');
    return `<body name="b${i}">${isFree ? `<freejoint name="f${i}"/>` : j && isMove(j) ? joint(j) : ''}${geoms[i].inertial}${geoms[i].geom}${kids}</body>`;
  };
  const world = tree.parent.map((p, i) => (p < 0 ? body(i) : '')).join('\n');

  // A joint that closes a loop pins two bodies together at a point (and along the axis for hinges).
  const at = (n: string) => names.indexOf(n);
  const loops = tree.loops.map((j: TreeJoint) => {
    const b = `body1="b${at(j.parent)}" body2="b${at(j.child)}"`;
    if (j.type === 'fixed') return `<weld ${b}/>`;
    if (j.type === 'slide') return '';
    const a2 = [0, 1, 2].map((k) => j.origin[k] + j.axis[k] * 10);
    return `<connect ${b} anchor="${v3(j.origin, MM)}"/><connect ${b} anchor="${v3(a2, MM)}"/>`;
  }).join('');
  const gears = o.joints.map((j) => {
    if (j.type !== 'gear') return '';
    const a = moves.find((m) => m.name === j.driver)!, b = moves.find((m) => m.name === j.driven)!;
    // Ratios are per degree or mm. MuJoCo works in radians and metres.
    const unit = (m: MoveJoint) => (m.type === 'hinge' ? Math.PI / 180 : MM);
    return `<joint joint1="${jid(j.driven)}" joint2="${jid(j.driver)}" polycoef="0 ${f((j.ratio * unit(b)) / unit(a))} 0 0 0" solref="0.002 1" solimp="0.99 0.999 0.0001"/>`;
  }).join('');

  const group = rigidGroups(names, o.joints);
  const skip = new Set<string>();
  const add = (a: number, b: number) => a !== b && skip.add(a < b ? `${a} ${b}` : `${b} ${a}`);
  const pairOff = (ga: number, gb: number) => group.forEach((x, a) => x === ga && group.forEach((y, b) => y === gb && add(a, b)));
  // Parts next to each other at a joint slide in their bearing. The joint keeps them apart, contacts would only jam it.
  for (const j of o.joints) {
    if (j.type === 'gear') {
      const a = moves.find((m) => m.name === j.driver)!, b = moves.find((m) => m.name === j.driven)!;
      pairOff(group[at(a.child)], group[at(b.child)]);
    } else if (isMove(j)) pairOff(group[at(j.parent)], group[at(j.child)]);
  }
  skipPairs.forEach(([a, b]) => add(a, b));
  const exclude = [...skip].map((s) => { const [a, b] = s.split(' '); return `<exclude body1="b${a}" body2="b${b}"/>`; }).join('');
  const motors = moves.map((m, i) => (o.drives[m.name] ? `<velocity name="a${i}" joint="j${i}" kv="1"/>` : '')).join('');

  const xml = `<mujoco><compiler angle="degree" autolimits="true" boundmass="1e-8" boundinertia="1e-14"/>
<option timestep="${f((o.stepMs ?? 1) / 1000)}" gravity="0 0 ${o.gravity ? -9.81 : 0}" integrator="implicitfast" cone="elliptic" impratio="5"/>
<size memory="64M"/>
<default><geom friction="0.6 0.001 0.00001" solref="0.004 1" solimp="0.95 0.99 0.0002" condim="4" density="0"/><joint armature="0" solreflimit="0.004 1"/></default>
<asset>${geoms.map((g) => g.mesh).join('')}</asset>
<worldbody>${o.floor ? `<geom type="plane" pos="0 0 ${f(lowest * MM)}" size="5 5 0.1"/>` : ''}
${world}</worldbody>
<contact>${exclude}</contact><equality>${loops}${gears}</equality><actuator>${motors}</actuator></mujoco>`;
  return { xml, free, moves, masses };
}

export function simulate(o: MotionInput, mj: any, manifold: any, progress: (v: number) => void = () => {}): MotionResult {
  const n = o.parts.length;
  const compile = (skip: [number, number][]) => {
    const built = toMjcf(o, manifold, skip);
    let model: any;
    try {
      model = mj.MjModel.from_xml_string(built.xml);
    } catch (e) {
      throw new Error(`The simulation could not be set up: ${String((e as Error)?.message ?? e).slice(0, 300)}`);
    }
    return { ...built, model, data: new mj.MjData(model) };
  };
  const bodyOf = (id: number) => id - 1;
  const contacts = (s: ReturnType<typeof compile>): { a: number; b: number; dist: number }[] => {
    const out: { a: number; b: number; dist: number }[] = [];
    const list = s.data.contact;
    const size = list.size();
    const geomBody = s.model.geom_bodyid;
    for (let i = 0; i < size; i++) {
      const c = list.get(i);
      out.push({ a: partAt(s, geomBody[c.geom1]), b: partAt(s, geomBody[c.geom2]), dist: c.dist });
      c.delete?.();
    }
    list.delete?.();
    return out;
  };
  // MuJoCo numbers bodies in tree order. Names map them back.
  let order: number[] = [];
  const partAt = (_s: unknown, id: number) => (id === 0 ? -1 : order[bodyOf(id)]);
  const mapBodies = (s: ReturnType<typeof compile>) => {
    order = [];
    const bodyType = mj.mjtObj.mjOBJ_BODY.value ?? mj.mjtObj.mjOBJ_BODY;
    for (let i = 0; i < n; i++) order[mj.mj_name2id(s.model, bodyType, `b${i}`) - 1] = i;
  };

  let sim = compile([]);
  mapBodies(sim);
  const setStart = (s: typeof sim) => {
    const jnt = s.model.jnt_qposadr;
    const jt = mj.mjtObj.mjOBJ_JOINT.value ?? mj.mjtObj.mjOBJ_JOINT;
    s.moves.forEach((m, i) => {
      const v = o.start[m.name];
      if (v) s.data.qpos[jnt[mj.mj_name2id(s.model, jt, `j${i}`)]] = v * (m.type === 'hinge' ? Math.PI / 180 : MM);
    });
    for (const i of s.free) s.data.qpos[jnt[mj.mj_name2id(s.model, jt, `f${i}`)] + 2] += o.drop * MM;
    mj.mj_forward(s.model, s.data);
  };
  setStart(sim);
  // The simplified shapes may overlap where the real parts do not. Such pairs start apart from each other's contacts.
  const deep = contacts(sim).filter((c) => c.a >= 0 && c.b >= 0 && c.dist < -0.0003);
  if (deep.length) {
    sim.data.delete();
    sim.model.delete();
    sim = compile(deep.map((c) => [c.a, c.b]));
    mapBodies(sim);
    setStart(sim);
  }
  const { model, data, moves, free } = sim;
  const jt = mj.mjtObj.mjOBJ_JOINT.value ?? mj.mjtObj.mjOBJ_JOINT, at = mj.mjtObj.mjOBJ_ACTUATOR.value ?? mj.mjtObj.mjOBJ_ACTUATOR;
  const ids = moves.map((_, i) => mj.mj_name2id(model, jt, `j${i}`));
  const qadr = ids.map((i) => model.jnt_qposadr[i]), dadr = ids.map((i) => model.jnt_dofadr[i]);
  const unit = moves.map((m) => (m.type === 'hinge' ? 180 / Math.PI : 1000));
  const M0 = model.dof_M0;
  moves.forEach((_, i) => { model.dof_damping[dadr[i]] = (o.damping ?? 0.3) * M0[dadr[i]]; });
  // Motors hold their speed under load. The implicit integrator keeps this stiff control stable.
  const motors = moves.flatMap((m, i) => {
    if (!o.drives[m.name]) return [];
    const a = mj.mj_name2id(model, at, `a${i}`);
    const kv = Math.max(1e-9, M0[dadr[i]] * 4000);
    model.actuator_gainprm[a * 10] = kv;
    model.actuator_biasprm[a * 10 + 2] = -kv;
    return [{ a, i, speed: m.type === 'hinge' ? (o.drives[m.name] * 2 * Math.PI) / 60 : o.drives[m.name] * MM, range: m.range?.map((r) => r / unit[i]), near: m.type === 'hinge' ? 0.004 : 1e-4 }];
  });

  const total = sim.masses.reduce((a, b) => a + b, 0);
  const dt = model.opt.timestep;
  const frames = Math.round(o.seconds * o.fps) + 1;
  const poses = new Float32Array(frames * n * 7);
  const traces: Trace[] = moves.map((m) => ({ joint: m.name, unit: m.type === 'hinge' ? '°' : 'mm', values: new Float32Array(frames) }));
  const touches = new Map<string, { a: string; b: string; at: number }>();
  let unstable = false, steps = 0;
  const pushTime = 0.1;
  for (let k = 0; k < frames; k++) {
    const until = k / o.fps;
    while (steps * dt < until - dt / 2) {
      for (const m of motors) {
        const q = data.qpos[qadr[m.i]];
        const stop = m.range && ((m.speed > 0 && q >= m.range[1] - m.near) || (m.speed < 0 && q <= m.range[0] + m.near));
        data.ctrl[m.a] = stop ? 0 : m.speed;
      }
      if (o.push && free.length) {
        const b = mj.mj_name2id(model, mj.mjtObj.mjOBJ_BODY.value ?? mj.mjtObj.mjOBJ_BODY, `b${free[0]}`);
        const on = data.time < pushTime ? (total * o.push.speed * MM) / pushTime : 0;
        for (let c = 0; c < 3; c++) data.xfrc_applied[b * 6 + c] = on * o.push.direction[c];
      }
      mj.mj_step(model, data);
      steps++;
    }
    for (let b = 1; b <= n; b++) {
      const i = order[b - 1], w = (k * n + i) * 7;
      for (let c = 0; c < 3; c++) poses[w + c] = data.xpos[b * 3 + c] * 1000;
      for (let c = 0; c < 4; c++) poses[w + 3 + c] = data.xquat[b * 4 + c];
      if (!Number.isFinite(poses[w]) || Math.abs(poses[w]) > 1e5) unstable = true;
    }
    traces.forEach((t, i) => (t.values[k] = data.qpos[qadr[i]] * unit[i]));
    if (unstable) break;
    if (k % 3 === 0) {
      for (const c of contacts(sim)) {
        if (c.a < 0 || c.b < 0 || c.dist > 0) continue;
        const [a, b] = c.a < c.b ? [c.a, c.b] : [c.b, c.a];
        const key = `${a} ${b}`;
        if (!touches.has(key)) touches.set(key, { a: o.parts[a].name, b: o.parts[b].name, at: until });
      }
      progress(k / frames);
    }
  }
  let tilt = 0;
  const travel: Vec3 = [0, 0, 0];
  if (free.length && !unstable) {
    const w = ((frames - 1) * n + free[0]) * 7;
    const [qx, qy] = [poses[w + 4], poses[w + 5]];
    tilt = (Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (qx * qx + qy * qy)))) * 180) / Math.PI;
    for (let c = 0; c < 3; c++) travel[c] = poses[w + c] - poses[free[0] * 7 + c];
  }
  data.delete();
  model.delete();
  return { fps: o.fps, frames, poses, traces, touches: [...touches.values()], tilt, travel, masses: sim.masses.map((m) => m * 1000), unstable };
}
