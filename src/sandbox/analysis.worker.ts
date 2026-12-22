import initManifold from 'manifold-3d';
import { LIMITS } from '../config';
import { runChecks } from '../core/checks';
import { solve } from '../core/fea';
import { flatOutline } from '../core/templates';
import { capWasmMemory, dropNetworkApis, instantiate, serve } from './rpc';

serve(async ({ wasm }) => {
  capWasmMemory(LIMITS.wasmHeapBytes);
  const manifold: any = await (initManifold as any)({ instantiateWasm: instantiate(wasm.manifold), locateFile: (f: string) => f });
  manifold.setup();
  dropNetworkApis();
  return {
    check: (a, progress) => runChecks(a, manifold, progress),
    stress: (a, progress) => solve(a, progress),
    outline: (a) => flatOutline(a, manifold),
  };
});
