import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import type { AppNotification } from '../../shared/src/types';
import type { MediaItem, MediaTimeline } from '../../shared/src/media';
import { repoRoot } from './app';
import { CAMP_TZ, callApi } from './trips';

const FIXTURES = path.join(repoRoot, 'server/test/fixtures');
const FFMPEG = process.env.FFMPEG_BIN ?? 'ffmpeg';

// ---- Times at camp ----

/** The instant of a wall-clock time at camp ("2026-12-04", "18:41"). */
export function campInstant(date: string, hhmm: string): number {
  const guess = Date.parse(`${date}T${hhmm}:00Z`);
  // Camp's offset from UTC at about that time ("GMT-08:00").
  const name = new Intl.DateTimeFormat('en-US', { timeZone: CAMP_TZ, timeZoneName: 'longOffset' })
    .formatToParts(guess)
    .find((p) => p.type === 'timeZoneName')!.value;
  const m = /GMT([+-])(\d\d):(\d\d)/.exec(name);
  const offset = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  return guess - offset * 60_000;
}

/** "1841": an instant's hour and minute at camp, as zip entries start. */
export function campHHMM(ms: number): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CAMP_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(ms);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('hour')}${get('minute')}`;
}

// ---- Test files ----

export interface MediaFile {
  /** Where it is on disk (its modified time is set as a phone's would be). */
  path: string;
  name: string;
  mime: string;
  /** When it was taken (the camera's time, or the file's). */
  takenAt: number;
}

export interface MediaFiles {
  dir: string;
  /** A JPEG whose EXIF says it was taken on `day1` at 18:41 (-08:00), rotated (orientation 6). */
  jpeg: MediaFile;
  /** An iPhone HEIC whose EXIF says `day2` at 00:05 (no offset: read in camp time). */
  heic: MediaFile;
  /** A PNG with no date inside: its file time, `day2` at 00:10, is used. */
  png: MediaFile;
  /** A 10-second 720p H.264/AAC video (about 10 MB, three upload pieces), taken `day1` at 12:15. */
  video: MediaFile;
  /** A RAW camera file (by its name), which Media refuses. */
  raw: MediaFile;
  /** More PNGs, made on demand (each a different colour, so different bytes). */
  morePng(name: string, color: string, at: number): MediaFile;
  remove(): void;
}

/** Puts a new capture date ("YYYY:MM:DD HH:MM:SS") in place of the one a fixture's EXIF has. */
function withExifDate(fixture: string, from: string, to: string): Buffer {
  const bytes = fs.readFileSync(path.join(FIXTURES, fixture));
  const at = bytes.indexOf(from, 0, 'latin1');
  if (at < 0 || to.length !== from.length) throw new Error(`No ${from} in ${fixture}`);
  bytes.write(to, at, 'latin1');
  return bytes;
}

const exifDate = (date: string, hhmmss: string) => `${date.replace(/-/g, ':')} ${hhmmss}`;

/**
 * Makes the test's photos and videos in a temporary folder: two camp days (`day1`, `day2`,
 * YYYY-MM-DD), each file's time as a phone would give it.
 */
export function makeMediaFiles(day1: string, day2: string): MediaFiles {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-media-files-'));
  const file = (name: string, mime: string, takenAt: number, bytes?: Buffer): MediaFile => {
    const p = path.join(dir, name);
    if (bytes) fs.writeFileSync(p, bytes);
    // The file's own time (File.lastModified in the browser).
    fs.utimesSync(p, takenAt / 1000, takenAt / 1000);
    return { path: p, name, mime, takenAt };
  };
  const ffmpeg = (args: string[]) =>
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'pipe' });

  // EXIF: 18:41:07 with OffsetTimeOriginal -08:00.
  const jpegAt = Date.parse(`${day1}T18:41:07-08:00`);
  const jpeg = file(
    'IMG_0412.JPG',
    'image/jpeg',
    jpegAt,
    withExifDate('media-exif.jpg', '2027:01:28 18:41:07', exifDate(day1, '18:41:07')),
  );
  const heic = file(
    'IMG_0413.HEIC',
    'image/heic',
    campInstant(day2, '00:05'),
    withExifDate('media-photo.heic', '2027:01:29 07:15:00', exifDate(day2, '00:05:00')),
  );

  const makePng = (name: string, color: string, at: number) => {
    const p = path.join(dir, name);
    ffmpeg(['-f', 'lavfi', '-i', `color=c=${color}:size=640x480`, '-frames:v', '1', p]);
    return file(name, 'image/png', at);
  };
  const png = makePng('sunset.png', 'orange', campInstant(day2, '00:10'));

  const videoAt = campInstant(day1, '12:15');
  const videoPath = path.join(dir, 'dust-devil.mp4');
  ffmpeg([
    ...['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30'],
    ...['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100'],
    ...['-t', '10', '-c:v', 'libx264', '-preset', 'ultrafast'],
    // A steady 10 Mb/s, so it goes up in three pieces (progress shows between them).
    ...['-b:v', '10M', '-minrate', '10M', '-maxrate', '10M', '-bufsize', '2M'],
    ...['-pix_fmt', 'yuv420p', '-c:a', 'aac'],
    ...['-metadata', `creation_time=${new Date(videoAt).toISOString()}`, videoPath],
  ]);
  const video = file('dust-devil.mp4', 'video/mp4', videoAt);
  // Not a real RAW file: the name is what the phone checks.
  const raw = file('IMG_0414.CR2', '', jpegAt, Buffer.from('II*\0 not really a raw photo'));

  return {
    dir,
    jpeg,
    heic,
    png,
    video,
    raw,
    morePng: makePng,
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A zip's entries (name, size, SHA-256 of the bytes), read with Python's zipfile. */
export function zipEntries(zipPath: string): { name: string; size: number; sha256: string }[] {
  const script = [
    'import hashlib, json, sys, zipfile',
    'z = zipfile.ZipFile(sys.argv[1])',
    'print(json.dumps([{"name": i.filename, "size": i.file_size,',
    '  "sha256": hashlib.sha256(z.read(i)).hexdigest()} for i in z.infolist()]))',
  ].join('\n');
  const out = execFileSync('python3', ['-I', '-c', script, zipPath], { stdio: 'pipe' });
  return JSON.parse(out.toString()) as {
    name: string;
    size: number;
    sha256: string;
  }[];
}

// ---- The API, for setting up and checking ----

/** A trip's Media as this person sees it. */
export function timeline(page: Page, tripId: string): Promise<MediaTimeline> {
  return callApi<MediaTimeline>(page, 'GET', `/api/media?trip=${encodeURIComponent(tripId)}`);
}

export function mediaItem(page: Page, id: string): Promise<MediaItem> {
  return callApi<MediaItem>(page, 'GET', `/api/media/items/${encodeURIComponent(id)}`);
}

/** Waits until an item has been processed (photos and videos are made by real libvips/ffmpeg). */
export async function waitReady(page: Page, id: string, timeout = 60_000): Promise<MediaItem> {
  await expect
    .poll(async () => (await mediaItem(page, id)).status, { timeout, intervals: [250, 500] })
    .toBe('ready');
  return mediaItem(page, id);
}

/** The ids of a trip's items by their original file name, as this person sees them. */
export async function idsByName(page: Page, tripId: string): Promise<Record<string, string>> {
  const tl = await timeline(page, tripId);
  const out: Record<string, string> = {};
  for (const t of tl.items) {
    const item = await mediaItem(page, t.id);
    if (item.original) out[item.original.name] = t.id;
  }
  return out;
}

/**
 * Uploads a file to a trip's Media through the API, as the phone's queue does (resumable upload
 * in pieces, then the item), for tests about other things. Answers the new item.
 */
export async function uploadMediaApi(
  page: Page,
  tripId: string,
  file: MediaFile,
  details: { caption?: string; hashtags?: string[]; tags?: string[] } = {},
): Promise<MediaItem> {
  const bytes = fs.readFileSync(file.path);
  const result = await page.evaluate(
    async ({ tripId, name, mime, lastModified, data, details }) => {
      const headers = { 'x-requested-with': 'fetch' };
      const json = async (res: Response) => {
        const body = (await res.json()) as Record<string, unknown>;
        if (!res.ok) throw new Error(`${res.status}: ${JSON.stringify(body)}`);
        return body;
      };
      const all = new Uint8Array(data);
      const up = (await fetch('/api/uploads', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ purpose: 'media', mime, size: all.length, tripId, name }),
      }).then(json)) as { id: string; chunkBytes: number; done: boolean };
      for (let offset = 0; offset < all.length; offset += up.chunkBytes) {
        await fetch(`/api/uploads/${up.id}?offset=${offset}`, {
          method: 'PUT',
          headers: { ...headers, 'content-type': 'application/octet-stream' },
          body: all.slice(offset, offset + up.chunkBytes),
        }).then(json);
      }
      return fetch('/api/media', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ tripId, uploadId: up.id, lastModified, ...details }),
      }).then(json);
    },
    {
      tripId,
      name: file.name,
      mime: file.mime,
      lastModified: Math.round(file.takenAt),
      data: Array.from(bytes),
      details,
    },
  );
  return result as unknown as MediaItem;
}

/** This person's stored alerts of one type, newest first. */
export async function alertsOf(page: Page, type: AppNotification['type']) {
  const { notifications } = await callApi<{ notifications: AppNotification[] }>(
    page,
    'GET',
    '/api/notifications',
  );
  return notifications.filter((n) => n.type === type);
}

/**
 * Waits for an alert of this type (whose title has `about` in it, if given) and answers its
 * title, text and link: the newest such.
 */
export async function waitForAlert(
  page: Page,
  type: AppNotification['type'],
  about?: string,
): Promise<{ title: string; body: string; url: string }> {
  const find = async () =>
    (await alertsOf(page, type))
      .map((n) => n.data as { title: string; body: string; url: string })
      .find((d) => !about || d.title.includes(about));
  await expect.poll(async () => !!(await find())).toBe(true);
  const d = (await find())!;
  return { title: d.title, body: d.body, url: d.url };
}

// ---- The screens ----

/** The Media tab on a phone, or the Media link in the sidebar on a desktop. */
export function mediaTab(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Media/ });
}

/**
 * The tile that opens this item in the viewer (only tiles: Media's alert cards link to items
 * too).
 */
export function tileOf(page: Page | Locator, id: string): Locator {
  return page.locator(`a.mtile[href="/media/item/${encodeURIComponent(id)}"]`);
}

/** Every tile on the Media timeline that opens the viewer. */
export function tiles(page: Page): Locator {
  return page.locator('.media-day a.mtile');
}

/** A camp day's section on the timeline ("Day 1 · Fri, Dec 4"). */
export function daySection(page: Page, label: string | RegExp): Locator {
  return page.getByRole('region', { name: label });
}

/** Opens the phone viewer's ⋯ menu and answers it. */
export async function moreMenu(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'More options' }).click();
  const menu = page.getByRole('group', { name: 'More options' });
  await expect(menu).toBeVisible();
  return menu;
}

/** Picks an entry from the phone viewer's ⋯ menu. */
export async function fromMoreMenu(page: Page, entry: string | RegExp): Promise<void> {
  const menu = await moreMenu(page);
  await menu.getByRole('button', { name: entry }).click();
  await expect(menu).toHaveCount(0);
}

/** The viewer's details under the picture ("About this photo"). */
export function about(page: Page, type: 'photo' | 'video' = 'photo'): Locator {
  return page.getByRole('region', { name: `About this ${type}` });
}

/** Whether a video element is really playing: it has data and its time moves on. */
export async function videoPlays(video: Locator): Promise<void> {
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 20_000 })
    .toBeGreaterThanOrEqual(2);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20_000 })
    .toBeGreaterThan(1);
}

/** "12 MB", "2.4 GB": sizes as Media writes them (1000s, one decimal under 10). */
export function formatBytes(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  if (i === 0) return `${n} bytes`;
  return `${n < 10 ? Math.round(n * 10) / 10 : Math.round(n)} ${units[i]}`;
}

/**
 * Notes every Media tile drawn on this page as "processing" (its link), however briefly, so a
 * test can tell afterwards whether someone ever saw one. Answers a function that reads them.
 */
export async function recordProcessingTiles(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { processingSeen?: string[] };
    const seen: string[] = (w.processingSeen = []);
    const look = () => {
      for (const a of document.querySelectorAll<HTMLAnchorElement>('a.mtile')) {
        const href = a.getAttribute('href') ?? '';
        if (/, processing$/.test(a.getAttribute('aria-label') ?? '') && !seen.includes(href)) {
          seen.push(href);
        }
      }
    };
    look();
    new MutationObserver(look).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-label'],
    });
  });
  return () =>
    page.evaluate(() => (window as unknown as { processingSeen: string[] }).processingSeen);
}
