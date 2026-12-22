/** Worker side of the message protocol. */
export interface Boot {
  wasm: Record<string, WebAssembly.Module>;
  sources: Record<string, string>;
}
type Handlers = Record<string, (args: any, progress: (value: number) => void) => unknown>;

export function serve(start: (boot: Boot) => Promise<Handlers>): void {
  const post = MessagePort.prototype.postMessage;
  self.addEventListener(
    'message',
    async (e: MessageEvent) => {
      const { port, wasm, sources } = e.data as Boot & { port: MessagePort };
      const send = (m: unknown, t: Transferable[] = []) => (post as (this: MessagePort, m: unknown, t: Transferable[]) => void).call(port, m, t);
      let handlers: Handlers;
      try {
        handlers = await start({ wasm, sources });
      } catch (err) {
        send({ type: 'boot-failed', message: String((err as Error)?.stack ?? err).slice(0, 2000) });
        return;
      }
      port.onmessage = async (ev: MessageEvent) => {
        const { id, method, args } = ev.data;
        try {
          const value = await handlers[method](args, (v) => send({ type: 'progress', id, value: v }));
          send({ type: 'result', id, value }, transferables(value));
        } catch (err) {
          send({ type: 'error', id, message: String((err as Error)?.message ?? err).slice(0, 2000) });
        }
      };
      send({ type: 'up' });
    },
    { once: true },
  );
}

function transferables(v: unknown, out = new Set<ArrayBuffer>(), depth = 0): ArrayBuffer[] {
  if (v && typeof v === 'object' && depth < 8) {
    if (ArrayBuffer.isView(v)) {
      if (v.buffer instanceof ArrayBuffer && v.byteLength === v.buffer.byteLength) out.add(v.buffer);
    } else for (const x of Object.values(v)) transferables(x, out, depth + 1);
  }
  return [...out];
}

export const instantiate = (mod: WebAssembly.Module, after?: (i: WebAssembly.Instance) => void) =>
  (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) => {
    WebAssembly.instantiate(mod, imports).then((i) => {
      after?.(i);
      done(i, mod);
    });
    return {};
  };

/** Belt and braces: the policy already blocks these, model code should not even find them. */
export function dropNetworkApis(): void {
  const g = self as any;
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'EventSource', 'WebTransport', 'importScripts', 'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'Notification']) {
    try {
      Object.defineProperty(g, name, { value: undefined, configurable: false, writable: false });
    } catch { /* not present here */ }
  }
}

/** Hard ceiling for WASM memory. The runtime then reports a normal out-of-memory error. */
export function capWasmMemory(limit: number): void {
  const grow = WebAssembly.Memory.prototype.grow;
  Object.defineProperty(WebAssembly.Memory.prototype, 'grow', {
    configurable: false,
    writable: false,
    value(this: WebAssembly.Memory, pages: number) {
      if (this.buffer.byteLength + pages * 65536 > limit) throw new RangeError('Memory limit reached.');
      return grow.call(this, pages);
    },
  });
}

/**
 * Counts what model code allocates through buffers and stops it at the limit.
 * This is a guard against accidents and simple abuse; the time limit and the browser's
 * own heap limit for workers are the backstop.
 */
export function allocationGuard(limit: number): (on: boolean) => void {
  let on = false;
  let used = 0;
  const names = ['ArrayBuffer', 'Uint8Array', 'Uint8ClampedArray', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array'];
  for (const name of names) {
    const C = (self as any)[name];
    const size = C.BYTES_PER_ELEMENT ?? 1;
    const guarded: any = new Proxy(C, {
      construct(target: any, args: any[], nt: any): any {
        if (on) {
          const a = args[0];
          const n = a === null || typeof a !== 'object' ? (Number(a) || 0) * size : !(a instanceof ArrayBufferReal) ? (Number(a.length ?? a.byteLength) || 0) * size : 0;
          // A negative length is legal, gives an empty array and must not lower the count.
          if ((used += Math.max(0, n)) > limit) throw new RangeError('The model code uses too much memory.');
        }
        return Reflect.construct(target, args, nt === guarded ? target : nt);
      },
    });
    C.prototype.constructor = guarded;
    (self as any)[name] = guarded;
  }
  return (v) => {
    on = v;
    if (v) used = 0;
  };
}
const ArrayBufferReal = ArrayBuffer;
