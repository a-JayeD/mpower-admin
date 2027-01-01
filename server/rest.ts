import { CORS, HttpError, type Ctx, type Env } from './http';
import { bearer, sign, verify } from './jwt';

const PASS_ON = ['accept', 'content-type', 'prefer', 'range', 'range-unit'];
const PASS_BACK = ['content-type', 'content-range', 'content-location', 'preference-applied'];

/** Visitors get a short-lived token for the `anon` database role. */
let visitor: { key: string; token: string; until: number } | undefined;
async function visitorToken(env: Env): Promise<string> {
  if (!visitor || visitor.until < Date.now() || visitor.key !== env.AUTH_JWT_PRIVATE_KEY) {
    visitor = { key: env.AUTH_JWT_PRIVATE_KEY, token: await sign(env, { aud: 'mpower', role: 'anon' }, 3600), until: Date.now() + 50 * 60_000 };
  }
  return visitor.token;
}

/** Forward a query to the Neon Data API. Row Level Security decides what it returns. */
export async function handleRest({ env, request, url }: Ctx, path: string): Promise<Response> {
  if (!/^\/(rpc\/)?[a-z_]+$/.test(path)) throw new HttpError(404, 'PGRST125', 'Not found');
  let token = bearer(request);
  if (!token) token = await visitorToken(env);
  else if (!(await verify(env, token, 'mpower'))) throw new HttpError(401, 'PGRST301', 'Your session has expired. Sign in again.');

  const headers = new Headers({ Authorization: `Bearer ${token}` });
  for (const h of PASS_ON) { const v = request.headers.get(h); if (v) headers.set(h, v); }
  const res = await fetch(`${env.DATA_API_URL.replace(/\/$/, '')}${path}${url.search}`, {
    method: request.method, headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer(),
  });
  const out = new Headers({ ...CORS, 'Cache-Control': 'no-store' });
  for (const h of PASS_BACK) { const v = res.headers.get(h); if (v) out.set(h, v); }
  return new Response(res.body, { status: res.status, headers: out });
}
