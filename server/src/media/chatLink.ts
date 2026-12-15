import { MEDIA_TRASH_DAYS } from '@dg/shared';
import { touchMessages } from '../chat/repo';
import type { Services } from '../services';
import { currentTrip, fallbackCover, getTrip } from '../trips/repo';
import { getUser } from '../users/repo';
import { newId } from '../util/crypto';
import { canSeeTripMedia, canUploadTo, getMediaItem, mediaViewer } from './access';
import { mediaChanged } from './events';
import { MEDIA_PHOTOS_JOB } from './jobs';
import { notifyPendingTags } from './notify';
import { eraseMediaItems } from './repo';
import { indexMedia } from './search';

/**
 * Chat photos and videos in Media (requirements §7, "Also add to Media"). Each such attachment
 * becomes an item (source 'chat') in the current trip, showing the chat's own files once the
 * photo job links them (and makes a thumbnail). The item follows its message: unsent or
 * removed, it's out of Media; erased, it's erased too.
 */

interface AttachmentLite {
  id: string;
  type: 'photo' | 'video';
  caption: string;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  file_id: string | null;
  source_file_id: string | null;
}

/**
 * Makes the Media items for a message's attachments marked "Also add to Media" that don't have
 * one yet, in the current trip, if the author can upload there. Call after the message is
 * saved. Returns how many were made.
 */
export function createChatItems(s: Services, messageId: string): number {
  const { db } = s;
  const m = db
    .prepare('SELECT author_id, written_at, deleted, erased_at FROM messages WHERE id = ?')
    .get(messageId) as
    | {
        author_id: string | null;
        written_at: number;
        deleted: string | null;
        erased_at: number | null;
      }
    | undefined;
  if (!m || !m.author_id || m.deleted || m.erased_at) return 0;
  const author = getUser(db, m.author_id);
  const now = s.now();
  const trip = currentTrip(db, now);
  if (!author || author.status !== 'active' || !trip) return 0;
  if (!canUploadTo(s, mediaViewer(s, author), trip)) return 0;
  const made = db.transaction(() => {
    const atts = db
      .prepare(
        `SELECT a.id, a.type, a.caption, a.width, a.height, a.duration_ms, a.file_id, a.source_file_id
         FROM message_attachments a
         WHERE a.message_id = ? AND a.add_to_media = 1
           AND NOT EXISTS (SELECT 1 FROM media_items i WHERE i.attachment_id = a.id)
         ORDER BY a.position`,
      )
      .all(messageId) as AttachmentLite[];
    const insert = db.prepare(
      `INSERT OR IGNORE INTO media_items (id, trip_id, uploader_id, type, source, message_id,
         attachment_id, status, original_mime, original_size, width, height, duration_ms,
         taken_at, taken_source, caption, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'chat', ?, ?, 'processing', ?, ?, ?, ?, ?, ?, 'chat', ?, ?, ?)`,
    );
    let n = 0;
    for (const a of atts) {
      const fileId = a.file_id ?? a.source_file_id;
      const f = fileId
        ? (db.prepare('SELECT mime, size FROM files WHERE id = ?').get(fileId) as
            { mime: string; size: number } | undefined)
        : undefined;
      // The attachment's caption is copied once; later caption edits stay in the chat.
      const r = insert.run(
        newId(),
        trip.id,
        m.author_id,
        a.type,
        messageId,
        a.id,
        f?.mime ?? '',
        f?.size ?? 0,
        a.width,
        a.height,
        a.duration_ms,
        m.written_at,
        a.caption,
        now,
        now,
      );
      n += r.changes;
    }
    return n;
  })();
  if (made) {
    // The photo job links the chat's files, makes thumbnails and marks them ready.
    s.jobs.kick(MEDIA_PHOTOS_JOB);
    mediaChanged(s, trip.id);
    // "Also in Media" shows on the message.
    touchMessages(s, [messageId]);
  }
  return made;
}

/**
 * The fallback covers (most-favorited photos) of the trips a message's items are in, for trips
 * without a cover of their own: take it before unsending or restoring the message and hand it to
 * messageMediaChanged, so a trip whose fallback was one of them updates.
 */
export function messageCovers(s: Services, messageId: string): Map<string, string | null> {
  const trips = s.db
    .prepare('SELECT DISTINCT trip_id FROM media_items WHERE message_id = ?')
    .all(messageId) as { trip_id: string }[];
  const covers = new Map<string, string | null>();
  for (const { trip_id: id } of trips) {
    const trip = getTrip(s.db, id);
    if (trip && !trip.cover_file_id) covers.set(id, fallbackCover(s.db, id)?.mediaId ?? null);
  }
  return covers;
}

/**
 * "Add to Media" again on a message whose items the author deleted in Media: they come back
 * from Media's trash (while it can still be restored), as the restore there would. Returns how
 * many came back.
 */
export function restoreChatItems(s: Services, messageId: string, userId: string): number {
  const { db } = s;
  const user = getUser(db, userId);
  if (!user || user.status !== 'active') return 0;
  const v = mediaViewer(s, user);
  const now = s.now();
  const rows = (
    db
      .prepare(
        `SELECT id FROM media_items WHERE message_id = ? AND source = 'chat' AND uploader_id = ?
           AND deleted_at IS NOT NULL AND deleted_at > ?`,
      )
      .all(messageId, userId, now - MEDIA_TRASH_DAYS * 24 * 3_600_000) as { id: string }[]
  )
    .map((r) => getMediaItem(s, r.id)!)
    // Their own, so not limited to admins like Recently deleted: it's adding them again.
    .filter((row) => canSeeTripMedia(v, row.trip_id));
  if (!rows.length) return 0;
  const trips = new Map<string, string | null>();
  for (const row of rows) {
    const trip = getTrip(db, row.trip_id);
    if (trip && !trip.cover_file_id && !trips.has(trip.id)) {
      trips.set(trip.id, fallbackCover(db, trip.id)?.mediaId ?? null);
    }
  }
  db.transaction(() => {
    for (const row of rows) {
      db.prepare(
        'UPDATE media_items SET deleted_at = NULL, deleted_by = NULL, updated_at = ? WHERE id = ?',
      ).run(now, row.id);
      indexMedia(db, row.id);
    }
  })();
  for (const tripId of new Set(rows.map((r) => r.trip_id))) mediaChanged(s, tripId);
  if ([...trips].some(([id, was]) => (fallbackCover(db, id)?.mediaId ?? null) !== was)) {
    s.hub.broadcast({ type: 'trips-changed' });
  }
  for (const row of rows) {
    notifyPendingTags(s, row.id);
    mediaRefsChanged(s, row.id);
  }
  // One deleted while its thumbnail was still being made carries on now.
  if (rows.some((r) => r.status === 'processing')) s.jobs.kick(MEDIA_PHOTOS_JOB);
  touchMessages(s, [messageId]);
  return rows.length;
}

/**
 * A message was unsent, removed or restored: its items leave or come back to Media, and
 * messages sharing them update. Gone from Media, one can't stay a trip's cover (its file would
 * no longer be served): the trip goes back to its fallback, as when a cover photo is hidden.
 * `before` (messageCovers, taken before the change) tells trips showing one as their fallback.
 */
export function messageMediaChanged(
  s: Services,
  messageId: string,
  before: Map<string, string | null> = new Map(),
): void {
  const { db } = s;
  const items = db
    .prepare('SELECT id, trip_id FROM media_items WHERE message_id = ?')
    .all(messageId) as { id: string; trip_id: string }[];
  if (!items.length) return;
  const m = db.prepare('SELECT deleted, deleted_by FROM messages WHERE id = ?').get(messageId) as
    { deleted: string | null; deleted_by: string | null } | undefined;
  let covers = 0;
  if (!m || m.deleted !== null) {
    const now = s.now();
    covers = db.transaction(() => {
      const trips = db
        .prepare(
          `UPDATE trips SET cover_media_id = NULL, cover_file_id = NULL, accent = NULL,
             updated_at = ?
           WHERE cover_media_id IN (SELECT id FROM media_items WHERE message_id = ?)
           RETURNING id`,
        )
        .all(now, messageId) as { id: string }[];
      for (const t of trips) {
        db.prepare(
          'INSERT INTO trip_edits (id, trip_id, actor_id, changes, created_at) VALUES (?, ?, ?, ?, ?)',
        ).run(
          newId(),
          t.id,
          m?.deleted_by ?? null,
          JSON.stringify([
            {
              field: 'Cover',
              from: 'photo from Media',
              to: 'none (its chat message was deleted)',
            },
          ]),
          now,
        );
      }
      return trips.length;
    })();
  }
  for (const tripId of new Set(items.map((i) => i.trip_id))) mediaChanged(s, tripId);
  const fallbackMoved = [...before].some(([tripId, was]) => {
    const trip = getTrip(db, tripId);
    return !!trip && !trip.cover_file_id && (fallbackCover(db, tripId)?.mediaId ?? null) !== was;
  });
  if (covers || fallbackMoved) s.hub.broadcast({ type: 'trips-changed' });
  // Messages sharing these items show them as unavailable (or available again).
  for (const i of items) mediaRefsChanged(s, i.id);
  s.jobs.kick(MEDIA_PHOTOS_JOB);
}

/**
 * The chat's trash erased a message: its Media items are erased too (call inside the erase,
 * before the chat removes its files: the items point at them). Returns the trips touched, for
 * `mediaChanged` once the erase commits.
 */
export function eraseMessageMedia(s: Services, messageId: string): Set<string> {
  const ids = s.db.prepare('SELECT id FROM media_items WHERE message_id = ?').all(messageId) as {
    id: string;
  }[];
  return eraseMediaItems(
    s,
    ids.map((r) => r.id),
  );
}

/**
 * An item changed in a way chat messages show (it became ready, was hidden, deleted, restored
 * or erased, or its caption changed): the message it came from ("Also in Media") and messages
 * sharing it update.
 */
export function mediaRefsChanged(s: Services, mediaId: string, messageId?: string | null): void {
  manyMediaRefsChanged(s, [{ id: mediaId, message_id: messageId ?? null }]);
}

/** mediaRefsChanged for many items at once (a deleted trip's): one look through the chat. */
export function manyMediaRefsChanged(
  s: Services,
  items: Array<{ id: string; message_id: string | null }>,
): void {
  if (!items.length) return;
  const shared = s.db
    .prepare(
      `SELECT id FROM messages WHERE kind = 'text' AND erased_at IS NULL
         AND json_extract(data, '$.media.id') IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(items.map((i) => i.id))) as { id: string }[];
  const ids = shared.map((r) => r.id);
  for (const i of items) if (i.message_id) ids.push(i.message_id);
  if (ids.length) touchMessages(s, ids);
}
