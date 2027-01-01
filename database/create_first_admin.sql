-- =====================================================================
-- Create the FIRST administrator, or recover a lost super admin password.
-- Run in the Neon SQL Editor after the migrations. Replace both values and
-- do not save the real password in this file.
-- Later admins are added in the dashboard: Settings → Administrators.
-- =====================================================================
with login as (
  insert into auth.users (email, encrypted_password)
  values (lower('owner@example.com'), extensions.crypt('CHANGE-THIS-PASSWORD', extensions.gen_salt('bf', 10)))
  on conflict (email) do update set encrypted_password = excluded.encrypted_password, updated_at = now()
  returning id, email
)
insert into public.admins (id, email, full_name, role, is_active)
select id, email, 'Owner', 'super_admin', true from login
on conflict (id) do update set role = 'super_admin', is_active = true;
