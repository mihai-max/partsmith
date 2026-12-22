/** Page side of the sandbox: one iframe with an opaque origin per kind of work. */
export type SandboxKind = 'kernel' | 'analysis' | 'motion';

const FILES: Record<SandboxKind, { wasm: Record<string, string>; sources: Record<string, string> }> = {
  kernel: {
    wasm: { oc: 'vendor/replicad-opencascadejs/replicad_single.wasm', manifold: 'vendor/manifold-3d/manifold.wasm' },
    sources: { oc: 'vendor/replicad-opencascadejs/replicad_single.js' },
  },
  analysis: { wasm: { manifold: 'vendor/manifold-3d/manifold.wasm' }, sources: {} },
  motion: { wasm: { mujoco: 'vendor/mujoco/mujoco.wasm', manifold: 'vendor/manifold-3d/manifold.wasm' }, sources: {} },
};

export class SandboxTimeout extends Error {}
export class SandboxCrash extends Error {}

interface Pending {
  resolve(v: any): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
  progress?: (v: number) => void;
}

async function get(path: string, kind: 'text' | 'arrayBuffer'): Promise<any> {
  const r = await fetch(new URL(path, document.baseURI));
  if (!r.ok) throw new Error(`Could not load ${path} (${r.status}).`);
  return r[kind]();
}

export class Sandbox {
  private frame?: HTMLIFrameElement;
  private frameReady?: Promise<void>;
  private port?: MessagePort;
  private workerReady?: Promise<void>;
  private pending = new Map<number, Pending>();
  private seq = 0;
  private spawnId = 0;
  private onCrash?: (e: Error) => void;
  /** Counts workers started, so callers can tell when worker state was lost. */
  generation = 0;

  constructor(readonly kind: SandboxKind) {}

  /** Loads the frame and a worker ahead of time. */
  warm(): Promise<void> {
    return (this.workerReady ??= this.spawn());
  }

  private openFrame(): Promise<void> {
    return (this.frameReady ??= (async () => {
      const f = FILES[this.kind];
      const wasmKeys = Object.keys(f.wasm), srcKeys = Object.keys(f.sources);
      const [entry, ...rest] = await Promise.all([
        get(`vendor/sandbox/${this.kind}.js`, 'text'),
        ...wasmKeys.map((k) => get(f.wasm[k], 'arrayBuffer')),
        ...srcKeys.map((k) => get(f.sources[k], 'text')),
      ]);
      const wasm = Object.fromEntries(wasmKeys.map((k, i) => [k, rest[i]]));
      const sources = Object.fromEntries(srcKeys.map((k, i) => [k, rest[wasmKeys.length + i]]));
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('aria-hidden', 'true');
      frame.tabIndex = -1;
      frame.className = 'sandbox-frame';
      frame.src = new URL('sandbox.html', document.baseURI).href;
      this.frame = frame;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('The sandbox did not start.')), 60_000);
        const listen = (e: MessageEvent) => {
          if (e.source !== frame.contentWindow) return;
          const m = e.data;
          if (m?.type === 'ready') frame.contentWindow!.postMessage({ type: 'load', entry, wasm, sources }, '*', Object.values(wasm) as ArrayBuffer[]);
          else if (m?.type === 'loaded') {
            clearTimeout(timer);
            resolve();
          } else if (m?.type === 'failed') {
            clearTimeout(timer);
            reject(new Error(`The sandbox could not start: ${String(m.message).slice(0, 300)}`));
          } else if (m?.type === 'crash' && m.id === this.spawnId) this.fail(new SandboxCrash(String(m.message).slice(0, 500)));
        };
        window.addEventListener('message', listen);
        document.body.append(frame);
      });
    })().catch((e) => {
      this.frame?.remove();
      this.frameReady = undefined;
      throw e;
    }));
  }

  private async spawn(): Promise<void> {
    await this.openFrame();
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.generation++;
    const id = ++this.spawnId;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new SandboxCrash('The sandbox worker did not start.')), 60_000);
      this.onCrash = (e) => {
        clearTimeout(timer);
        reject(e);
      };
      port1.onmessage = (e) => {
        const m = e.data;
        if (m?.type === 'up') {
          clearTimeout(timer);
          this.onCrash = undefined;
          resolve();
        } else if (m?.type === 'boot-failed') {
          clearTimeout(timer);
          reject(new SandboxCrash(String(m.message).slice(0, 500)));
        } else this.receive(m, port1);
      };
      this.frame!.contentWindow!.postMessage({ type: 'spawn', id }, '*', [port2]);
    });
  }

  private receive(m: any, port: MessagePort): void {
    if (port !== this.port) return;
    const p = this.pending.get(m?.id);
    // A worker that talks without being asked has been tampered with.
    if (!p) return this.fail(new SandboxCrash('The sandbox sent an unexpected message and was stopped.'));
    if (m.type === 'progress') return p.progress?.(Math.min(1, Math.max(0, Number(m.value) || 0)));
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.type === 'result') p.resolve(m.value);
    else p.reject(new Error(typeof m.message === 'string' ? m.message.slice(0, 2000) : 'Unknown sandbox error'));
  }

  private fail(e: Error): void {
    this.reset();
    this.onCrash?.(e);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(e);
    }
    this.pending.clear();
  }

  /** Throws the worker away with all its state. The next call starts a clean one. */
  reset(): void {
    this.port?.close();
    this.port = undefined;
    this.workerReady = undefined;
    this.frame?.contentWindow?.postMessage({ type: 'stop' }, '*');
  }

  async call<T = unknown>(method: string, args: unknown, timeoutMs: number, progress?: (v: number) => void): Promise<T> {
    await this.warm().catch((e) => {
      this.workerReady = undefined;
      throw e;
    });
    return new Promise<T>((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => this.fail(new SandboxTimeout(`Stopped after ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs);
      this.pending.set(id, { resolve, reject, timer, progress });
      this.port!.postMessage({ id, method, args });
    });
  }

  /** Stops the work in progress on request of the user. */
  cancel(): void {
    this.fail(new SandboxCrash('Stopped.'));
  }
}
