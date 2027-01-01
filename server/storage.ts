import { AwsClient } from 'aws4fetch';
import { callAuth } from './db';
import { CORS, HttpError, json, readJson, type Ctx, type Env } from './http';
import { requireUser, sign, verify } from './jwt';

/**
 * public-media   : website images. Anyone may view them; only admins write.
 * student-photos : private. Admins only, shown through signed links.
 */
const BUCKETS: Record<string, { public: boolean; maxBytes: number }> = {
  'public-media': { public: true, maxBytes: 2 * 1024 * 1024 },
  'student-photos': { public: false, maxBytes: 1024 * 1024 },
};
const MAX_LINK_SECONDS = 3600;

const validPath = (p: unknown): p is string =>
  typeof p === 'string' && p.length <= 300 && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/.test(p);

/** Trust the file's own bytes, not the type the browser claims. */
function imageType(b: Uint8Array): string | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  const s = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function s3(env: Env, bucket: string, path: string, init?: RequestInit): Promise<Response> {
  const client = new AwsClient({
    accessKeyId: env.STORAGE_ACCESS_KEY_ID, secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY, service: 's3',
    region: env.STORAGE_ENDPOINT.match(/\.([a-z]+-[a-z]+-\d)\./)?.[1] ?? 'us-east-1',
  });
  return client.fetch(`${env.STORAGE_ENDPOINT.replace(/\/$/, '')}/${bucket}/${path}`, init);
}

async function requireAdmin({ env, request }: Ctx) {
  const u = await requireUser(env, request);
  if (!(await callAuth<boolean>(env, 'is_active_admin', u.sub))) throw new HttpError(403, 'not_admin', 'You do not have permission to do this.');
}

async function serve(ctx: Ctx, bucket: string, path: string, cacheControl: string): Promise<Response> {
  const res = await s3(ctx.env, bucket, path);
  if (res.status === 404) return json({ message: 'File not found' }, 404);
  if (!res.ok) throw new Error(`Storage read failed: ${res.status}`);
  const headers = new Headers({
    ...CORS, 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'", 'Content-Type': res.headers.get('content-type') ?? 'application/octet-stream',
  });
  const length = res.headers.get('content-length');
  if (length) headers.set('Content-Length', length);
  return new Response(res.body, { headers });
}

export async function handleStorage(ctx: Ctx, fullPath: string): Promise<Response> {
  const { env, request, url } = ctx;
  let parts: string[];
  try { parts = fullPath.split('/').filter(Boolean).map(decodeURIComponent); } catch { throw new HttpError(400, 'bad_path', 'Invalid path'); }
  if (parts.shift() !== 'object') return json({ message: 'Not found' }, 404);
  const mode = parts[0] === 'public' || parts[0] === 'sign' ? parts.shift()! : 'object';
  const bucket = parts.shift() ?? '';
  const path = parts.join('/');
  const rules = Object.hasOwn(BUCKETS, bucket) ? BUCKETS[bucket] : undefined;
  if (!rules) return json({ message: 'Bucket not found' }, 404);

  if (request.method === 'GET' && mode === 'public') {
    if (!rules.public || !validPath(path)) return json({ message: 'File not found' }, 404);
    // File names are random and never reused, so copies can be kept for a year.
    const cache = (caches as unknown as { default: Cache }).default;
    const key = new Request(`${url.origin}${url.pathname}`);
    const hit = await cache.match(key);
    if (hit) return hit;
    const res = await serve(ctx, bucket, path, 'public, max-age=31536000, immutable');
    if (res.ok) ctx.waitUntil(cache.put(key, res.clone()));
    return res;
  }

  if (request.method === 'GET' && mode === 'sign') {
    const claims = await verify(env, url.searchParams.get('token') ?? '', 'photo');
    if (!validPath(path) || claims?.file !== `${bucket}/${path}`) return json({ message: 'This link has expired' }, 400);
    return serve(ctx, bucket, path, 'private, max-age=1800');
  }

  // Everything below is for signed-in admins.
  await requireAdmin(ctx);

  if (request.method === 'POST' && mode === 'sign' && !path) {
    const body = await readJson(request);
    const paths = Array.isArray(body.paths) ? body.paths.slice(0, 500) : [];
    const seconds = Math.min(Math.max(Number(body.expiresIn) || 60, 1), MAX_LINK_SECONDS);
    return json(await Promise.all(paths.map(async (p) => {
      if (!validPath(p)) return { path: p, signedURL: null, error: 'Invalid path' };
      const token = await sign(env, { aud: 'photo', file: `${bucket}/${p}` }, seconds);
      return { path: p, signedURL: `/object/sign/${bucket}/${p}?token=${token}`, error: null };
    })));
  }

  if (request.method === 'POST' && mode === 'object' && validPath(path)) {
    if (Number(request.headers.get('content-length') ?? 0) > rules.maxBytes + 10_000) throw new HttpError(413, 'Payload too large', 'The image is too large.');
    const file = (await request.formData()).get('');
    if (!file || typeof file === 'string') throw new HttpError(400, 'no_file', 'No file was sent');
    const bytes = new Uint8Array(await (file as File).arrayBuffer());
    if (bytes.length > rules.maxBytes) throw new HttpError(413, 'Payload too large', 'The image is too large.');
    const type = imageType(bytes);
    if (!type) throw new HttpError(415, 'invalid_mime_type', 'Only JPEG, PNG and WebP images are allowed.');
    const res = await s3(env, bucket, path, { method: 'PUT', body: bytes, headers: { 'Content-Type': type } });
    if (!res.ok) throw new Error(`Storage write failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    return json({ Key: `${bucket}/${path}`, Id: path });
  }

  if (request.method === 'DELETE' && mode === 'object' && !path) {
    const { prefixes } = await readJson(request);
    const paths = (Array.isArray(prefixes) ? prefixes : []).filter(validPath);
    // Cloudflare limits how many requests one call may make.
    if (paths.length > 40) throw new HttpError(400, 'too_many_files', 'Delete at most 40 files at a time.');
    const results = await Promise.all(paths.map(async (p) => {
      const res = await s3(env, bucket, p, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw new Error(`Storage delete failed: ${res.status}`);
      return { name: p };
    }));
    return json(results);
  }

  return json({ message: 'Not found' }, 404);
}
