import type { DB } from '../db';
import { newId } from '../util/crypto';

export type SecurityEventType =
  | 'setup_completed'
  | 'account_created'
  | 'sign_in'
  | 'sign_in_failed'
  | 'new_device'
  | 'sign_out'
  | 'passkey_added'
  | 'passkey_removed'
  | 'password_set'
  | 'password_removed'
  | 'username_changed'
  | 'invite_created'
  | 'invite_revoked'
  | 'recovery_issued'
  | 'recovery_used'
  | 'recovery_failed'
  | 'admin_granted'
  | 'admin_revoked'
  | 'member_removed'
  | 'member_restored'
  | 'member_left'
  | 'address_blocked'
  | 'address_unblocked'
  | 'recovery_sheet_viewed'
  | 'trip_deleted';

export interface SecurityEventInput {
  type: SecurityEventType;
  userId?: string | null;
  actorId?: string | null;
  address?: string | null;
  data?: Record<string, unknown>;
}

export function logSecurityEvent(db: DB, e: SecurityEventInput, now = Date.now()): void {
  db.prepare(
    `INSERT INTO security_events (id, type, user_id, actor_id, address, data, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    newId(),
    e.type,
    e.userId ?? null,
    e.actorId ?? null,
    e.address ?? null,
    JSON.stringify(e.data ?? {}),
    now,
  );
}
