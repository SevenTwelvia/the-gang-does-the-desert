// STUB (wave 1, the processing agent replaces this file): the Media processing jobs.
import type { JobDef } from '../jobs/runner';
import type { Services } from '../services';

/** Photos (uploaded and from chat) and chat videos' thumbnails: quick work, its own lane. */
export const MEDIA_PHOTOS_JOB = 'media-photos';
/** Uploaded videos: HLS streams, its own lane (long work never holds up photos). */
export const MEDIA_VIDEOS_JOB = 'media-videos';

export function mediaPhotosJob(s: Services): JobDef {
  void s;
  return {
    name: MEDIA_PHOTOS_JOB,
    everyMs: 3 * 60_000,
    lane: 'media-photos',
    run: () => undefined,
  };
}

export function mediaVideosJob(s: Services): JobDef {
  void s;
  return {
    name: MEDIA_VIDEOS_JOB,
    everyMs: 3 * 60_000,
    lane: 'media-videos',
    run: () => undefined,
  };
}
