/** Node entry point (Render web service): `npm run build:server && npm start`. */
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { handle } from './app';
import type { Env } from './http';

const MAX_BODY = 3 * 1024 * 1024; // the largest photo is 2 MB
const NAMES = ['DATABASE_URL', 'DATA_API_URL', 'AUTH_JWT_PRIVATE_KEY', 'STORAGE_ENDPOINT', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY'] as const;
const missing = NAMES.filter((n) => !process.env[n]);
if (missing.length) {
  console.error(`Missing environment variables: ${missing.join(', ')} (see .env.server.example)`);
  process.exit(1);
}
const env = Object.fromEntries(NAMES.map((n) => [n, process.env[n]])) as unknown as Env;

createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req as AsyncIterable<Buffer>) {
      size += c.length;
      if (size > MAX_BODY) {
        res.writeHead(413, { 'Access-Control-Allow-Origin': '*', Connection: 'close' }).end();
        return;
      }
      chunks.push(c);
    }
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && size > 0;
    const request = new Request(new URL(req.url ?? '/', 'http://api.internal'), {
      method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined,
    });
    const out = await handle(env, request);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    if (out.body && req.method !== 'HEAD') Readable.fromWeb(out.body as Parameters<typeof Readable.fromWeb>[0]).on('error', () => res.destroy()).pipe(res);
    else res.end();
  } catch (e) {
    console.error('Request failed', e instanceof Error ? e.message : e);
    if (!res.headersSent) res.writeHead(400, { 'Access-Control-Allow-Origin': '*' });
    res.end();
  }
}).listen(Number(process.env.PORT) || 8788, '0.0.0.0', () => console.log('API ready'));
