import { HttpError, type Env } from './http';

const ALG = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };
export const ACCESS_TOKEN_SECONDS = 3600;

export interface Claims {
  aud: string;
  exp: number;
  iat: number;
  role?: string;
  sub?: string;
  email?: string;
  session_id?: string;
  /** Signed photo links only: bucket/path the link opens. */
  file?: string;
}
export type UserClaims = Claims & { sub: string; session_id: string };

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const text = new TextEncoder();

type Jwk = JsonWebKey & { kid: string };
let cached: { source: string; jwk: Jwk; priv: Promise<CryptoKey>; pub: Promise<CryptoKey> } | undefined;

function keys(env: Env) {
  if (cached?.source !== env.AUTH_JWT_PRIVATE_KEY) {
    const jwk = JSON.parse(env.AUTH_JWT_PRIVATE_KEY) as Jwk;
    const { kty, crv, x, y } = jwk;
    cached = {
      source: env.AUTH_JWT_PRIVATE_KEY, jwk,
      priv: crypto.subtle.importKey('jwk', { kty, crv, x, y, d: jwk.d }, ALG, false, ['sign']),
      pub: crypto.subtle.importKey('jwk', { kty, crv, x, y }, ALG, false, ['verify']),
    };
  }
  return cached;
}

/** Public half only: the Neon Data API fetches this to check our tokens. */
export function publicJwks(env: Env) {
  const { kty, crv, x, y, kid } = keys(env).jwk;
  return { keys: [{ kty, crv, x, y, kid, alg: 'ES256', use: 'sig' }] };
}

export async function sign(env: Env, claims: Omit<Claims, 'exp' | 'iat'>, seconds: number): Promise<string> {
  const k = keys(env);
  const iat = Math.floor(Date.now() / 1000);
  const part = (o: unknown) => b64(text.encode(JSON.stringify(o)));
  const head = `${part({ alg: 'ES256', typ: 'JWT', kid: k.jwk.kid })}.${part({ ...claims, iat, exp: iat + seconds })}`;
  return `${head}.${b64(new Uint8Array(await crypto.subtle.sign(SIGN, await k.priv, text.encode(head))))}`;
}

/** Claims of a valid, unexpired token of ours for this audience; otherwise null. */
export async function verify(env: Env, token: string, aud: string): Promise<Claims | null> {
  const [h, p, s, extra] = token.split('.');
  if (!h || !p || !s || extra !== undefined) return null;
  try {
    if (!(await crypto.subtle.verify(SIGN, await keys(env).pub, unb64(s), text.encode(`${h}.${p}`)))) return null;
    const claims = JSON.parse(new TextDecoder().decode(unb64(p))) as Claims;
    return claims.aud === aud && claims.exp > Date.now() / 1000 ? claims : null;
  } catch {
    return null;
  }
}

/** The bearer token, when it looks like a JWT. (Signed-out clients send the public API key instead.) */
export function bearer(request: Request): string | null {
  const token = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  return token && token.split('.').length === 3 ? token : null;
}

export async function requireUser(env: Env, request: Request): Promise<UserClaims> {
  const token = bearer(request);
  const claims = token && await verify(env, token, 'mpower');
  if (!claims || claims.role !== 'authenticated' || !claims.sub || !claims.session_id) {
    throw new HttpError(401, 'bad_jwt', 'Your session has expired. Sign in again.');
  }
  return claims as UserClaims;
}
