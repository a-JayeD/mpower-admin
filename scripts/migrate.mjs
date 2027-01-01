#!/usr/bin/env node
/**
 * Apply database/migrations/*.sql to an EMPTY Neon database, or only the files named:
 *   npm run migrate                        (all, in order)
 *   npm run migrate -- 007_something.sql   (one new file)
 * Needs DATABASE_URL (see .env.restore.example). Each file runs in one transaction.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { database, fail, parseArgs } from './_shared.mjs';

/** Split SQL into statements, respecting quotes, comments and $$ bodies. */
export function splitSql(text) {
  const out = [];
  let cur = '';
  const token = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|\$([A-Za-z_]*)\$[\s\S]*?\$\1\$|;|[^;'"$\-/]+|[\s\S]/g;
  for (const [t] of text.matchAll(token)) {
    if (t === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; }
    else if (!t.startsWith('--') && !t.startsWith('/*')) cur += t;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const dir = fileURLToPath(new URL('../database/migrations', import.meta.url));
const named = parseArgs()._;
const files = named.length ? named : readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const sql = database();
for (const f of files) {
  const statements = splitSql(readFileSync(join(dir, f), 'utf8'));
  try {
    await sql.transaction(statements.map((s) => sql.query(s)));
  } catch (e) {
    fail(`${f}: ${e.message}${e.detail ? ` (${e.detail})` : ''}${e.where ? `\n${e.where}` : ''}`);
  }
  console.log(`  ✔ ${f} (${statements.length} statements)`);
}
