import { SESSION_DAYS } from '@dg/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DB } from '../db';
import { requestOrigin } from '../http/origin';
import { getUser, type UserRow } from '../users/repo';
import { randomToken, sha256 } from '../util/crypto';

export type AuthMethod = 'passkey' | 'password' | 'recovery';

export interface SessionRow {
  id: string;
  user_id: string;
  auth_method: AuthMethod;
  device_label: string;
  device_hash: string | null;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  reauth_at: number;
  needs_credential: 0 | 1;
}

export interface Auth {
  session: SessionRow;
  user: UserRow;
}

const DAY = 24 * 60 * 60 * 1000;
export const SESSION_MS = SESSION_DAYS * DAY;
/** Sessions slide forward when used, at most this often (saves a write per request). */
const RENEW_EVERY_MS = 60 * 60 * 1000;
const DEVICE_COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60; // browsers cap cookies at 400 days

/**
 * Cookies are host-only (no Domain), so each address the app is reached on keeps its own
 * sign-in. Over https they use the __Host- prefix, which browsers only accept when Secure,
 * host-only and Path=/.
 */
export function cookieNames(https: boolean) {
  return https
    ? { session: '__Host-dg_session', device: '__Host-dg_device' }
    : { session: 'dg_session', device: 'dg_device' };
}

export function createSession(
  db: DB,
  args: {
    userId: string;
    method: AuthMethod;
    deviceLabel: string;
    deviceHash: string | null;
    needsCredential?: boolean;
  },
  now = Date.now(),
): { token: string; session: SessionRow } {
  const token = randomToken();
  const id = sha256(token);
  db.prepare(
    `INSERT INTO sessions (id, user_id, auth_method, device_label, device_hash, created_at, last_seen_at,
       expires_at, reauth_at, needs_credential)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    args.userId,
    args.method,
    args.deviceLabel,
    args.deviceHash,
    now,
    now,
    now + SESSION_MS,
    now,
    args.needsCredential ? 1 : 0,
  );
  return {
    token,
    session: db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow,
  };
}

/** Finds the session for a cookie token. Expired sessions and people without access get null. */
export function findSession(db: DB, token: string, now = Date.now()): Auth | null {
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sha256(token)) as
    SessionRow | undefined;
  if (!session || session.expires_at <= now) return null;
  const user = getUser(db, session.user_id);
  if (!user || user.status !== 'active') return null;
  return { session, user };
}

/** Slides the expiry forward on use. Returns true when the cookie should be re-sent. */
export function touchSession(db: DB, session: SessionRow, now = Date.now()): boolean {
  if (now - session.last_seen_at < RENEW_EVERY_MS) return false;
  db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(
    now,
    now + SESSION_MS,
    session.id,
  );
  session.last_seen_at = now;
  session.expires_at = now + SESSION_MS;
  return true;
}

export function deleteSession(db: DB, id: string): void {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
}

export function deleteUserSessions(db: DB, userId: string, exceptId?: string): number {
  return db
    .prepare('DELETE FROM sessions WHERE user_id = ? AND id IS NOT ?')
    .run(userId, exceptId ?? null).changes;
}

export function markReauth(db: DB, session: SessionRow, now = Date.now()): void {
  db.prepare('UPDATE sessions SET reauth_at = ? WHERE id = ?').run(now, session.id);
  session.reauth_at = now;
}

export function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string): void {
  const { https } = requestOrigin(req);
  reply.setCookie(cookieNames(https).session, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: https,
    maxAge: SESSION_MS / 1000,
  });
}

export function clearSessionCookie(req: FastifyRequest, reply: FastifyReply): void {
  const { https } = requestOrigin(req);
  reply.clearCookie(cookieNames(https).session, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: https,
  });
}

export function readSessionToken(req: FastifyRequest): string | undefined {
  const { https } = requestOrigin(req);
  return req.cookies[cookieNames(https).session];
}

/**
 * A long-lived random device cookie, so we can tell a person when their account signs in
 * somewhere new. Returns the device id (creating the cookie if needed).
 */
export function ensureDeviceId(req: FastifyRequest, reply: FastifyReply): string {
  const { https } = requestOrigin(req);
  const name = cookieNames(https).device;
  const existing = req.cookies[name];
  if (existing && /^[A-Za-z0-9_-]{20,64}$/.test(existing)) return existing;
  const id = randomToken(18);
  reply.setCookie(name, id, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: https,
    maxAge: DEVICE_COOKIE_MAX_AGE_S,
  });
  return id;
}
