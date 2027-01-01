import { neon } from '@neondatabase/serverless';
import type { Env } from './http';

type AuthFunction = 'sign_in' | 'refresh_session' | 'sign_out' | 'set_password' | 'save_login' | 'is_active_admin' | 'user_json';

/** Call one of the auth.* database functions (the only thing this role may do). */
export async function callAuth<T>(env: Env, fn: AuthFunction, ...args: unknown[]): Promise<T> {
  const sql = neon(env.DATABASE_URL);
  const rows = await sql.query(`select auth.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as r`, args);
  return rows[0]?.r as T;
}
