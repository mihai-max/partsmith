// Bundles the sandbox workers and writes sandbox.html with a policy that names the one allowed script by hash.
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const vendor = join(root, 'public/vendor');
rmSync(vendor, { recursive: true, force: true });
mkdirSync(join(vendor, 'sandbox'), { recursive: true });

const copy = (from, to) => {
  mkdirSync(join(vendor, to, '..'), { recursive: true });
  cpSync(join(root, 'node_modules', from), join(vendor, to));
};
// The LGPL part stays as separate, unmodified files that anyone can swap for their own build.
for (const f of ['dist/replicad_single.js', 'dist/replicad_single.wasm', 'LICENSE']) copy(`replicad-opencascadejs/${f}`, `replicad-opencascadejs/${f.replace('dist/', '')}`);
copy('manifold-3d/manifold.wasm', 'manifold-3d/manifold.wasm');
copy('@mujoco/mujoco/mujoco.wasm', 'mujoco/mujoco.wasm');

const only = process.argv.slice(2);
for (const name of ['kernel', 'analysis', 'motion']) {
  const entry = join(root, `src/sandbox/${name}.worker.ts`);
  if (!existsSync(entry) || (only.length && !only.includes(name))) continue;
  await build({
    root, configFile: false, logLevel: 'warn', publicDir: false,
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': '"file:///sandbox/worker.js"' },
    build: {
      outDir: join(vendor, 'sandbox'), emptyOutDir: false, minify: true, target: 'es2023', chunkSizeWarningLimit: 5000,
      lib: { entry, formats: ['iife'], name: 'w', fileName: () => `${name}.js` },
    },
  });
}

const frame = readFileSync(join(root, 'src/sandbox/frame.js'), 'utf8');
const hash = createHash('sha256').update(frame).digest('base64');
const policy = [
  "default-src 'none'",
  `script-src 'sha256-${hash}' 'unsafe-eval' 'wasm-unsafe-eval' blob:`,
  'worker-src blob:',
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
writeFileSync(
  join(root, 'public/sandbox.html'),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><title>Sandbox</title></head><body><script>${frame}</script></body></html>\n`,
);
console.log('sandbox ready');
