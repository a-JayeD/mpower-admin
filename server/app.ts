/**
 * The API used by the dashboard and the public website. It offers the small part
 * of Supabase's HTTP API that they use, on top of Neon:
 *   /auth/v1/*     logins and sessions        → Neon Postgres (auth.* functions)
 *   /rest/v1/*     tables, views and RPCs     → Neon Data API (Row Level Security)
 *   /storage/v1/*  photos                     → Neon Object Storage
 */
import { handleAuth } from './auth';
import { handleRest } from './rest';
import { handleStorage } from './storage';
import { publicJwks } from './jwt';
import { CORS, HttpError, json, type Env } from './http';

export async function handle(env: Env, request: Request): Promise<Response> {
  const ctx = { env, request, url: new URL(request.url) };
  const { pathname } = ctx.url;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
    if (pathname === '/healthz') return json({ ok: true });
    if (pathname === '/.well-known/jwks.json') return json(publicJwks(env), 200, { 'Cache-Control': 'public, max-age=300' });
    if (pathname.startsWith('/auth/v1/')) return await handleAuth(ctx, pathname.slice('/auth/v1'.length));
    if (pathname.startsWith('/rest/v1/')) return await handleRest(ctx, pathname.slice('/rest/v1'.length));
    if (pathname.startsWith('/storage/v1/')) return await handleStorage(ctx, pathname.slice('/storage/v1'.length));
    return json({ message: 'Not found' }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ code: e.code, error_code: e.code, error: e.code, message: e.message, msg: e.message }, e.status);
    console.error('Unhandled error', pathname, e instanceof Error ? e.message : e);
    return json({ code: 'unexpected_failure', message: 'The server could not complete the request. Try again.', msg: 'The server could not complete the request. Try again.' }, 500);
  }
}
