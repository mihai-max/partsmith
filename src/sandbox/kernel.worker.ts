import initManifold from 'manifold-3d';
import * as replicad from 'replicad';
import { LIMITS } from '../config';
import { Kernel } from './kernel';
import { allocationGuard, capWasmMemory, dropNetworkApis, instantiate, serve } from './rpc';

serve(async ({ wasm, sources }) => {
  capWasmMemory(LIMITS.wasmHeapBytes);
  const url = (text: string) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  let memory: WebAssembly.Memory | undefined;
  const glue = await import(/* @vite-ignore */ url(sources.oc));
  const [oc, manifold] = await Promise.all([
    glue.default({
      instantiateWasm: instantiate(wasm.oc, (i) => (memory = Object.values(i.exports).find((x) => x instanceof WebAssembly.Memory) as WebAssembly.Memory)),
      print: () => {},
      printErr: () => {},
    }),
    (initManifold as any)({ instantiateWasm: instantiate(wasm.manifold), locateFile: (f: string) => f }),
  ]);
  manifold.setup();
  const kernel = new Kernel({
    replicad,
    oc,
    manifold,
    heapBytes: () => memory?.buffer.byteLength ?? 0,
    guard: allocationGuard(LIMITS.userAllocBytes),
    async loadModule(code) {
      const u = url(code);
      try {
        return await import(/* @vite-ignore */ u);
      } finally {
        URL.revokeObjectURL(u);
      }
    },
  });
  dropNetworkApis();
  return {
    assets: (a) => kernel.setAssets(a),
    evaluate: (a) => kernel.evaluate(a.code, a.values),
    fine: () => kernel.fineMeshes(),
    step: (a) => kernel.exportStep(a),
  };
});
