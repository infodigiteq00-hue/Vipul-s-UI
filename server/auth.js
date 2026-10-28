import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { cookies } from './http.js';

const DAYS = 30;

export function hashPassword(pw) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(pw, salt, 64).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(':');
  const a = scryptSync(pw, Buffer.from(salt, 'hex'), 64), b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createSession(db, userId) {
  const token = randomBytes(32).toString('base64url');
  db.prepare(`INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, datetime('now', '+${DAYS} days'))`).run(token, userId);
  return token;
}
export const sessionCookie = (token, maxAge = DAYS * 86400) => `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

/** Logged-in user for this request, or null. */
export function currentUser(db, req) {
  const token = cookies(req).sid;
  if (!token) return null;
  return db.prepare(`SELECT u.id, u.code, u.name, u.username, u.role, u.email, u.phone FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires > datetime('now') AND u.active = 1`).get(token) ?? null;
}

/** First boot: create admin so someone can sign in. Password from ADMIN_PASSWORD, else 'admin' (change it in Users). */
export function ensureAdmin(db) {
  if (db.prepare('SELECT COUNT(*) n FROM users').get().n) return;
  const pw = process.env.ADMIN_PASSWORD || 'admin';
  db.prepare(`INSERT INTO users (code, name, username, role, active, password_hash) VALUES ('USR-0001', 'Administrator', 'admin', 'admin', 1, ?)`).run(hashPassword(pw));
  if (!process.env.ADMIN_PASSWORD) console.warn('Created user “admin” with password “admin” — change it under Admin → Users.');
}
