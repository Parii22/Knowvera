import { SqliteAdapter } from './sqlite/SqliteAdapter.js';
import { SupabaseAdapter } from './supabase/SupabaseAdapter.js';

/**
 * Creates the configured database adapter.
 * Services interact with repositories or db methods rather than raw driver globals.
 */
export function createDatabase(config) {
  if (config.dbProvider === 'supabase') {
    return new SupabaseAdapter({
      supabaseUrl: config.supabaseUrl,
      supabaseAnonKey: config.supabaseAnonKey,
      supabaseServiceRoleKey: config.supabaseServiceRoleKey,
    });
  }
  return new SqliteAdapter(config.sqliteDbPath);
}
