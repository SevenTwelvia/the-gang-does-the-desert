import {
  AVATAR_COLORS,
  NOTIFY_CATEGORIES,
  type Appearance,
  type LockScreenPreview,
  type Me,
  type NicknameChange,
  type NotifyPrefs,
  type OnboardingStep,
  type PayHandles,
  type Person,
  type PersonStatus,
} from '@dg/shared';
import type { DB } from '../db';
import { newId } from '../util/crypto';

export interface UserRow {
  id: string;
  username: string;
  first_name: string;
  last_name: string;
  nickname: string;
  is_admin: 0 | 1;
  is_owner: 0 | 1;
  status: PersonStatus;
  color: string;
  avatar_file_id: string | null;
  pay_handles: string;
  password_hash: string | null;
  password_set_at: number | null;
  onboarding_step: OnboardingStep;
  appearance: Appearance;
  lock_screen_preview: LockScreenPreview;
  notify: string;
  invited_by: string | null;
  created_at: number;
  status_changed_at: number | null;
  status_changed_by: string | null;
}

export function getUser(db: DB, id: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
}

export function getUserByUsername(db: DB, username: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined;
}

export function countUsers(db: DB): number {
  return (db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n;
}

export function usernameTaken(db: DB, username: string, exceptUserId?: string): boolean {
  const row = db.prepare('SELECT id FROM users WHERE username = ?').get(username) as
    { id: string } | undefined;
  return !!row && row.id !== exceptUserId;
}

/** The colour the fewest people have, so the group stays varied. */
export function pickColor(db: DB): string {
  const used = new Map<string, number>();
  for (const r of db.prepare('SELECT color, count(*) AS n FROM users GROUP BY color').all() as {
    color: string;
    n: number;
  }[]) {
    used.set(r.color, r.n);
  }
  let best: string = AVATAR_COLORS[0];
  let bestN = Infinity;
  for (const c of AVATAR_COLORS) {
    const n = used.get(c) ?? 0;
    if (n < bestN) {
      best = c;
      bestN = n;
    }
  }
  return best;
}

export interface NewUser {
  id?: string;
  username: string;
  firstName: string;
  lastName: string;
  isAdmin?: boolean;
  isOwner?: boolean;
  passwordHash?: string | null;
  invitedBy?: string | null;
}

/** Creates a person. The nickname starts as their first name (they can change it right away). */
export function insertUser(db: DB, u: NewUser, now = Date.now()): UserRow {
  const id = u.id ?? newId();
  db.prepare(
    `INSERT INTO users (id, username, first_name, last_name, nickname, kind, is_admin, is_owner, color,
       password_hash, password_set_at, invited_by, created_at)
     VALUES (?, ?, ?, ?, ?, 'member', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    u.username,
    u.firstName,
    u.lastName,
    u.firstName,
    u.isAdmin ? 1 : 0,
    u.isOwner ? 1 : 0,
    pickColor(db),
    u.passwordHash ?? null,
    u.passwordHash ? now : null,
    u.invitedBy ?? null,
    now,
  );
  db.prepare(
    `INSERT INTO nickname_changes (id, user_id, old_nickname, new_nickname, changed_by, created_at)
     VALUES (?, ?, NULL, ?, ?, ?)`,
  ).run(newId(), id, u.firstName, id, now);
  return getUser(db, id)!;
}

export function avatarUrl(row: Pick<UserRow, 'avatar_file_id'>): string | null {
  return row.avatar_file_id ? `/api/avatars/${row.avatar_file_id}` : null;
}

export function toPerson(row: UserRow): Person {
  return {
    id: row.id,
    nickname: row.nickname,
    firstName: row.first_name,
    lastName: row.last_name,
    color: row.color,
    avatarUrl: avatarUrl(row),
    isAdmin: row.is_admin === 1,
    isOwner: row.is_owner === 1,
    status: row.status,
  };
}

export function payHandles(row: UserRow): PayHandles {
  try {
    return JSON.parse(row.pay_handles) as PayHandles;
  } catch {
    return {};
  }
}

/** Notification types that are on for a person (everything starts on). */
export function notifyPrefs(row: Pick<UserRow, 'notify'>): NotifyPrefs {
  let stored: Partial<NotifyPrefs> = {};
  try {
    stored = JSON.parse(row.notify) as Partial<NotifyPrefs>;
  } catch {
    /* default: all on */
  }
  return Object.fromEntries(NOTIFY_CATEGORIES.map((c) => [c, stored[c] !== false])) as NotifyPrefs;
}

export function passkeyCount(db: DB, userId: string): number {
  return (
    db.prepare('SELECT count(*) AS n FROM passkeys WHERE user_id = ?').get(userId) as { n: number }
  ).n;
}

export function toMe(
  db: DB,
  row: UserRow,
  session: { needs_credential: number; reauth_at: number },
  recentAuthMs: number,
): Me {
  return {
    ...toPerson(row),
    username: row.username,
    payHandles: payHandles(row),
    hasPassword: !!row.password_hash,
    passkeyCount: passkeyCount(db, row.id),
    onboardingStep: row.onboarding_step,
    appearance: row.appearance,
    lockScreenPreview: row.lock_screen_preview,
    notify: notifyPrefs(row),
    needsCredential: session.needs_credential === 1,
    recentAuthUntil: session.reauth_at + recentAuthMs,
    createdAt: row.created_at,
  };
}

export function nicknameHistory(db: DB, userId: string, limit = 20): NicknameChange[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.old_nickname, c.new_nickname, c.created_at,
              u.id AS by_id, u.nickname AS by_nickname, u.color AS by_color,
              u.first_name AS by_first, u.last_name AS by_last,
              u.avatar_file_id AS by_avatar
       FROM nickname_changes c LEFT JOIN users u ON u.id = c.changed_by
       WHERE c.user_id = ? ORDER BY c.created_at DESC, c.rowid DESC LIMIT ?`,
    )
    .all(userId, limit) as {
    id: string;
    old_nickname: string | null;
    new_nickname: string;
    created_at: number;
    by_id: string | null;
    by_nickname: string | null;
    by_color: string | null;
    by_first: string | null;
    by_last: string | null;
    by_avatar: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    oldNickname: r.old_nickname,
    newNickname: r.new_nickname,
    createdAt: r.created_at,
    changedBy: r.by_id
      ? {
          id: r.by_id,
          nickname: r.by_nickname!,
          color: r.by_color!,
          firstName: r.by_first!,
          lastName: r.by_last!,
          avatarUrl: avatarUrl({ avatar_file_id: r.by_avatar }),
        }
      : null,
  }));
}
