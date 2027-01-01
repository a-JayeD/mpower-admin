-- =====================================================================
-- 006  What the public website and the server code need
--   • readable web addresses (slugs)      • About text and map in settings
--   • contact-form flood protection       • admin checks used by /functions
-- =====================================================================

-- ---------- Visitors may read public content (rows filtered by 003) ---
grant select on public.courses, public.gallery_albums, public.gallery_images, public.updates,
                public.instructors, public.success_stories, public.faqs, public.site_settings
  to anon;

-- ---------- Settings ---------------------------------------------------
alter table public.site_settings
  add column map_embed_url text not null default '' check (char_length(map_embed_url) <= 1000),
  add column about_en      text not null default '' check (char_length(about_en) <= 5000),
  add column about_bn      text not null default '' check (char_length(about_bn) <= 5000);

-- ---------- Slugs ------------------------------------------------------
alter table public.courses        add column slug text;
alter table public.updates        add column slug text;
alter table public.gallery_albums add column slug text;

-- Created from the English title once, then kept, so shared links never break.
create or replace function public.set_slug()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_base  text;
  v_slug  text;
  v_n     integer := 1;
  v_taken boolean;
begin
  if tg_op = 'UPDATE' and coalesce(new.slug, '') = '' then new.slug := old.slug; end if;
  if coalesce(new.slug, '') <> '' then return new; end if;

  v_base := trim(both '-' from left(trim(both '-' from
              regexp_replace(lower(to_jsonb(new) ->> tg_argv[0]), '[^a-z0-9]+', '-', 'g')), 80));
  if v_base = '' then v_base := 'item-' || left(new.id::text, 8); end if;

  perform pg_advisory_xact_lock(hashtext(tg_table_name || ':' || v_base));
  v_slug := v_base;
  loop
    execute format('select exists (select 1 from public.%I where slug = $1 and id <> $2)', tg_table_name)
      into v_taken using v_slug, new.id;
    exit when not v_taken;
    v_n := v_n + 1;
    v_slug := v_base || '-' || v_n;
  end loop;
  new.slug := v_slug;
  return new;
end $$;
revoke all on function public.set_slug() from public;

create trigger set_slug before insert or update on public.courses
  for each row execute function public.set_slug('course_name_en');
create trigger set_slug before insert or update on public.updates
  for each row execute function public.set_slug('title_en');
create trigger set_slug before insert or update on public.gallery_albums
  for each row execute function public.set_slug('title_en');

update public.courses        set slug = null;
update public.updates        set slug = null;
update public.gallery_albums set slug = null;

do $$
declare t text;
begin
  foreach t in array array['courses', 'updates', 'gallery_albums'] loop
    execute format('alter table public.%I alter column slug set not null, add constraint %I unique (slug),
                    add constraint %I check (slug ~ ''^[a-z0-9]+(-[a-z0-9]+)*$'' and char_length(slug) <= 120)',
                   t, t || '_slug_key', t || '_slug_format');
  end loop;
end $$;

-- ---------- Contact form: reject repeats and bursts from visitors ------
-- The website shows its own message for each HINT value.
create or replace function public.contact_messages_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'anon' then return new; end if;
  perform pg_advisory_xact_lock(hashtext('contact_messages_guard'));
  if exists (select 1 from public.contact_messages m
             where m.created_at > now() - interval '1 hour' and m.message = new.message
               and m.phone is not distinct from new.phone and m.email is not distinct from new.email) then
    raise exception 'This message was already sent' using errcode = 'P0001', hint = 'duplicate';
  end if;
  if (select count(*) from public.contact_messages m where m.created_at > now() - interval '1 minute') >= 5
     or (select count(*) from public.contact_messages m where m.created_at > now() - interval '1 hour') >= 40 then
    raise exception 'Too many messages right now' using errcode = 'P0001', hint = 'busy';
  end if;
  return new;
end $$;
revoke all on function public.contact_messages_guard() from public;
create trigger contact_guard before insert on public.contact_messages
  for each row execute function public.contact_messages_guard();

-- ---------- Admin checks for the server code ---------------------------
create or replace function auth.is_active_admin(p_user_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins where id = p_user_id and is_active);
$$;

-- Super admins create logins, or set a new password for an existing one.
-- Returns null when the caller is not an active super admin.
create or replace function auth.save_login(p_caller uuid, p_email text, p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not exists (select 1 from public.admins where id = p_caller and is_active and role = 'super_admin') then
    return null;
  end if;
  insert into auth.users (email, encrypted_password)
  values (lower(btrim(p_email)), extensions.crypt(p_password, extensions.gen_salt('bf', 10)))
  on conflict (email) do update set encrypted_password = excluded.encrypted_password, updated_at = now()
  returning id into v_id;
  delete from auth.refresh_tokens where user_id = v_id;
  return auth.user_json(v_id);
end $$;
revoke all on function auth.is_active_admin(uuid), auth.save_login(uuid, text, text) from public;
grant execute on function auth.is_active_admin(uuid), auth.save_login(uuid, text, text) to gateway;
