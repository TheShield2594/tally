import crypto from 'node:crypto';
import { plain } from './db.js';

const SESSION_DAYS = 30;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, 'base64');
  const key = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: +N, r: +r, p: +p });
  return crypto.timingSafeEqual(key, expected);
}

// The same check without blocking the event loop: scrypt runs on libuv's thread pool.
const scryptAsync = (pw, salt, len, opts) => new Promise((res, rej) => crypto.scrypt(pw, salt, len, opts, (e, k) => (e ? rej(e) : res(k))));
const DUMMY_HASH = hashPassword('timing-dummy');

/** Async password check for sign-in. Unknown users are checked against a dummy hash, so they take as long. */
export async function verifyPasswordAsync(password, stored) {
  const known = typeof stored === 'string';
  const parts = (known ? stored : DUMMY_HASH).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: +N, r: +r, p: +p });
  return known && crypto.timingSafeEqual(key, expected);
}

export function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function createSession(db, userId) {
  const token = randomToken();
  const expires = Date.now() + SESSION_DAYS * 86400000;
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), userId, expires);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  return { token, maxAge: SESSION_DAYS * 86400 };
}

export function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

export function userFromSession(db, token) {
  if (!token) return null;
  const row = db.prepare(`
    SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha256(token), Date.now());
  return plain(row) || null;
}

/** The key's owner, and whether it's their read-only key. */
export function userFromApiKey(db, key) {
  if (!key) return null;
  const hash = sha256(key);
  const user = plain(db.prepare('SELECT * FROM users WHERE api_key_hash = ? OR read_key_hash = ?').get(hash, hash));
  return user ? { user, readOnly: user.api_key_hash !== hash } : null;
}

export function publicUser(u) {
  return {
    id: u.id, username: u.username, is_admin: !!u.is_admin, main_currency: u.main_currency,
    budget: u.budget, theme: u.theme, has_api_key: !!u.api_key_hash, has_read_key: !!u.read_key_hash, has_calendar_feed: !!u.calendar_token,
    two_factor: !!u.totp_enabled,
    remind_hour: u.remind_hour, default_notify: !!u.default_notify, default_reminder_days: u.default_reminder_days.split(',').map(Number), budget_alert: !!u.budget_alert, show_my_share: !!u.show_my_share,
  };
}

/** Small in-memory limiter for sign-in attempts, keyed by IP and username. */
export class RateLimiter {
  constructor({ max = 10, windowMs = 15 * 60000 } = {}) {
    this.max = max;
    this.windowMs = windowMs;
    this.hits = new Map();
    this.lastSweep = Date.now();
  }
  // Drop keys whose attempts have all expired, at most once per window.
  // Active lockouts keep their recent attempts, so they're never evicted early.
  sweep(now) {
    if (now - this.lastSweep < this.windowMs) return;
    this.lastSweep = now;
    for (const [k, list] of this.hits) if (!list.some((t) => now - t < this.windowMs)) this.hits.delete(k);
  }
  check(key) {
    const now = Date.now();
    this.sweep(now);
    const list = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    this.hits.set(key, list);
    return list.length < this.max;
  }
  hit(key) {
    const list = this.hits.get(key) || [];
    list.push(Date.now());
    this.hits.set(key, list);
  }
  reset(key) {
    this.hits.delete(key);
  }
}
