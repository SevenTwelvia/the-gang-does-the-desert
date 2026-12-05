import type { GuestWindow } from '@dg/shared';
import { forbidden } from '../http/errors';
import type { Services } from '../services';
import { guestChatEnd, guestChatLastDay, toLite, visibleTrips, type TripRow } from '../trips/repo';
import type { UserRow } from '../users/repo';
import type { DB } from '../db';

/**
 * Who sees what in the chat (requirements §3 and §12). Members see everything. Guests see only
 * their windows: for each trip they're a guest on and going to, from when they RSVP'd going to
 * the end of the window's last day (camp time). Automatic posts about a trip also need the guest
 * to be able to see that trip. Guests post only while a window is open.
 */
export interface Viewer {
  user: UserRow;
  now: number;
  member: boolean;
  admin: boolean;
  /** Guests: their windows (members: none, they see everything). */
  windows: GuestWindow[];
  /** Guests: the trips they can see (for automatic posts about a trip). */
  tripIds: Set<string>;
}

type WindowTrip = TripRow & { going_at: number };

/** A guest's windows, one per trip they're a guest on and going to. */
export function guestWindows(db: DB, user: UserRow): GuestWindow[] {
  const rows = db
    .prepare(
      `SELECT t.*, r.going_at FROM trip_guests g
       JOIN trips t ON t.id = g.trip_id
       JOIN rsvps r ON r.trip_id = g.trip_id AND r.user_id = g.user_id
       WHERE g.user_id = ? AND r.status = 'going' AND r.going_at IS NOT NULL
       ORDER BY r.going_at`,
    )
    .all(user.id) as WindowTrip[];
  return rows
    .map((t) => ({
      person: toLite(user),
      tripId: t.id,
      tripName: t.name,
      going: true,
      from: t.going_at,
      to: guestChatEnd(t),
      lastDay: guestChatLastDay(t),
    }))
    .filter((w) => w.from <= w.to);
}

export function viewerFor(db: DB, user: UserRow, now: number): Viewer {
  const member = user.kind === 'member';
  return {
    user,
    now,
    member,
    admin: member && user.is_admin === 1,
    windows: member ? [] : guestWindows(db, user),
    tripIds: member ? new Set() : new Set(visibleTrips(db, user, now).map((t) => t.id)),
  };
}

/** The signed-in person's view of the chat. People who left or were removed see nothing. */
export function chatViewer(s: Services, user: UserRow): Viewer {
  if (user.status !== 'active') throw forbidden('You’re not in the group anymore.');
  return viewerFor(s.db, user, s.now());
}

export function isOpen(w: Pick<GuestWindow, 'from' | 'to'>, now: number): boolean {
  return w.from <= now && now <= w.to;
}

/** Members post anytime; guests only while one of their windows is open. */
export function canPost(v: Viewer): boolean {
  if (v.user.status !== 'active') return false;
  return v.member || v.windows.some((w) => isOpen(w, v.now));
}

export function requirePost(v: Viewer): void {
  if (!canPost(v)) {
    throw forbidden('Your chat window has closed, so you can read but not post.');
  }
}

export interface VisibleRow {
  written_at: number;
  /** The trip an automatic post is about (kept even once the trip is deleted). */
  about_trip: string | null;
}

export function canSeeMessage(v: Viewer, m: VisibleRow): boolean {
  if (v.user.status !== 'active') return false;
  if (v.member) return true;
  if (m.about_trip !== null && !v.tripIds.has(m.about_trip)) return false;
  return v.windows.some((w) => w.from <= m.written_at && m.written_at <= w.to);
}

/**
 * The same rule as canSeeMessage, as SQL for the messages table under `alias`, so lists,
 * pages, search and the badge filter in the query.
 */
export function visibleSql(v: Viewer, alias = 'm'): { sql: string; params: (number | string)[] } {
  if (v.user.status !== 'active') return { sql: '0', params: [] };
  if (v.member) return { sql: '1', params: [] };
  if (!v.windows.length) return { sql: '0', params: [] };
  const windows = v.windows.map(() => `${alias}.written_at BETWEEN ? AND ?`).join(' OR ');
  const trips = [...v.tripIds];
  const tripSql = trips.length
    ? `${alias}.about_trip IS NULL OR ${alias}.about_trip IN (${trips.map(() => '?').join(', ')})`
    : `${alias}.about_trip IS NULL`;
  return {
    sql: `((${windows}) AND (${tripSql}))`,
    params: [...v.windows.flatMap((w) => [w.from, w.to]), ...trips],
  };
}

/** Everyone still in the group, each with their view (for live events and pushes). */
export function activeViewers(s: Services): Viewer[] {
  const now = s.now();
  const users = s.db.prepare("SELECT * FROM users WHERE status = 'active'").all() as UserRow[];
  return users.map((u) => viewerFor(s.db, u, now));
}

/** Guests whose window is open now, with that window ("Jess (guest) can see the chat…"). */
export function openGuestWindows(s: Services): GuestWindow[] {
  const now = s.now();
  const guests = s.db
    .prepare("SELECT * FROM users WHERE status = 'active' AND kind = 'guest'")
    .all() as UserRow[];
  return guests
    .flatMap((g) => guestWindows(s.db, g).filter((w) => isOpen(w, now)))
    .sort((a, b) => a.person.nickname.localeCompare(b.person.nickname, 'en'));
}
