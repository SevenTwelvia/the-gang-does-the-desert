import { MEDIA_DIGEST_HOUR, MEDIA_TRASH_DAYS, zonedParts } from '@dg/shared';
import type { JobDef } from '../jobs/runner';
import type { Services } from '../services';
import { DEFAULT_TIME_ZONE, currentTrip, getTrip, tz } from '../trips/repo';
import type { UserRow } from '../users/repo';
import { mediaViewer, visibleSql } from './access';
import { mediaChanged } from './events';
import { notifyMedia } from './notify';
import { eraseMediaItems } from './repo';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Deleted comments can be restored for this long, then they're erased. */
const COMMENT_TRASH_DAYS = 30;

/**
 * Media's part of the hourly maintenance: erases items 30 days in the trash (with their own
 * files), comments deleted 30 days ago, and items dropped as duplicates a day ago (the uploader's
 * queue has had time to say so).
 */
export function runMediaMaintenance(s: Services): void {
  const now = s.now();
  const { db } = s;
  const due = db
    .prepare(
      `SELECT id FROM media_items WHERE ((deleted_at IS NOT NULL AND deleted_at <= ?)
         OR (status = 'duplicate' AND updated_at <= ?))
         -- Traces kept for Prizes (eraseMediaItems) were already erased.
         AND id NOT IN (SELECT media_id FROM prize_nominees WHERE media_id IS NOT NULL)
         AND id NOT IN (SELECT media_id FROM prize_evidence WHERE media_id IS NOT NULL)`,
    )
    .all(now - MEDIA_TRASH_DAYS * DAY, now - DAY) as { id: string }[];
  const trips = eraseMediaItems(
    s,
    due.map((r) => r.id),
  );
  const comments = db
    .prepare(
      `DELETE FROM media_comments WHERE deleted_at IS NOT NULL AND deleted_at <= ?
       RETURNING media_id`,
    )
    .all(now - COMMENT_TRASH_DAYS * DAY) as { media_id: string }[];
  for (const c of comments) {
    const t = db.prepare('SELECT trip_id FROM media_items WHERE id = ?').get(c.media_id) as
      { trip_id: string } | undefined;
    if (t) trips.add(t.trip_id);
  }
  for (const id of trips) mediaChanged(s, id);
}

/** "12 new photos and videos", "1 new photo", "3 new videos". */
function newThings(photos: number, videos: number): string {
  const n = photos + videos;
  if (!videos) return n === 1 ? '1 new photo' : `${n} new photos`;
  if (!photos) return n === 1 ? '1 new video' : `${n} new videos`;
  return `${n} new photos and videos`;
}

/**
 * "Sandy", "Sandy and Chef", "Sandy, Chef and Dusty", then three names and the rest
 * (requirements §12): "Sandy, Chef, Dusty and 1 other", "… and 3 others".
 */
export function whoAdded(names: string[]): string {
  if (names.length <= 1) return names[0] ?? 'Someone';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  const n = names.length - 3;
  return `${names[0]}, ${names[1]}, ${names[2]} and ${n} other${n === 1 ? '' : 's'}`;
}

/**
 * The daily digest for one person, if it's due: at most one a camp day, from MEDIA_DIGEST_HOUR
 * (7 PM) in the current trip's time zone, when others added ready items they can see since the
 * later of their last digest, when they last opened Media and when they joined. Returns whether
 * one was sent.
 */
export function sendDigest(s: Services, user: UserRow, zone: string): boolean {
  const { db } = s;
  const now = s.now();
  const here = zonedParts(now, zone);
  if (here.hour < MEDIA_DIGEST_HOUR) return false;
  const member = db
    .prepare('SELECT seen_at, digest_at FROM media_members WHERE user_id = ?')
    .get(user.id) as { seen_at: number; digest_at: number | null } | undefined;
  if (member?.digest_at != null && zonedParts(member.digest_at, zone).date === here.date) {
    return false;
  }
  const since = Math.max(member?.digest_at ?? 0, member?.seen_at ?? 0, user.created_at);
  const v = mediaViewer(s, user);
  const vis = visibleSql(v, 'm');
  const rows = db
    .prepare(
      `SELECT m.trip_id, m.type, m.uploader_id, count(*) AS n FROM media_items m
       WHERE ${vis.sql} AND m.uploader_id != ? AND m.ready_at > ? AND m.ready_at <= ?
       GROUP BY m.trip_id, m.type, m.uploader_id`,
    )
    .all(...vis.params, user.id, since, now) as {
    trip_id: string;
    type: 'photo' | 'video';
    uploader_id: string;
    n: number;
  }[];
  if (!rows.length) return false;
  const byTrip = new Map<string, number>();
  for (const r of rows) byTrip.set(r.trip_id, (byTrip.get(r.trip_id) ?? 0) + r.n);
  // The trip with the most new is named (ties: the newer trip).
  const tripId = [...byTrip.entries()].sort(
    (a, b) =>
      b[1] - a[1] ||
      (getTrip(db, b[0])?.start_date ?? '').localeCompare(getTrip(db, a[0])?.start_date ?? ''),
  )[0]![0];
  const trip = getTrip(db, tripId);
  if (!trip) return false;
  const here_ = rows.filter((r) => r.trip_id === tripId);
  const photos = here_.filter((r) => r.type === 'photo').reduce((n, r) => n + r.n, 0);
  const videos = here_.filter((r) => r.type === 'video').reduce((n, r) => n + r.n, 0);
  // Who added the most comes first.
  const perPerson = new Map<string, number>();
  for (const r of here_) perPerson.set(r.uploader_id, (perPerson.get(r.uploader_id) ?? 0) + r.n);
  const names = [...perPerson.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(
      ([id]) =>
        (
          db.prepare('SELECT nickname FROM users WHERE id = ?').get(id) as
            { nickname: string } | undefined
        )?.nickname ?? 'Someone',
    );
  const total = photos + videos;
  const others = [...byTrip.entries()].filter(([id]) => id !== tripId);
  const elsewhere = others.reduce((n, [, c]) => n + c, 0);
  let body =
    total === 1
      ? `${names[0]} added a ${photos ? 'photo' : 'video'} to ${trip.name}.`
      : `${whoAdded(names)} added ${photos && videos ? 'photos and videos' : photos ? 'photos' : 'videos'} to ${trip.name}.`;
  if (elsewhere)
    body += ` Plus ${elsewhere} more on ${others.length === 1 ? 'another trip' : 'other trips'}.`;
  db.prepare(
    `INSERT INTO media_members (user_id, digest_at) VALUES (?, ?)
     ON CONFLICT (user_id) DO UPDATE SET digest_at = excluded.digest_at`,
  ).run(user.id, now);
  notifyMedia(
    s,
    user.id,
    'media_digest',
    { tripId, count: total + elsewhere },
    {
      title: `${newThings(photos, videos)} in ${trip.start_date.slice(0, 4)} · ${trip.name}`,
      body,
      url: `/media?trip=${tripId}`,
      tag: 'media-digest',
      name: 'Media',
    },
  );
  return true;
}

/**
 * The daily digest of new photos and videos (requirements §4, §12: at most one a day), as an
 * hourly light job: each run sends the digests that are due.
 */
export function sendDigests(s: Services): number {
  const trip = currentTrip(s.db, s.now());
  const zone = trip ? tz(trip) : DEFAULT_TIME_ZONE;
  const users = s.db.prepare("SELECT * FROM users WHERE status = 'active'").all() as UserRow[];
  let sent = 0;
  for (const u of users) {
    try {
      if (sendDigest(s, u, zone)) sent++;
    } catch (err) {
      s.log.error({ err }, 'Media digest failed for one person');
    }
  }
  return sent;
}

export function mediaDigestJob(s: Services): JobDef {
  return { name: 'media-digest', everyMs: HOUR, run: () => void sendDigests(s) };
}
