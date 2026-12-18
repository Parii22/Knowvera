import { LocalAuthProvider } from './LocalAuthProvider.js';
import { SupabaseAuthProvider } from './SupabaseAuthProvider.js';

export function createAuthProvider({ config, db }) {
  if (config.authProvider === 'supabase') {
    return new SupabaseAuthProvider({
      supabaseUrl: config.supabaseUrl,
      supabaseAnonKey: config.supabaseAnonKey,
      db,
    });
  }
  return new LocalAuthProvider({
    db,
    jwtSecret: config.localJwtSecret,
  });
}
