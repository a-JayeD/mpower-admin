/**
 * Shared helpers for the local maintenance scripts.
 * These scripts run ONLY on your own computer, never in the browser or on Cloudflare.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { neon } from '@neondatabase/serverless';
import { AwsClient } from 'aws4fetch';

export const BUCKETS = ['public-media', 'student-photos'];

/** Load KEY=value pairs from .env.restore (if present) without overriding real env vars. */
function loadEnvFile(file = '.env.restore') {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2].replace(/^['"]|['"]$/g, '');
    if (!(m[1] in process.env)) process.env[m[1]] = value;
  }
}

function need(...names) {
  loadEnvFile();
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length) fail(`Set ${missing.join(', ')} (see .env.restore.example).`);
  return names.map((n) => process.env[n]);
}

/** Neon database, connected as its owner (bypasses Row Level Security). */
export function database() {
  const [url] = need('DATABASE_URL');
  return neon(url);
}

/** Neon Object Storage (S3-compatible). */
export function storage() {
  const [endpoint, accessKeyId, secretAccessKey] = need('STORAGE_ENDPOINT', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY');
  const s3 = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: endpoint.match(/\.([a-z]+-[a-z]+-\d)\./)?.[1] ?? 'us-east-1' });
  const url = (bucket, key = '') => `${endpoint.replace(/\/$/, '')}/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const ok = async (res, what) => {
    if (!res.ok) throw new Error(`${what}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res;
  };
  return {
    async list(bucket) {
      const files = [];
      let token = '';
      do {
        const q = `?list-type=2&max-keys=1000${token ? `&continuation-token=${encodeURIComponent(token)}` : ''}`;
        const xml = await (await ok(await s3.fetch(url(bucket).replace(/\/$/, '') + q), `list ${bucket}`)).text();
        for (const [, c] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          files.push({ path: c.match(/<Key>([\s\S]*?)<\/Key>/)[1].replace(/&amp;/g, '&'), size: Number(c.match(/<Size>(\d+)/)?.[1] ?? -1) });
        }
        token = xml.match(/<NextContinuationToken>([\s\S]*?)</)?.[1] ?? '';
      } while (token);
      return files;
    },
    async get(bucket, key) {
      return Buffer.from(await (await ok(await s3.fetch(url(bucket, key)), key)).arrayBuffer());
    },
    async put(bucket, key, body, contentType) {
      await ok(await s3.fetch(url(bucket, key), {
        method: 'PUT', body, headers: { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=31536000, immutable' },
      }), key);
    },
  };
}

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (const a of argv) {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    if (m) out[m[1]] = m[2] ?? true;
    else out._.push(a);
  }
  return out;
}

export async function confirm(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} Type YES to continue: `);
  rl.close();
  return answer.trim() === 'YES';
}

export function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

export function chunk(rows, size = 500) {
  const out = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}
