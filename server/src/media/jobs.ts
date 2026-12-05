import type { JobDef } from '../jobs/runner';
import type { Services } from '../services';
import { getMediaItem, type MediaRow } from './access';
import { NotMedia, countTry, markFailed, processChatItem, processPhoto } from './photos';
import { SandboxBroken, ToolFailed, ToolMissing, startMediaWork, withTemp } from './tools';
import { HLS_LIMIT_MS, processVideo } from './videos';

// Media's two processing jobs (design/briefs/MEDIA-BUILD.md "Processing"), each in its own job
// lane so a long video never holds up photos: 'media-photos' (uploaded photos, and every chat
// item's thumbnail) and 'media-videos' (uploaded videos' HLS streams). Kicked when an item is
// created (and when a chat video added to Media finishes converting), and every 3 minutes as a
// safety net. One item at a time, oldest first (fewest tries first), each in a private work
// folder. A failed try is counted and the run moves on; after three the item is 'failed'. A file
// that can never be shown (not a photo or video, RAW) fails at once. Items in the trash wait
// (they're processed if restored). Without the tools (or with the sandbox unable to switch
// users), items wait and the log says why, once.

/** Photos (uploaded and from chat) and chat videos' thumbnails: quick work, its own lane. */
export const MEDIA_PHOTOS_JOB = 'media-photos';
/** Uploaded videos: HLS streams, its own lane (long work never holds up photos). */
export const MEDIA_VIDEOS_JOB = 'media-videos';

export const MEDIA_EVERY_MS = 3 * 60_000;
/** An item that fails this many times is marked failed. */
export const MEDIA_ITEM_TRIES = 3;
/**
 * A run stops starting new items after this long (the next run carries on). Checked between
 * items only: a long video is never cut off mid-way.
 */
const RUN_BUDGET_MS = 5 * 60_000;
const PHOTO_ITEM_MAX_MS = 15 * 60_000;

export function mediaPhotosJob(s: Services): JobDef {
  return {
    name: MEDIA_PHOTOS_JOB,
    everyMs: MEDIA_EVERY_MS,
    timeoutMs: RUN_BUDGET_MS + PHOTO_ITEM_MAX_MS,
    firstDelayMs: 30_000,
    lane: 'media-photos',
    run: () => runMediaJob(s, 'photos'),
  };
}

export function mediaVideosJob(s: Services): JobDef {
  return {
    name: MEDIA_VIDEOS_JOB,
    everyMs: MEDIA_EVERY_MS,
    // A 10 GB 4K video can take hours; the job queue shouldn't call that a failure.
    timeoutMs: RUN_BUDGET_MS + HLS_LIMIT_MS + 30 * 60_000,
    firstDelayMs: 30_000,
    lane: 'media-videos',
    run: () => runMediaJob(s, 'videos'),
  };
}

export type MediaWork = 'photos' | 'videos';

/**
 * The next item for a job: processing, not in the trash, not tried yet in this run. Photos
 * take uploaded photos and every chat item (except chat videos still converting in the chat);
 * videos take uploaded videos.
 */
function nextItem(s: Services, which: MediaWork, skip: string[]): MediaRow | undefined {
  const kind =
    which === 'photos'
      ? `((m.source = 'upload' AND m.type = 'photo') OR (m.source = 'chat' AND NOT EXISTS (
           SELECT 1 FROM message_attachments a WHERE a.id = m.attachment_id
             AND a.status = 'processing')))`
      : `(m.source = 'upload' AND m.type = 'video')`;
  return s.db
    .prepare(
      `SELECT m.* FROM media_items m
       WHERE m.status = 'processing' AND m.deleted_at IS NULL AND ${kind}
         AND m.id NOT IN (SELECT value FROM json_each(?))
       ORDER BY m.tries, m.created_at, m.id LIMIT 1`,
    )
    .get(JSON.stringify(skip)) as MediaRow | undefined;
}

const running = new WeakMap<Services, Map<MediaWork, Promise<void>>>();
const warned = new WeakMap<Services, Set<MediaWork>>();

/** One run of a Media job: items one at a time until none are left or the budget is used. */
export function runMediaJob(s: Services, which: MediaWork): Promise<void> {
  let runs = running.get(s);
  if (!runs) running.set(s, (runs = new Map()));
  const busy = runs.get(which);
  if (busy) return busy;
  // Work folders a stopped server left (once, before any media job's first run).
  startMediaWork(s);
  const mine = runs;
  const run = (async () => {
    const started = Date.now();
    const tried: string[] = [];
    for (;;) {
      const item = nextItem(s, which, tried);
      if (!item) return;
      tried.push(item.id);
      await processItem(s, which, item);
      if (Date.now() - started > RUN_BUDGET_MS) return;
    }
  })().finally(() => mine.delete(which));
  runs.set(which, run);
  return run;
}

async function processItem(s: Services, which: MediaWork, row: MediaRow): Promise<void> {
  try {
    await withTemp(s, async (dir) => {
      if (row.source === 'chat') await processChatItem(s, row, dir);
      else if (row.type === 'photo') await processPhoto(s, row, dir);
      else await processVideo(s, row, dir);
    });
  } catch (err) {
    // The sandbox check logs its own message; everything waits for the fix.
    if (err instanceof SandboxBroken) throw err;
    if (err instanceof ToolMissing) {
      let seen = warned.get(s);
      if (!seen) warned.set(s, (seen = new Set()));
      if (!seen.has(which)) {
        seen.add(which);
        s.log.error(
          which === 'photos'
            ? {
                vipsthumbnail: s.config.vipsthumbnailBin,
                vipsheader: s.config.vipsheaderBin,
                err: (err as Error).message,
              }
            : { ffmpeg: s.config.ffmpegBin, ffprobe: s.config.ffprobeBin },
          which === 'photos'
            ? 'Media photos need libvips’ vipsthumbnail and vipsheader (and chat videos ffmpeg), which aren’t installed (set VIPS_BIN). Photos wait until they are.'
            : 'Media videos need ffmpeg and ffprobe, which aren’t installed (set FFMPEG_BIN). Videos wait until they are.',
        );
      }
      // The run ends here; the job tries again later.
      throw err;
    }
    const log = {
      item: row.id,
      type: row.type,
      source: row.source,
      err: (err as Error).message,
      stderr: err instanceof ToolFailed ? err.stderr : '',
    };
    if (err instanceof NotMedia || !getMediaItem(s, row.id)) {
      s.log.warn(log, 'Media item can’t be shown');
      markFailed(s, row.id);
      return;
    }
    const tries = countTry(s, row.id);
    s.log.warn({ ...log, tries }, 'Media processing failed');
    if (tries >= MEDIA_ITEM_TRIES) markFailed(s, row.id);
  }
}
