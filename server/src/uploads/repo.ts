import {
  CHAT_PHOTO_MAX_BYTES,
  CHAT_VIDEO_MAX_BYTES,
  UPLOAD_CHUNK_BYTES,
  UPLOAD_IDLE_HOURS,
  VOICE_MAX_BYTES,
  type UploadStatus,
} from '@dg/shared';
import type { DB } from '../db';
import type { FileStore } from '../files/store';

/**
 * Resumable uploads (requirements §4: uploads pause and pick up where they left off). A file
 * arrives in pieces of UPLOAD_CHUNK_BYTES, each encrypted as it comes; the file's key stays in
 * the row until the last piece is in. A message then uses the finished file (used_at).
 */
export interface UploadRow {
  id: string;
  user_id: string;
  purpose: 'chat' | 'voice' | 'media';
  mime: string;
  size: number;
  received: number;
  file_id: string;
  wrapped_key: Buffer;
  nonce_prefix: Buffer;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  /** Media uploads: the trip it goes to, and the file's name (kept for downloads). */
  trip_id: string | null;
  name: string | null;
  created_at: number;
  updated_at: number;
  done_at: number | null;
  used_at: number | null;
}

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
const VOICE_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/aac',
  'audio/x-m4a',
];
const VIDEO_TYPE = /^video\/[a-z0-9][a-z0-9.+-]{0,40}$/;

/** "audio/webm;codecs=opus" → "audio/webm". */
export function baseMime(mime: string): string {
  return mime.split(';')[0]!.trim().toLowerCase();
}

/**
 * What may be uploaded for each purpose, and how big: chat photos (already resized on the phone)
 * and videos, and voice notes. A string is the reason it's refused.
 */
export function uploadLimit(purpose: 'chat' | 'voice', mime: string): number | string {
  if (purpose === 'voice') {
    return VOICE_TYPES.includes(mime) ? VOICE_MAX_BYTES : 'Voice notes must be audio.';
  }
  if ((PHOTO_TYPES as readonly string[]).includes(mime)) return CHAT_PHOTO_MAX_BYTES;
  if (VIDEO_TYPE.test(mime)) return CHAT_VIDEO_MAX_BYTES;
  return 'Send photos (JPEG, PNG or WebP) or videos.';
}

export function getUpload(db: DB, id: string): UploadRow | undefined {
  return db.prepare('SELECT * FROM uploads WHERE id = ?').get(id) as UploadRow | undefined;
}

export function uploadStatus(u: UploadRow): UploadStatus {
  return {
    id: u.id,
    size: u.size,
    received: u.received,
    chunkBytes: UPLOAD_CHUNK_BYTES,
    done: u.done_at !== null,
  };
}

export const piecesOf = (u: UploadRow) => ({
  fileId: u.file_id,
  wrappedKey: u.wrapped_key,
  noncePrefix: u.nonce_prefix,
  size: u.size,
});

/**
 * Maintenance: throws away uploads that stopped arriving (UPLOAD_IDLE_HOURS without a piece)
 * and finished ones no message used within a day, files included, and forgets used ones.
 */
export function purgeUploads(db: DB, files: FileStore, now: number): number {
  const DAY = 24 * 3_600_000;
  const stale = db
    .prepare(
      `SELECT * FROM uploads WHERE (done_at IS NULL AND updated_at <= ?)
         OR (done_at IS NOT NULL AND used_at IS NULL AND done_at <= ?)`,
    )
    .all(now - UPLOAD_IDLE_HOURS * 3_600_000, now - DAY) as UploadRow[];
  for (const u of stale) {
    db.prepare('DELETE FROM uploads WHERE id = ?').run(u.id);
    if (u.done_at === null) files.discardPieces(u.file_id);
    else files.remove(u.file_id);
  }
  db.prepare('DELETE FROM uploads WHERE used_at IS NOT NULL AND used_at <= ?').run(now - DAY);
  return stale.length;
}
