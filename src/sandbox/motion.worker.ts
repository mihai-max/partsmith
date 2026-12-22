import loadMujoco from '@mujoco/mujoco';
import initManifold from 'manifold-3d';
import { LIMITS } from '../config';
import { simulate } from '../core/motion';
import { capWasmMemory, dropNetworkApis, instantiate, serve } from './rpc';

serve(async ({ wasm }) => {
  capWasmMemory(LIMITS.wasmHeapBytes);
  const quiet = { print: () => {}, printErr: () => {} };
  const [mj, manifold] = await Promise.all([
    (loadMujoco as any)({ instantiateWasm: instantiate(wasm.mujoco), locateFile: (f: string) => f, ...quiet }),
    (initManifold as any)({ instantiateWasm: instantiate(wasm.manifold), locateFile: (f: string) => f }),
  ]);
  manifold.setup();
  dropNetworkApis();
  return { simulate: (a, progress) => simulate(a, mj, manifold, progress) };
});
