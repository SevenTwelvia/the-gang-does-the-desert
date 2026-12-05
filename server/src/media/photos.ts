import fs from 'node:fs';
import path from 'node:path';
import { MEDIA_DISPLAY_PX, MEDIA_THUMB_PX, zonedTime } from '@dg/shared';
import { tx } from '../db';
import { sniffImage, sniffMedia } from '../files/store';
import type { Services } from '../services';
import { getTrip, tz } from '../trips/repo';
import { getMediaItem, type MediaRow } from './access';
import { mediaChanged } from './events';
import { onItemReady } from './ready';
import { stripLocation } from './strip';
import {
  INPUT_FORMATS,
  NO_METADATA,
  ToolFailed,
  believable,
  decryptTo,
  decryptWithHash,
  ffmpeg,
  runTool,
  outputSize,
  readOutput,
  storeFile,
} from './tools';

// Media photos (requirements §7, §12; design/briefs/MEDIA-BUILD.md "Processing"): the
// original's first bytes say what it really is; it's decrypted into a work folder while its
// SHA-256 is worked out (a file already in the trip is dropped as a duplicate); libvips reads
// its size and capture time and makes a 2048 px display copy and a 640 px thumbnail as WebP
// with every metadata tag stripped (no location), and its average colour. Chat items ("Also
// add to Media") show the chat's own files and only get a thumbnail here.
//
// Also the steps uploaded videos share (videos.ts): checking the original, duplicates, saving
// the result, giving up.

/** Each vips run's time limit (a huge panorama takes a while). */
const VIPS_LIMIT_MS = 3 * 60_000;
/** Bigger photos than this (pixels) aren't read: a 250-megapixel panorama is plenty. */
const MAX_PIXELS = 250_000_000;
const FRAME_LIMIT_MS = 2 * 60_000;

/** The file can never be shown (not a photo or video we take, RAW, gone): failed at once. */
export class NotMedia extends Error {}

// ---- What a file really is ----

const HEIF_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'mif1',
  'msf1',
  'avif',
  'avis',
]);

export type Sniffed =
  { kind: 'photo'; mime: string } | { kind: 'video' } | { kind: 'refused'; reason: string };

/**
 * What a file is, from its first bytes: a photo Media takes (JPEG, PNG, WebP, GIF, HEIC/HEIF,
 * AVIF), a video container ffmpeg may open, or neither. RAW camera files (TIFF-based, Canon's
 * CR3, and the rest) are refused.
 */
export function sniffUpload(bytes: Buffer): Sniffed {
  const at = (from: number, to: number) => bytes.subarray(from, to).toString('latin1');
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: 'photo', mime: 'image/jpeg' };
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return { kind: 'photo', mime: 'image/png' };
  }
  if (bytes.length >= 12 && at(0, 4) === 'RIFF' && at(8, 12) === 'WEBP') {
    return { kind: 'photo', mime: 'image/webp' };
  }
  if (at(0, 6) === 'GIF87a' || at(0, 6) === 'GIF89a') return { kind: 'photo', mime: 'image/gif' };
  // TIFF: DNG, CR2, NEF, ARW and most other RAW files.
  if (at(0, 4) === 'II*\0' || at(0, 4) === 'MM\0*') {
    return { kind: 'refused', reason: 'RAW and TIFF files aren’t supported' };
  }
  if (bytes.length >= 12 && at(4, 8) === 'ftyp') {
    const brand = at(8, 12);
    if (HEIF_BRANDS.has(brand)) {
      return { kind: 'photo', mime: brand.startsWith('avi') ? 'image/avif' : 'image/heic' };
    }
    if (brand === 'crx ') return { kind: 'refused', reason: 'RAW files aren’t supported' };
  }
  if (sniffMedia(bytes)) return { kind: 'video' };
  return { kind: 'refused', reason: 'not a photo or video' };
}

// ---- Items ----

/** The trip's time zone (capture times without an offset are camp time). */
export function tripZone(s: Services, row: MediaRow): string {
  const trip = getTrip(s.db, row.trip_id);
  if (!trip) throw new NotMedia('Its trip is gone.');
  return tz(trip);
}

/** A file Media made for an item: stored, then linked when the item is saved. */
export interface MadeFile {
  fileId: string;
  role: 'thumb' | 'display' | 'poster' | 'video' | 'rendition';
  /** 1: Media's own (erased with the item); 0: the chat's. */
  owned: 0 | 1;
}

export interface Rendition {
  label: number;
  width: number;
  height: number;
  bandwidth: number;
  codecs: string;
  fileId: string;
  playlist: string;
}

export interface ReadyFields {
  width: number | null;
  height: number | null;
  durationMs?: number | null;
  accent?: string | null;
  /** Set when the file itself says when it was taken. */
  takenAt?: number | null;
  sha256?: string | null;
}

/**
 * Saves a finished item: its files, renditions and details, status 'ready'. If it changed
 * meanwhile (erased, or no longer processing), Media's own new files are dropped instead.
 * Then the core is told (search, tags, the live event).
 */
export function saveReady(
  s: Services,
  id: string,
  fields: ReadyFields,
  files: MadeFile[],
  renditions: Rendition[] = [],
): boolean {
  // Media's own new files are dropped if they can't be linked (changed meanwhile, or an error).
  const drop = () => {
    for (const f of files) if (f.owned) s.files.remove(f.fileId);
    for (const r of renditions) s.files.remove(r.fileId);
  };
  let saved: boolean;
  try {
    saved = linkReady(s, id, fields, files, renditions);
  } catch (err) {
    drop();
    throw err;
  }
  if (!saved) {
    drop();
    return false;
  }
  onItemReady(s, id);
  return true;
}

function linkReady(
  s: Services,
  id: string,
  fields: ReadyFields,
  files: MadeFile[],
  renditions: Rendition[],
): boolean {
  return tx(s.db, () => {
    const row = getMediaItem(s, id);
    if (!row || row.status !== 'processing') return false;
    const now = s.now();
    const link = s.db.prepare(
      'INSERT OR REPLACE INTO media_files (file_id, media_id, role, owned) VALUES (?, ?, ?, ?)',
    );
    for (const f of files) link.run(f.fileId, id, f.role, f.owned);
    const addRendition = s.db.prepare(
      `INSERT OR REPLACE INTO media_renditions
         (media_id, label, width, height, bandwidth, codecs, file_id, playlist)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of renditions) {
      addRendition.run(id, r.label, r.width, r.height, r.bandwidth, r.codecs, r.fileId, r.playlist);
    }
    const camera = fields.takenAt != null;
    s.db
      .prepare(
        `UPDATE media_items SET status = 'ready', width = ?, height = ?,
           duration_ms = coalesce(?, duration_ms), accent = coalesce(?, accent),
           taken_at = ?, taken_source = ?, sha256 = coalesce(?, sha256),
           ready_at = coalesce(ready_at, ?), updated_at = ? WHERE id = ?`,
      )
      .run(
        fields.width,
        fields.height,
        fields.durationMs ?? null,
        fields.accent ?? null,
        camera ? fields.takenAt : row.taken_at,
        camera ? 'camera' : row.taken_source,
        fields.sha256 ?? null,
        now,
        now,
        id,
      );
    return true;
  });
}

/** Gives up on an item ("Couldn't read this file"; the uploader can delete it). */
export function markFailed(s: Services, id: string): void {
  const row = getMediaItem(s, id);
  if (!row || row.status !== 'processing') return;
  s.db
    .prepare("UPDATE media_items SET status = 'failed', updated_at = ? WHERE id = ?")
    .run(s.now(), id);
  mediaChanged(s, row.trip_id);
}

/** Counts a failed try; returns how many there have been. */
export function countTry(s: Services, id: string): number {
  return tx(s.db, () => {
    s.db.prepare('UPDATE media_items SET tries = tries + 1 WHERE id = ?').run(id);
    return getMediaItem(s, id)?.tries ?? Number.MAX_SAFE_INTEGER;
  });
}

/**
 * The same bytes are already in the trip (a ready item, not deleted, that the uploader can see:
 * a hidden one only if it's theirs or they're an admin, as /api/media/check): this one becomes a
 * duplicate of it and its original is dropped. Only ready items count, so a hash a phone merely
 * claimed for something still processing can't knock out a real upload.
 */
function dropIfDuplicate(s: Services, row: MediaRow, sha256: string): boolean {
  const admin = s.db
    .prepare("SELECT 1 FROM users WHERE id = ? AND kind = 'member' AND is_admin = 1")
    .get(row.uploader_id);
  const dropped = tx(s.db, () => {
    const other = s.db
      .prepare(
        `SELECT id FROM media_items WHERE trip_id = ? AND sha256 = ? AND id != ?
           AND status = 'ready' AND deleted_at IS NULL
           AND (hidden_at IS NULL OR uploader_id = ? OR ?)
         ORDER BY ready_at, id LIMIT 1`,
      )
      .get(row.trip_id, sha256, row.id, row.uploader_id, admin ? 1 : 0) as
      { id: string } | undefined;
    if (!other) return null;
    const now = getMediaItem(s, row.id);
    if (!now || now.status !== 'processing') return null;
    s.db
      .prepare(
        `UPDATE media_items SET status = 'duplicate', duplicate_of = ?, sha256 = ?,
           original_file_id = NULL, updated_at = ? WHERE id = ?`,
      )
      .run(other.id, sha256, s.now(), row.id);
    s.db.prepare("DELETE FROM media_files WHERE media_id = ? AND role = 'original'").run(row.id);
    if (now.original_file_id) s.files.remove(now.original_file_id);
    return true;
  });
  if (!dropped) return false;
  mediaChanged(s, row.trip_id);
  return true;
}

/**
 * Checks an uploaded original and decrypts it into the work folder as `name`: what it really
 * is (a photo uploaded as a video moves to the other job, and back), then its hash (a
 * duplicate is dropped). Null when the item is done with (moved or dropped).
 */
export async function openOriginal(
  s: Services,
  row: MediaRow,
  dir: string,
  name: string,
): Promise<{ sha256: string; sniffed: Sniffed & { kind: 'photo' | 'video' } } | null> {
  if (!row.original_file_id) throw new NotMedia('The upload is gone.');
  const head = s.files.readRange(row.original_file_id, 0, 63);
  if (!head) throw new NotMedia('The upload is gone.');
  const sniffed = sniffUpload(head);
  if (sniffed.kind === 'refused') throw new NotMedia(sniffed.reason);
  if (sniffed.kind !== row.type) {
    // A photo sent as a video (or the other way round): the other job takes it.
    s.db
      .prepare(
        "UPDATE media_items SET type = ?, updated_at = ? WHERE id = ? AND status = 'processing'",
      )
      .run(sniffed.kind, s.now(), row.id);
    s.jobs.kick(sniffed.kind === 'video' ? 'media-videos' : 'media-photos');
    mediaChanged(s, row.trip_id);
    return null;
  }
  // Its location goes first, for good (strip.ts); the hash stays the uploaded file's.
  const stripped = await stripLocation(s, row);
  const got = await decryptWithHash(s, stripped.fileId, path.join(dir, name));
  if (!got) throw new NotMedia('The upload is gone.');
  const sha256 = stripped.sha256 ?? got.sha256;
  if (dropIfDuplicate(s, row, sha256)) return null;
  return { sha256, sniffed };
}

// ---- libvips ----

/** `vipsheader -a`: the fields as "name: value" (the first of each name, as vips prints them). */
export function parseVipsHeader(out: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of out.split('\n')) {
    const i = line.indexOf(': ');
    if (i <= 0) continue;
    const key = line.slice(0, i).trim();
    if (!fields.has(key)) fields.set(key, line.slice(i + 2).trim());
  }
  return fields;
}

/**
 * When a photo was taken, from its EXIF fields as vips prints them: the original time with its
 * offset, else read in the trip's time zone (the digitized time, then the file's own time
 * stamp, are fallbacks). Null when there's none or it isn't believable.
 */
export function exifTakenAt(
  fields: Map<string, string>,
  timeZone: string,
  now: number,
): number | null {
  const pairs: Array<[string, string | null]> = [
    ['exif-ifd2-DateTimeOriginal', 'exif-ifd2-OffsetTimeOriginal'],
    ['exif-ifd2-DateTimeDigitized', 'exif-ifd2-OffsetTimeDigitized'],
    ['exif-ifd0-DateTime', 'exif-ifd2-OffsetTime'],
  ];
  for (const [dateKey, offsetKey] of pairs) {
    const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(fields.get(dateKey) ?? '');
    if (!m) continue;
    const [, y, mo, d, h, mi, sec] = m.map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 60) continue;
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    const offset = /^([+-])(\d{2}):(\d{2})/.exec((offsetKey && fields.get(offsetKey)) ?? '');
    let ms: number;
    if (offset) {
      const sign = offset[1] === '-' ? -1 : 1;
      ms =
        Date.UTC(y, mo - 1, d, h, mi, sec) -
        sign * (Number(offset[2]) * 60 + Number(offset[3])) * 60_000;
    } else {
      ms = zonedTime(date, h * 60 + mi, timeZone) + sec * 1000;
    }
    if (believable(ms, now)) return ms;
  }
  return null;
}

/** "#rrggbb" from a 1×1 PPM/PGM vips wrote (the average colour). */
export function ppmColour(bytes: Buffer): string | null {
  const text = bytes.subarray(0, Math.min(bytes.length, 256)).toString('latin1');
  const m = /^(P[56])\s+(?:#[^\n]*\n\s*)*(\d+)\s+(\d+)\s+(\d+)\s/.exec(text);
  if (!m || m[2] !== '1' || m[3] !== '1' || m[4] !== '255') return null;
  const at = m[0].length;
  const px = m[1] === 'P6' ? [...bytes.subarray(at, at + 3)] : [bytes[at]!, bytes[at]!, bytes[at]!];
  if (px.length !== 3 || px.some((v) => v === undefined)) return null;
  return `#${px.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

const vipsthumbnail = (s: Services, args: string[], cwd: string) =>
  runTool(s, s.config.vipsthumbnailBin, args, { cwd, timeoutMs: VIPS_LIMIT_MS });

/** A WebP copy that fits in `px` (only ever smaller), sRGB, every metadata tag dropped. */
async function webp(
  s: Services,
  dir: string,
  input: string,
  output: string,
  px: number,
  q: number,
) {
  await vipsthumbnail(
    s,
    [
      input,
      '--size',
      `${px}x${px}>`,
      '--export-profile',
      'srgb',
      '-o',
      `${output}[Q=${q},keep=none]`,
    ],
    dir,
  );
  const at = path.join(dir, output);
  if (!outputSize(at)) throw new ToolFailed(`${output} came out empty`);
  return at;
}

/** The average colour of a picture in the work folder (null if vips can't say). */
async function averageColour(s: Services, dir: string, input: string): Promise<string | null> {
  try {
    await vipsthumbnail(s, [input, '--size', '1x1!', '-o', 'accent.ppm'], dir);
    return ppmColour(await readOutput(s, path.join(dir, 'accent.ppm'), 4096));
  } catch {
    return null;
  }
}

/** The first bytes of a file the app put in a work folder (what it really is). */
function firstBytes(file: string, n = 64): Buffer {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const buf = Buffer.alloc(n);
    return buf.subarray(0, fs.readSync(fd, buf, 0, n, 0));
  } finally {
    fs.closeSync(fd);
  }
}

/** Width and height as shown (EXIF orientations 5–8 are turned a quarter). */
export function shownSize(fields: Map<string, string>): { width: number; height: number } | null {
  const w = Number(fields.get('width'));
  const h = Number(fields.get('height'));
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) return null;
  const orientation = Number(fields.get('orientation') ?? 1);
  return orientation >= 5 && orientation <= 8 ? { width: h, height: w } : { width: w, height: h };
}

// ---- Uploaded photos ----

export async function processPhoto(s: Services, row: MediaRow, dir: string): Promise<void> {
  const zone = tripZone(s, row);
  const opened = await openOriginal(s, row, dir, 'original');
  if (!opened) return;
  const { stdout } = await runTool(s, s.config.vipsheaderBin, ['-a', 'original'], {
    cwd: dir,
    timeoutMs: VIPS_LIMIT_MS,
  });
  const fields = parseVipsHeader(stdout);
  const size = shownSize(fields);
  if (!size) throw new ToolFailed('vipsheader gave no size');
  if (size.width * size.height > MAX_PIXELS) throw new NotMedia('The photo is too big to show.');
  const takenAt = exifTakenAt(fields, zone, s.now());

  const display = await webp(s, dir, 'original', 'display.webp', MEDIA_DISPLAY_PX, 82);
  const thumb = await webp(s, dir, 'display.webp', 'thumb.webp', MEDIA_THUMB_PX, 75);
  const accent = await averageColour(s, dir, 'thumb.webp');
  const made: MadeFile[] = [];
  try {
    const createdBy = row.uploader_id;
    made.push({
      fileId: await storeFile(s, display, { kind: 'media-display', mime: 'image/webp', createdBy }),
      role: 'display',
      owned: 1,
    });
    made.push({
      fileId: await storeFile(s, thumb, { kind: 'media-thumb', mime: 'image/webp', createdBy }),
      role: 'thumb',
      owned: 1,
    });
  } catch (err) {
    for (const f of made) s.files.remove(f.fileId);
    throw err;
  }
  saveReady(s, row.id, { ...size, accent, takenAt, sha256: opened.sha256 }, made);
}

// ---- Chat items ("Also add to Media") ----

interface AttachmentRow {
  id: string;
  message_id: string;
  type: 'photo' | 'video';
  status: 'ready' | 'processing' | 'failed';
  file_id: string | null;
  poster_file_id: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
}

/**
 * A chat photo or video in Media shows the chat's own files (owned 0); only its thumbnail is
 * made here (from the photo, or the video's poster). A video still converting in the chat
 * waits (it isn't picked until then); one that failed there fails here.
 */
export async function processChatItem(s: Services, row: MediaRow, dir: string): Promise<void> {
  const a = row.attachment_id
    ? (s.db.prepare('SELECT * FROM message_attachments WHERE id = ?').get(row.attachment_id) as
        AttachmentRow | undefined)
    : undefined;
  if (!a || a.message_id !== row.message_id) throw new NotMedia('The chat message is gone.');
  if (a.status === 'processing') return;
  if (a.status === 'failed' || !a.file_id)
    throw new NotMedia('The chat video couldn’t be converted.');

  const files: MadeFile[] = [];
  let width = a.width ?? row.width;
  let height = a.height ?? row.height;
  let thumbSource: string | null;
  if (a.type === 'photo') {
    files.push({ fileId: a.file_id, role: 'display', owned: 0 });
    thumbSource = a.file_id;
  } else {
    files.push({ fileId: a.file_id, role: 'video', owned: 0 });
    if (a.poster_file_id) files.push({ fileId: a.poster_file_id, role: 'poster', owned: 0 });
    thumbSource = a.poster_file_id;
  }

  let thumb: string;
  if (thumbSource) {
    if (!(await decryptTo(s, thumbSource, path.join(dir, 'source')))) {
      throw new NotMedia('The chat’s file is gone.');
    }
    // Only a JPEG, PNG or WebP goes to vips: a chat video's poster was written by the chat's
    // ffmpeg, which a booby-trapped video could have made leave a PDF or SVG there for vips'
    // other loaders. A video's frame is taken again here instead.
    if (!sniffImage(firstBytes(path.join(dir, 'source')))) {
      if (a.type === 'photo') throw new NotMedia('The chat photo isn’t a photo.');
      thumbSource = null;
      // Nor is that poster shown.
      files.splice(
        files.findIndex((f) => f.role === 'poster'),
        1,
      );
    }
  }
  if (thumbSource) {
    // The server never checked a chat photo's size (the phone shrinks it, and says how big it
    // is): a small file can declare a huge picture, so it's measured first, as uploads are.
    const { stdout } = await runTool(s, s.config.vipsheaderBin, ['-a', 'source'], {
      cwd: dir,
      timeoutMs: VIPS_LIMIT_MS,
    });
    const size = shownSize(parseVipsHeader(stdout));
    if (!size) throw new ToolFailed('vipsheader gave no size');
    if (size.width * size.height > MAX_PIXELS) throw new NotMedia('The photo is too big to show.');
    if (a.type === 'photo' || !width || !height) ({ width, height } = size);
    thumb = await webp(s, dir, 'source', 'thumb.webp', MEDIA_THUMB_PX, 75);
  } else {
    // A chat video without a (usable) poster: a frame from the video itself.
    if (!(await decryptTo(s, a.file_id, path.join(dir, 'video')))) {
      throw new NotMedia('The chat’s file is gone.');
    }
    await ffmpeg(
      s,
      [
        ...INPUT_FORMATS,
        '-i',
        'video',
        '-frames:v',
        '1',
        '-vf',
        `scale=w='min(${MEDIA_THUMB_PX},iw)':h='min(${MEDIA_THUMB_PX},ih)':force_original_aspect_ratio=decrease`,
        ...NO_METADATA,
        '-q:v',
        '4',
        '-f',
        'image2',
        'frame.jpg',
      ],
      dir,
      FRAME_LIMIT_MS,
    );
    thumb = await webp(s, dir, 'frame.jpg', 'thumb.webp', MEDIA_THUMB_PX, 75);
  }
  const accent = await averageColour(s, dir, 'thumb.webp');
  const thumbId = await storeFile(s, thumb, {
    kind: 'media-thumb',
    mime: 'image/webp',
    createdBy: row.uploader_id,
  });
  files.push({ fileId: thumbId, role: 'thumb', owned: 1 });
  saveReady(
    s,
    row.id,
    { width, height, durationMs: a.type === 'video' ? a.duration_ms : null, accent },
    files,
  );
}
