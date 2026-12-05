import { expect } from 'vitest';
import {
  UPLOAD_CHUNK_BYTES,
  type MediaItem,
  type MediaTimeline,
  type Trip,
  type UploadStatus,
} from '@dg/shared';
import { onItemReady } from '../src/media/ready';
import { gang as chatGang, ok, piece, PNG } from './chatKit';
import type { Client, TestApp } from './helpers';
import { createTrip, joinAsGuest, type Gang } from './moneyKit';

// Shared setup for the Media tests: the Chat gang (Dustin the owner and admin, Marisol and
// Theo; Golden Hour, Wed, Jan 27 – Sat, Jan 30, 2027, the current trip), with an empty chat and
// the clock on Tue, Jan 5, 10 AM Pacific. Items are made ready here by writing their files
// directly (the processing jobs, with libvips and ffmpeg, have their own tests).

export type { Gang };
export { ok, PNG };

export const gang = chatGang;

/** Bytes that look like a JPEG (the processing job, not run here, would check them). */
export const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
export const VIDEO = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypqt  '),
  Buffer.alloc(300, 3),
]);

/** Starts a Media upload (its answer, for checking refusals). */
export function startUpload(
  c: Client,
  tripId: string,
  opts: { mime?: string; name?: string; size?: number } = {},
) {
  return c.post<UploadStatus>('/api/uploads', {
    purpose: 'media',
    tripId,
    mime: opts.mime ?? 'image/jpeg',
    name: opts.name ?? 'IMG_0001.JPG',
    size: opts.size ?? PHOTO.length,
  });
}

/** A finished Media upload; returns its id. */
export async function uploadMedia(
  t: TestApp,
  c: Client,
  tripId: string,
  opts: { mime?: string; name?: string; bytes?: Buffer } = {},
): Promise<string> {
  const bytes = opts.bytes ?? (opts.mime?.startsWith('video/') ? VIDEO : PHOTO);
  const status = await ok(startUpload(c, tripId, { ...opts, size: bytes.length }), 201);
  for (let at = 0; at < bytes.length; at += UPLOAD_CHUNK_BYTES) {
    const res = await piece(t, c, status.id, at, bytes.subarray(at, at + UPLOAD_CHUNK_BYTES));
    expect(res.statusCode).toBe(200);
  }
  return status.id;
}

/** Uploads a file and turns it into an item (processing). */
export async function addItem(
  t: TestApp,
  c: Client,
  tripId: string,
  body: Record<string, unknown> & { mime?: string; name?: string } = {},
): Promise<MediaItem> {
  const { mime, name, ...rest } = body;
  const uploadId = await uploadMedia(t, c, tripId, {
    ...(mime ? { mime } : {}),
    ...(name ? { name } : {}),
  });
  return ok(c.post<MediaItem>('/api/media', { tripId, uploadId, ...rest }), 201);
}

/**
 * Stands in for the processing jobs: a thumbnail and a display copy (or poster) as Media's own
 * files, the item ready, then the ready hook. A chat item shows the chat's own photo instead.
 */
export function markReady(
  t: TestApp,
  id: string,
  opts: { accent?: string; width?: number; height?: number } = {},
): void {
  const { db } = t;
  const now = t.clock.now();
  const row = db.prepare('SELECT * FROM media_items WHERE id = ?').get(id) as {
    type: 'photo' | 'video';
    source: 'upload' | 'chat';
    attachment_id: string | null;
  };
  const put = (role: string, owned = 1, fileId?: string) => {
    const f =
      fileId ??
      t.s.files.put(
        { kind: `media-${role}`, mime: 'image/webp', bytes: PNG, createdBy: null },
        now,
      );
    db.prepare('INSERT INTO media_files (file_id, media_id, role, owned) VALUES (?, ?, ?, ?)').run(
      f,
      id,
      role,
      owned,
    );
    return f;
  };
  put('thumb');
  if (row.source === 'chat') {
    const a = db
      .prepare('SELECT file_id, poster_file_id FROM message_attachments WHERE id = ?')
      .get(row.attachment_id) as { file_id: string | null; poster_file_id: string | null };
    if (row.type === 'photo') put('display', 0, a.file_id!);
    else {
      if (a.file_id) put('video', 0, a.file_id);
      if (a.poster_file_id) put('poster', 0, a.poster_file_id);
    }
  } else {
    put(row.type === 'photo' ? 'display' : 'poster');
  }
  db.prepare(
    `UPDATE media_items SET status = 'ready', ready_at = ?, updated_at = ?, accent = ?,
       width = ?, height = ? WHERE id = ?`,
  ).run(now, now, opts.accent ?? '#c08040', opts.width ?? 4032, opts.height ?? 3024, id);
  onItemReady(t.s, id);
}

/** Uploads and makes ready in one go. */
export async function readyItem(
  t: TestApp,
  c: Client,
  tripId: string,
  body: Record<string, unknown> & { mime?: string; name?: string } = {},
): Promise<MediaItem> {
  const made = await addItem(t, c, tripId, body);
  markReady(t, made.id);
  return item(c, made.id);
}

export const item = (c: Client, id: string, query = '') =>
  ok(c.get<MediaItem>(`/api/media/items/${id}${query}`));

export const timeline = (c: Client, tripId?: string) =>
  ok(c.get<MediaTimeline>(`/api/media${tripId ? `?trip=${tripId}` : ''}`));

/** Ids in a timeline. */
export const ids = (tl: { items: { id: string }[] }) => tl.items.map((i) => i.id);

/** An older trip (2026, past) the gang can see and a guest of Golden Hour can't. */
export async function pastTrip(g: Gang): Promise<Trip> {
  return createTrip(g.owner, [g.id.owner], {
    name: 'Dust Devils',
    startDate: '2026-01-21',
    endDate: '2026-01-24',
  });
}

/** Jess, a guest on Golden Hour (going, so the chat is open to them from now). */
export async function guest(g: Gang): Promise<{ client: Client; id: string }> {
  const { client, me } = await joinAsGuest(g.t, g.owner, g.trip.id);
  const res = await client.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'going' });
  expect(res.status).toBe(200);
  return { client, id: me.id };
}

/** Media alerts someone has, newest first. */
export function alerts(t: TestApp, userId: string, type?: string) {
  return (
    t.db
      .prepare(
        `SELECT type, data FROM notifications WHERE user_id = ? AND type LIKE 'media%'
         ${type ? 'AND type = ?' : ''} ORDER BY created_at DESC, rowid DESC`,
      )
      .all(userId, ...(type ? [type] : [])) as { type: string; data: string }[]
  ).map((r) => ({ type: r.type, ...(JSON.parse(r.data) as Record<string, unknown>) }));
}
