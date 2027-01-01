-- =====================================================================
-- 000  Neon foundations: API roles, logins and sessions
--
--  Run files 000 → 006 in order on an empty Neon database.
--  (There is no 004: photos live in Neon Object Storage, and access to them
--  is checked in functions/storage/, not by SQL policies.)
--
--  The server code in /functions connects as the role `gateway`. That role
--  can only call the auth.* functions below: it cannot read any table.
--  Set its password separately (never in this file):
--      alter role gateway with login password '…';
-- =====================================================================

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists auth;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon')          then create role anon nologin;          end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'gateway')       then create role gateway nologin;       end if;
  -- `authenticator` is created when the Neon Data API is switched on, already
  -- with access to `authenticated`.
  if exists (select 1 from pg_roles where rolname = 'authenticator') then
    grant anon to authenticator;
  end if;
end $$;

grant usage on schema public, auth to anon, authenticated;
grant usage on schema auth to gateway;
-- Row Level Security (003) decides which rows signed-in users really see.
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
-- auth.* functions are private unless granted explicitly.
alter default privileges in schema auth revoke execute on functions from public;

-- ---------- Who is calling? (claims of the verified access token) -----
create or replace function auth.jwt() returns jsonb language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
$$;
create or replace function auth.uid() returns uuid language sql stable set search_path = '' as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid;
$$;
revoke all on function auth.jwt(), auth.uid() from public;
grant execute on function auth.jwt(), auth.uid() to anon, authenticated;

-- ---------- Logins ----------------------------------------------------
-- Passwords are bcrypt hashes, the same format Supabase Auth uses, so
-- hashes exported from a Supabase project keep working here.
create table auth.users (
  id                  uuid primary key default gen_random_uuid(),
  email               text not null check (email = lower(btrim(email))),
  encrypted_password  text not null,
  last_sign_in_at     timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint users_email_key unique (email)
);

-- Only SHA-256 hashes of refresh tokens are stored.
create table auth.refresh_tokens (
  token_hash  text primary key,
  session_id  uuid not null,
  user_id     uuid not null references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '30 days',
  used_at     timestamptz
);
create index refresh_tokens_session_idx on auth.refresh_tokens (session_id);
create index refresh_tokens_user_idx    on auth.refresh_tokens (user_id);

create table auth.failed_logins (
  id          bigint generated always as identity primary key,
  email       text not null,
  ip          text not null,
  created_at  timestamptz not null default now()
);
create index failed_logins_created_idx on auth.failed_logins (created_at);

revoke all on all tables in schema auth from public, anon, authenticated, gateway;

create or replace function auth.user_json(p_user_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', u.id, 'email', u.email, 'created_at', u.created_at,
                            'updated_at', u.updated_at, 'last_sign_in_at', u.last_sign_in_at)
  from auth.users u where u.id = p_user_id;
$$;

-- Returns {status: ok | invalid | locked}. Failures are recorded, not raised,
-- because raising would roll the record back.
create or replace function auth.sign_in(p_email text, p_password text, p_ip text, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_email   text := lower(btrim(p_email));
  v_user    auth.users%rowtype;
  v_hash    text;
  v_session uuid := gen_random_uuid();
  v_pair integer; v_ip integer; v_account integer;
begin
  select count(*) filter (where email = v_email and ip = p_ip),
         count(*) filter (where ip = p_ip),
         count(*) filter (where email = v_email)
    into v_pair, v_ip, v_account
  from auth.failed_logins where created_at > now() - interval '15 minutes';
  if v_pair >= 8 or v_ip >= 30 or v_account >= 60 then
    return jsonb_build_object('status', 'locked');
  end if;

  select * into v_user from auth.users where email = v_email;
  -- Unknown emails cost the same time as wrong passwords.
  v_hash := coalesce(v_user.encrypted_password, '$2a$10$7EqJtq98hPqEX7fNZaFWoOhi5sD7v1Qd0m6s0xkKq5l5Q0m7k1n6K');
  if extensions.crypt(p_password, v_hash) is distinct from v_hash or v_user.id is null then
    insert into auth.failed_logins (email, ip) values (left(v_email, 200), left(p_ip, 64));
    delete from auth.failed_logins where created_at < now() - interval '1 day';
    return jsonb_build_object('status', 'invalid');
  end if;

  update auth.users set last_sign_in_at = now() where id = v_user.id;
  delete from auth.refresh_tokens where user_id = v_user.id and expires_at < now();
  insert into auth.refresh_tokens (token_hash, session_id, user_id) values (p_token_hash, v_session, v_user.id);
  return jsonb_build_object('status', 'ok', 'session_id', v_session, 'user', auth.user_json(v_user.id));
end $$;

-- Swaps a refresh token for a new one. A used token stays valid for 30 seconds
-- (two tabs refreshing together); later reuse means it leaked: end the session.
create or replace function auth.refresh_session(p_old_hash text, p_new_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_row auth.refresh_tokens%rowtype;
begin
  select * into v_row from auth.refresh_tokens where token_hash = p_old_hash for update;
  if not found or v_row.expires_at < now() then
    return jsonb_build_object('status', 'invalid');
  end if;
  if v_row.used_at is not null and v_row.used_at < now() - interval '30 seconds' then
    delete from auth.refresh_tokens where session_id = v_row.session_id;
    return jsonb_build_object('status', 'invalid');
  end if;
  update auth.refresh_tokens set used_at = coalesce(used_at, now()) where token_hash = p_old_hash;
  insert into auth.refresh_tokens (token_hash, session_id, user_id) values (p_new_hash, v_row.session_id, v_row.user_id);
  return jsonb_build_object('status', 'ok', 'session_id', v_row.session_id, 'user', auth.user_json(v_row.user_id));
end $$;

create or replace function auth.sign_out(p_user_id uuid, p_session_id uuid, p_scope text)
returns void language sql security definer set search_path = '' as $$
  delete from auth.refresh_tokens
  where user_id = p_user_id
    and case p_scope when 'local'  then session_id =  p_session_id
                     when 'others' then session_id <> p_session_id
                     else true end;
$$;

-- Changing a password signs out every other device.
create or replace function auth.set_password(p_user_id uuid, p_session_id uuid, p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  update auth.users
     set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf', 10)), updated_at = now()
   where id = p_user_id;
  delete from auth.refresh_tokens where user_id = p_user_id and session_id <> p_session_id;
  return auth.user_json(p_user_id);
end $$;

-- ---------- API: the gateway may call these, nobody else ---------------
revoke all on all functions in schema auth from public;
grant execute on function auth.jwt(), auth.uid() to anon, authenticated;
grant execute on function auth.user_json(uuid), auth.sign_in(text, text, text, text),
  auth.refresh_session(text, text), auth.sign_out(uuid, uuid, text),
  auth.set_password(uuid, uuid, text) to gateway;
