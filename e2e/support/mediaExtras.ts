import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import type { MediaItem, MediaTimeline } from '../../shared/src/media';
import { repoRoot } from './app';
import { callApi } from './trips';

/** A file as Playwright's file chooser takes it. */
export interface FilePayload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** The JPEG with an EXIF DateTimeOriginal (the server's fixture). */
export function exifJpeg(name = 'IMG_0412.JPG'): FilePayload {
  const buffer = fs.readFileSync(path.join(repoRoot, 'server/test/fixtures/media-exif.jpg'));
  return { name, mimeType: 'image/jpeg', buffer };
}

/**
 * A short H.264/AAC video made with ffmpeg, with a creation_time tag (as a phone writes it), in
 * a temporary folder. Different `seconds` or `color` give different bytes.
 */
export function makeVideo(
  name: string,
  opts: { seconds?: number; created?: string; color?: string } = {},
): FilePayload {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-media-video-'));
  const file = path.join(dir, name);
  try {
    execFileSync(process.env.FFMPEG_BIN ?? 'ffmpeg', [
      ...['-hide_banner', '-loglevel', 'error', '-y'],
      ...['-f', 'lavfi', '-i', `color=c=${opts.color ?? 'orange'}:size=640x360:rate=24`],
      ...['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100'],
      ...['-t', String(opts.seconds ?? 2), '-c:v', 'libx264', '-preset', 'ultrafast'],
      ...['-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'],
      ...['-metadata', `creation_time=${opts.created ?? new Date().toISOString()}`, file],
    ]);
    return { name, mimeType: 'video/mp4', buffer: fs.readFileSync(file) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** A trip's Media, as this person sees it. */
export function timeline(page: Page, tripId: string): Promise<MediaTimeline> {
  return callApi<MediaTimeline>(page, 'GET', `/api/media?trip=${encodeURIComponent(tripId)}`);
}

/** The captions of a trip's ready items, sorted, as this person sees them. */
export async function readyCaptions(page: Page, tripId: string): Promise<string[]> {
  return (await timeline(page, tripId)).items
    .filter((t) => t.status === 'ready')
    .map((t) => t.caption)
    .sort();
}

/** One item, as this person sees it. */
export function item(page: Page, id: string): Promise<MediaItem> {
  return callApi<MediaItem>(page, 'GET', `/api/media/items/${encodeURIComponent(id)}`);
}

/**
 * Uploads a file to a trip's Media through the API (resumable upload, then the item), as the
 * queue does, and waits until it's processed. For tests about other screens.
 */
export async function uploadApi(
  page: Page,
  tripId: string,
  file: FilePayload,
  extra: { caption?: string; hashtags?: string[]; tags?: string[] } = {},
): Promise<MediaItem> {
  const created = await page.evaluate(
    async ({ tripId, name, mime, bytes, extra }) => {
      const headers = { 'x-requested-with': 'fetch', 'content-type': 'application/json' };
      const body = new Uint8Array(bytes);
      let res = await fetch('/api/uploads', {
        method: 'POST',
        headers,
        body: JSON.stringify({ purpose: 'media', mime, size: body.length, tripId, name }),
      });
      if (!res.ok) return { error: `upload: ${res.status} ${await res.text()}` };
      const upload = (await res.json()) as { id: string; chunkBytes: number };
      for (let offset = 0; offset < body.length; offset += upload.chunkBytes) {
        res = await fetch(`/api/uploads/${upload.id}?offset=${offset}`, {
          method: 'PUT',
          headers: { 'x-requested-with': 'fetch', 'content-type': 'application/octet-stream' },
          body: body.slice(offset, offset + upload.chunkBytes),
        });
        if (!res.ok) return { error: `piece: ${res.status} ${await res.text()}` };
      }
      res = await fetch('/api/media', {
        method: 'POST',
        headers,
        body: JSON.stringify({ tripId, uploadId: upload.id, ...extra }),
      });
      if (!res.ok) return { error: `item: ${res.status} ${await res.text()}` };
      return { id: ((await res.json()) as { id: string }).id };
    },
    {
      tripId,
      name: file.name,
      mime: file.mimeType,
      bytes: Array.from(file.buffer),
      extra,
    },
  );
  if ('error' in created) throw new Error(created.error);
  return waitReady(page, created.id!);
}

/** Waits for an item to finish processing (the uploader sees it while it's processing). */
export async function waitReady(page: Page, id: string): Promise<MediaItem> {
  let last: MediaItem | null = null;
  await expect
    .poll(
      async () => {
        last = await item(page, id);
        return last.status;
      },
      { timeout: 60_000, intervals: [250, 500, 1000] },
    )
    .toBe('ready');
  return last!;
}

/** The Media tab on a phone, or the Media link in the sidebar on a desktop. */
export function mediaTab(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Media/ });
}

/** Opens a trip's Media and waits for its heading. */
export async function openMedia(page: Page, tripId?: string): Promise<void> {
  await page.goto(tripId ? `/media?trip=${encodeURIComponent(tripId)}` : '/media');
  await expect(page.getByRole('heading', { name: 'Media', level: 1 })).toBeVisible();
}

/** A tile (a link labelled like "Sunrise, by Dusty, 9:41 AM"), found by the start of its label. */
export function tile(page: Page | Locator, label: string | RegExp): Locator {
  return page.getByRole('link', {
    name: typeof label === 'string' ? new RegExp(`^${escape(label)}`) : label,
  });
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Drags files over an element and drops them, as a computer's file manager would: dragenter,
 * dragover, then drop, each with a DataTransfer holding the files. `drop: false` stops after
 * dragover (to see "Drop to upload to…"); `leave()` then ends the drag.
 */
export async function dragFiles(
  target: Locator,
  files: FilePayload[],
  opts: { drop?: boolean } = {},
): Promise<void> {
  await target.evaluate(
    (el, { files, drop }) => {
      const dt = new DataTransfer();
      for (const f of files) {
        dt.items.add(
          new File([new Uint8Array(f.bytes)], f.name, { type: f.mimeType, lastModified: f.at }),
        );
      }
      const fire = (type: string) =>
        el.dispatchEvent(
          new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }),
        );
      fire('dragenter');
      fire('dragover');
      if (drop) fire('drop');
    },
    {
      files: files.map((f, i) => ({
        name: f.name,
        mimeType: f.mimeType,
        bytes: Array.from(f.buffer),
        at: Date.now() - 60_000 * (files.length - i),
      })),
      drop: opts.drop ?? true,
    },
  );
}

/**
 * Drops a file on an element outside every drop zone; true when the app stopped the browser from
 * opening it (a real drop there would otherwise load the file in the tab).
 */
export async function strayDrop(target: Locator): Promise<boolean> {
  return target.evaluate((el) => {
    const dt = new DataTransfer();
    dt.items.add(new File(['x'], 'stray.png', { type: 'image/png' }));
    const over = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true });
    const drop = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
    el.dispatchEvent(over);
    el.dispatchEvent(drop);
    return over.defaultPrevented && drop.defaultPrevented;
  });
}

/** Ends a drag over an element without dropping. */
export async function dragLeave(target: Locator): Promise<void> {
  await target.evaluate((el) => {
    const dt = new DataTransfer();
    dt.items.add(new File(['x'], 'x.png', { type: 'image/png' }));
    el.dispatchEvent(new DragEvent('dragleave', { dataTransfer: dt, bubbles: true }));
  });
}

/** A drag with no files (text from another tab): Media should leave it alone. */
export async function dragText(target: Locator): Promise<void> {
  await target.evaluate((el) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', 'just words');
    for (const type of ['dragenter', 'dragover']) {
      el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }
  });
}

/** Waits for the service worker, so the app opens with no signal (see HANDOFF). */
export async function swReady(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
}

/**
 * Removes the kept copies of queued files from this phone's IndexedDB (the queue's 'files'
 * store), as if they were too big to keep: after a restart they ask to be picked again.
 */
export async function forgetKeptFiles(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('dg-media-queue');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise<number>((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite');
        const store = tx.objectStore('files');
        const count = store.count();
        let n = 0;
        count.onsuccess = () => {
          n = count.result;
          store.clear();
        };
        tx.oncomplete = () => resolve(n);
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  });
}

/** How many queued files are kept on this phone (IndexedDB), to finish after a restart. */
export async function keptFiles(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('dg-media-queue');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      if (!db.objectStoreNames.contains('files')) return 0;
      return await new Promise<number>((resolve, reject) => {
        const count = db.transaction('files').objectStore('files').count();
        count.onsuccess = () => resolve(count.result);
        count.onerror = () => reject(count.error);
      });
    } finally {
      db.close();
    }
  });
}

/** Favorites an item through the API, as this person. */
export async function favorite(page: Page, id: string): Promise<void> {
  await callApi(page, 'PUT', `/api/media/items/${encodeURIComponent(id)}/favorite`, { on: true });
}

/** A big PNG of random noise (about 9 MB at the default size, so it goes up in several pieces). */
export function noisePng(
  name: string,
  opts: { width?: number; height?: number; seed?: number } = {},
): FilePayload {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-media-noise-'));
  const file = path.join(dir, name);
  const seed = opts.seed ?? 1;
  try {
    execFileSync(process.env.FFMPEG_BIN ?? 'ffmpeg', [
      ...['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi'],
      ...[
        '-i',
        `nullsrc=s=${opts.width ?? 3000}x${opts.height ?? 2200},geq=r='random(${seed})*255':g='random(${seed + 1})*255':b='random(${seed + 2})*255'`,
      ],
      ...['-frames:v', '1', file],
    ]);
    return { name, mimeType: 'image/png', buffer: fs.readFileSync(file) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
