import { defineConfig } from 'vite';

/** Bundles the main process of the desktop app, with the server inside, into one file. The installer then holds no node_modules. */
export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true, external: ['electron'] },
  // The server starts itself when its own file is the one being run. In the app that must never happen, whatever the arguments are.
  define: { 'import.meta.filename': '""' },
  build: { ssr: 'desktop/main.ts', outDir: 'dist-desktop/app', target: 'node24', minify: false, rollupOptions: { output: { entryFileNames: 'main.js', format: 'es' } } },
});
