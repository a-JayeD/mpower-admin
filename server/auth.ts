import { callAuth } from './db';
import { CORS, HttpError, json, readJson, type Ctx } from './http';
import { ACCESS_TOKEN_SECONDS, requireUser, sign } from './jwt';

interface DbUser { id: string; email: string; created_at: string; updated_at: string; last_sign_in_at: string | null }
interface SessionResult { status: 'ok' | 'invalid' | 'locked'; session_id: string; user: DbUser }

const str = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);

const userBody = (u: DbUser) => ({
  ...u, aud: 'authenticated', role: 'authenticated', email_confirmed_at: u.created_at,
  app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {},
});

function newRefreshToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Same rule as the dashboard's forms. bcrypt ignores everything after 72 bytes. */
function checkedPassword(v: unknown): string {
  const p = str(v, 200);
  if (!p || p.length < 10 || !/[A-Za-z]/.test(p) || !/[0-9]/.test(p) || new TextEncoder().encode(p).length > 72) {
    throw new HttpError(422, 'weak_password', 'Use 10 to 72 characters with at least one letter and one number.');
  }
  return p;
}

async function sessionResponse(ctx: Ctx, r: SessionResult, refreshToken: string) {
  const access_token = await sign(ctx.env, {
    aud: 'mpower', role: 'authenticated', sub: r.user.id, email: r.user.email, session_id: r.session_id,
  }, ACCESS_TOKEN_SECONDS);
  return json({
    access_token, token_type: 'bearer', expires_in: ACCESS_TOKEN_SECONDS,
    expires_at: Math.floor(Date.now() / 1000) + ACCESS_TOKEN_SECONDS, refresh_token: refreshToken, user: userBody(r.user),
  });
}

export async function handleAuth(ctx: Ctx, path: string): Promise<Response> {
  const { env, request, url } = ctx;
  const route = `${request.method} ${path}`;

  if (route === 'POST /token') {
    const body = await readJson(request);
    const refresh = newRefreshToken();
    if (url.searchParams.get('grant_type') === 'password') {
      const email = str(body.email, 200);
      const password = str(body.password, 200);
      const ip = request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
      const r = email && password
        ? await callAuth<SessionResult>(env, 'sign_in', email, password, ip, await sha256(refresh))
        : null;
      if (r?.status === 'locked') throw new HttpError(429, 'over_request_rate_limit', 'Too many failed attempts. Wait 15 minutes and try again.');
      if (r?.status !== 'ok') throw new HttpError(400, 'invalid_credentials', 'Invalid login credentials');
      return sessionResponse(ctx, r, refresh);
    }
    if (url.searchParams.get('grant_type') === 'refresh_token') {
      const old = str(body.refresh_token, 200);
      const r = old ? await callAuth<SessionResult>(env, 'refresh_session', await sha256(old), await sha256(refresh)) : null;
      if (r?.status !== 'ok') throw new HttpError(400, 'refresh_token_not_found', 'Invalid Refresh Token');
      return sessionResponse(ctx, r, refresh);
    }
    throw new HttpError(400, 'unsupported_grant_type', 'Unsupported grant type');
  }

  if (route === 'POST /logout') {
    const u = await requireUser(env, request);
    const scope = url.searchParams.get('scope') ?? 'global';
    await callAuth(env, 'sign_out', u.sub, u.session_id, ['local', 'others'].includes(scope) ? scope : 'global');
    return new Response(null, { status: 204, headers: CORS });
  }

  if (route === 'GET /user') {
    const u = await requireUser(env, request);
    const user = await callAuth<DbUser | null>(env, 'user_json', u.sub);
    if (!user) throw new HttpError(401, 'user_not_found', 'This login no longer exists.');
    return json(userBody(user));
  }

  if (route === 'PUT /user') {
    const u = await requireUser(env, request);
    const password = checkedPassword((await readJson(request)).password);
    return json(userBody(await callAuth<DbUser>(env, 'set_password', u.sub, u.session_id, password)));
  }

  // Super admins: create a login, or give an existing one a new password.
  if (route === 'POST /admin/logins') {
    const u = await requireUser(env, request);
    const body = await readJson(request);
    const email = str(body.email, 200)?.trim();
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(422, 'validation_failed', 'Enter a valid email address');
    const user = await callAuth<DbUser | null>(env, 'save_login', u.sub, email, checkedPassword(body.password));
    if (!user) throw new HttpError(403, 'not_admin', 'Only a super admin can do this.');
    return json({ id: user.id, email: user.email });
  }

  return json({ message: 'Not found' }, 404);
}
