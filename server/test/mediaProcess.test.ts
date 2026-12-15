import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@dg/shared';
import { MEDIA_JOB } from '../src/chat/media';
import type { MediaRow } from '../src/media/access';
import { MEDIA_ITEM_TRIES, MEDIA_PHOTOS_JOB, MEDIA_VIDEOS_JOB } from '../src/media/jobs';
import { exifTakenAt, parseVipsHeader, ppmColour, sniffUpload } from '../src/media/photos';
import { SANDBOX_HELP, findTool, parseVideoDate, readOnlyMount } from '../src/media/tools';
import { hlsLabels, rebuildPlaylist, renditionSize } from '../src/media/videos';
import { newId } from '../src/util/crypto';
import { PNG, junkVideo, say, upload } from './chatKit';
import {
  MARISOL,
  THEO,
  addMember,
  makeApp,
  setupOwner,
  type Client,
  type TestApp,
} from './helpers';
import { DJI_XMP, PLACES, blanked, exifTiff, imagemagickPng, jpegWithXmp } from './locationKit';
import { at, createTrip } from './moneyKit';

// Media's processing jobs (design/briefs/MEDIA-BUILD.md "Processing") with the real libvips and
// ffmpeg: photos (EXIF capture time and orientation, WebP copies without metadata, the average
// colour, HEIC), refusals (not a photo, RAW), retries, duplicates, videos (HLS sizes, byte
// ranges that really fetch the right bytes, no location left, posters), chat items, and waiting
// when the tools (or the media user's helper) aren't there.
//
// Fixtures: media-exif.jpg is a 400×300 test picture with EXIF made by exiftool
// (-Orientation#=6 -DateTimeOriginal="2027:01:28 18:41:07" -OffsetTimeOriginal="-08:00", a GPS
// position and a camera name); media-photo.heic is a 160×120 picture through heif-enc with
// DateTimeOriginal "2027:01:29 07:15:00" and no offset. Videos are made here with ffmpeg.

const FIXTURES = path.resolve(import.meta.dirname, 'fixtures');
const EXIF_JPEG = fs.readFileSync(path.join(FIXTURES, 'media-exif.jpg'));
const HEIC = fs.readFileSync(path.join(FIXTURES, 'media-photo.heic'));
/** media-exif.jpg with an XMP location (exiftool) through heif-enc: EXIF GPS and XMP GPS. */
const GPS_HEIC = fs.readFileSync(path.join(FIXTURES, 'media-gps.heic'));
const FAKE_SANDBOX = path.join(FIXTURES, 'fake-sandbox.sh');

const HAVE_TOOLS = ['vipsthumbnail', 'vipsheader', 'ffmpeg', 'ffprobe'].every((b) => !!findTool(b));
if (!HAVE_TOOLS) {
  console.warn(
    'mediaProcess tests skipped: libvips and ffmpeg aren’t installed (apt install libvips-tools libheif-plugin-libde265 ffmpeg).',
  );
}

let work: string;
let smallVideo: Buffer;
let hdVideo: Buffer;
let silentVideo: Buffer;
let rotatedVideo: Buffer | null;
let pngFile: Buffer;

const ffmpegRun = (...args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd: work });

function ffprobe(file: string) {
  const out = execFileSync('ffprobe', [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    file,
  ]).toString();
  return JSON.parse(out) as {
    format: { duration: string; tags?: Record<string, string> };
    streams: Array<{
      codec_type: string;
      codec_name: string;
      width?: number;
      height?: number;
      tags?: Record<string, string>;
    }>;
  };
}

/** A test-pattern video with a tone, saved like a phone would (QuickTime, location, date). */
function makeVideo(name: string, size: string, seconds: number, audio = true): Buffer {
  const file = path.join(work, name);
  ffmpegRun(
    '-f',
    'lavfi',
    '-i',
    `testsrc=duration=${seconds}:size=${size}:rate=15`,
    ...(audio ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`] : []),
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    ...(audio ? ['-c:a', 'aac', '-shortest'] : []),
    '-metadata',
    'creation_time=2027-01-28T19:05:00.000000Z',
    '-metadata',
    'location=+34.0000-116.0000/',
    '-metadata',
    'title=Secret spot',
    '-f',
    'mov',
    file,
  );
  return fs.readFileSync(file);
}

beforeAll(() => {
  if (!HAVE_TOOLS) return;
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-mediaproc-'));
  smallVideo = makeVideo('small.mov', '320x240', 2);
  hdVideo = makeVideo('hd.mov', '1280x720', 2);
  silentVideo = makeVideo('silent.mov', '320x240', 1, false);
  try {
    ffmpegRun(
      '-display_rotation',
      '90',
      '-i',
      path.join(work, 'small.mov'),
      '-c',
      'copy',
      'rot.mov',
    );
    rotatedVideo = fs.readFileSync(path.join(work, 'rot.mov'));
  } catch {
    rotatedVideo = null;
  }
  ffmpegRun('-f', 'lavfi', '-i', 'testsrc2=size=64x48', '-frames:v', '1', 'plain.png');
  pngFile = fs.readFileSync(path.join(work, 'plain.png'));
});

afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

let t: TestApp;
let owner: Client;
let mari: Client;
let theo: Client;
let ids: { owner: string; mari: string; theo: string };
let tripId: string;

async function start(env: Record<string, string> = {}) {
  t = await makeApp(env);
  // The end of the trip (capture times later than a day from now aren't believed).
  t.clock.t = at(2027, 1, 31);
  owner = await setupOwner(t);
  const ownerId = (await owner.me())!.id;
  const m = await addMember(t, owner, MARISOL);
  const th = await addMember(t, owner, THEO);
  mari = m.client;
  theo = th.client;
  ids = { owner: ownerId, mari: m.me.id, theo: th.me.id };
  tripId = (await createTrip(owner, [ownerId])).id;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await t?.close();
});

/** An uploaded item as the core makes it: the original stored, status processing. */
function addUpload(
  uploader: string,
  bytes: Buffer,
  opts: { type?: 'photo' | 'video'; name?: string; mime?: string; lastModified?: number } = {},
): string {
  const type = opts.type ?? 'photo';
  const mime = opts.mime ?? (type === 'photo' ? 'image/jpeg' : 'video/quicktime');
  const fileId = t.s.files.put({ kind: 'upload', mime, bytes, createdBy: uploader }, t.clock.now());
  const id = newId();
  const now = t.clock.now();
  t.db
    .prepare(
      `INSERT INTO media_items (id, trip_id, uploader_id, type, source, status, original_file_id,
         original_name, original_mime, original_size, taken_at, taken_source, client_modified_at,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, 'upload', 'processing', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      tripId,
      uploader,
      type,
      fileId,
      opts.name ?? (type === 'photo' ? 'IMG_0001.JPG' : 'IMG_0002.MOV'),
      mime,
      bytes.length,
      opts.lastModified ?? now,
      opts.lastModified ? 'file' : 'upload',
      opts.lastModified ?? null,
      now,
      now,
    );
  t.db
    .prepare(
      "INSERT INTO media_files (file_id, media_id, role, owned) VALUES (?, ?, 'original', 1)",
    )
    .run(fileId, id);
  // Created a moment apart, so "oldest first" is clear.
  t.clock.advance(1000);
  return id;
}

/** A chat attachment added to Media, as the core makes it (no files yet). */
function addChatItem(m: ChatMessage, uploader: string): string {
  const a = m.attachments[0]!;
  const id = newId();
  const now = t.clock.now();
  t.db
    .prepare(
      `INSERT INTO media_items (id, trip_id, uploader_id, type, source, message_id, attachment_id,
         status, taken_at, taken_source, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'chat', ?, ?, 'processing', ?, 'chat', ?, ?)`,
    )
    .run(id, tripId, uploader, a.type, m.id, a.id, m.writtenAt ?? now, now, now);
  return id;
}

const item = (id: string) =>
  t.db.prepare('SELECT * FROM media_items WHERE id = ?').get(id) as MediaRow;
const filesOf = (id: string) =>
  t.db
    .prepare(
      `SELECT f.role, f.owned, f.file_id, x.mime, x.kind FROM media_files f
       JOIN files x ON x.id = f.file_id WHERE f.media_id = ? ORDER BY f.role, f.file_id`,
    )
    .all(id) as Array<{ role: string; owned: number; file_id: string; mime: string; kind: string }>;
const fileOf = (id: string, role: string) => filesOf(id).find((f) => f.role === role);
const tmpEntries = () => {
  const dir = path.join(t.config.dataDir, 'tmp');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};
const photos = () => t.s.jobs.runNow(MEDIA_PHOTOS_JOB);
const videos = () => t.s.jobs.runNow(MEDIA_VIDEOS_JOB);

async function get(c: Client, url: string, headers: Record<string, string> = {}) {
  const res = await t.app.inject({ method: 'GET', url, headers: { ...c.headers(), ...headers } });
  return { status: res.statusCode, bytes: res.rawPayload, headers: res.headers, text: res.body };
}

/** A stored file's bytes, decrypted. */
const stored = (fileId: string) => t.s.files.read(fileId)!.bytes;

/** What vipsheader says about some bytes (to check no metadata is left). */
function vipsFields(bytes: Buffer, ext: string): string {
  const f = path.join(work, `${crypto.randomUUID()}.${ext}`);
  fs.writeFileSync(f, bytes);
  return execFileSync('vipsheader', ['-a', f]).toString();
}

describe('pure parts', () => {
  it('tells photos, videos and refused files apart by their first bytes', () => {
    expect(sniffUpload(EXIF_JPEG)).toEqual({ kind: 'photo', mime: 'image/jpeg' });
    expect(sniffUpload(HEIC)).toEqual({ kind: 'photo', mime: 'image/heic' });
    expect(sniffUpload(PNG)).toEqual({ kind: 'photo', mime: 'image/png' });
    const ftyp = (brand: string) =>
      Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from(`ftyp${brand}`), Buffer.alloc(20)]);
    expect(sniffUpload(ftyp('avif'))).toEqual({ kind: 'photo', mime: 'image/avif' });
    expect(sniffUpload(ftyp('mif1'))).toEqual({ kind: 'photo', mime: 'image/heic' });
    expect(sniffUpload(ftyp('qt  '))).toEqual({ kind: 'video' });
    expect(sniffUpload(ftyp('isom'))).toEqual({ kind: 'video' });
    expect(sniffUpload(ftyp('crx ')).kind).toBe('refused');
    expect(sniffUpload(Buffer.from('II*\0rest of a DNG')).kind).toBe('refused');
    expect(sniffUpload(Buffer.from('MM\0*rest of a NEF')).kind).toBe('refused');
    expect(sniffUpload(Buffer.from('#EXTM3U\nhttp://192.168.1.1/')).kind).toBe('refused');
    expect(sniffUpload(Buffer.from('hello, this is text')).kind).toBe('refused');
  });

  it('reads capture times from EXIF and video tags, and doesn’t believe odd ones', () => {
    const now = at(2027, 1, 31);
    const f = (o: Record<string, string>) => new Map(Object.entries(o));
    const la = 'America/Los_Angeles';
    expect(
      exifTakenAt(
        f({
          'exif-ifd2-DateTimeOriginal':
            '2027:01:28 18:41:07 (2027:01:28 18:41:07, ASCII, 20 components, 20 bytes)',
          'exif-ifd2-OffsetTimeOriginal': '-08:00 (-08:00, ASCII, 7 components, 7 bytes)',
        }),
        la,
        now,
      ),
    ).toBe(Date.UTC(2027, 0, 29, 2, 41, 7));
    // No offset: camp time.
    expect(exifTakenAt(f({ 'exif-ifd2-DateTimeOriginal': '2027:01:29 07:15:00' }), la, now)).toBe(
      Date.UTC(2027, 0, 29, 15, 15, 0),
    );
    // The file's own time when nothing better is there; nothing for a clock never set.
    expect(exifTakenAt(f({ 'exif-ifd0-DateTime': '2027:01:27 12:00:00' }), la, now)).toBe(
      Date.UTC(2027, 0, 27, 20),
    );
    expect(exifTakenAt(f({ 'exif-ifd2-DateTimeOriginal': '1970:01:01 00:00:00' }), la, now)).toBe(
      null,
    );
    expect(exifTakenAt(f({ 'exif-ifd2-DateTimeOriginal': '2031:01:01 00:00:00' }), la, now)).toBe(
      null,
    );
    expect(exifTakenAt(f({ 'exif-ifd2-DateTimeOriginal': '    :  :     :  :  ' }), la, now)).toBe(
      null,
    );

    expect(parseVideoDate('2027-01-28T19:05:00.000000Z')).toBe(Date.UTC(2027, 0, 28, 19, 5));
    expect(parseVideoDate('2027-01-28T11:05:00-0800')).toBe(Date.UTC(2027, 0, 28, 19, 5));
    expect(parseVideoDate('2027-01-28T11:05:00-08:00')).toBe(Date.UTC(2027, 0, 28, 19, 5));
    expect(parseVideoDate('yesterday')).toBe(null);
  });

  it('parses vipsheader output, taking the first of each field', () => {
    const fields = parseVipsHeader(
      'x: 400x300 uchar\nwidth: 400\nheight: 300\norientation: 6\nwidth: 9\n',
    );
    expect([fields.get('width'), fields.get('orientation')]).toEqual(['400', '6']);
  });

  it('reads the average colour from a 1×1 PPM or PGM', () => {
    expect(
      ppmColour(
        Buffer.concat([Buffer.from('P6\n# vips2ppm\n1 1\n255\n'), Buffer.from([0x7a, 0x7f, 0x7e])]),
      ),
    ).toBe('#7a7f7e');
    expect(ppmColour(Buffer.concat([Buffer.from('P5\n1 1\n255\n'), Buffer.from([0x10])]))).toBe(
      '#101010',
    );
    expect(ppmColour(Buffer.from('P6\n2 2\n255\nabcdefghijkl'))).toBe(null);
  });

  it('picks the video sizes up to the original’s, never bigger, always even', () => {
    expect(hlsLabels(320, 240)).toEqual([360]);
    expect(hlsLabels(1280, 720)).toEqual([360, 720]);
    expect(hlsLabels(1080, 1920)).toEqual([360, 720, 1080]);
    expect(hlsLabels(3840, 2160)).toEqual([360, 720, 1080]);
    expect(renditionSize(1280, 720, 360)).toEqual({ width: 640, height: 360 });
    expect(renditionSize(1080, 1920, 720)).toEqual({ width: 720, height: 1280 });
    expect(renditionSize(320, 240, 360)).toEqual({ width: 320, height: 240 });
    expect(renditionSize(333, 201, 360)).toEqual({ width: 334, height: 202 });
  });

  it('rebuilds a playlist from what ffmpeg wrote, refusing ranges outside the file', () => {
    const text = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-MAP:URI="360.m4s",BYTERANGE="1354@0"',
      '#EXTINF:6.000000,',
      '#EXT-X-BYTERANGE:140917@1354',
      '360.m4s',
      '#EXTINF:2.000000,',
      '#EXT-X-BYTERANGE:44716@142271',
      '360.m4s',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const r = rebuildPlaylist(text, 186987);
    expect(r.playlist).toContain('#EXT-X-MAP:URI="{{FILE}}",BYTERANGE="1354@0"');
    expect(r.playlist).not.toContain('360.m4s');
    expect(r.playlist.match(/\{\{FILE\}\}/g)).toHaveLength(3);
    // Peak: the 6-second segment, 140917 bytes → 187,889 b/s, plus a tenth.
    expect(r.bandwidth).toBe(Math.ceil(((140917 * 8) / 6) * 1.1));
    expect(r.durationMs).toBe(8000);
    expect(() => rebuildPlaylist(text, 186986)).toThrow();
    expect(() => rebuildPlaylist(text.replace('http', ''), 186987)).not.toThrow();
  });

  it('tells whether a file is on a read-only mount', () => {
    const info = [
      '22 1 0:21 / / ro,relatime - overlay overlay rw',
      '23 22 0:22 / /data rw,nosuid - zfs tank/dg rw',
      '24 22 0:23 / /my\\040data rw - zfs tank/x rw',
    ].join('\n');
    expect(readOnlyMount('/opt/sandbox/media-sandbox', info)).toBe(true);
    expect(readOnlyMount('/data/files/x', info)).toBe(false);
    expect(readOnlyMount('/my data/x', info)).toBe(false);
    expect(readOnlyMount('/database', info)).toBe(true);
  });
});

describe.skipIf(!HAVE_TOOLS)('photos', () => {
  it('reads EXIF, turns the picture upright and makes WebP copies with no metadata', async () => {
    await start();
    const id = addUpload(ids.mari, EXIF_JPEG, { name: 'IMG_1234.JPG' });
    const uploadedFile = item(id).original_file_id!;
    await photos();
    const row = item(id);
    expect(row).toMatchObject({
      status: 'ready',
      // Orientation 6: stored 400×300, shown 300×400.
      width: 300,
      height: 400,
      taken_source: 'camera',
      taken_at: Date.UTC(2027, 0, 29, 2, 41, 7),
      sha256: crypto.createHash('sha256').update(EXIF_JPEG).digest('hex'),
      tries: 0,
    });
    expect(row.accent).toMatch(/^#[0-9a-f]{6}$/);
    expect(row.ready_at).toBe(t.clock.now());
    const roles = filesOf(id).map((f) => [f.role, f.owned, f.mime]);
    expect(roles).toEqual([
      ['display', 1, 'image/webp'],
      ['original', 1, 'image/jpeg'],
      ['thumb', 1, 'image/webp'],
    ]);
    for (const role of ['display', 'thumb']) {
      const bytes = stored(fileOf(id, role)!.file_id);
      expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
      // No EXIF, GPS or camera name left anywhere in the file.
      expect(bytes.includes('Exif')).toBe(false);
      expect(bytes.includes('TestCam')).toBe(false);
      const fields = vipsFields(bytes, 'webp');
      expect(fields).not.toMatch(/exif|gps|orientation/i);
      expect(fields).toMatch(/width: 300\nheight: 400/);
    }
    // The original's location is removed on upload (requirements §7): it's stored as uploaded
    // but with its GPS blanked (same length, camera data kept), the upload as it came is gone,
    // and the hash stays the uploaded file's (above), so the same file is still a duplicate.
    const kept = stored(fileOf(id, 'original')!.file_id);
    expect(blanked(EXIF_JPEG).patches).toBeGreaterThan(0);
    expect(kept.equals(blanked(EXIF_JPEG).bytes)).toBe(true);
    expect(kept.equals(EXIF_JPEG)).toBe(false);
    expect(kept.includes('TestCam')).toBe(true);
    expect(blanked(kept).bytes.equals(kept)).toBe(true);
    expect(row.location_stripped_at).toBe(t.clock.now());
    expect(row.original_file_id).not.toBe(uploadedFile);
    expect(t.s.files.row(uploadedFile)).toBeUndefined();
    const original = await get(mari, `/api/media/items/${id}/original`);
    expect(original.status).toBe(200);
    expect(original.bytes.length).toBe(EXIF_JPEG.length);
    expect(original.headers['content-disposition']).toBe(
      `attachment; filename="IMG_1234.JPG"; filename*=UTF-8''IMG_1234.JPG`,
    );
    expect(tmpEntries()).toEqual([]);
  });

  it('reads HEIC photos (capture time without an offset is camp time)', async () => {
    await start();
    const id = addUpload(ids.mari, HEIC, { name: 'IMG_0007.HEIC', mime: 'image/heic' });
    await photos();
    expect(item(id)).toMatchObject({
      status: 'ready',
      width: 160,
      height: 120,
      taken_source: 'camera',
      taken_at: Date.UTC(2027, 0, 29, 15, 15),
    });
    const thumb = stored(fileOf(id, 'thumb')!.file_id);
    expect(vipsFields(thumb, 'webp')).toMatch(/width: 160\nheight: 120/);
  });

  it('keeps the phone’s file time for a photo without a date', async () => {
    await start();
    const lastModified = at(2027, 1, 28, 9);
    const id = addUpload(ids.theo, pngFile, {
      name: 'sunset.png',
      mime: 'image/png',
      lastModified,
    });
    await photos();
    expect(item(id)).toMatchObject({
      status: 'ready',
      width: 64,
      height: 48,
      taken_source: 'file',
      taken_at: lastModified,
    });
  });

  it('fails a file that isn’t a photo at once, and RAW files', async () => {
    await start();
    const text = addUpload(ids.mari, Buffer.from('Not a photo at all, just words.'), {
      name: 'notes.jpg',
    });
    const raw = addUpload(
      ids.mari,
      Buffer.concat([Buffer.from('II*\0'), crypto.randomBytes(200)]),
      {
        name: 'DSC_0001.DNG',
      },
    );
    await photos();
    expect(item(text).status).toBe('failed');
    expect(item(raw).status).toBe('failed');
  });

  it('tries a broken photo three times, then marks it failed', async () => {
    await start();
    const broken = Buffer.concat([EXIF_JPEG.subarray(0, 200), crypto.randomBytes(2000)]);
    const id = addUpload(ids.mari, broken);
    const good = addUpload(ids.mari, pngFile, { mime: 'image/png' });
    await photos();
    // A failed try doesn't hold up the rest.
    expect(item(good).status).toBe('ready');
    expect([item(id).status, item(id).tries]).toEqual(['processing', 1]);
    for (let i = 1; i < MEDIA_ITEM_TRIES; i++) await photos();
    expect([item(id).status, item(id).tries]).toEqual(['failed', MEDIA_ITEM_TRIES]);
    expect(tmpEntries()).toEqual([]);
  });

  it('drops a second copy of the same file in the trip as a duplicate', async () => {
    await start();
    const first = addUpload(ids.mari, EXIF_JPEG);
    await photos();
    const second = addUpload(ids.theo, EXIF_JPEG, { name: 'copy.jpg' });
    const original = item(second).original_file_id!;
    await photos();
    expect(item(second)).toMatchObject({
      status: 'duplicate',
      duplicate_of: first,
      original_file_id: null,
    });
    expect(filesOf(second)).toEqual([]);
    expect(t.s.files.row(original)).toBeUndefined();
    expect(item(first).status).toBe('ready');
    // A deleted first copy doesn't count.
    t.db.prepare('UPDATE media_items SET deleted_at = ? WHERE id = ?').run(t.clock.now(), first);
    const third = addUpload(ids.theo, EXIF_JPEG);
    await photos();
    expect(item(third).status).toBe('ready');
  });

  it('counts a hidden copy only for its uploader and admins', async () => {
    await start();
    const first = addUpload(ids.mari, EXIF_JPEG);
    await photos();
    expect(item(first).status).toBe('ready');
    t.db.prepare('UPDATE media_items SET hidden_at = ? WHERE id = ?').run(t.clock.now(), first);
    const theoCopy = addUpload(ids.theo, EXIF_JPEG, { name: 't.jpg' });
    const mariCopy = addUpload(ids.mari, EXIF_JPEG, { name: 'm.jpg' });
    const ownerCopy = addUpload(ids.owner, EXIF_JPEG, { name: 'o.jpg' });
    await photos();
    // Theo can't see the hidden one: his upload stays, with its original (without location).
    expect(item(theoCopy)).toMatchObject({ status: 'ready', duplicate_of: null });
    expect(t.s.files.row(item(theoCopy).original_file_id!)).toBeDefined();
    for (const copy of [mariCopy, ownerCopy]) {
      expect(item(copy)).toMatchObject({
        status: 'duplicate',
        duplicate_of: first,
        original_file_id: null,
      });
    }
  });

  it('waits while an item is in the trash, and moves a video sent as a photo to the video job', async () => {
    await start();
    const trashed = addUpload(ids.mari, pngFile, { mime: 'image/png' });
    t.db.prepare('UPDATE media_items SET deleted_at = ? WHERE id = ?').run(t.clock.now(), trashed);
    const video = addUpload(ids.mari, smallVideo, { name: 'clip.jpg', mime: 'image/jpeg' });
    await photos();
    expect(item(trashed).status).toBe('processing');
    expect(item(video)).toMatchObject({ type: 'video', status: 'processing', tries: 0 });
    await videos();
    expect(item(video).status).toBe('ready');
    t.db.prepare('UPDATE media_items SET deleted_at = NULL WHERE id = ?').run(trashed);
    await photos();
    expect(item(trashed).status).toBe('ready');
  });

  it('fails an item whose upload is gone', async () => {
    await start();
    const id = addUpload(ids.mari, pngFile, { mime: 'image/png' });
    const file = item(id).original_file_id!;
    t.db.prepare('DELETE FROM media_files WHERE media_id = ?').run(id);
    t.db.prepare('UPDATE media_items SET original_file_id = NULL WHERE id = ?').run(id);
    t.s.files.remove(file);
    await photos();
    expect(item(id).status).toBe('failed');
  });
});

describe.skipIf(!HAVE_TOOLS)('videos', () => {
  /** The bytes a player fetches for a playlist's ranges, through /api/files with Range. */
  async function fetchRanges(c: Client, playlist: string): Promise<Buffer[]> {
    const parts: Buffer[] = [];
    const lines = playlist.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const map = /^#EXT-X-MAP:URI="([^"]+)",BYTERANGE="(\d+)@(\d+)"/.exec(lines[i]!);
      const seg = /^#EXT-X-BYTERANGE:(\d+)@(\d+)/.exec(lines[i]!);
      const [url, len, off] = map
        ? [map[1]!, Number(map[2]), Number(map[3])]
        : seg
          ? [lines[i + 1]!, Number(seg[1]), Number(seg[2])]
          : [null, 0, 0];
      if (!url) continue;
      expect(url).toMatch(/^\/api\/files\/[A-Za-z0-9_-]+$/);
      const res = await get(c, url, { range: `bytes=${off}-${off + len - 1}` });
      expect(res.status).toBe(206);
      expect(res.bytes.length).toBe(len);
      parts.push(res.bytes);
    }
    return parts;
  }

  it('makes an HLS stream with fetchable byte ranges, a poster and no metadata', async () => {
    await start();
    const id = addUpload(ids.mari, smallVideo, { type: 'video' });
    await videos();
    const row = item(id);
    expect(row).toMatchObject({
      status: 'ready',
      width: 320,
      height: 240,
      taken_source: 'camera',
      taken_at: Date.UTC(2027, 0, 28, 19, 5),
    });
    expect(row.duration_ms).toBeGreaterThan(1800);
    expect(row.duration_ms).toBeLessThan(2300);
    expect(filesOf(id).map((f) => [f.role, f.mime])).toEqual([
      ['original', 'video/quicktime'],
      ['poster', 'image/jpeg'],
      ['rendition', 'video/mp4'],
      ['thumb', 'image/jpeg'],
    ]);
    const renditions = t.db
      .prepare('SELECT * FROM media_renditions WHERE media_id = ?')
      .all(id) as Array<{
      label: number;
      width: number;
      height: number;
      bandwidth: number;
      codecs: string;
    }>;
    expect(renditions.map((r) => [r.label, r.width, r.height])).toEqual([[360, 320, 240]]);
    expect(renditions[0]!.codecs).toMatch(/^avc1\.[0-9a-f]{6},mp4a\.40\.2$/);
    expect(renditions[0]!.bandwidth).toBeGreaterThan(10_000);

    // The master playlist, as Theo's player asks for it.
    const master = await get(theo, `/api/media/items/${id}/hls/master.m3u8`);
    expect(master.status).toBe(200);
    expect(master.headers['content-type']).toMatch(/^application\/vnd\.apple\.mpegurl/);
    expect(master.headers['cache-control']).toBe('private, no-cache');
    expect(master.text.split('\n')).toEqual([
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-INDEPENDENT-SEGMENTS',
      `#EXT-X-STREAM-INF:BANDWIDTH=${renditions[0]!.bandwidth},RESOLUTION=320x240,CODECS="${renditions[0]!.codecs}"`,
      `/api/media/items/${id}/hls/360.m3u8`,
      '',
    ]);
    const variant = await get(theo, `/api/media/items/${id}/hls/360.m3u8`);
    expect(variant.status).toBe(200);
    expect(variant.text).toContain('#EXT-X-PLAYLIST-TYPE:VOD');
    expect(variant.text).not.toContain('{{FILE}}');
    const parts = await fetchRanges(theo, variant.text);
    // The init segment starts with ftyp; the segments put back together play as the video.
    expect(parts[0]!.subarray(4, 8).toString()).toBe('ftyp');
    const joined = path.join(work, `${crypto.randomUUID()}.mp4`);
    fs.writeFileSync(joined, Buffer.concat(parts));
    const info = ffprobe(joined);
    expect(info.streams.map((x) => x.codec_name).sort()).toEqual(['aac', 'h264']);
    const tags = JSON.stringify([info.format.tags, ...info.streams.map((x) => x.tags)]);
    expect(tags).not.toMatch(/location|34\.0000|Secret spot|2027-01-28/i);
    expect(Number(info.format.duration)).toBeGreaterThan(1.5);

    // Poster and thumbnail: JPEGs within their sizes.
    const poster = stored(fileOf(id, 'poster')!.file_id);
    expect(poster.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(vipsFields(poster, 'jpg')).toMatch(/width: 320\nheight: 240/);
    expect(vipsFields(stored(fileOf(id, 'thumb')!.file_id), 'jpg')).not.toMatch(/exif/i);

    // Unknown sizes and other people's hidden videos aren't there.
    expect((await get(theo, `/api/media/items/${id}/hls/720.m3u8`)).status).toBe(404);
    expect((await get(theo, `/api/media/items/${id}/hls/original.m3u8`)).status).toBe(404);
    t.db.prepare('UPDATE media_items SET hidden_at = ? WHERE id = ?').run(t.clock.now(), id);
    expect((await get(theo, `/api/media/items/${id}/hls/master.m3u8`)).status).toBe(404);
    expect((await get(mari, `/api/media/items/${id}/hls/master.m3u8`)).status).toBe(200);
    // In the trash (Recently deleted): only admins can still play it, not even the uploader.
    t.db
      .prepare('UPDATE media_items SET hidden_at = NULL, deleted_at = ? WHERE id = ?')
      .run(t.clock.now(), id);
    expect((await get(theo, `/api/media/items/${id}/hls/master.m3u8`)).status).toBe(404);
    expect((await get(mari, `/api/media/items/${id}/hls/360.m3u8`)).status).toBe(404);
    expect((await get(owner, `/api/media/items/${id}/hls/360.m3u8`)).status).toBe(200);
    expect(tmpEntries()).toEqual([]);
  });

  it('makes 360p and 720p from a 720p video, their segments lined up', async () => {
    await start();
    const id = addUpload(ids.mari, hdVideo, { type: 'video' });
    await videos();
    const rows = t.db
      .prepare(
        'SELECT label, width, height, playlist FROM media_renditions WHERE media_id = ? ORDER BY label',
      )
      .all(id) as Array<{ label: number; width: number; height: number; playlist: string }>;
    expect(rows.map((r) => [r.label, r.width, r.height])).toEqual([
      [360, 640, 360],
      [720, 1280, 720],
    ]);
    const durations = (p: string) => [...p.matchAll(/#EXTINF:([\d.]+),/g)].map((m) => m[1]);
    expect(durations(rows[0]!.playlist)).toEqual(durations(rows[1]!.playlist));
    const master = await get(theo, `/api/media/items/${id}/hls/master.m3u8`);
    expect(master.text).toContain('RESOLUTION=640x360');
    expect(master.text).toContain('RESOLUTION=1280x720');
    const hd = await get(theo, `/api/media/items/${id}/hls/720.m3u8`);
    const parts = await fetchRanges(theo, hd.text);
    expect(parts[0]!.subarray(4, 8).toString()).toBe('ftyp');
  });

  it('turns a sideways video the way it was filmed, and takes videos without sound', async () => {
    await start();
    const silent = addUpload(ids.mari, silentVideo, { type: 'video' });
    const rotated = rotatedVideo ? addUpload(ids.mari, rotatedVideo, { type: 'video' }) : null;
    await videos();
    expect(item(silent).status).toBe('ready');
    const pl = t.db
      .prepare('SELECT codecs FROM media_renditions WHERE media_id = ?')
      .get(silent) as {
      codecs: string;
    };
    expect(pl.codecs).not.toContain('mp4a');
    if (rotated) {
      expect([item(rotated).width, item(rotated).height]).toEqual([240, 320]);
      const r = t.db
        .prepare('SELECT width, height FROM media_renditions WHERE media_id = ?')
        .get(rotated);
      expect(r).toEqual({ width: 240, height: 320 });
    }
  });

  it('refuses a video whose frames are bigger than 8K at once', async () => {
    await start();
    ffmpegRun(
      '-f',
      'lavfi',
      '-i',
      'color=size=9000x4000:d=0.2:r=5',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      'huge.mp4',
    );
    const id = addUpload(ids.mari, fs.readFileSync(path.join(work, 'huge.mp4')), {
      type: 'video',
      mime: 'video/mp4',
    });
    await videos();
    expect(item(id)).toMatchObject({ status: 'failed', tries: 0 });
  });

  it('counts a probe that was killed as one try, not a file it can’t read', async () => {
    const stub = path.join(work, 'killed-ffprobe.sh');
    fs.writeFileSync(stub, '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });
    await start({ FFPROBE_BIN: stub });
    const id = addUpload(ids.mari, smallVideo, { type: 'video' });
    await videos();
    expect(item(id)).toMatchObject({ status: 'processing', tries: 1 });
    for (let i = 1; i < MEDIA_ITEM_TRIES; i++) await videos();
    expect(item(id)).toMatchObject({ status: 'failed', tries: MEDIA_ITEM_TRIES });
  });

  it('fails a file ffmpeg can’t read after its tries, and a sound file at once', async () => {
    await start();
    const junk = addUpload(ids.mari, junkVideo(5000), { type: 'video' });
    const sound = path.join(work, 'tone.m4a');
    ffmpegRun('-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'aac', sound);
    const audio = addUpload(ids.mari, fs.readFileSync(sound), { type: 'video', mime: 'audio/mp4' });
    await videos();
    expect(item(audio).status).toBe('failed');
    expect(item(junk).status).toBe('failed');
  });
});

describe.skipIf(!HAVE_TOOLS)('location removed on upload', () => {
  it('stores a video without its location, once, and still knows the file as uploaded', async () => {
    await start();
    const sha = crypto.createHash('sha256').update(smallVideo).digest('hex');
    const video = addUpload(ids.mari, smallVideo, { type: 'video', name: 'IMG_0002.MOV' });
    const uploaded = item(video).original_file_id!;
    await videos();
    const row = item(video);
    expect(row.status).toBe('ready');
    expect(row.sha256).toBe(sha);
    expect(row.original_file_id).not.toBe(uploaded);
    expect(t.s.files.row(uploaded)).toBeUndefined();
    const kept = stored(row.original_file_id!);
    expect(kept.length).toBe(smallVideo.length);
    expect(smallVideo.includes('+34.0000-116.0000')).toBe(true);
    expect(kept.includes('+34.0000-116.0000')).toBe(false);
    expect(kept.includes('Secret spot')).toBe(true);
    // The same file picked again is still a duplicate (by the uploaded file's hash).
    const again = addUpload(ids.theo, smallVideo, { type: 'video', name: 'copy.mov' });
    await videos();
    expect(item(again)).toMatchObject({ status: 'duplicate', duplicate_of: video });
  });

  it('leaves a file without a location as it came', async () => {
    await start();
    const id = addUpload(ids.mari, pngFile, { mime: 'image/png' });
    const uploaded = item(id).original_file_id!;
    await photos();
    expect(item(id)).toMatchObject({ status: 'ready', original_file_id: uploaded });
    expect(item(id).location_stripped_at).toBe(t.clock.now());
    expect(stored(uploaded).equals(pngFile)).toBe(true);
  });

  it('lets the server work between pieces while it rewrites a big original', async () => {
    await start();
    // A photo with a location, then 12 MB more (three pieces' worth).
    const big = Buffer.concat([EXIF_JPEG, crypto.randomBytes(12 * 1024 * 1024)]);
    const id = addUpload(ids.mari, big);
    const { stripLocation } = await import('../src/media/strip');
    let turns = 0;
    const tick = setInterval(() => turns++, 0);
    try {
      await stripLocation(t.s, item(id));
    } finally {
      clearInterval(tick);
    }
    expect(turns).toBeGreaterThan(1);
    const kept = stored(item(id).original_file_id!);
    expect(kept.length).toBe(big.length);
    expect(kept.subarray(EXIF_JPEG.length).equals(big.subarray(EXIF_JPEG.length))).toBe(true);
    expect(kept.subarray(0, EXIF_JPEG.length).equals(blanked(EXIF_JPEG).bytes)).toBe(true);
  });

  it('strips only once: a retried job keeps the stripped copy and the uploaded hash', async () => {
    await start();
    const sha = crypto.createHash('sha256').update(EXIF_JPEG).digest('hex');
    const id = addUpload(ids.mari, EXIF_JPEG);
    const row = item(id);
    const { stripLocation } = await import('../src/media/strip');
    const first = await stripLocation(t.s, row);
    expect(first.sha256).toBe(sha);
    // As if the job stopped here and ran again from the stored row.
    const second = await stripLocation(t.s, item(id));
    expect(second).toEqual({ fileId: first.fileId, sha256: sha });
    await photos();
    expect(item(id)).toMatchObject({
      status: 'ready',
      sha256: sha,
      original_file_id: first.fileId,
    });
  });
});

describe.skipIf(!HAVE_TOOLS)('downloads', () => {
  it('leave out where a photo or video was taken, alone and in zips, and nothing else', async () => {
    await start();
    const photo = addUpload(ids.mari, EXIF_JPEG, { name: 'IMG_1234.JPG' });
    // Like an iPhone video: Apple's location key, as well as QuickTime's own.
    ffmpegRun(
      '-i',
      path.join(work, 'small.mov'),
      '-c',
      'copy',
      '-movflags',
      'use_metadata_tags',
      '-map_metadata',
      '0',
      '-metadata',
      'com.apple.quicktime.location.ISO6709=+34.0000-116.0000+100.000/',
      '-metadata',
      'com.apple.quicktime.make=Apple',
      '-f',
      'mov',
      'iphone.mov',
    );
    const iphone = fs.readFileSync(path.join(work, 'iphone.mov'));
    const video = addUpload(ids.mari, smallVideo, { type: 'video', name: 'IMG_0002.MOV' });
    const apple = addUpload(ids.mari, iphone, { type: 'video', name: 'IMG_0003.MOV' });
    await photos();
    await videos();
    await videos();
    for (const id of [photo, video, apple]) expect(item(id).status).toBe('ready');

    // The photo: no GPS block left; the rest (the camera, the picture) as it was.
    const jpeg = (await get(theo, `/api/media/items/${photo}/original`)).bytes;
    expect(jpeg.length).toBe(EXIF_JPEG.length);
    expect(vipsFields(EXIF_JPEG, 'jpg')).toMatch(/GPSLatitude/);
    const fields = vipsFields(jpeg, 'jpg');
    expect(fields).not.toMatch(/GPS(Latitude|Longitude)/);
    expect(fields).toMatch(/TestCam/);
    expect(fields).toMatch(/width: 400\nheight: 300/);
    // A range of it, too.
    const part = await get(theo, `/api/media/items/${photo}/original`, { range: 'bytes=10-4009' });
    expect(part.status).toBe(206);
    expect(part.bytes.equals(jpeg.subarray(10, 4010))).toBe(true);

    // The videos: still play, without a location.
    for (const [id, raw] of [
      [video, smallVideo],
      [apple, iphone],
    ] as const) {
      const bytes = (await get(theo, `/api/media/items/${id}/original`)).bytes;
      expect(bytes.length).toBe(raw.length);
      expect(raw.includes('+34.0000-116.0000')).toBe(true);
      expect(bytes.includes('+34.0000-116.0000')).toBe(false);
      const file = path.join(work, `${id}.mov`);
      fs.writeFileSync(file, bytes);
      const info = ffprobe(file);
      expect(Number(info.format.duration)).toBeGreaterThan(1.5);
      const places = Object.entries(info.format.tags ?? {}).filter(([k]) => /location/i.test(k));
      expect(places.every(([, value]) => value.trim() === '')).toBe(true);
    }

    // The zip holds the same (stored, so each file's bytes are in it as they are).
    const zip = (await get(theo, `/api/media/zip?trip=${tripId}&ids=${photo},${video},${apple}`))
      .bytes;
    expect(zip.includes(jpeg)).toBe(true);
    expect(zip.includes(EXIF_JPEG)).toBe(false);
    expect(zip.includes('+34.0000-116.0000')).toBe(false);
    // Nor does the original's own file id serve it.
    const raw = await get(theo, `/api/files/${fileOf(photo, 'original')!.file_id}`);
    expect(raw.status).toBe(404);
  });
});

describe.skipIf(!HAVE_TOOLS)('downloads of photos', () => {
  /** Python's zipfile checks every entry's CRC; answers each entry's SHA-256. */
  const PY_CHECK = `
import hashlib, json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    print(json.dumps({"bad": z.testzip(), "files": [hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist()]}))
`;
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

  it.skipIf(!findTool('python3'))(
    'leave out where PNG, WebP, HEIC and XMP-only JPEG photos were taken, alone and in zips',
    async () => {
      await start();
      // A JPEG whose only location is in XMP (a drone's), and a WebP from the GPS JPEG with it.
      ffmpegRun('-f', 'lavfi', '-i', 'testsrc2=size=64x48', '-frames:v', '1', 'plain.jpg');
      const xmpJpeg = jpegWithXmp(fs.readFileSync(path.join(work, 'plain.jpg')), DJI_XMP);
      fs.writeFileSync(path.join(work, 'both.jpg'), jpegWithXmp(EXIF_JPEG, DJI_XMP));
      execFileSync('vips', ['copy', 'both.jpg', 'both.webp'], { cwd: work });
      const webp = fs.readFileSync(path.join(work, 'both.webp'));
      const png = imagemagickPng(exifTiff(EXIF_JPEG));
      const files = [
        { bytes: png, mime: 'image/png', ext: 'png', size: [2, 2] },
        { bytes: webp, mime: 'image/webp', ext: 'webp', size: [400, 300] },
        { bytes: GPS_HEIC, mime: 'image/heic', ext: 'heic', size: [300, 400] },
        { bytes: xmpJpeg, mime: 'image/jpeg', ext: 'jpg', size: [64, 48] },
      ];
      const items = files.map((f, i) =>
        addUpload(ids.mari, f.bytes, { mime: f.mime, name: `IMG_${i}.${f.ext}` }),
      );
      await photos();
      const downloads: Buffer[] = [];
      for (const [i, f] of files.entries()) {
        expect(item(items[i]!).status).toBe('ready');
        const places = f.ext === 'heic' ? ['Secret Spot', '34,7.404N', '116,34.068W'] : PLACES;
        expect(places.some((p) => f.bytes.includes(p))).toBe(true);
        const bytes = (await get(theo, `/api/media/items/${items[i]}/original`)).bytes;
        downloads.push(bytes);
        expect(bytes.length).toBe(f.bytes.length);
        for (const p of places) expect(bytes.includes(p), `${f.ext}: ${p}`).toBe(false);
        // Still a picture of the same size, without a GPS block (location.test.ts checks the
        // PNG's CRCs).
        const fields = vipsFields(bytes, f.ext);
        expect(fields, f.ext).toMatch(new RegExp(`width: ${f.size[0]}\nheight: ${f.size[1]}`));
        expect(fields, f.ext).not.toMatch(/GPS(Latitude|Longitude)/);
        if (f.ext !== 'png') expect(vipsFields(f.bytes, f.ext)).toMatch(/GPSLatitude|xmp-data/);
      }
      // The zip's entries pass their CRCs and match the downloads.
      const zip = path.join(work, 'photos.zip');
      fs.writeFileSync(
        zip,
        (await get(theo, `/api/media/zip?trip=${tripId}&ids=${items.join(',')}`)).bytes,
      );
      const checked = JSON.parse(
        execFileSync('python3', ['-I', '-c', PY_CHECK, zip]).toString(),
      ) as {
        bad: string | null;
        files: string[];
      };
      expect(checked.bad).toBeNull();
      expect(checked.files.sort()).toEqual(downloads.map(sha).sort());
    },
  );
});

describe.skipIf(!HAVE_TOOLS)('chat items', () => {
  it('shows a chat photo’s own file, with a thumbnail made here', async () => {
    await start();
    const sent = await say(mari, {
      uploads: [{ id: await upload(t, mari, PNG, { mime: 'image/png' }) }],
    });
    const id = addChatItem(sent, ids.mari);
    await photos();
    const row = item(id);
    // Its size as vips measured it (the phone said 10×10; the PNG is 1×1).
    expect(row).toMatchObject({ status: 'ready', taken_source: 'chat', width: 1, height: 1 });
    const chatFile = (
      t.db
        .prepare('SELECT file_id FROM message_attachments WHERE id = ?')
        .get(row.attachment_id) as {
        file_id: string;
      }
    ).file_id;
    expect(filesOf(id).map((f) => [f.role, f.owned, f.file_id === chatFile])).toEqual([
      ['display', 0, true],
      ['thumb', 1, false],
    ]);
    expect(row.accent).toMatch(/^#[0-9a-f]{6}$/);
    // Its original is the chat's file.
    const original = await get(theo, `/api/media/items/${id}/original`);
    expect(original.status).toBe(200);
    expect(original.bytes.equals(PNG)).toBe(true);
  });

  it('waits for a chat video to convert, then links its video and poster', async () => {
    await start();
    const sent = await say(mari, {
      uploads: [{ id: await upload(t, mari, smallVideo, { mime: 'video/quicktime' }) }],
    });
    const id = addChatItem(sent, ids.mari);
    await photos();
    expect(item(id)).toMatchObject({ status: 'processing', tries: 0 });
    await t.s.jobs.runNow(MEDIA_JOB);
    // The chat's job asked for the photo job.
    const job = t.db
      .prepare('SELECT next_run_at FROM jobs WHERE name = ?')
      .get(MEDIA_PHOTOS_JOB) as {
      next_run_at: number;
    };
    expect(job.next_run_at).toBeLessThanOrEqual(t.clock.now());
    await photos();
    const row = item(id);
    expect(row).toMatchObject({ status: 'ready', type: 'video', width: 320, height: 240 });
    expect(row.duration_ms).toBeGreaterThan(1500);
    expect(filesOf(id).map((f) => [f.role, f.owned])).toEqual([
      ['poster', 0],
      ['thumb', 1],
      ['video', 0],
    ]);
    // Chat videos play their MP4: no HLS.
    expect((await get(theo, `/api/media/items/${id}/hls/master.m3u8`)).status).toBe(404);
  });

  it('measures a chat photo before vips reads it, refusing a huge one', async () => {
    await start();
    // A 69-byte PNG that says it's 20000×20000 (400 megapixels).
    const chunk = (type: string, data: Buffer) => {
      const body = Buffer.concat([Buffer.from(type), data]);
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(zlib.crc32(body));
      return Buffer.concat([len, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(20000, 0);
    ihdr.writeUInt32BE(20000, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const huge = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', ihdr),
      chunk('IDAT', zlib.deflateSync(Buffer.alloc(100))),
      chunk('IEND', Buffer.alloc(0)),
    ]);
    const sent = await say(mari, {
      uploads: [{ id: await upload(t, mari, huge, { mime: 'image/png' }) }],
    });
    const id = addChatItem(sent, ids.mari);
    await photos();
    expect(item(id)).toMatchObject({ status: 'failed', tries: 0 });
    expect(fileOf(id, 'thumb')).toBeUndefined();
  });

  it('takes a frame from the video when its poster isn’t a picture', async () => {
    await start();
    const sent = await say(mari, {
      uploads: [{ id: await upload(t, mari, smallVideo, { mime: 'video/quicktime' }) }],
    });
    const id = addChatItem(sent, ids.mari);
    await t.s.jobs.runNow(MEDIA_JOB);
    // A chat ffmpeg that was taken over left an SVG as the poster (vips would read it).
    const svg = t.s.files.put(
      {
        kind: 'chat-poster',
        mime: 'image/jpeg',
        bytes: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><rect width="64" height="48"/></svg>',
        ),
        createdBy: null,
      },
      t.clock.now(),
    );
    t.db
      .prepare('UPDATE message_attachments SET poster_file_id = ? WHERE id = ?')
      .run(svg, sent.attachments[0]!.id);
    await photos();
    expect(item(id)).toMatchObject({ status: 'ready', width: 320, height: 240 });
    expect(filesOf(id).map((f) => f.role)).toEqual(['thumb', 'video']);
  });

  it('fails when the chat video couldn’t be converted', async () => {
    await start();
    const sent = await say(mari, {
      uploads: [{ id: await upload(t, mari, junkVideo(3000), { mime: 'video/mp4' }) }],
    });
    const id = addChatItem(sent, ids.mari);
    for (let i = 0; i < 3; i++) await t.s.jobs.runNow(MEDIA_JOB);
    await photos();
    expect(item(id).status).toBe('failed');
  });
});

describe.skipIf(!HAVE_TOOLS)('waiting for the tools', () => {
  it('waits (and says so once) when libvips isn’t installed', async () => {
    await start({ VIPS_BIN: '/nonexistent/vips' });
    const error = vi.spyOn(t.s.log, 'error');
    const id = addUpload(ids.mari, EXIF_JPEG);
    await photos();
    await photos();
    expect(item(id)).toMatchObject({ status: 'processing', tries: 0 });
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![1])).toMatch(/vipsthumbnail/);
  });

  it('waits when ffmpeg isn’t installed', async () => {
    await start({ FFMPEG_BIN: '/nonexistent/ffmpeg' });
    const id = addUpload(ids.mari, smallVideo, { type: 'video' });
    await videos();
    expect(item(id)).toMatchObject({ status: 'processing', tries: 0 });
  });

  it('waits when the media user’s helper can’t switch users, with the fix in the log', async () => {
    await start({ MEDIA_SANDBOX: FAKE_SANDBOX });
    const error = vi.spyOn(t.s.log, 'error');
    const photo = addUpload(ids.mari, EXIF_JPEG);
    const video = addUpload(ids.mari, smallVideo, { type: 'video' });
    const sent = await say(mari, {
      uploads: [{ id: await upload(t, mari, smallVideo, { mime: 'video/quicktime' }) }],
    });
    for (let i = 0; i < 3; i++) {
      await photos();
      await videos();
      await t.s.jobs.runNow(MEDIA_JOB);
    }
    expect(item(photo)).toMatchObject({ status: 'processing', tries: 0 });
    expect(item(video)).toMatchObject({ status: 'processing', tries: 0 });
    expect(
      t.db
        .prepare('SELECT status, tries FROM message_attachments WHERE message_id = ?')
        .get(sent.id),
    ).toEqual({ status: 'processing', tries: 0 });
    // Said once for each lane's helper (photos, Media's videos, chat videos), with how to fix it.
    const said = error.mock.calls.filter((c) => c[1] === SANDBOX_HELP);
    expect(said.map((c) => (c[0] as { sandbox: string }).sandbox).sort()).toEqual([
      FAKE_SANDBOX,
      `${FAKE_SANDBOX}-1`,
      `${FAKE_SANDBOX}-2`,
    ]);
    expect(SANDBOX_HELP).toMatch(/no-new-privileges.*MEDIA_SANDBOX=off/);
    expect(tmpEntries()).toEqual([]);
  });

  it('turns the helper off with MEDIA_SANDBOX=off', async () => {
    await start({ MEDIA_SANDBOX: 'off' });
    expect(t.config.mediaSandbox).toBe(null);
    const id = addUpload(ids.mari, pngFile, { mime: 'image/png' });
    await photos();
    expect(item(id).status).toBe('ready');
  });
});

describe.skipIf(!HAVE_TOOLS)('a tool that was taken over', () => {
  /**
   * A vipsthumbnail that, instead of making the copy, leaves a link to one of the app's own
   * files (or a hard link to it) where the copy should be, hoping the app stores and serves it.
   */
  function hostileVips(how: 'symlink' | 'hardlink', target: string): string {
    const script = path.join(work, `vips-${how}-${crypto.randomUUID()}.sh`);
    const ln = how === 'symlink' ? 'ln -s' : 'ln';
    fs.writeFileSync(
      script,
      [
        '#!/bin/sh',
        'out=""',
        'while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done',
        'out="${out%%[*}"',
        `${ln} '${target}' "$out"`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    return script;
  }

  for (const how of ['symlink', 'hardlink'] as const) {
    it(`never stores a ${how} a tool left in place of its output`, async () => {
      const secret = path.join(work, `secret-${how}`);
      fs.writeFileSync(secret, 'the master key');
      await start({ VIPSTHUMBNAIL_BIN: hostileVips(how, secret) });
      const id = addUpload(ids.mari, EXIF_JPEG);
      const before = t.db.prepare('SELECT count(*) AS n FROM files').get() as { n: number };
      for (let i = 0; i < MEDIA_ITEM_TRIES; i++) await photos();
      expect(item(id).status).toBe('failed');
      // Nothing new was stored (and so nothing could be served).
      expect(t.db.prepare('SELECT count(*) AS n FROM files').get()).toEqual(before);
      expect(fs.readFileSync(secret, 'utf8')).toBe('the master key');
      expect(tmpEntries()).toEqual([]);
    });
  }
});
