import { INVITE_DAYS_DEFAULT, type InviteSummary, type PersonKind } from '@dg/shared';
import type { DB } from '../db';
import type { DerivedKeys } from '../keys';
import { hmac, inviteToken, newId } from '../util/crypto';

export interface InviteRow {
  id: string;
  token_hash: string;
  kind: PersonKind;
  trip_id: string | null;
  created_by: string;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  used_by: string | null;
  revoked_at: number | null;
  revoked_by: string | null;
}

const DAY = 24 * 60 * 60 * 1000;

export function tokenHash(keys: DerivedKeys, token: string): string {
  return hmac(keys.tokens, `invite:${token}`);
}

/** Creates a single-use invite. The token is returned once; only its fingerprint is kept. */
export function createInvite(
  db: DB,
  keys: DerivedKeys,
  args: { kind: PersonKind; tripId: string | null; createdBy: string; days?: number },
  now: number,
): { row: InviteRow; token: string } {
  const token = inviteToken();
  const id = newId();
  db.prepare(
    `INSERT INTO invites (id, token_hash, kind, trip_id, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    tokenHash(keys, token),
    args.kind,
    args.tripId,
    args.createdBy,
    now,
    now + (args.days ?? INVITE_DAYS_DEFAULT) * DAY,
  );
  return { row: getInvite(db, id)!, token };
}

export function getInvite(db: DB, id: string): InviteRow | undefined {
  return db.prepare('SELECT * FROM invites WHERE id = ?').get(id) as InviteRow | undefined;
}

export function findInviteByToken(db: DB, keys: DerivedKeys, token: string): InviteRow | undefined {
  return db.prepare('SELECT * FROM invites WHERE token_hash = ?').get(tokenHash(keys, token)) as
    InviteRow | undefined;
}

export function inviteStatus(row: InviteRow, now: number): InviteSummary['status'] {
  if (row.revoked_at) return 'revoked';
  if (row.used_at) return 'used';
  if (row.expires_at <= now) return 'expired';
  return 'pending';
}

export function listInvites(db: DB, now: number): InviteSummary[] {
  const rows = db
    .prepare(
      `SELECT i.*, c.nickname AS creator_nickname, u.nickname AS used_nickname,
              t.name AS trip_name
       FROM invites i
       JOIN users c ON c.id = i.created_by LEFT JOIN users u ON u.id = i.used_by
       LEFT JOIN trips t ON t.id = i.trip_id
       WHERE i.created_at > ? OR (i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ?)
       ORDER BY i.created_at DESC LIMIT 100`,
    )
    .all(now - 30 * DAY, now) as (InviteRow & {
    creator_nickname: string;
    used_nickname: string | null;
    trip_name: string | null;
  })[];
  return rows.map((r) => toInviteSummary(r, r.creator_nickname, r.used_nickname, now, r.trip_name));
}

export function toInviteSummary(
  row: InviteRow,
  creatorNickname: string,
  usedNickname: string | null,
  now: number,
  tripName: string | null = null,
): InviteSummary {
  return {
    id: row.id,
    kind: row.kind,
    trip: row.trip_id && tripName !== null ? { id: row.trip_id, name: tripName } : null,
    createdBy: { id: row.created_by, nickname: creatorNickname },
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    usedBy: row.used_by ? { id: row.used_by, nickname: usedNickname ?? '' } : null,
    revokedAt: row.revoked_at,
    status: inviteStatus(row, now),
  };
}
