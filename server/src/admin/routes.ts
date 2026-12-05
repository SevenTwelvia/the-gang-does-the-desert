import type { FastifyInstance } from 'fastify';
import {
  RECOVERY_CODE_HOURS,
  createInviteSchema,
  formatCode,
  setAdminSchema,
  tripStatus,
  type AdminMember,
  type CreatedInvite,
  type IssuedRecoveryCode,
  type RecoverySheet,
  type SecurityEvent,
  type SecuritySummary,
} from '@dg/shared';
import { requireAdmin, requireOwner, requireRecentAuth } from '../auth/guards';
import { deleteUserSessions } from '../auth/sessions';
import { badRequest, forbidden, notFound, parse } from '../http/errors';
import { requestOrigin } from '../http/origin';
import {
  createInvite,
  getInvite,
  inviteStatus,
  listInvites,
  toInviteSummary,
} from '../invites/service';
import { endUserLocations } from '../chat/repo';
import { toRecoverySheet } from '../keys';
import { logSecurityEvent } from '../security/events';
import type { Services } from '../services';
import { dates, getTrip, type TripRow } from '../trips/repo';
import { getUser, passkeyCount, toPerson, type UserRow } from '../users/repo';
import { hmac, newId, readableCode } from '../util/crypto';

const DAY = 24 * 60 * 60 * 1000;

function activeTarget(s: Services, id: string): UserRow {
  const row = getUser(s.db, id);
  if (!row) throw notFound('We couldn’t find that person.');
  return row;
}

export function registerAdminRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/admin/members', async (req): Promise<{ members: AdminMember[] }> => {
    requireAdmin(req);
    const rows = s.db
      .prepare(
        `SELECT u.*, (SELECT max(last_seen_at) FROM sessions WHERE user_id = u.id) AS last_seen,
                i.nickname AS inviter_nickname
         FROM users u LEFT JOIN users i ON i.id = u.invited_by
         ORDER BY u.status = 'active' DESC, u.is_owner DESC, u.is_admin DESC, u.nickname COLLATE NOCASE`,
      )
      .all() as (UserRow & { last_seen: number | null; inviter_nickname: string | null })[];
    return {
      members: rows.map((r) => ({
        ...toPerson(r),
        username: r.username,
        createdAt: r.created_at,
        lastSeenAt: r.last_seen,
        hasPassword: !!r.password_hash,
        passkeyCount: passkeyCount(s.db, r.id),
        invitedBy: r.invited_by ? { id: r.invited_by, nickname: r.inviter_nickname ?? '' } : null,
      })),
    };
  });

  app.put('/api/admin/members/:id/admin', async (req) => {
    const auth = requireAdmin(req);
    requireRecentAuth(s, auth);
    const { id } = req.params as { id: string };
    const { isAdmin } = parse(setAdminSchema, req.body);
    const target = activeTarget(s, id);
    if (target.is_owner) throw forbidden('The owner is always an admin.');
    if (target.status !== 'active') throw badRequest('That person no longer has access.');
    if (target.kind !== 'member') throw badRequest('Guests can’t be admins.');
    if ((target.is_admin === 1) !== isAdmin) {
      s.db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(isAdmin ? 1 : 0, target.id);
      logSecurityEvent(s.db, {
        type: isAdmin ? 'admin_granted' : 'admin_revoked',
        userId: target.id,
        actorId: auth.user.id,
      });
      s.hub.send(target.id, { type: 'me-changed' });
      s.hub.broadcast({ type: 'people-changed' });
    }
    return { person: toPerson(getUser(s.db, target.id)!) };
  });

  /** Removing someone: their posts and photos stay; their access ends. */
  app.post('/api/admin/members/:id/remove', async (req) => {
    const auth = requireAdmin(req);
    const { id } = req.params as { id: string };
    const target = activeTarget(s, id);
    if (target.is_owner) throw forbidden('The owner can’t be removed.');
    if (target.id === auth.user.id)
      throw badRequest('To leave yourself, use Leave the group in Settings.');
    if (target.status === 'active') {
      const now = s.now();
      s.db
        .prepare(
          "UPDATE users SET status = 'removed', is_admin = 0, status_changed_at = ?, status_changed_by = ? WHERE id = ?",
        )
        .run(now, auth.user.id, target.id);
      deleteUserSessions(s.db, target.id);
      s.hub.signOut(target.id);
      endUserLocations(s, target.id, now);
      s.hub.broadcast({ type: 'people-changed' });
      logSecurityEvent(
        s.db,
        { type: 'member_removed', userId: target.id, actorId: auth.user.id },
        now,
      );
    }
    return { person: toPerson(getUser(s.db, target.id)!) };
  });

  app.post('/api/admin/members/:id/restore', async (req) => {
    const auth = requireAdmin(req);
    const { id } = req.params as { id: string };
    const target = activeTarget(s, id);
    if (target.status !== 'active') {
      const now = s.now();
      s.db
        .prepare(
          "UPDATE users SET status = 'active', status_changed_at = ?, status_changed_by = ? WHERE id = ?",
        )
        .run(now, auth.user.id, target.id);
      s.hub.broadcast({ type: 'people-changed' });
      logSecurityEvent(
        s.db,
        { type: 'member_restored', userId: target.id, actorId: auth.user.id },
        now,
      );
    }
    return { person: toPerson(getUser(s.db, target.id)!) };
  });

  // ---- Invites ----

  app.post('/api/admin/invites', async (req): Promise<CreatedInvite> => {
    const auth = requireAdmin(req);
    const input = parse(createInviteSchema, req.body);
    const now = s.now();
    // Guest invites are for one trip that hasn't ended; member invites aren't tied to one.
    let trip: TripRow | undefined;
    if (input.kind === 'guest') {
      trip = input.tripId ? getTrip(s.db, input.tripId) : undefined;
      if (!trip) throw badRequest('Pick the trip this guest is coming on.', 'tripId');
      if (tripStatus(dates(trip), now) === 'past') {
        throw badRequest('That trip is over. Pick an upcoming trip.', 'tripId');
      }
    }
    const { row, token } = createInvite(
      s.db,
      s.keys,
      {
        kind: input.kind,
        tripId: trip?.id ?? null,
        createdBy: auth.user.id,
        ...(input.days ? { days: input.days } : {}),
      },
      now,
    );
    logSecurityEvent(
      s.db,
      { type: 'invite_created', actorId: auth.user.id, data: { kind: row.kind, inviteId: row.id } },
      now,
    );
    return {
      invite: toInviteSummary(row, auth.user.nickname, null, now, trip?.name ?? null),
      url: `${requestOrigin(req).origin}/i/${token}`,
    };
  });

  app.get('/api/admin/invites', async (req) => {
    requireAdmin(req);
    return { invites: listInvites(s.db, s.now()) };
  });

  app.delete('/api/admin/invites/:id', async (req) => {
    const auth = requireAdmin(req);
    const { id } = req.params as { id: string };
    const row = getInvite(s.db, id);
    if (!row) throw notFound('That invite is gone.');
    const now = s.now();
    if (inviteStatus(row, now) === 'pending') {
      s.db
        .prepare('UPDATE invites SET revoked_at = ?, revoked_by = ? WHERE id = ?')
        .run(now, auth.user.id, id);
      logSecurityEvent(
        s.db,
        { type: 'invite_revoked', actorId: auth.user.id, data: { inviteId: id } },
        now,
      );
    }
    return { invites: listInvites(s.db, now) };
  });

  // ---- Account recovery: a one-time code, handed over privately ----

  app.post('/api/admin/members/:id/recovery-code', async (req): Promise<IssuedRecoveryCode> => {
    const auth = requireAdmin(req);
    requireRecentAuth(s, auth);
    const { id } = req.params as { id: string };
    const target = activeTarget(s, id);
    if (target.status !== 'active')
      throw badRequest('That person no longer has access. Restore them first.');
    if (target.id === auth.user.id) throw badRequest('Ask another admin to make a code for you.');
    const now = s.now();
    const code = readableCode(8);
    const expiresAt = now + RECOVERY_CODE_HOURS * 60 * 60 * 1000;
    s.db
      .prepare(
        'UPDATE recovery_codes SET revoked_at = ? WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL',
      )
      .run(now, target.id);
    s.db
      .prepare(
        'INSERT INTO recovery_codes (id, user_id, code_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        newId(),
        target.id,
        hmac(s.keys.tokens, `recovery:${code}`),
        auth.user.id,
        now,
        expiresAt,
      );
    logSecurityEvent(
      s.db,
      { type: 'recovery_issued', userId: target.id, actorId: auth.user.id },
      now,
    );
    // The account's owner hears about it on any device still signed in.
    s.notifier.notify(
      target.id,
      'account_change',
      { change: 'recovery_code', by: auth.user.nickname, at: now },
      {
        title: 'Recovery code made for your account',
        body: `${auth.user.nickname} made a one-time recovery code for your account. Not expecting it? Tell an admin.`,
        url: '/settings',
        tag: 'recovery-code',
      },
    );
    return { code: formatCode(code), expiresAt };
  });

  // ---- Security ----

  app.get('/api/admin/security', async (req): Promise<SecuritySummary> => {
    requireAdmin(req);
    const rows = s.db
      .prepare(
        `SELECT e.id, e.type, e.created_at, e.data, e.user_id, u.nickname AS user_nickname, e.actor_id, a.nickname AS actor_nickname
         FROM security_events e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN users a ON a.id = e.actor_id
         WHERE e.type IN ('new_device','recovery_issued','recovery_used','admin_granted','admin_revoked','member_removed',
           'member_restored','member_left','address_blocked','address_unblocked','invite_created','account_created','setup_completed')
         ORDER BY e.created_at DESC LIMIT 50`,
      )
      .all() as {
      id: string;
      type: string;
      created_at: number;
      data: string;
      user_id: string | null;
      user_nickname: string | null;
      actor_id: string | null;
      actor_nickname: string | null;
    }[];
    const recentEvents: SecurityEvent[] = rows.map((r) => ({
      id: r.id,
      type: r.type,
      createdAt: r.created_at,
      user: r.user_id ? { id: r.user_id, nickname: r.user_nickname ?? '' } : null,
      actor: r.actor_id ? { id: r.actor_id, nickname: r.actor_nickname ?? '' } : null,
      data: JSON.parse(r.data) as Record<string, unknown>,
    }));
    return {
      blockedThisWeek: s.blocker.blockedSince(s.now() - 7 * DAY),
      blocked: s.blocker.list(),
      recentEvents,
    };
  });

  app.delete('/api/admin/blocked/:address', async (req) => {
    const auth = requireAdmin(req);
    const { address } = req.params as { address: string };
    s.blocker.unblock(decodeURIComponent(address), auth.user.id);
    return { blocked: s.blocker.list() };
  });

  /** The printed recovery sheet: the owner (and one trusted friend) keep the master key on paper. */
  app.get('/api/admin/recovery-sheet', async (req): Promise<RecoverySheet> => {
    const auth = requireOwner(req);
    requireRecentAuth(s, auth);
    const sheet = toRecoverySheet(s.masterKey);
    logSecurityEvent(s.db, {
      type: 'recovery_sheet_viewed',
      userId: auth.user.id,
      actorId: auth.user.id,
    });
    const created = s.db
      .prepare("SELECT value FROM app_state WHERE key = 'master_key_created_at'")
      .get() as { value: string } | undefined;
    return { ...sheet, createdAt: created ? Number(created.value) : 0 };
  });
}
