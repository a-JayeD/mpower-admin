import { env } from '@/lib/env';
import { supabase } from '@/lib/supabase';
import type { Admin } from '@/types/database';
import { unwrap } from './base';

export async function signIn(email: string, password: string) {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
}

export async function signOut() {
  await supabase.auth.signOut();
}

export async function updatePassword(password: string) {
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
}

/** Super admins only: create a login, or give an existing one a new password. */
export async function saveLogin(email: string, password: string) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`${env.apiUrl}/auth/v1/admin/logins`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { message?: string } | null;
    throw new Error(body?.message ?? 'Could not save the login. Try again.');
  }
}

/** Returns the admin profile for the signed-in user, or null if not an admin. */
export async function fetchAdminProfile(userId: string): Promise<Admin | null> {
  return unwrap(
    await supabase.from('admins').select('*').eq('id', userId).eq('is_active', true).maybeSingle(),
  ) as Admin | null;
}
