import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Kernel } from '../../src/sandbox/kernel';

const req = createRequire(import.meta.url);
let cached: Promise<Kernel> | undefined;
export let manifoldModule: any;

/** The same kernel the sandbox worker runs, loaded in Node. */
export function kernel(): Promise<Kernel> {
  return (cached ??= (async () => {
    const ocDir = join(dirname(req.resolve('replicad-opencascadejs/package.json')), 'dist');
    const initOc = (await import('replicad-opencascadejs')).default as any;
    const oc = await initOc({ wasmBinary: readFileSync(join(ocDir, 'replicad_single.wasm')), print: () => {}, printErr: () => {} });
    const initManifold = (await import('manifold-3d')).default as any;
    manifoldModule = await initManifold();
    manifoldModule.setup();
    let n = 0;
    return new Kernel({
      replicad: await import('replicad'),
      oc,
      manifold: manifoldModule,
      loadModule: (code) => import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(code + `\n//${n++}`).toString('base64')}`),
      heapBytes: () => 0,
    });
  })());
}

export async function build(code: string, values = {}) {
  const k = await kernel();
  const r = await k.evaluate(code, values);
  if (!r.ok) throw new Error(`${r.error.phase} ${r.error.line ?? ''}: ${r.error.message}`);
  return r.model;
}
