/** Secrets are set in Cloudflare Pages → Settings → Variables and Secrets. */
export interface Env {
  /** Neon connection string of the restricted `gateway` role. */
  DATABASE_URL: string;
  /** Neon Data API address, ending in /rest/v1. */
  DATA_API_URL: string;
  /** Private ES256 key (JWK, with kid) that signs access tokens. */
  AUTH_JWT_PRIVATE_KEY: string;
  STORAGE_ENDPOINT: string;
  STORAGE_ACCESS_KEY_ID: string;
  STORAGE_SECRET_ACCESS_KEY: string;
}

export interface Ctx {
  env: Env;
  request: Request;
  url: URL;
  waitUntil(p: Promise<unknown>): void;
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/**
 * The public website calls this API from another address. Open CORS is safe:
 * there are no cookies, and every private request needs a bearer token.
 */
export const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, prefer, range, range-unit, accept, accept-profile, content-profile, x-client-info, x-supabase-api-version, x-upsert, cache-control, x-retry-count',
  'Access-Control-Expose-Headers': 'content-range, content-location, preference-applied',
  'Access-Control-Max-Age': '86400',
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad_json', 'Invalid request body');
  return body as Record<string, unknown>;
}
