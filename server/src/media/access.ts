import { forbidden, notFound } from '../http/errors';
import type { Services } from '../services';
import { canSeeTrip, getTrip, visibleTrips, type TripRow } from '../trips/repo';
import type { UserRow } from '../users/repo';

/**
 * Who sees what in Media (requirements §3, §7; design/briefs/MEDIA-BUILD.md). Everyone who can
 * see a trip (members: every trip; guests: their trips, `canSeeTrip`) sees its ready items.
 * Hidden items: only the uploader and admins. Items still processing, failed or dropped as
 * duplicates: only the uploader. Deleted items (the 30-day trash): only the uploader and admins,
 * in the trash. A chat photo or video added to Media disappears from Media while its message is
 * unsent or removed, and for good once the message is erased. Anything a viewer can't see
 * answers 404.
 */

export interface MediaRow {
  id: string;
  trip_id: string;
  uploader_id: string;
  type: 'photo' | 'video';
  source: 'upload' | 'chat';
  message_id: string | null;
  attachment_id: string | null;
  upload_id: string | null;
  status: 'processing' | 'ready' | 'failed' | 'duplicate';
  duplicate_of: string | null;
  tries: number;
  original_file_id: string | null;
  original_name: string;
  original_mime: string;
  original_size: number;
  sha256: string | null;
  /** When the original's location was removed (strip.ts); null: not yet. */
  location_stripped_at: number | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  accent: string | null;
  taken_at: number;
  taken_source: 'camera' | 'file' | 'upload' | 'chat';
  client_modified_at: number | null;
  caption: string;
  created_at: number;
  ready_at: number | null;
  updated_at: number;
  hidden_at: number | null;
  hidden_by: string | null;
  deleted_at: number | null;
  deleted_by: string | null;
}

export function getMediaItem(s: Pick<Services, 'db'>, id: string): MediaRow | undefined {
  return s.db.prepare('SELECT * FROM media_items WHERE id = ?').get(id) as MediaRow | undefined;
}

export interface MediaViewer {
  user: UserRow;
  now: number;
  member: boolean;
  admin: boolean;
  /** Guests: the trips they can see (members see every trip). */
  tripIds: Set<string>;
}

/** The signed-in person as a Media viewer (only people still in the group). */
export function mediaViewer(s: Services, user: UserRow): MediaViewer {
  if (user.status !== 'active') throw forbidden('You’re no longer in the group.');
  const now = s.now();
  const member = user.kind === 'member';
  return {
    user,
    now,
    member,
    admin: member && user.is_admin === 1,
    tripIds: member ? new Set() : new Set(visibleTrips(s.db, user, now).map((t) => t.id)),
  };
}

export function canSeeTripMedia(v: MediaViewer, tripId: string): boolean {
  return v.member || v.tripIds.has(tripId);
}

/** The trip, if the viewer may open its Media (else 404). */
export function requireTrip(s: Services, v: MediaViewer, tripId: string): TripRow {
  const trip = getTrip(s.db, tripId);
  if (!trip || !canSeeTripMedia(v, trip.id) || !canSeeTrip(s.db, v.user, trip, v.now)) {
    throw notFound('We couldn’t find that trip.');
  }
  return trip;
}

/** Uploading: anyone who can see the trip (members: any trip; guests: their own trips). */
export function canUploadTo(s: Services, v: MediaViewer, trip: TripRow): boolean {
  return canSeeTripMedia(v, trip.id) && canSeeTrip(s.db, v.user, trip, v.now);
}

/** Caption, hashtags, hide, delete and restore: the uploader or an admin. */
export function canManage(v: MediaViewer, row: Pick<MediaRow, 'uploader_id'>): boolean {
  return v.admin || row.uploader_id === v.user.id;
}

/** A chat photo or video in Media follows its message (unsent, removed or erased: gone). */
function chatSourceAlive(s: Pick<Services, 'db'>, row: MediaRow): boolean {
  if (row.source !== 'chat') return true;
  if (!row.message_id) return false;
  const m = s.db
    .prepare('SELECT deleted, erased_at FROM messages WHERE id = ?')
    .get(row.message_id) as { deleted: string | null; erased_at: number | null } | undefined;
  return !!m && m.deleted === null && m.erased_at === null;
}

/**
 * Whether the viewer may see this item in Media (the viewer, the grid, comments, files). Items
 * in the trash are not "seen" here: use canSeeInTrash.
 */
export function canSeeItem(s: Pick<Services, 'db'>, v: MediaViewer, row: MediaRow): boolean {
  if (!canSeeTripMedia(v, row.trip_id)) return false;
  if (!v.member) {
    const trip = getTrip(s.db, row.trip_id);
    if (!trip || !canSeeTrip(s.db, v.user, trip, v.now)) return false;
  }
  if (row.deleted_at !== null) return false;
  if (!chatSourceAlive(s, row)) return false;
  const mine = row.uploader_id === v.user.id;
  if (row.status !== 'ready') return mine;
  if (row.hidden_at !== null) return mine || v.admin;
  return true;
}

/**
 * Items in the trash: the uploader and admins, while the trip is visible to them. Someone else's
 * item that never became ready (processing or failed) stays the uploader's alone.
 */
export function canSeeInTrash(s: Pick<Services, 'db'>, v: MediaViewer, row: MediaRow): boolean {
  if (row.deleted_at === null || !canManage(v, row)) return false;
  if (row.status !== 'ready' && row.uploader_id !== v.user.id) return false;
  if (!canSeeTripMedia(v, row.trip_id)) return false;
  return chatSourceAlive(s, row);
}

/** The item if the viewer can see it (in Media, or in the trash when `trash`), else a 404. */
export function requireItem(
  s: Services,
  v: MediaViewer,
  id: string,
  opts: { trash?: boolean } = {},
): MediaRow {
  const row = getMediaItem(s, id);
  if (!row) throw notFound('We couldn’t find that photo or video.');
  const ok = canSeeItem(s, v, row) || (!!opts.trash && canSeeInTrash(s, v, row));
  if (!ok) throw notFound('We couldn’t find that photo or video.');
  return row;
}

/**
 * SQL for the items a viewer sees in Media lists (alias `m` for media_items): ready, not
 * deleted, on a trip they can see, not hidden unless theirs or they're an admin, and a chat
 * item only while its message is there. Lists that also show the viewer's own processing and
 * failed items add `OR (m.uploader_id = :me AND m.status IN ('processing','failed'))` themselves
 * (see `ownPendingSql`). Guests' trips come from `tripIds` (canSeeTrip already applied).
 */
export function visibleSql(v: MediaViewer, alias = 'm'): { sql: string; params: unknown[] } {
  const a = alias;
  const parts = [
    `${a}.deleted_at IS NULL`,
    `${a}.status = 'ready'`,
    `(${a}.source = 'upload' OR EXISTS (SELECT 1 FROM messages x WHERE x.id = ${a}.message_id
       AND x.deleted IS NULL AND x.erased_at IS NULL))`,
  ];
  const params: unknown[] = [];
  if (!v.admin) {
    parts.push(`(${a}.hidden_at IS NULL OR ${a}.uploader_id = ?)`);
    params.push(v.user.id);
  }
  if (!v.member) {
    const ids = [...v.tripIds];
    parts.push(ids.length ? `${a}.trip_id IN (${ids.map(() => '?').join(', ')})` : '0');
    params.push(...ids);
  }
  return { sql: `(${parts.join(' AND ')})`, params };
}

/** The viewer's own items still processing or failed (shown to them in the timeline). */
export function ownPendingSql(v: MediaViewer, alias = 'm'): { sql: string; params: unknown[] } {
  const a = alias;
  return {
    sql: `(${a}.deleted_at IS NULL AND ${a}.uploader_id = ? AND ${a}.status IN ('processing', 'failed')
      AND (${a}.source = 'upload' OR EXISTS (SELECT 1 FROM messages x WHERE x.id = ${a}.message_id
        AND x.deleted IS NULL AND x.erased_at IS NULL)))`,
    params: [v.user.id],
  };
}

/**
 * Whether a stored file belongs to Media, and if so whether this person may have it: any file
 * of an item they can see (or of one in the trash they can restore), except an uploaded
 * original, which only downloads through its item (/original, without its location). Null: not
 * a Media file (the chat, covers and pools decide those).
 */
export function mediaFileAllowed(s: Services, user: UserRow, fileId: string): boolean | null {
  const rows = s.db
    .prepare(
      `SELECT m.*, f.role AS file_role FROM media_files f JOIN media_items m ON m.id = f.media_id
       WHERE f.file_id = ?`,
    )
    .all(fileId) as Array<MediaRow & { file_role: string }>;
  if (!rows.length) return null;
  if (rows.every((r) => r.file_role === 'original')) return false;
  if (user.status !== 'active') return false;
  const v = mediaViewer(s, user);
  return rows.some((row) => canSeeItem(s, v, row) || canSeeInTrash(s, v, row));
}
