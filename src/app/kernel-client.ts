import { LIMITS } from '../config';
import type { AssetRef, EvalOutcome, ParamValue } from '../shared/types';
import { checkBytes, checkError, checkModel, checkSimpleMeshes } from '../shared/validate';
import { Sandbox, SandboxCrash, SandboxTimeout } from './sandbox-host';

/** Talks to the geometry sandbox and keeps projects apart from each other. */
export class KernelClient {
  readonly sandbox = new Sandbox('kernel');
  private scope = '';
  private loaded = { generation: -1, assets: '' };
  private last?: { code: string; values: Record<string, ParamValue>; assets: AssetRef[] };
  private queue: Promise<unknown> = Promise.resolve();

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  evaluate(scope: string, code: string, values: Record<string, ParamValue>, assets: AssetRef[]): Promise<EvalOutcome> {
    return this.exclusive(async () => {
      // Code of one project must never run in a worker that code of another project has touched.
      if (scope !== this.scope) this.sandbox.reset();
      this.scope = scope;
      return this.run(code, values, assets);
    });
  }

  private async run(code: string, values: Record<string, ParamValue>, assets: AssetRef[]): Promise<EvalOutcome> {
    try {
      await this.sandbox.warm();
      const key = assets.map((a) => `${a.name}:${a.bytes.length}`).join('|');
      if (this.loaded.generation !== this.sandbox.generation || this.loaded.assets !== key) {
        await this.sandbox.call('assets', assets, LIMITS.importMs);
        this.loaded = { generation: this.sandbox.generation, assets: key };
      }
      const raw: any = await this.sandbox.call('evaluate', { code, values }, LIMITS.evaluateMs);
      if (raw?.ok !== true) return { ok: false, error: checkError(raw?.error) };
      const model = checkModel(raw.model);
      this.last = { code, values, assets };
      if (model.heapBytes > LIMITS.recycleHeapBytes) this.sandbox.reset();
      return { ok: true, model };
    } catch (e) {
      const message = (e as Error).message;
      if (e instanceof SandboxTimeout) return { ok: false, error: { phase: 'timeout', message: `The model code ran for more than ${LIMITS.evaluateMs / 1000} seconds and was stopped. Look for an endless loop or far too many boolean operations.` } };
      if (e instanceof SandboxCrash) return { ok: false, error: { phase: 'memory', message: `The sandbox stopped: ${message}` } };
      return { ok: false, error: { phase: 'internal', message } };
    }
  }

  /** The shapes live in the worker. If it was replaced since the last run, build them again first. */
  private async ensureShapes(): Promise<void> {
    if (!this.last) throw new Error('There is no model to export.');
    if (this.loaded.generation === this.sandbox.generation) {
      await this.sandbox.warm();
      if (this.loaded.generation === this.sandbox.generation) return;
    }
    const r = await this.run(this.last.code, this.last.values, this.last.assets);
    if (!r.ok) throw new Error(r.error.message);
  }

  fineMeshes() {
    return this.exclusive(async () => {
      await this.ensureShapes();
      return checkSimpleMeshes(await this.sandbox.call('fine', null, LIMITS.evaluateMs * 2));
    });
  }

  exportStep(parts: number[]): Promise<{ bytes: Uint8Array; faceted: string[] }> {
    return this.exclusive(async () => {
      await this.ensureShapes();
      const r: any = await this.sandbox.call('step', parts, LIMITS.evaluateMs * 2);
      return { bytes: checkBytes(r?.bytes), faceted: Array.isArray(r?.faceted) ? r.faceted.map((s: unknown) => String(s).slice(0, 80)) : [] };
    });
  }
}
