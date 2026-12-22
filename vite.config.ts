import { defineConfig } from 'vite';

const api = `http://127.0.0.1:${process.env.PORT ?? 8080}`;
export default defineConfig({
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  build: { target: 'es2023', chunkSizeWarningLimit: 1500 },
  server: { proxy: Object.fromEntries(['/app.json', '/mcp', '/bridge', '/chat', '/oauth/register', '/oauth/token', '/oauth/check', '/oauth/approve', '/.well-known'].map((p) => [p, api])) },
});
