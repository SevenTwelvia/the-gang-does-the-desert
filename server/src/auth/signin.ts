import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Me } from '@dg/shared';
import type { DB } from '../db';
import { logSecurityEvent } from '../security/events';
import { describeDevice } from '../security/device';
import type { Services } from '../services';
import { toMe, type UserRow } from '../users/repo';
import { hmac } from '../util/crypto';
import { createSession, ensureDeviceId, setSessionCookie, type AuthMethod } from './sessions';

/** New accounts sign in again from the iPhone Home Screen app during setup; don't alarm them. */
const NEW_ACCOUNT_GRACE_MS = 60 * 60 * 1000;

export function deviceInfo(s: Services, req: FastifyRequest, reply: FastifyReply) {
  const body = (req.body ?? {}) as { display?: unknown };
  const display = typeof body.display === 'string' ? body.display : undefined;
  const { label, device } = describeDevice(req.headers['user-agent'], display);
  const deviceId = ensureDeviceId(req, reply);
  return { label, device, deviceHash: hmac(s.keys.tokens, `device:${deviceId}`) };
}

/** Remembers a device; returns true when it's new for this person. */
export function recordDevice(
  db: DB,
  userId: string,
  deviceHash: string,
  label: string,
  now: number,
): boolean {
  const known = db
    .prepare('SELECT 1 FROM known_devices WHERE user_id = ? AND device_hash = ?')
    .get(userId, deviceHash);
  db.prepare(
    `INSERT INTO known_devices (user_id, device_hash, label, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, device_hash) DO UPDATE SET label = excluded.label, last_seen_at = excluded.last_seen_at`,
  ).run(userId, deviceHash, label, now, now);
  return !known;
}

/**
 * Starts a session after any successful sign-in: sets the cookie, records the device and
 * alerts the account's owner (only them) when it's a device the account hasn't used before.
 */
export function completeSignIn(
  s: Services,
  req: FastifyRequest,
  reply: FastifyReply,
  user: UserRow,
  method: AuthMethod,
  opts: { needsCredential?: boolean } = {},
): Me {
  const now = s.now();
  const { label, deviceHash } = deviceInfo(s, req, reply);
  const { token, session } = createSession(
    s.db,
    {
      userId: user.id,
      method,
      deviceLabel: label,
      deviceHash,
      needsCredential: opts.needsCredential ?? false,
    },
    now,
  );
  setSessionCookie(req, reply, token);
  const isNew = recordDevice(s.db, user.id, deviceHash, label, now);
  logSecurityEvent(
    s.db,
    { type: 'sign_in', userId: user.id, address: req.ip, data: { method, device: label } },
    now,
  );
  if (isNew && now - user.created_at > NEW_ACCOUNT_GRACE_MS) {
    logSecurityEvent(
      s.db,
      { type: 'new_device', userId: user.id, data: { device: label, method } },
      now,
    );
    s.notifier.notify(
      user.id,
      'new_device',
      { device: label, method, at: now },
      {
        title: 'New sign-in to your account',
        body: `${label}. Not you? Ask an admin for help.`,
        url: '/settings',
        tag: 'new-device',
      },
    );
  }
  return toMe(s.db, user, session, s.recentAuthMs);
}
