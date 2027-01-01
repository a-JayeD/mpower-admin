import { createClient } from '@supabase/supabase-js';
import { env } from './env';

/**
 * Browser client. The supabase-js library is used only as a client: it talks to
 * our own API in /functions, which runs on Neon. Every private table is protected
 * by Row Level Security (see database/migrations/003_rls_policies.sql).
 * 'public' is a placeholder for the key the library insists on; it grants nothing.
 */
export const supabase = createClient(env.apiUrl, 'public', {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storageKey: 'mpower-admin-auth',
  },
});

export const BUCKETS = {
  publicMedia: 'public-media',
  studentPhotos: 'student-photos',
} as const;
