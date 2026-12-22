import { computed, effect, signal } from '@preact/signals';
import { LIMITS } from '../config';
import type { CheckInput, CheckResult } from '../core/checks';
import { bedOf } from '../core/printers';
import { busy, model, project, revision, screen } from './store';
import { Sandbox } from './sandbox-host';

const sandbox = new Sandbox('analysis');
let queue: Promise<unknown> = Promise.resolve();
let inSandbox = '';
/** One analysis at a time: a second worker would only make both slower. */
export function analyse<T>(method: string, input: unknown, progress?: (v: number) => void): Promise<T> {
  if (method !== 'check') stepAside();
  const run = queue.then(() => sandbox.call<T>((inSandbox = method), input, LIMITS.analysisMs, progress).finally(() => (inSandbox = '')));
  queue = run.catch(() => {});
  return run;
}
export const stopAnalysis = () => sandbox.cancel();

const waitedFor = signal(0);
/** Runs a long job that somebody waits for. The check in the background steps aside until it is done. */
export async function ahead<T>(job: () => Promise<T>): Promise<T> {
  waitedFor.value++;
  stepAside();
  try {
    return await job();
  } finally {
    waitedFor.value--;
  }
}

export interface CheckSettings { minWall: number; minGap: number; overhangDeg: number }
export const checkSettings = signal<CheckSettings>({ minWall: 1.2, minGap: 0.2, overhangDeg: 45 });
export const checks = signal<{ key: string; result: CheckResult } | null>(null);
export const checking = signal(false);
export const checkError = signal('');

export const checkKey = () => `${project.value?.id}/${revision.value}/${project.value?.printer}/${JSON.stringify(checkSettings.value)}`;

let current: { key: string; background: boolean; run: Promise<CheckResult> } | undefined;
const again = signal(0);
/** Stops a check that nobody asked for. It starts again by itself later. */
function stepAside(): void {
  if (!current?.background || inSandbox !== 'check') return;
  current = undefined;
  sandbox.cancel();
  again.value++;
}

export function runCheck(background = false): Promise<CheckResult> {
  const m = model.value;
  if (!m || !project.value) return Promise.reject(new Error('No model is open.'));
  const key = checkKey();
  if (checks.value?.key === key) return Promise.resolve(checks.value.result);
  if (current?.key === key) {
    current.background &&= background;
    return current.run;
  }
  if (!background) stepAside();
  checking.value = true;
  checkError.value = '';
  const input: CheckInput = {
    parts: m.parts.map((p) => ({ name: p.name, process: p.process, positions: p.mesh.positions, indices: p.mesh.indices, faceOf: p.mesh.faceOf })),
    joints: m.joints, bed: bedOf(project.value.printer), ...checkSettings.value,
  };
  const job: NonNullable<typeof current> = { key, background, run: Promise.resolve().then(() => analyse<CheckResult>('check', input)) };
  current = job;
  job.run = job.run.then((result) => {
    if (key === checkKey()) checks.value = { key, result };
    return result;
  }, (e) => {
    if (current === job) checkError.value = (e as Error).message;
    throw e;
  }).finally(() => {
    if (current === job) current = undefined;
    checking.value = !!current;
  });
  return job.run;
}

// The rail shows the number of problems, so a new model is checked soon after it was built, also while the tool is closed.
const wanted = computed(() => (screen.value === 'work' && model.value && !busy.value && !waitedFor.value ? checkKey() : ''));
effect(() => {
  void again.value;
  const key = wanted.value;
  if (!key) return;
  const id = setTimeout(() => runCheck(true).catch(() => {}), 1200);
  return () => clearTimeout(id);
});
// Results of another project must not count for this one.
const openId = computed(() => project.value?.id);
effect(() => { void openId.value; checks.value = null; });

export type Level = 'ok' | 'warn' | 'bad';
type On = { part: number; name: string };
/** One line of the print check. Pairs carry two part names, everything else belongs to one part. */
export type Finding = { level: Level } & (
  | { kind: 'open'; edges: number } & On
  | { kind: 'closed' } & On
  | { kind: 'wall' | 'thin'; min: number; faces: number[] } & On
  | { kind: 'fits' | 'tooBig'; size: number[] } & On
  | { kind: 'noSupport' | 'support'; area: number; faces: number[] } & On
  | { kind: 'overlap'; a: string; b: string; volume: number }
  | { kind: 'tight' | 'touch'; a: string; b: string; gap: number }
  | { kind: 'hits'; a: string; b: string; joint: string; at: number }
  | { kind: 'noOverlap' | 'sweepOk' }
  | { kind: 'play'; gap: number }
);

/** Everything the check found, the worst first. */
export function findings(r: CheckResult, s: CheckSettings = checkSettings.value): Finding[] {
  const out: Finding[] = [];
  const over = r.pairs.filter((x) => x.overlap > 0.5), moving = r.pairs.filter((x) => x.moving);
  const close = moving.filter((x) => x.overlap <= 0.5 && x.gap < s.minGap - 0.005);
  for (const x of over) out.push({ level: 'bad', kind: 'overlap', a: x.a, b: x.b, volume: x.overlap });
  for (const h of r.sweep) out.push({ level: 'bad', kind: 'hits', a: h.a, b: h.b, joint: h.joint, at: h.at });
  for (const x of close) out.push({ level: 'warn', kind: x.gap < 0.005 ? 'touch' : 'tight', a: x.a, b: x.b, gap: x.gap });
  if (r.parts.length > 1) {
    if (!over.length) out.push({ level: 'ok', kind: 'noOverlap' });
    if (!close.length && moving.length) out.push({ level: 'ok', kind: 'play', gap: Math.min(...moving.map((x) => x.gap)) });
    if (r.swept.length && !r.sweep.length) out.push({ level: 'ok', kind: 'sweepOk' });
  }
  r.parts.forEach((c, part) => {
    if (c.process !== 'print') return;
    const on = { part, name: c.name }, o = c.best;
    out.push(c.closed ? { level: 'ok', kind: 'closed', ...on } : { level: 'bad', kind: 'open', edges: c.openEdges, ...on });
    if (c.wall) {
      const thin = c.wall.min < s.minWall - 0.01 && c.wall.share > 0.0005;
      out.push({ level: thin ? (c.wall.share > 0.02 ? 'bad' : 'warn') : 'ok', kind: thin ? 'thin' : 'wall', min: c.wall.min, faces: c.wall.faces, ...on });
    }
    out.push({ level: o.fits ? 'ok' : 'bad', kind: o.fits ? 'fits' : 'tooBig', size: o.size, ...on });
    out.push({ level: o.overhang < 5 ? 'ok' : 'warn', kind: o.overhang < 5 ? 'noSupport' : 'support', area: o.overhang, faces: c.overhangFaces, ...on });
  });
  const rank = { bad: 0, warn: 1, ok: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}
/** The number on the rail: the same problems that the tool lists. */
export const problemCount = (): number => (checks.value ? findings(checks.value.result).filter((f) => f.level === 'bad').length : 0);
