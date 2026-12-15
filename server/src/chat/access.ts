import { forbidden } from '../http/errors';
import type { Services } from '../services';
import type { UserRow } from '../users/repo';
import type { DB } from '../db';

/**
 * Who sees what in the chat. Every active member sees everything and can post anytime.
 * People who left or were removed see nothing.
 */
export interface Viewer {
  user: UserRow;
  now: number;
  admin: boolean;
}

export function viewerFor(_db: DB, user: UserRow, now: number): Viewer {
  return {
    user,
    now,
    admin: user.status === 'active' && user.is_admin === 1,
  };
}

/** The signed-in person's view of the chat. People who left or were removed see nothing. */
export function chatViewer(s: Services, user: UserRow): Viewer {
  if (user.status !== 'active') throw forbidden('You’re not in the group anymore.');
  return viewerFor(s.db, user, s.now());
}

/** Active members can post anytime. */
export function canPost(v: Viewer): boolean {
  return v.user.status === 'active';
}

export function requirePost(v: Viewer): void {
  if (!canPost(v)) {
    throw forbidden('You’re not in the group anymore.');
  }
}

export interface VisibleRow {
  written_at: number;
  about_trip: string | null;
}

export function canSeeMessage(v: Viewer, _m: VisibleRow): boolean {
  return v.user.status === 'active';
}

/**
 * The same rule as canSeeMessage, as SQL for the messages table under `alias`.
 */
export function visibleSql(v: Viewer, _alias = 'm'): { sql: string; params: (number | string)[] } {
  return { sql: v.user.status === 'active' ? '1' : '0', params: [] };
}

/** Everyone still in the group, each with their view (for live events and pushes). */
export function activeViewers(s: Services): Viewer[] {
  const now = s.now();
  const users = s.db.prepare("SELECT * FROM users WHERE status = 'active'").all() as UserRow[];
  return users.map((u) => viewerFor(s.db, u, now));
}
