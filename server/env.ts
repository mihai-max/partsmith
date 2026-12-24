import { isIP } from 'node:net';
import { LIMITS } from '../src/config.ts';

const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

export interface ServerConfig {
  host: string;
  port: number;
  publicUrl?: URL;
  allowedHosts: Set<string>;
  allowedOrigins: Set<string>;
  maxTabs: number;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const publicUrl = env.PUBLIC_URL ? new URL(env.PUBLIC_URL) : undefined;
  if (publicUrl && (publicUrl.pathname !== '/' || !/^https?:$/.test(publicUrl.protocol))) throw new Error('PUBLIC_URL must look like https://parts.example.org, without a path.');
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a number between 0 and 65535.');
  return {
    host: env.HOST ?? '127.0.0.1',
    port,
    publicUrl,
    allowedHosts: new Set(['localhost', ...list(env.ALLOWED_HOSTS), ...(publicUrl ? [publicUrl.hostname] : [])]),
    allowedOrigins: new Set(list(env.ALLOWED_ORIGINS)),
    maxTabs: Number(env.MAX_TABS ?? 200) || 200,
  };
}

/**
 * Stops DNS rebinding: a rebinding attack needs a host name the attacker controls, so names
 * must be on the list. Bare IP addresses cannot be rebound and are accepted.
 */
export function hostAllowed(cfg: ServerConfig, header: string | undefined): boolean {
  // Only name[:port]. new URL() would also accept "evil@localhost" or "localhost/x", and this text ends up in our own URLs.
  if (!header || !/^([a-z0-9._-]+|\[[0-9a-f:.]+\])(:\d{1,5})?$/i.test(header)) return false;
  let name: string;
  try {
    name = new URL(`http://${header}`).hostname;
  } catch {
    return false;
  }
  return cfg.allowedHosts.has(name) || isIP(name.replace(/^\[|\]$/g, '')) !== 0;
}

export function originAllowed(cfg: ServerConfig, origin: string | undefined, hostHeader: string): boolean {
  if (origin === undefined) return true;
  if (cfg.allowedOrigins.has(origin.toLowerCase())) return true;
  try {
    return new URL(origin).host === hostHeader.toLowerCase() || (!!cfg.publicUrl && origin === cfg.publicUrl.origin);
  } catch {
    return false;
  }
}

export const BODY = { mcp: LIMITS.codeChars * 4 + 200_000, result: 16 * 1024 * 1024, small: 32 * 1024 };
/** How much of a refused body is still read and thrown away, so that the sender gets to see the answer. */
export const LEFTOVER = { bytes: 2 * BODY.result, ms: 5_000 };
