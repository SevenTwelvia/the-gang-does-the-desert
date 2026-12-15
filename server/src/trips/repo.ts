import {
  REMINDER_HOURS,
  accentFrom,
  daysBetween,
  todayIn,
  tripStatus,
  type PersonLite,
  type RsvpStatus,
  type Trip,
  type TripCover,
  type TripEdit,
  type TripRsvps,
  type TripSummary,
  zonedParts,
} from '@dg/shared';
import type { DB } from '../db';
import { avatarUrl, type UserRow } from '../users/repo';

/** Until the weather service names camp's time zone, trips run on Pacific time. */
export const DEFAULT_TIME_ZONE = 'America/Los_Angeles';

export interface TripRow {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  description: string;
  offramp_name: string | null;
  offramp_lat: number | null;
  offramp_lon: number | null;
  time_zone: string | null;
  cover_file_id: string | null;
  /** A cover picked from Media (that item can't be deleted while it's the cover). */
  cover_media_id: string | null;
  accent: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
}

export function tz(row: Pick<TripRow, 'time_zone'>): string {
  return row.time_zone ?? DEFAULT_TIME_ZONE;
}

/**
 * Whether it's daytime at camp (9 AM to 9 PM, requirements §12): money reminders and nudges and
 * the Desert Olympics opening alert wait for it. A reminder skipped at night isn't marked sent,
 * so it goes out in the morning.
 */
export function daytimeAt(trip: Pick<TripRow, 'time_zone'>, now: number): boolean {
  const { hour } = zonedParts(now, tz(trip));
  return hour >= REMINDER_HOURS.from && hour < REMINDER_HOURS.until;
}

export function dates(row: TripRow) {
  return { startDate: row.start_date, endDate: row.end_date, timeZone: tz(row) };
}

export function getTrip(db: DB, id: string): TripRow | undefined {
  return db.prepare('SELECT * FROM trips WHERE id = ?').get(id) as TripRow | undefined;
}

/** Every trip, newest first. */
export function allTrips(db: DB): TripRow[] {
  return db
    .prepare('SELECT * FROM trips ORDER BY start_date DESC, created_at DESC')
    .all() as TripRow[];
}

/**
 * Picks the primary trip to show on Home and use as default across screens:
 * 1. A trip currently happening.
 * 2. Otherwise, the soonest upcoming trip.
 * 3. Otherwise, the most recent past trip.
 */
export function pickCurrentTrip(trips: TripRow[], now: number): TripRow | undefined {
  if (!trips.length) return undefined;
  const during = trips.find((t) => tripStatus(dates(t), now) === 'during');
  if (during) return during;
  const upcoming = trips
    .filter((t) => tripStatus(dates(t), now) === 'upcoming')
    .sort((a, b) => a.start_date.localeCompare(b.start_date) || a.created_at - b.created_at);
  if (upcoming.length) return upcoming[0];
  return trips[0];
}

/** The group's primary trip: active trip, else soonest upcoming, else most recent past. */
export function currentTrip(db: DB, now = Date.now()): TripRow | undefined {
  return pickCurrentTrip(allTrips(db), now);
}

export function rsvpOf(db: DB, tripId: string, userId: string): RsvpStatus | null {
  const r = db
    .prepare('SELECT status FROM rsvps WHERE trip_id = ? AND user_id = ?')
    .get(tripId, userId) as { status: RsvpStatus } | undefined;
  return r?.status ?? null;
}

/** Active members see every trip, including years they skipped. */
export function canSeeTrip(_db: DB, user: UserRow, _trip: TripRow, _now: number): boolean {
  return user.status === 'active';
}

export function visibleTrips(db: DB, user: UserRow, _now: number): TripRow[] {
  return user.status === 'active' ? allTrips(db) : [];
}

/** Admins edit trips (past trips too, with changes logged). */
export function canEditTrip(_db: DB, user: UserRow, _trip: TripRow): boolean {
  return user.status === 'active' && user.is_admin === 1;
}

/** Admins create new trips. */
export function canCreateTrip(_db: DB, user: UserRow, _now = Date.now()): boolean {
  return user.status === 'active' && user.is_admin === 1;
}

/** Active members answer until the trip is over. */
export function canRsvp(_db: DB, user: UserRow, trip: TripRow, now: number): boolean {
  if (user.status !== 'active') return false;
  return tripStatus(dates(trip), now) !== 'past';
}

export function toLite(row: UserRow): PersonLite {
  return {
    id: row.id,
    nickname: row.nickname,
    firstName: row.first_name,
    lastName: row.last_name,
    color: row.color,
    avatarUrl: avatarUrl(row),
  };
}

const byNickname = (a: PersonLite, b: PersonLite) =>
  a.nickname.localeCompare(b.nickname, 'en', { sensitivity: 'base' });

/** Active members who can answer for a trip. */
export function invitedPeople(db: DB, _tripId?: string): UserRow[] {
  return db.prepare("SELECT * FROM users WHERE status = 'active'").all() as UserRow[];
}

/** Who's going: people who went stay listed even if they've since left the group. */
export function goingPeople(db: DB, tripId: string): UserRow[] {
  return db
    .prepare(
      `SELECT u.* FROM rsvps r JOIN users u ON u.id = r.user_id
       WHERE r.trip_id = ? AND r.status = 'going' ORDER BY r.first_at`,
    )
    .all(tripId) as UserRow[];
}

export function goingCount(db: DB, tripId: string): number {
  return (
    db
      .prepare("SELECT count(*) AS n FROM rsvps WHERE trip_id = ? AND status = 'going'")
      .get(tripId) as { n: number }
  ).n;
}

/**
 * The trip's awards so far: Desert Olympics categories the ceremony has revealed (every one once
 * it's done) that have a winner, the way the results tally them (a vote for one of the
 * category's nominees). "No nominees" and "No votes" categories aren't awards. Worked out here
 * rather than from the Prizes repo, which imports this one.
 */
export function awardsCount(db: DB, tripId: string): number {
  return (
    db
      .prepare(
        `SELECT count(*) AS n FROM prize_categories c
         JOIN prize_ceremonies pc ON pc.trip_id = c.trip_id
         WHERE c.trip_id = ?
           AND (pc.status = 'done' OR c.id IN (SELECT value FROM json_each(
             CASE WHEN json_valid(pc.revealed) THEN pc.revealed ELSE '[]' END)))
           AND EXISTS (SELECT 1 FROM prize_votes v JOIN prize_nominees n ON n.id = v.nominee_id
             WHERE v.category_id = c.id AND n.category_id = c.id)`,
      )
      .get(tripId) as { n: number }
  ).n;
}

export function rsvps(db: DB, trip: TripRow, viewer: UserRow, now: number): TripRsvps {
  const rows = db
    .prepare(
      `SELECT u.*, r.status AS rsvp_status FROM rsvps r JOIN users u ON u.id = r.user_id
       WHERE r.trip_id = ?`,
    )
    .all(trip.id) as (UserRow & { rsvp_status: RsvpStatus })[];
  const answered = new Set(rows.map((r) => r.id));
  const past = tripStatus(dates(trip), now) === 'past';
  const going = rows.filter((r) => r.rsvp_status === 'going').map(toLite);
  const notGoing = rows.filter((r) => r.rsvp_status === 'not_going').map(toLite);
  const noAnswer = past
    ? []
    : invitedPeople(db, trip.id)
        .filter((u) => !answered.has(u.id))
        .map(toLite);
  return {
    mine: rows.find((r) => r.id === viewer.id)?.rsvp_status ?? null,
    going: going.sort(byNickname),
    notGoing: notGoing.sort(byNickname),
    noAnswer: noAnswer.sort(byNickname),
  };
}

/**
 * A trip without a cover of its own shows its most-favorited photo (at least one favorite;
 * ready, not hidden or deleted, its chat message still there). Everyone who can see the trip
 * can see that photo, so its file is served to them.
 */
export function fallbackCover(
  db: DB,
  tripId: string,
): { mediaId: string; fileId: string; accent: string | null } | null {
  const row = db
    .prepare(
      `SELECT m.id, m.accent, coalesce(d.file_id, t.file_id) AS file_id FROM media_items m
       JOIN (SELECT media_id, count(*) AS n, max(created_at) AS reached FROM media_favorites
             GROUP BY media_id) f ON f.media_id = m.id
       LEFT JOIN media_files d ON d.media_id = m.id AND d.role = 'display'
       LEFT JOIN media_files t ON t.media_id = m.id AND t.role = 'thumb'
       WHERE m.trip_id = ? AND m.type = 'photo' AND m.status = 'ready' AND m.hidden_at IS NULL
         AND m.deleted_at IS NULL AND coalesce(d.file_id, t.file_id) IS NOT NULL
         AND (m.source = 'upload' OR EXISTS (SELECT 1 FROM messages x WHERE x.id = m.message_id
           AND x.deleted IS NULL AND x.erased_at IS NULL))
       ORDER BY f.n DESC, f.reached, m.taken_at, m.id LIMIT 1`,
    )
    .get(tripId) as { id: string; accent: string | null; file_id: string } | undefined;
  return row ? { mediaId: row.id, fileId: row.file_id, accent: row.accent } : null;
}

/** The trip's cover: its own (uploaded or picked from Media), else its most-favorited photo. */
export function coverOf(db: DB, row: TripRow): TripCover | null {
  if (row.cover_file_id) {
    return {
      url: `/api/files/${row.cover_file_id}`,
      ...accentFrom(row.accent ?? '#bf5522'),
      source: row.cover_media_id ? 'media' : 'upload',
      mediaId: row.cover_media_id,
    };
  }
  const fallback = fallbackCover(db, row.id);
  if (!fallback) return null;
  return {
    url: `/api/files/${fallback.fileId}`,
    ...accentFrom(fallback.accent ?? '#bf5522'),
    source: 'favorite',
    mediaId: fallback.mediaId,
  };
}

export function toSummary(db: DB, row: TripRow, now: number): TripSummary {
  return {
    id: row.id,
    name: row.name,
    startDate: row.start_date,
    endDate: row.end_date,
    timeZone: tz(row),
    status: tripStatus(dates(row), now),
    cover: coverOf(db, row),
    goingCount: goingCount(db, row.id),
    awardsCount: awardsCount(db, row.id),
  };
}

export function toTrip(db: DB, row: TripRow, viewer: UserRow, now: number): Trip {
  const summary = toSummary(db, row, now);
  const dayCount = daysBetween(row.start_date, row.end_date) + 1;
  const dayNumber =
    summary.status === 'during'
      ? daysBetween(row.start_date, todayIn(summary.timeZone, now)) + 1
      : null;
  return {
    ...summary,
    description: row.description,
    offRamp:
      row.offramp_name !== null && row.offramp_lat !== null && row.offramp_lon !== null
        ? { name: row.offramp_name, lat: row.offramp_lat, lon: row.offramp_lon }
        : null,
    // Always empty; kept so older cached PWA shells reading trip.organizers.map(...) don't crash.
    organizers: [],
    rsvp: rsvps(db, row, viewer, now),
    canEdit: canEditTrip(db, viewer, row),
    canRsvp: canRsvp(db, viewer, row, now),
    dayNumber,
    dayCount,
    createdAt: row.created_at,
  };
}

export function tripEdits(db: DB, tripId: string, limit = 50): TripEdit[] {
  const rows = db
    .prepare(
      `SELECT e.id AS edit_id, e.changes AS edit_changes, e.created_at AS edit_at, e.actor_id
       FROM trip_edits e WHERE e.trip_id = ? ORDER BY e.created_at DESC, e.rowid DESC LIMIT ?`,
    )
    .all(tripId, limit) as {
    edit_id: string;
    edit_changes: string;
    edit_at: number;
    actor_id: string | null;
  }[];
  const actor = db.prepare('SELECT * FROM users WHERE id = ?');
  return rows.map((r) => {
    const by = r.actor_id ? (actor.get(r.actor_id) as UserRow | undefined) : undefined;
    return {
      id: r.edit_id,
      at: r.edit_at,
      by: by ? toLite(by) : null,
      changes: JSON.parse(r.edit_changes) as TripEdit['changes'],
    };
  });
}
