import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { ConflictError, UnauthorizedError, ValidationError } from '../../utils/errors.js';

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  const [salt, keyHex] = String(stored).split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export class LocalAuthProvider {
  constructor({ db, jwtSecret }) {
    this.provider = 'local';
    this.db = db;
    this.jwtSecret = jwtSecret;
  }

  signToken(user) {
    return jwt.sign(
      { sub: user.id, email: user.email, provider: 'local' },
      this.jwtSecret,
      { expiresIn: '7d' }
    );
  }

  async register({ email, password, fullName }) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (!normalizedEmail || !normalizedEmail.includes('@')) {
      throw new ValidationError('Valid email address is required.');
    }
    if (!password || String(password).length < 8) {
      throw new ValidationError('Password must be at least 8 characters long.');
    }

    const existing = this.db.get('SELECT id FROM profiles WHERE email = ?', [normalizedEmail]);
    if (existing) {
      throw new ConflictError('An account with this email already exists.');
    }

    const userId = crypto.randomUUID();
    const passwordHash = hashPassword(password);
    const cleanName = fullName ? String(fullName).trim() : normalizedEmail.split('@')[0];

    this.db.transaction(() => {
      this.db.run(
        'INSERT INTO local_auth_users (id, email, password_hash) VALUES (?, ?, ?)',
        [userId, normalizedEmail, passwordHash]
      );
      this.db.run(
        'INSERT INTO profiles (id, email, full_name) VALUES (?, ?, ?)',
        [userId, normalizedEmail, cleanName]
      );
    });

    const user = { id: userId, email: normalizedEmail, fullName: cleanName };
    return { user, accessToken: this.signToken(user), provider: 'local' };
  }

  async login({ email, password }) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (!normalizedEmail || !password) {
      throw new ValidationError('Email and password are required.');
    }

    const cred = this.db.get(
      'SELECT id, email, password_hash FROM local_auth_users WHERE email = ?',
      [normalizedEmail]
    );
    if (!cred || !verifyPassword(password, cred.password_hash)) {
      throw new UnauthorizedError('Invalid email or password.');
    }

    const profile = this.db.get('SELECT id, email, full_name FROM profiles WHERE id = ?', [cred.id]);
    if (!profile) {
      throw new UnauthorizedError('User profile not found.');
    }

    const user = { id: profile.id, email: profile.email, fullName: profile.full_name };
    return { user, accessToken: this.signToken(user), provider: 'local' };
  }

  async verifyToken(token) {
    if (!token) throw new UnauthorizedError('Missing bearer token.');
    let payload;
    try {
      payload = jwt.verify(token, this.jwtSecret);
    } catch {
      throw new UnauthorizedError('Invalid or expired session token.');
    }
    const profile = this.db.get('SELECT id, email, full_name FROM profiles WHERE id = ?', [
      payload.sub,
    ]);
    if (!profile) {
      throw new UnauthorizedError('User account no longer exists.');
    }
    return { id: profile.id, email: profile.email, fullName: profile.full_name };
  }
}
