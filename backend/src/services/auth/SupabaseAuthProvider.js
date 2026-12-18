import { createClient } from '@supabase/supabase-js';
import { UnauthorizedError, ValidationError } from '../../utils/errors.js';

/**
 * Modular Supabase Auth provider ready for AUTH_PROVIDER=supabase.
 */
export class SupabaseAuthProvider {
  constructor({ supabaseUrl, supabaseAnonKey, db }) {
    if (!supabaseUrl || !supabaseAnonKey) {
      throw new Error('SupabaseAuthProvider requires SUPABASE_URL and SUPABASE_ANON_KEY.');
    }
    this.provider = 'supabase';
    this.client = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    this.db = db;
  }

  async register({ email, password, fullName }) {
    const { data, error } = await this.client.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName || '' } },
    });
    if (error) throw new ValidationError(error.message);
    if (!data.user) throw new ValidationError('Registration failed.');

    return {
      user: {
        id: data.user.id,
        email: data.user.email,
        fullName: fullName || data.user.email,
      },
      accessToken: data.session?.access_token ?? null,
      provider: 'supabase',
      requiresEmailConfirmation: !data.session,
    };
  }

  async login({ email, password }) {
    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error || !data.user || !data.session) {
      throw new UnauthorizedError(error?.message || 'Invalid credentials.');
    }
    return {
      user: {
        id: data.user.id,
        email: data.user.email,
        fullName: data.user.user_metadata?.full_name || data.user.email,
      },
      accessToken: data.session.access_token,
      provider: 'supabase',
    };
  }

  async verifyToken(token) {
    if (!token) throw new UnauthorizedError('Missing bearer token.');
    const { data, error } = await this.client.auth.getUser(token);
    if (error || !data.user) {
      throw new UnauthorizedError('Invalid or expired Supabase token.');
    }
    return {
      id: data.user.id,
      email: data.user.email,
      fullName: data.user.user_metadata?.full_name || data.user.email,
    };
  }
}
