import { signal } from '@preact/signals';
import { LIMITS } from '../config';
import type { CheckInput, CheckResult } from '../core/checks';
import { bedOf } from '../core/printers';
import { model, project, revision } from './store';
import { Sandbox } from './sandbox-host';

const sandbox = new Sandbox('analysis');
let queue: Promise<unknown> = Promise.resolve();
/** One analysis at a time: a second worker would only make both slower. */
export function analyse<T>(method: string, input: unknown, progress?: (v: number) => void): Promise<T> {
  const run = queue.then(() => sandbox.call<T>(method, input, LIMITS.analysisMs, progress));
  queue = run.catch(() => {});
  return run;
}
export const stopAnalysis = () => sandbox.cancel();

export interface CheckSettings { minWall: number; minGap: number; overhangDeg: number }
export const checkSettings = signal<CheckSettings>({ minWall: 1.2, minGap: 0.2, overhangDeg: 45 });
export const checks = signal<{ key: string; result: CheckResult } | null>(null);
export const checking = signal(false);
export const checkError = signal('');

export const checkKey = () => `${project.value?.id}/${revision.value}/${project.value?.printer}/${JSON.stringify(checkSettings.value)}`;

export async function runCheck(): Promise<CheckResult> {
  const m = model.value;
  if (!m || !project.value) throw new Error('No model is open.');
  const key = checkKey();
  if (checks.value?.key === key) return checks.value.result;
  checking.value = true;
  checkError.value = '';
  try {
    const input: CheckInput = {
      parts: m.parts.map((p) => ({ name: p.name, process: p.process, positions: p.mesh.positions, indices: p.mesh.indices, faceOf: p.mesh.faceOf })),
      joints: m.joints, bed: bedOf(project.value.printer), ...checkSettings.value,
    };
    const result = await analyse<CheckResult>('check', input);
    if (key === checkKey()) checks.value = { key, result };
    return result;
  } catch (e) {
    checkError.value = (e as Error).message;
    throw e;
  } finally {
    checking.value = false;
  }
}
