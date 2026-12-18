import { createClient } from '@supabase/supabase-js';

/**
 * Supabase PostgreSQL database adapter boundary.
 * Mirrors the repository/query interface used by SqliteAdapter so services remain storage-agnostic.
 * When DB_PROVIDER=supabase is enabled, user-scoped clients enforce Supabase RLS via user JWTs.
 */
export class SupabaseAdapter {
  constructor({ supabaseUrl, supabaseAnonKey, supabaseServiceRoleKey }) {
    if (!supabaseUrl || !supabaseAnonKey) {
      throw new Error(
        'SupabaseAdapter requires SUPABASE_URL and SUPABASE_ANON_KEY when DB_PROVIDER=supabase.'
      );
    }
    this.provider = 'supabase';
    this.supabaseUrl = supabaseUrl;
    this.supabaseAnonKey = supabaseAnonKey;
    this.supabaseServiceRoleKey = supabaseServiceRoleKey || '';
  }

  forUser(accessToken) {
    return createClient(this.supabaseUrl, this.supabaseAnonKey, {
      global: {
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
      },
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  forServiceRole() {
    if (!this.supabaseServiceRoleKey) {
      throw new Error('SUPABASE_SERVICE_ROLE_KEY is required for background job execution.');
    }
    return createClient(this.supabaseUrl, this.supabaseServiceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  close() {}
}
