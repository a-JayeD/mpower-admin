#!/usr/bin/env node
/**
 * Restore a full JSON backup (Backup & export → "Download full backup")
 * into a Neon database whose migrations have already been run.
 * Backups made while the system still ran on Supabase work too.
 *
 *   npm run restore -- backups/mpower-backup-2026-10-01.json
 *   npm run restore -- backup.json --media=backups/storage/2026-10-01   (also upload photos)
 *   npm run restore -- backup.json --dry-run                           (check only, write nothing)
 *
 * Safe to run more than once: rows are upserted by id, all in one transaction.
 * Needs DATABASE_URL, plus STORAGE_* for --media (see .env.restore.example).
 *
 * Administrators: a backup cannot contain passwords. Create each admin's login
 * first (Settings → Administrators) with the same email. The script matches
 * admins by email and re-links all their history.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { BUCKETS, chunk, confirm, database, fail, parseArgs, storage } from './_shared.mjs';

const args = parseArgs();
const file = args._[0];
const dryRun = Boolean(args['dry-run']);
if (!file) fail('Usage: npm run restore -- <backup.json> [--media=<folder>] [--dry-run] [--yes]');
if (!existsSync(file)) fail(`File not found: ${file}`);

let backup;
try {
  backup = JSON.parse(readFileSync(file, 'utf8'));
} catch (e) {
  fail(`Not a valid JSON file: ${e.message}`);
}
if (backup?.app !== 'mpower-admin' || !backup.tables) fail('This is not an M.Power admin backup file.');
if (backup.version !== 1) fail(`Unsupported backup version ${backup.version}.`);

const T = (name) => backup.tables[name] ?? [];
const sql = database();

console.log(`\nBackup from ${backup.exported_at}`);
for (const [name, rows] of Object.entries(backup.tables)) console.log(`  ${name.padEnd(18)} ${rows.length}`);
console.log(`\nTarget: ${new URL(process.env.DATABASE_URL).host}${dryRun ? '  (dry run)' : ''}`);

/* ---------- 1. Map administrators onto logins that exist in this database ---------- */
const authUsers = await sql.query('select id, email from auth.users');
const byId = new Map(authUsers.map((u) => [u.id, u]));
const byEmail = new Map(authUsers.map((u) => [u.email?.toLowerCase(), u]));

/** old admin id → id in this database (or null when the login does not exist) */
const adminMap = new Map();
const admins = [];
for (const a of T('admins')) {
  const user = byId.get(a.id) ?? byEmail.get(String(a.email).toLowerCase());
  adminMap.set(a.id, user?.id ?? null);
  if (user) admins.push({ ...a, id: user.id, email: user.email.toLowerCase() });
  else console.warn(`  ! No login for admin ${a.email}: skipped (their history is kept without a name link).`);
}
const mapAdmin = (id) => (id ? adminMap.get(id) ?? null : null);

if (!admins.some((a) => a.is_active && a.role === 'super_admin')) {
  console.warn('  ! No active super admin will exist after restore. Run database/create_first_admin.sql afterwards.');
}

if (dryRun) {
  console.log('\nDry run finished. Nothing was written.');
  process.exit(0);
}
if (!args.yes && !(await confirm('\nRows with the same id will be OVERWRITTEN in the target database.'))) fail('Cancelled.');

/* ---------- 2. Write tables in dependency order, in one transaction ---------- */
const queries = [];
function upsert(table, rows) {
  if (!rows.length) return;
  // Only the columns present in the backup are written, so older backups work too.
  const cols = [...new Set(rows.flatMap(Object.keys))].map((c) => `"${c.replace(/"/g, '')}"`);
  for (const part of chunk(rows)) {
    queries.push(sql.query(
      `insert into public.${table} (${cols.join(', ')})
       select ${cols.join(', ')} from jsonb_populate_recordset(null::public.${table}, $1::jsonb)
       on conflict (id) do update set ${cols.map((c) => `${c} = excluded.${c}`).join(', ')}`,
      [JSON.stringify(part)],
    ));
  }
}

console.log('\nRestoring…');

// The settings table holds exactly one row: replace whatever the seed created.
const settings = T('site_settings')[0];
if (settings) {
  queries.push(sql.query('delete from public.site_settings where id <> $1', [settings.id]));
  upsert('site_settings', [settings]);
}

upsert('admins', admins);
upsert('courses', T('courses'));
upsert('students', T('students').map((s) => ({ ...s, created_by: mapAdmin(s.created_by) })));
upsert('student_courses', T('student_courses'));
upsert('attendance', T('attendance').map((r) => ({ ...r, marked_by: mapAdmin(r.marked_by) })));

// Albums and images reference each other: albums first without a cover, then images, then covers.
upsert('gallery_albums', T('gallery_albums').map((a) => ({ ...a, cover_image_id: null })));
upsert('gallery_images', T('gallery_images'));
upsert('gallery_albums', T('gallery_albums'));

upsert('updates', T('updates').map((u) => ({ ...u, created_by: mapAdmin(u.created_by) })));
upsert('instructors', T('instructors'));
upsert('success_stories', T('success_stories'));
upsert('faqs', T('faqs'));
upsert('contact_messages', T('contact_messages'));
upsert('audit_logs', T('audit_logs').map((l) => ({ ...l, admin_id: mapAdmin(l.admin_id) })));

/* ---------- 3. Re-apply statuses the database recalculated while attendance was inserted ---------- */
upsert('student_courses', T('student_courses'));
upsert('students', T('students').map((s) => ({ ...s, created_by: mapAdmin(s.created_by) })));

try {
  await sql.transaction(queries);
} catch (e) {
  fail(`Nothing was changed. ${e.table ? `${e.table}: ` : ''}${e.message}${e.detail ? ` (${e.detail})` : ''}`);
}
console.log('  ✔ database');

/* ---------- 4. Optional: upload photos ---------- */
if (typeof args.media === 'string') {
  const types = { '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
  const walk = (dir) => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  const store = storage();
  console.log('\nUploading photos…');
  for (const bucket of BUCKETS) {
    const root = join(args.media, bucket);
    if (!existsSync(root)) { console.warn(`  ! ${root} not found, skipped`); continue; }
    let ok = 0;
    for (const path of walk(root)) {
      const key = relative(root, path).split(sep).join('/');
      try {
        await store.put(bucket, key, readFileSync(path), types[extname(path).toLowerCase()] ?? 'application/octet-stream');
        ok++;
      } catch (e) { console.warn(`  ! ${bucket}/${e.message}`); }
    }
    console.log(`  ✔ ${bucket.padEnd(18)} ${ok}`);
  }
}

console.log('\n✔ Restore complete. Sign in to the dashboard and spot-check a few students and albums.');
console.log('  Delete .env.restore now: it contains the owner connection string.\n');
