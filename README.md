# M.Power Engineering — Admin Management System

A private dashboard for running the M.Power Engineering training center: students, courses, enrollments, attendance with automatic course completion, and everything shown on the public website (news, gallery, instructors, success stories, FAQ, contact messages, site settings).

It is a static React app hosted on **Cloudflare Pages (free)**, with **Neon (free)** for the database and file storage. A small server layer in `functions/` handles logins and permissions. There is no server to rent, nothing to keep running, and no monthly cost on the free tiers.

```
Browser ──► Cloudflare Pages
              ├─ static files
              └─ /functions   logins, data API, photos
                    └──────► Neon: Postgres + Row Level Security, Data API, Object Storage
```

Every rule that protects data lives in the database (Row Level Security), so someone who is not an active admin can't read student data, whatever they send to the server.

---

## Contents

1. [Features](#features)
2. [Tech stack](#tech-stack)
3. [Project structure](#project-structure)
4. [Deployment](#deployment)
5. [Daily use](#daily-use)
6. [Backups and rebuilding](#backups-and-rebuilding)
7. [Connecting the public website](#connecting-the-public-website)
8. [Security model](#security-model)
9. [Staying inside the free tiers](#staying-inside-the-free-tiers)
10. [Troubleshooting](#troubleshooting)
11. [Updating the system](#updating-the-system)

More technical detail (schema, policies, routes, components) is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## Features

**Dashboard.** Total and active students, active courses, today's attendance, and students near completion. An "Needs attention" panel flags classes whose attendance hasn't been taken today, students with 3, 2 or 1 classes left, courses just completed, and unread messages. Optional browser notifications, at most once a day.

**Students.** Add, edit, archive, restore and delete. Search by name or phone; filter by status or course; sort; paginate. Each profile shows every enrollment with a progress bar, attended/remaining/absent counts and the full attendance history. Student photos are stored privately.

**Courses.** Bilingual name, description and duration, plus joining fee (৳), number of classes, class days, image and status (Active, Upcoming, Inactive, Completed, Archived). A course with enrollments can't be deleted, only archived, so attendance history is never lost.

**Enrollments.** When a student is enrolled, the course's class count is copied onto the enrollment. Changing the course later doesn't change existing students' targets.

**Attendance.** Choose a date and a course, then tap large Present/Absent buttons. Mark all present or absent. A save bar stays on screen on phones. Saved days can be edited; the database rejects duplicates and future dates. The history page has filters and CSV export.

**Automatic completion.** Only *present* records count: `remaining = total − attended` and `progress = attended ÷ total × 100%`. Absences never reduce the remaining count. Warnings read "Course ending soon" (3 left, threshold configurable), "Only 2 classes remaining", "Final class remaining" and "Course completed". When the last class is marked present, the database completes the enrollment with today's date. If that attendance is later corrected, it reopens by itself. Admins can also complete or reopen manually.

**Website content.** News and updates with draft, publish, scheduled publish and featured. Gallery albums with multi-photo upload, captions, ordering and cover choice. Instructors, success stories and FAQs with ordering and publish switches. Contact messages move through New → Read → Replied → Archived. Site settings cover center name, logo, contact details, links, home-page text and footer, in English and Bangla.

**Administration.** An activity log of every change, written by the database and impossible to edit. Administrator management for super admins. CSV exports and a full JSON backup.

---

## Tech stack

| Layer | Choice |
|---|---|
| UI | React 18, TypeScript (strict), Vite 5, Tailwind CSS 3 |
| Routing / data | React Router 6, TanStack Query 5 |
| Forms | react-hook-form + zod (same rules in the browser as in the database checks) |
| Backend | Neon: Postgres 17, Row Level Security, Data API, Object Storage. Logins are handled by `server/auth.ts` (bcrypt, signed tokens) |
| API client | supabase-js, used only as a client library for our own API |
| Hosting | Cloudflare Pages (static) |

Images are resized and re-encoded to WebP in the browser before upload: gallery photos 1600 px, thumbnails 480 px, portraits 600 px. This strips location data from phone photos and usually brings a 5 MB photo down to about 200–400 KB.

---

## Project structure

```
mpower-admin/
├── database/
│   ├── migrations/            Applied in order by `npm run migrate`
│   │   ├── 000_neon_auth.sql            API roles, logins, sessions
│   │   ├── 001_schema.sql               Tables, enums, constraints, indexes
│   │   ├── 002_functions_triggers.sql   Completion logic, audit log, dashboard RPC
│   │   ├── 003_rls_policies.sql         Row Level Security
│   │   ├── 005_seed.sql                 Default site settings
│   │   └── 006_public_site.sql          Slugs, About text, contact-form protection
│   └── create_first_admin.sql
├── functions/                 Entry point of the API (Cloudflare Pages Function)
├── server/                    API code: auth, data, photos
├── scripts/                   Local-only maintenance (owner access, never deployed)
│   ├── restore-from-json.mjs
│   └── backup-storage.mjs
├── public/                    _headers (security headers), _redirects (SPA routing)
├── src/
│   ├── components/            ui/ layout/ dashboard/ students/ courses/ content/ gallery/ settings/
│   ├── pages/                 One file per screen (lazy-loaded)
│   ├── routes/                Paths, protected routes
│   ├── services/              All API calls live here
│   ├── hooks/                 Auth, confirm dialogs, signed photos, reorder…
│   ├── lib/                   API client, constants, validation schemas
│   ├── types/                 Database row types
│   └── utils/                 Dates (Bangladesh time), CSV, images, sanitising
├── .env.example               Browser settings
├── .dev.vars.example          Server secrets (names only)
└── .env.restore.example       Owner access for local scripts (never commit)
```

---

## Deployment

The live system is already set up. Use these steps to rebuild it from nothing. You need Node.js 22 or newer, Git, and free GitHub, Cloudflare and Neon accounts.

### Neon

1. Create a project at <https://neon.com> in **AWS Singapore**, Postgres 17.
2. Turn on the **Data API** for `neondb` with a custom provider. JWKS URL: `https://<your-admin-address>/.well-known/jwks.json`; audience: `mpower`; don't add the default grants or the auth schema. (Do this before step 3: it creates roles the migrations use.)
3. `npm install`, copy `.env.restore.example` to `.env.restore`, fill in the owner connection string, and run `npm run migrate`.
4. In the SQL Editor give the server its own restricted login: `alter role gateway with login password '<long random password>';`
5. Run `database/create_first_admin.sql` with the owner's email and password filled in.
6. Create two **private** storage buckets, `public-media` and `student-photos`, and a credential with `storage:read` and `storage:write`.

### Cloudflare Pages

7. **Workers & Pages → Create → Pages → Connect to Git**, pick this repository. Build command `npm run build`, output directory `dist`.
8. Under **Variables and Secrets** add `NODE_VERSION` = `22` and every name in `.dev.vars.example` as a **Secret**. `npm run new-jwt-key` creates the signing key. `DATABASE_URL` must use the `gateway` role, never the owner.
9. Deploy, open the address and sign in.

If the address of the dashboard changes, update the JWKS URL in Neon, and `VITE_API_URL` and `public/_headers` in the website project.

### Administrators

- **Add someone:** Settings → Administrators → **Add administrator**. Enter their email and a password, and choose **Admin** or **Super admin**. They can change the password under **Settings → Your password**.
- **Forgotten password:** a super admin adds the same email again with a new password. If the only super admin is locked out, run `database/create_first_admin.sql` in Neon. No emails are sent.
- **Remove someone:** switch their **Access** off. It takes effect immediately and keeps their name on past records.

### Working on the code

`npm run dev` with `VITE_API_URL=https://mpower-admin.pages.dev` in `.env.local` edits the interface against the **live** data. `npm run preview:full` also runs the server code, using `.dev.vars`.

---

## Daily use

| Task | Where |
|---|---|
| Take today's attendance | Dashboard → **Take attendance** → choose course → mark → **Save attendance** |
| Correct a past day | Attendance → change the date (or History → pencil icon) → change marks → Save |
| New admission | Students → **Add student** → on their profile, **Enroll in course** |
| Student stops coming | Profile → enrollment menu → **Edit enrollment** → status Paused or Dropped |
| Retake or extra classes after completion | Enrollment menu → **Reopen** → enter the new total |
| Hide a student without losing history | **Archive** (Delete erases everything permanently) |
| Post a notice | News & updates → **New update** → turn on Published |
| Press `/` anywhere | Search students and courses |

All dates are counted in **Bangladesh time (Asia/Dhaka)**, whatever the device's clock zone.

The dashboard reminds you about missing attendance only for courses that have **class days** set (Courses → Edit → Class days).

---

## Backups and rebuilding

| What | How | Contains |
|---|---|---|
| Students / Attendance / Courses CSV | Backup & export page | Spreadsheets for reports or offline records |
| Full JSON backup | Backup & export → Download full backup | Every table, in restore order |
| Photos | `npm run backup:storage` (needs `.env.restore`) | Both storage buckets, downloaded to `backups/storage/<date>/` |
| Restore | `npm run restore -- <file.json> [--media=<folder>] [--dry-run] [--yes]` | Upserts by id, so running it twice is safe |

Notes on restoring:
- Passwords are never in a backup. Create the admins' logins first; the script matches them by **email** and re-links their history. Admins without a login are skipped with a warning, and their past actions stay in the log without the link.
- The restore runs without a signed-in user, so it does **not** add entries to the activity log. Past activity-log entries are restored as they were.
- `updated_at` timestamps become the time of the restore.
- To rebuild on a new database, follow [Deployment](#deployment), create the admins' logins with their old emails, then run the restore. Use `--dry-run` first, and delete `.env.restore` afterwards.
- The `backups/` folder and `*.backup.json` files are in `.gitignore`. Backups contain phone numbers and addresses, so keep them private.

---

## Connecting the public website

The public site calls this dashboard's API (`VITE_API_URL`) without signing in. Row Level Security allows visitors to read only:

- courses with status Active or Upcoming
- published gallery albums and their images
- published updates whose publish date has passed
- active instructors, published success stories, published FAQs
- site settings

Images are at `/storage/v1/object/public/public-media/<path>`.

**Contact form:** visitors may insert `name`, `phone`, `email`, `subject` and `message`, and nothing else. They can't read messages back. Repeats and bursts are rejected.

Student, attendance, enrollment, admin and audit tables are never readable without an admin login.

---

## Security model

- **Row Level Security on every table.** Access requires a row in `admins` with `is_active = true` for the signed-in user (`is_admin()`). Being logged in is not enough.
- **No secrets in the browser.** Server secrets live only in Cloudflare. The server connects as `gateway`, a database role that can't read any table directly.
- **Login protection.** Passwords are bcrypt hashes. Repeated wrong passwords are blocked for 15 minutes. Changing a password signs out other devices.
- **No sign-ups.** Only super admins can create logins.
- **Database-enforced rules.** Unique attendance per enrollment and date. No future attendance. One enrollment per student and course. Value ranges and text lengths are checked. A course with enrollments can't be deleted.
- **Tamper-proof activity log**, written by triggers. Admins can read it, but nobody can edit or delete it through the API. It stores which fields changed, not their contents.
- **Private student photos**, served through signed links that expire after 30 minutes.
- **Uploads checked twice.** The browser checks the file signature, type and size (15 MB source limit, ≤1.5 MB after compression). The server checks the type and size again (2 MB / 1 MB).
- **Text sanitised.** HTML tags and control characters are stripped before saving, and React escapes everything on display. CSV exports neutralise spreadsheet formulas.
- **HTTP security headers** in `public/_headers`: a strict Content Security Policy, no framing, HSTS, nosniff, and a restrictive Permissions-Policy.

---

## Staying inside the free tiers

| Limit (free plan) | What this app does |
|---|---|
| Neon database | Text rows are tiny. 1,000 students with years of attendance is still only a few MB. |
| Neon storage | Photos are compressed to roughly 150–400 KB plus a ~30 KB thumbnail. The album page shows each album's size. |
| Bandwidth | Thumbnails in lists, lazy-loaded images, long browser caching. |
| Idle database | Neon sleeps when unused and wakes by itself on the next visit, so the first page can take a second longer. |
| Cloudflare Functions (100,000 requests a day) | Every data request and uncached photo counts as one. |
| Cloudflare Pages builds | Only rebuilt when you push code. |

The dashboard loads in one database call. Nothing polls in the background, and pages refetch only after you change something.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Every sign-in fails with "The server could not complete the request" | A server secret is missing or wrong in Cloudflare (Variables and Secrets). Fix it and redeploy. |
| Signed in but see "No admin access" | That login has no active row in `admins`. Run `database/create_first_admin.sql` or add them in Settings → Administrators. |
| Forgotten password | See [Administrators](#administrators). |
| Refreshing a page gives 404 on Cloudflare | `public/_redirects` must be in the deployed `dist/`. It is copied automatically by `npm run build`. |
| "Cannot find module @rollup/rollup-…" during `npm run build` | A known npm bug with optional packages. Delete `node_modules` and `package-lock.json`, then run `npm install` again. |
| Upload fails with "Payload too large" | The image is still over the bucket limit after compression. Try a smaller original. |
| "This course still has enrolled students" | Archive the course instead of deleting it. |

---

## Updating the system

- **Code changes:** commit and push to `main`. Cloudflare rebuilds and deploys automatically. Pushes to other branches get a separate preview URL.
- **Database changes:** add a new numbered file, e.g. `database/migrations/007_….sql`, and apply it with `npm run migrate -- 007_….sql`. Never edit migrations that have already been run on the live project. Keep `src/types/database.ts` in step with any table changes.
- **Type check:** `npm run typecheck`.
