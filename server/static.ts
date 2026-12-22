import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};

const APP_POLICY = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "img-src 'self' blob: data:", "connect-src 'self'",
  "frame-src 'self'", "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

interface Entry { path: string; type: string; etag: string; size: number; br?: string; gz?: string; immutable: boolean }

/** Serves a fixed list of files read at start. A request can never name a path outside it. */
export class StaticFiles {
  private files = new Map<string, Entry>();
  private sandboxPolicy: string;

  constructor(dir: string) {
    const walk = (rel: string) => {
      for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
        const r = `${rel}/${e.name}`;
        if (e.isDirectory()) walk(r);
        else if (e.isFile() && !/\.(br|gz)$/.test(e.name)) {
          const path = join(dir, r);
          const s = statSync(path);
          this.files.set(r, {
            path, size: s.size, type: TYPES[extname(e.name)] ?? (e.name === 'LICENSE' ? TYPES['.txt'] : 'application/octet-stream'),
            etag: `"${createHash('sha1').update(readFileSync(path)).digest('base64url')}"`,
            br: existsSync(`${path}.br`) ? `${path}.br` : undefined, gz: existsSync(`${path}.gz`) ? `${path}.gz` : undefined,
            immutable: r.startsWith('/assets/'),
          });
        }
      }
    };
    walk('');
    const html = readFileSync(join(dir, 'sandbox.html'), 'utf8');
    const meta = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
    if (!meta) throw new Error('sandbox.html has no policy.');
    // "sandbox" also applies when someone opens the file directly, outside the iframe.
    this.sandboxPolicy = `${meta[1]}; sandbox allow-scripts; frame-ancestors 'self'`;
  }

  serve(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
    const f = this.files.get(pathname);
    if (!f) return false;
    const h: Record<string, string> = {
      'Content-Type': f.type, ETag: f.etag, Vary: 'Accept-Encoding',
      'Cache-Control': f.immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin',
    };
    if (pathname === '/sandbox.html') h['Content-Security-Policy'] = this.sandboxPolicy;
    else if (f.type.startsWith('text/html')) {
      h['Content-Security-Policy'] = APP_POLICY;
      h['Cross-Origin-Opener-Policy'] = 'same-origin';
      h['Permissions-Policy'] = 'camera=(), microphone=(), geolocation=(), usb=(), serial=()';
    }
    if (req.headers['if-none-match'] === f.etag) return res.writeHead(304, h).end(), true;
    const accept = String(req.headers['accept-encoding'] ?? '');
    let path = f.path;
    if (f.br && /\bbr\b/.test(accept)) (path = f.br), (h['Content-Encoding'] = 'br');
    else if (f.gz && /\bgzip\b/.test(accept)) (path = f.gz), (h['Content-Encoding'] = 'gzip');
    h['Content-Length'] = String(path === f.path ? f.size : statSync(path).size);
    res.writeHead(200, h);
    if (req.method === 'HEAD') res.end();
    else createReadStream(path).on('error', () => res.destroy()).pipe(res);
    return true;
  }
}
