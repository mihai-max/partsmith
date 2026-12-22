import { defineConfig } from 'vite';

/** Bundles the server with its few dependencies into one file, so the container needs no node_modules. */
export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true },
  build: { ssr: 'server/index.ts', outDir: 'dist-server', target: 'node22', minify: false, rollupOptions: { output: { entryFileNames: 'index.js', format: 'es' } } },
});
