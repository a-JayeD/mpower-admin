/**
 * Server entry point (Cloudflare Pages Function). public/_routes.json sends only
 * the API paths here; every other address is a free static file.
 *
 * It offers the small part of Supabase's HTTP API that the dashboard and the
 * public website use, on top of Neon:
 *   /auth/v1/*     logins and sessions        → Neon Postgres (auth.* functions)
 *   /rest/v1/*     tables, views and RPCs     → Neon Data API (Row Level Security)
 *   /storage/v1/*  photos                     → Neon Object Storage
 */
import { handleAuth } from '../server/auth';
import { handleRest } from '../server/rest';
import { handleStorage } from '../server/storage';
import { publicJwks } from '../server/jwt';
import { CORS, HttpError, json, type Ctx, type Env } from '../server/http';

export const onRequest: PagesFunction<Env> = async (context) => {
  const ctx: Ctx = { env: context.env, request: context.request, url: new URL(context.request.url), waitUntil: (p) => context.waitUntil(p) };
  const { pathname } = ctx.url;
  if (context.request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
    if (pathname === '/.well-known/jwks.json') return json(publicJwks(ctx.env), 200, { 'Cache-Control': 'public, max-age=300' });
    if (pathname.startsWith('/auth/v1/')) return await handleAuth(ctx, pathname.slice('/auth/v1'.length));
    if (pathname.startsWith('/rest/v1/')) return await handleRest(ctx, pathname.slice('/rest/v1'.length));
    if (pathname.startsWith('/storage/v1/')) return await handleStorage(ctx, pathname.slice('/storage/v1'.length));
    return json({ message: 'Not found' }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ code: e.code, error_code: e.code, error: e.code, message: e.message, msg: e.message }, e.status);
    console.error('Unhandled error', pathname, e instanceof Error ? e.message : e);
    return json({ code: 'unexpected_failure', message: 'The server could not complete the request. Try again.', msg: 'The server could not complete the request. Try again.' }, 500);
  }
};
