import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import * as z from 'zod';
import { APP_NAME } from '../src/config.ts';
import { deriveToken } from './workspaces.ts';

/**
 * A minimal OAuth 2.1 authorization server, so that clients which cannot send a fixed header
 * can connect. The "account" is the workspace in the user's browser; the consent page runs there.
 * Nothing is stored except codes that live for one minute.
 */
export interface Client { name: string; redirects: string[] }

const Registration = z.object({ client_name: z.string().max(200).optional(), redirect_uris: z.array(z.string().max(500)).min(1).max(10) });

/** HTTPS anywhere, plain HTTP only on this computer, no fragments or credentials. */
export function redirectOk(uri: string): boolean {
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname));
}

function sameRedirect(registered: string, given: string): boolean {
  if (registered === given) return true;
  const a = new URL(registered), b = new URL(given);
  // Native apps pick a free port for each login (RFC 8252, 7.3).
  if (a.protocol !== 'http:' || b.protocol !== 'http:') return false;
  a.port = b.port = '';
  return a.href === b.href;
}

/** Control, zero-width and direction characters could make the consent page say something else. */
const cleanName = (s?: string) => s?.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').trim().slice(0, 80) || 'Unnamed client';

/** The client id carries the registration. Signing it would add nothing: anyone may register anything, the user decides. */
export function register(body: unknown): { status: number; body: object } {
  const r = Registration.safeParse(body);
  if (!r.success || !r.data.redirect_uris.every(redirectOk)) return { status: 400, body: { error: 'invalid_redirect_uri', error_description: 'Use https, or http on localhost.' } };
  const client: Client = { name: cleanName(r.data.client_name), redirects: r.data.redirect_uris };
  return {
    status: 201,
    body: { client_id: `c1.${Buffer.from(JSON.stringify(client)).toString('base64url')}`, client_name: client.name, redirect_uris: client.redirects, token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] },
  };
}

export function readClient(id: unknown): Client | undefined {
  if (typeof id !== 'string' || !id.startsWith('c1.') || id.length > 9000) return;
  try {
    const c = z.object({ name: z.string().max(80), redirects: z.array(z.string()).min(1).max(10) }).parse(JSON.parse(Buffer.from(id.slice(3), 'base64url').toString()));
    // Anyone can write a client id by hand, so the name is cleaned here too.
    return c.redirects.every(redirectOk) ? { ...c, name: cleanName(c.name) } : undefined;
  } catch { return; }
}

const AuthRequest = z.object({
  response_type: z.literal('code'), client_id: z.string(), redirect_uri: z.string().max(500),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/), code_challenge_method: z.literal('S256'),
  state: z.string().max(2000).optional(), resource: z.string().max(500).optional(), scope: z.string().max(200).optional(),
});

export function checkRequest(q: unknown, resource: string): { client: Client; request: z.infer<typeof AuthRequest> } | undefined {
  const r = AuthRequest.safeParse(q);
  if (!r.success) return;
  const client = readClient(r.data.client_id);
  if (!client || !redirectOk(r.data.redirect_uri) || !client.redirects.some((u) => sameRedirect(u, r.data.redirect_uri))) return;
  if (r.data.resource && r.data.resource.replace(/\/$/, '') !== resource && r.data.resource.replace(/\/$/, '') !== new URL(resource).origin) return;
  return { client, request: r.data };
}

export class Codes {
  private codes = new Map<string, { token: string; challenge: string; redirect: string; client: string; until: number }>();

  issue(secret: string, r: z.infer<typeof AuthRequest>, issuer: string): string {
    const now = Date.now();
    for (const [k, c] of this.codes) if (c.until < now) this.codes.delete(k);
    if (this.codes.size > 1000) throw new Error('busy');
    const code = randomBytes(32).toString('base64url');
    this.codes.set(code, { token: deriveToken(secret), challenge: r.code_challenge, redirect: r.redirect_uri, client: r.client_id, until: now + 60_000 });
    const u = new URL(r.redirect_uri);
    u.searchParams.set('code', code);
    if (r.state !== undefined) u.searchParams.set('state', r.state);
    u.searchParams.set('iss', issuer);
    return u.href;
  }

  redeem(form: URLSearchParams): { status: number; body: object } {
    const fail = (error: string) => ({ status: 400, body: { error } });
    if (form.get('grant_type') !== 'authorization_code') return fail('unsupported_grant_type');
    const key = form.get('code') ?? '';
    const c = this.codes.get(key);
    this.codes.delete(key);
    if (!c || c.until < Date.now() || c.client !== form.get('client_id') || c.redirect !== form.get('redirect_uri')) return fail('invalid_grant');
    const verifier = form.get('code_verifier') ?? '';
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return fail('invalid_grant');
    const got = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
    const want = Buffer.from(c.challenge);
    if (got.length !== want.length || !timingSafeEqual(got, want)) return fail('invalid_grant');
    return { status: 200, body: { access_token: c.token, token_type: 'Bearer' } };
  }
}

export const metadata = {
  resource: (base: string) => ({ resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ['header'], resource_name: APP_NAME }),
  server: (base: string) => ({
    issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ['code'], grant_types_supported: ['authorization_code'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true,
  }),
};
