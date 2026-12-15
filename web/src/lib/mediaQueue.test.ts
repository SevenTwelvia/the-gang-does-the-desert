import { afterEach, describe, expect, it } from 'vitest';
import type { Bootstrap, MediaCheckResult, MediaItem, UploadStatus } from '@dg/shared/client';
import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client';
import { keys } from '../api/queries';
import {
  MediaQueueEngine,
  NO_DETAILS,
  canMove,
  checkGroup,
  fileMatches,
  nextToRun,
  queueOrder,
  refusalOf,
  refusedNote,
  restored,
  waitingCount,
  type QueueDeps,
  type QueueTabs,
  type TabMessage,
  REMOVED_NOTE_MS,
  confirmSession,
} from './mediaQueue';
import { memoryQueueStore, type MediaQueueStore, type StoredEntry } from './mediaQueueStore';
import { Conflict, type UploadMeta } from './upload';

// ---- Fakes ----

/** A server in memory for /api/uploads, as in upload.test.ts, that can hold a file's pieces. */
function fakeUploads(chunkBytes = 4) {
  const uploads = new Map<string, { meta: UploadMeta; data: number[] }>();
  let n = 0;
  const status = (id: string): UploadStatus => {
    const u = uploads.get(id)!;
    return {
      id,
      size: u.meta.size,
      received: u.data.length,
      chunkBytes,
      done: u.data.length === u.meta.size,
    };
  };
  const t = {
    uploads,
    /** Names in the order their pieces arrived (one per file started). */
    order: [] as string[],
    failNext: null as Error | null,
    /** Pieces for this name wait until `release()` (or the upload is stopped). */
    holdName: null as string | null,
    release: () => undefined as void,
    async create(meta: UploadMeta) {
      const id = `up${++n}`;
      uploads.set(id, { meta, data: [] });
      return status(id);
    },
    async status(id: string) {
      if (!uploads.has(id)) throw new ApiError(404, 'not_found', 'Gone');
      return status(id);
    },
    async put(id: string, offset: number, piece: Blob, signal?: AbortSignal) {
      const u = uploads.get(id)!;
      if (u.meta.name === t.holdName) {
        await new Promise<void>((resolve, reject) => {
          t.release = () => resolve();
          signal?.addEventListener('abort', () => reject(new DOMException('Stop', 'AbortError')));
        });
      }
      if (t.failNext) {
        const e = t.failNext;
        t.failNext = null;
        throw e;
      }
      if (offset !== u.data.length) throw new Conflict(status(id));
      if (!t.order.includes(u.meta.name!)) t.order.push(u.meta.name!);
      u.data.push(...new Uint8Array(await piece.arrayBuffer()));
      return status(id);
    },
  };
  return t;
}

const PEOPLE = {
  sandy: { id: 'u-sandy', nickname: 'Sandy', avatar: null },
} as unknown as Record<string, MediaItem['uploader']>;

function itemFor(uploadId: string, status: MediaItem['status'] = 'processing'): MediaItem {
  return {
    id: `m-${uploadId}`,
    status,
    duplicateOf: status === 'duplicate' ? { id: 'm-first', uploader: PEOPLE.sandy! } : null,
  } as MediaItem;
}

function setup(
  opts: {
    store?: MediaQueueStore;
    userId?: string;
    uploads?: ReturnType<typeof fakeUploads>;
    tabs?: QueueTabs;
  } = {},
) {
  const uploads = opts.uploads ?? fakeUploads();
  let now = 1_000_000;
  let online = true;
  const created: Array<Parameters<QueueDeps['create']>[0]> = [];
  const checks: Array<{ tripId: string; hashes: string[] }> = [];
  const known = new Map<string, MediaCheckResult['duplicates'][number]>();
  const fetched: string[] = [];
  const answers = new Map<string, MediaItem['status']>();
  const saved: MediaItem[] = [];
  const revoked: string[] = [];
  let previews = 0;
  const store = opts.store ?? memoryQueueStore();
  const deps: QueueDeps = {
    store,
    transport: uploads,
    hash: async (blob) => `h-${await blob.text()}`,
    check: async (tripId, hashes) => {
      checks.push({ tripId, hashes });
      return { duplicates: hashes.flatMap((h) => (known.has(h) ? [known.get(h)!] : [])) };
    },
    create: async (body) => {
      created.push(body);
      const name = uploads.uploads.get(body.uploadId)!.meta.name!;
      return itemFor(body.uploadId, answers.get(name) ?? 'processing');
    },
    fetchItem: async (id) => {
      fetched.push(id);
      return { id, status: 'processing', duplicateOf: null } as unknown as MediaItem;
    },
    now: () => now,
    online: () => online,
    previews: { create: () => `blob:${++previews}`, revoke: (u) => void revoked.push(u) },
    tabs: opts.tabs,
  };
  const q = new MediaQueueEngine(opts.userId ?? 'me', deps);
  q.onSaved = (item) => void saved.push(item);
  queues.push(q);
  return {
    q,
    uploads,
    store,
    created,
    checks,
    known,
    fetched,
    answers,
    saved,
    revoked,
    deps,
    advance: (ms: number) => void (now += ms),
    setOnline: (on: boolean) => void (online = on),
    /** Lets the queue's async steps (saving files, then running) finish. */
    async settle() {
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 0));
        await q.idle();
      }
    },
    /** Lets async steps run without waiting for the queue to finish (an upload is held). */
    async ticks() {
      for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
    },
    entry: (name: string) => q.getView().entries.find((e) => e.name === name)!,
  };
}

const queues: MediaQueueEngine[] = [];
afterEach(() => {
  queues.splice(0).forEach((q) => q.stop());
});

const photo = (name: string, body = name, lastModified = 1700000000000) =>
  new File([body], name, { type: 'image/jpeg', lastModified });
const video = (name: string, body = name) =>
  new File([body], name, { type: 'video/quicktime', lastModified: 1700000000000 });
const TRIP = { id: 'trip-1', name: '2028 · Golden Hour' };
const OTHER = { id: 'trip-2', name: '2027 · Mirage' };

function stored(over: Partial<StoredEntry>): StoredEntry {
  return {
    id: 'e1',
    userId: 'me',
    tripId: TRIP.id,
    tripName: TRIP.name,
    name: 'IMG_1.JPG',
    size: 10,
    mime: 'image/jpeg',
    kind: 'photo',
    status: 'waiting',
    error: null,
    duplicateOf: null,
    mediaId: null,
    lastModified: 1,
    addedAt: 1,
    details: NO_DETAILS,
    uploadId: null,
    uploaded: false,
    sha256: null,
    checked: false,
    kept: false,
    attempts: 0,
    nextAt: 0,
    offline: false,
    followUpAt: null,
    followUps: 0,
    ...over,
  };
}

// ---- Pure rules ----

describe('what the queue takes', () => {
  it('refuses RAW photos and other files, by name and type', () => {
    expect(refusalOf({ name: 'DSC_1.NEF', type: 'image/x-nikon-nef', size: 5 })).toMatch(/RAW/);
    expect(refusalOf({ name: 'notes.pdf', type: 'application/pdf', size: 5 })).toMatch(/isn’t/);
    expect(refusalOf({ name: 'IMG_1.HEIC', type: '', size: 5 })).toBeNull();
    expect(refusalOf({ name: 'clip.MOV', type: 'video/quicktime', size: 5 })).toBeNull();
    expect(refusalOf({ name: 'empty.jpg', type: 'image/jpeg', size: 0 })).toMatch(/empty/);
  });

  it('sums up what was refused', () => {
    const raw = { name: 'a.dng', type: '', size: 1 };
    const pdf = { name: 'b.pdf', type: 'application/pdf', size: 1 };
    expect(refusedNote([raw])).toBe(
      'RAW photos aren’t supported. Export them as JPEG or HEIC first.',
    );
    expect(refusedNote([pdf])).toBe('b.pdf: That isn’t a photo or video Media takes.');
    expect(refusedNote([raw, pdf])).toMatch(/^2 files weren’t added/);
  });
});

describe('queue order', () => {
  it('sends photos first, then videos, each in the order added', () => {
    const list = [
      stored({ id: 'v', kind: 'video', addedAt: 1 }),
      stored({ id: 'p2', addedAt: 3 }),
      stored({ id: 'p1', addedAt: 2 }),
    ];
    expect(queueOrder(list).map((e) => e.id)).toEqual(['p1', 'p2', 'v']);
    expect(nextToRun(list, 10, () => true)?.id).toBe('p1');
  });

  it('skips entries waiting to retry, finished ones and ones without their file', () => {
    const list = [
      stored({ id: 'later', nextAt: 50 }),
      stored({ id: 'done', status: 'done' }),
      stored({ id: 'nofile', addedAt: 0 }),
      stored({ id: 'uploaded', kind: 'video', uploaded: true }),
    ];
    expect(nextToRun(list, 10, (id) => id !== 'nofile')?.id).toBe('uploaded');
    expect(waitingCount(list)).toBe(3);
  });

  it('hashes a trip’s small files together, up to the limits', () => {
    const list = [
      stored({ id: 'a', addedAt: 1 }),
      stored({ id: 'b', addedAt: 2 }),
      stored({ id: 'other', addedAt: 3, tripId: OTHER.id }),
      stored({ id: 'checked', addedAt: 4, checked: true }),
      stored({ id: 'huge', addedAt: 5, kind: 'video', size: 300 * 1024 * 1024 }),
    ];
    expect(checkGroup(list, list[0]!, 10, () => true).map((e) => e.id)).toEqual(['a', 'b']);
  });
});

describe('after a restart', () => {
  it('carries on with kept files, asks for the big ones again', () => {
    expect(restored(stored({ status: 'uploading', uploadId: 'up1' }), true).status).toBe('waiting');
    expect(restored(stored({ status: 'uploading', uploadId: 'up1' }), false).status).toBe(
      'needs-file',
    );
    // Uploaded already: saving it needs no file.
    expect(restored(stored({ status: 'saving', uploaded: true }), false).status).toBe('waiting');
    expect(restored(stored({ status: 'done' }), false).status).toBe('done');
    expect(restored(stored({ status: 'failed' }), true).status).toBe('failed');
  });

  it('matches a picked file by name and size', () => {
    const e = { name: 'DJI_0001.MP4', size: 3 };
    expect(fileMatches(e, new File(['abc'], 'DJI_0001.MP4'))).toBe(true);
    expect(fileMatches(e, new File(['abcd'], 'DJI_0001.MP4'))).toBe(false);
    expect(fileMatches(e, new File(['abc'], 'DJI_0002.MP4'))).toBe(false);
  });

  it('only moves entries the server hasn’t heard about', () => {
    expect(canMove(stored({}), null)).toBe(true);
    expect(canMove(stored({ uploadId: 'up1' }), null)).toBe(false);
    expect(canMove(stored({ status: 'done' }), null)).toBe(false);
    expect(canMove(stored({ id: 'x' }), 'x')).toBe(false);
  });
});

// ---- The running queue ----

describe('the upload queue', () => {
  it('uploads photos before videos and saves each with the batch details', async () => {
    const t = setup();
    await t.q.ready;
    const details = { caption: 'Dust!', tags: ['u-rattler'], hashtags: ['dust'] };
    const { ids, refused } = t.q.add(
      [video('clip.MOV', 'vvvvvv'), photo('a.jpg', 'aaaa'), photo('b.jpg', 'bbbbb')],
      TRIP,
      details,
    );
    expect(ids).toHaveLength(3);
    expect(refused).toEqual([]);
    expect(t.q.getView().entries.map((e) => e.name)).toEqual(['a.jpg', 'b.jpg', 'clip.MOV']);
    await t.settle();
    expect(t.uploads.order).toEqual(['a.jpg', 'b.jpg', 'clip.MOV']);
    expect(t.created).toHaveLength(3);
    expect(t.created[0]).toMatchObject({
      tripId: TRIP.id,
      caption: 'Dust!',
      tags: ['u-rattler'],
      hashtags: ['dust'],
      sha256: 'h-aaaa',
      lastModified: 1700000000000,
    });
    const meta = [...t.uploads.uploads.values()][0]!.meta;
    expect(meta).toMatchObject({ purpose: 'media', tripId: TRIP.id, name: 'a.jpg' });
    expect(t.q.getView().entries.every((e) => e.status === 'done')).toBe(true);
    expect(t.q.getView().waiting).toBe(0);
    expect(t.saved).toHaveLength(3);
    // One check for the trip's photos and the small video together.
    expect(t.checks).toEqual([{ tripId: TRIP.id, hashes: ['h-aaaa', 'h-bbbbb', 'h-vvvvvv'] }]);
  });

  it('refuses RAW files and files Media doesn’t take', async () => {
    const t = setup();
    const { ids, refused } = t.q.add(
      [new File(['x'], 'DSC_1.CR2'), new File(['x'], 'notes.pdf', { type: 'application/pdf' })],
      TRIP,
    );
    expect(ids).toEqual([]);
    expect(refused).toEqual(['DSC_1.CR2', 'notes.pdf']);
  });

  it('skips a file someone already uploaded, without sending it', async () => {
    const t = setup();
    t.known.set('h-same', {
      sha256: 'h-same',
      mediaId: 'm-1',
      uploader: PEOPLE.sandy!,
    });
    t.q.add([photo('same.jpg', 'same'), photo('new.jpg', 'fresh')], TRIP);
    await t.settle();
    expect(t.entry('same.jpg')).toMatchObject({ status: 'duplicate', duplicateOf: 'Sandy' });
    expect(t.entry('new.jpg').status).toBe('done');
    expect(t.uploads.order).toEqual(['new.jpg']);
    expect(t.q.getView().waiting).toBe(0);
  });

  it('shows a duplicate the server found as one too', async () => {
    const t = setup();
    t.answers.set('late.jpg', 'duplicate');
    t.q.add([photo('late.jpg')], TRIP);
    await t.settle();
    expect(t.entry('late.jpg')).toMatchObject({ status: 'duplicate', duplicateOf: 'Sandy' });
  });

  it('looks once more later for a duplicate found while processing', async () => {
    const t = setup();
    t.q.add([photo('a.jpg')], TRIP);
    await t.settle();
    expect(t.fetched).toEqual([]);
    t.advance(16_000);
    t.q.kick();
    await t.settle();
    expect(t.fetched).toHaveLength(1);
  });

  it('waits with no signal and picks up where the upload stopped', async () => {
    const t = setup();
    t.uploads.failNext = new ApiError(0, 'network', 'offline');
    t.q.add([photo('a.jpg', 'abcdefghij')], TRIP);
    await t.settle();
    expect(t.entry('a.jpg')).toMatchObject({ status: 'waiting', offline: true });
    // Not before its retry time.
    t.q.kick();
    await t.settle();
    expect(t.created).toHaveLength(0);
    t.advance(2_500);
    t.q.kick();
    await t.settle();
    expect(t.entry('a.jpg').status).toBe('done');
    // The same upload, carried on.
    expect(t.uploads.uploads.size).toBe(1);
  });

  it('does nothing while offline, and goes when signal is back', async () => {
    const t = setup();
    t.setOnline(false);
    t.q.add([photo('a.jpg')], TRIP);
    await t.settle();
    expect(t.uploads.uploads.size).toBe(0);
    t.setOnline(true);
    t.q.retryAll();
    await t.settle();
    expect(t.entry('a.jpg').status).toBe('done');
  });

  it('stops at a refusal until Retry', async () => {
    const t = setup();
    t.uploads.failNext = new ApiError(
      400,
      'bad_request',
      'That isn’t a photo or video Media takes.',
    );
    t.q.add([photo('a.jpg')], TRIP);
    await t.settle();
    expect(t.entry('a.jpg')).toMatchObject({
      status: 'failed',
      error: 'That isn’t a photo or video Media takes.',
    });
    expect(t.q.getView().waiting).toBe(0);
    t.q.retry(t.entry('a.jpg').id);
    await t.settle();
    expect(t.entry('a.jpg').status).toBe('done');
  });

  it('lets photos go before a video that’s uploading', async () => {
    const t = setup();
    t.uploads.holdName = 'clip.MOV';
    t.q.add([video('clip.MOV', 'vvvvvvvvvv')], TRIP);
    await t.ticks();
    expect(t.entry('clip.MOV').status).toBe('uploading');
    t.q.add([photo('a.jpg')], TRIP);
    await t.ticks();
    expect(t.entry('a.jpg').status).toBe('done');
    expect(t.uploads.order).toEqual(['a.jpg']);
    // The video is back at it, held again: let it through.
    t.uploads.holdName = null;
    t.uploads.release();
    await t.settle();
    expect(t.entry('clip.MOV').status).toBe('done');
    // Resumed: one upload for the video.
    expect(t.uploads.uploads.size).toBe(2);
  });

  it('moves held files to another trip before they start', async () => {
    const t = setup();
    const { ids } = t.q.add([photo('a.jpg'), photo('b.jpg')], TRIP, NO_DETAILS, {
      holdMs: 8000,
    });
    await t.settle();
    expect(t.uploads.uploads.size).toBe(0);
    t.q.moveTo(ids, OTHER);
    t.advance(8000);
    t.q.kick();
    await t.settle();
    expect(t.created.map((c) => c.tripId)).toEqual([OTHER.id, OTHER.id]);
    expect(t.entry('a.jpg').tripName).toBe(OTHER.name);
  });

  it('takes details only for entries not saved yet', async () => {
    const t = setup();
    const { ids } = t.q.add([photo('a.jpg')], TRIP);
    await t.settle();
    const [later] = t.q.add([photo('b.jpg')], TRIP, NO_DETAILS, { holdMs: 1000 }).ids;
    const details = { caption: 'Late', tags: [], hashtags: [] };
    t.q.setDetails([...ids, later!], details);
    t.advance(1000);
    t.q.kick();
    await t.settle();
    expect(t.created.map((c) => c.caption)).toEqual(['', 'Late']);
  });

  it('keeps entries and small files for after a restart', async () => {
    const store = memoryQueueStore();
    const first = setup({ store });
    first.setOnline(false);
    first.q.add([photo('a.jpg', 'aaa')], TRIP);
    await first.settle();
    first.q.stop();
    // Another start, same person: the entry and its file are back and it finishes.
    const second = setup({ store });
    await second.q.ready;
    expect(second.entry('a.jpg').status).toBe('waiting');
    expect(second.entry('a.jpg').previewUrl).toMatch(/^blob:/);
    second.q.kick();
    await second.settle();
    expect(second.entry('a.jpg').status).toBe('done');
    // Someone else's queue doesn't see it.
    const other = setup({ store, userId: 'someone-else' });
    await other.q.ready;
    expect(other.q.getView().entries).toEqual([]);
  });

  it('asks for a file that wasn’t kept, and finishes once it’s picked again', async () => {
    const store = memoryQueueStore();
    await store.putEntry(
      stored({ id: 'big', name: 'DJI_0001.MP4', kind: 'video', size: 3, kept: false }),
    );
    const t = setup({ store });
    await t.q.ready;
    expect(t.entry('DJI_0001.MP4').status).toBe('needs-file');
    expect(t.q.getView().waiting).toBe(1);
    t.q.repick('big', new File(['xyz', 'w'], 'DJI_0001.MP4'));
    expect(t.entry('DJI_0001.MP4').status).toBe('needs-file');
    t.q.repick('big', new File(['xyz'], 'DJI_0001.MP4', { type: 'video/mp4' }));
    await t.settle();
    expect(t.entry('DJI_0001.MP4').status).toBe('done');
  });

  it('clears finished entries and lets go of their previews', async () => {
    const t = setup();
    t.q.add([photo('a.jpg'), photo('b.jpg', 'bb')], TRIP);
    await t.settle();
    t.q.clearFinished();
    expect(t.q.getView().entries).toEqual([]);
    expect(t.revoked).toHaveLength(2);
    expect(await t.store.entries('me')).toEqual([]);
  });

  it('removes an entry while it uploads', async () => {
    const t = setup();
    t.uploads.holdName = 'clip.MOV';
    t.q.add([video('clip.MOV')], TRIP);
    await t.ticks();
    t.q.remove(t.entry('clip.MOV').id);
    await t.settle();
    expect(t.q.getView().entries).toEqual([]);
    expect(t.created).toHaveLength(0);
  });

  it('adds the same file once', async () => {
    const t = setup();
    t.setOnline(false);
    t.q.add([photo('a.jpg')], TRIP);
    const again = t.q.add([photo('a.jpg')], TRIP);
    expect(again.ids).toEqual([]);
    expect(t.q.getView().entries).toHaveLength(1);
  });
});

describe('the upload queue, reviewed', () => {
  it('keeps a refusal after a restart, file or not', () => {
    const failed = stored({ status: 'failed', error: 'No.', kept: false });
    expect(restored(failed, false)).toMatchObject({ status: 'failed', error: 'No.' });
    // Uploaded, then refused when saving: still the refusal, not "pick it again".
    expect(restored({ ...failed, uploaded: true }, false).status).toBe('failed');
  });

  it('gives a file it lost back to its entry when it’s picked again the usual way', async () => {
    const store = memoryQueueStore();
    await store.putEntry(
      stored({ id: 'big', name: 'DJI_0001.MP4', kind: 'video', size: 3, kept: false }),
    );
    const t = setup({ store });
    await t.q.ready;
    const r = t.q.add([new File(['xyz'], 'DJI_0001.MP4', { type: 'video/mp4' })], TRIP);
    expect(r.ids).toEqual(['big']);
    expect(t.q.getView().entries).toHaveLength(1);
    await t.settle();
    expect(t.entry('DJI_0001.MP4').status).toBe('done');
  });

  it('starts uploading before the files are kept on the device', async () => {
    const base = memoryQueueStore();
    let release = () => undefined as void;
    const writes: string[] = [];
    const store: MediaQueueStore = {
      ...base,
      putFile: async (id, file) => {
        writes.push(id);
        await new Promise<void>((r) => (release = r));
        await base.putFile(id, file);
      },
    };
    const t = setup({ store });
    const [id] = t.q.add([photo('a.jpg')], TRIP).ids;
    await t.settle();
    // Sent while its copy was still being written…
    expect(t.entry('a.jpg').status).toBe('done');
    expect(writes).toEqual([id]);
    release();
    await t.settle();
    // …so the copy goes again rather than staying on the device.
    expect(await base.getFile(id!)).toBeNull();
  });

  it('holds files while a trip is being chosen, and says which it moved', async () => {
    const t = setup();
    const { ids } = t.q.add([photo('a.jpg'), photo('b.jpg', 'bb')], TRIP, NO_DETAILS, {
      holdMs: 10_000,
    });
    t.q.hold(ids, 600_000);
    t.advance(20_000);
    t.q.kick();
    await t.settle();
    expect(t.uploads.uploads.size).toBe(0);
    expect(t.q.moveTo(ids, OTHER)).toEqual(ids);
    t.q.hold(ids, 0);
    await t.settle();
    expect(t.created.map((c) => c.tripId)).toEqual([OTHER.id, OTHER.id]);
    // Started already (saved here): not moved.
    expect(t.q.moveTo(ids, TRIP)).toEqual([]);
  });

  it('marks every file of a group when the trip refuses them', async () => {
    const t = setup();
    t.deps.check = async () => {
      throw new ApiError(404, 'not_found', 'We couldn’t find that trip.');
    };
    t.q.add([photo('a.jpg'), photo('b.jpg', 'bb')], TRIP);
    await t.settle();
    expect(t.entry('a.jpg')).toMatchObject({
      status: 'failed',
      error: 'We couldn’t find that trip.',
    });
    expect(t.entry('b.jpg').status).toBe('failed');
    expect(t.uploads.uploads.size).toBe(0);
  });

  it('says it waits for signal while there is none', () => {
    const t = setup();
    t.setOnline(false);
    t.q.add([photo('a.jpg')], TRIP);
    expect(t.entry('a.jpg')).toMatchObject({ status: 'waiting', offline: true });
  });

  it('points a late duplicate at the first upload', async () => {
    const t = setup();
    t.deps.fetchItem = async (id) =>
      ({
        id,
        status: 'duplicate',
        duplicateOf: { id: 'm-first', uploader: PEOPLE.sandy! },
      }) as unknown as MediaItem;
    t.q.add([photo('a.jpg')], TRIP);
    await t.settle();
    t.advance(16_000);
    t.q.kick();
    await t.settle();
    expect(t.entry('a.jpg')).toMatchObject({
      status: 'duplicate',
      duplicateOf: 'Sandy',
      mediaId: 'm-first',
    });
    expect(t.saved.at(-1)?.status).toBe('duplicate');
  });
});

describe('the upload queue, after review fixes', () => {
  it('waits as a whole after “too many uploads”, as long as the server asks', async () => {
    const t = setup();
    const create = t.uploads.create.bind(t.uploads);
    let limited = true;
    let creates = 0;
    t.uploads.create = async (meta: UploadMeta) => {
      creates++;
      if (limited) throw new ApiError(429, 'rate_limited', 'Too many uploads.', undefined, 600);
      return create(meta);
    };
    t.q.add([photo('a.jpg', 'aa'), photo('b.jpg', 'bbb'), photo('c.jpg', 'cccc')], TRIP);
    await t.settle();
    // One refusal, not one per file.
    expect(creates).toBe(1);
    // Still waiting a minute later, signal back or not.
    t.advance(60_000);
    t.q.retryAll();
    await t.settle();
    expect(creates).toBe(1);
    expect(t.q.getView().entries.every((e) => e.status === 'waiting')).toBe(true);
    // Once the server's ten minutes are up, they all go.
    limited = false;
    t.advance(540_000);
    t.q.kick();
    await t.settle();
    expect(t.q.getView().entries.map((e) => e.status)).toEqual(['done', 'done', 'done']);
    expect(creates).toBe(4);
  });

  it('uploads again when saving finds the upload thrown away (a day without signal)', async () => {
    const t = setup();
    const create = t.deps.create;
    let gone = true;
    t.deps.create = async (body) => {
      if (body.uploadId === 'up1') {
        if (gone) {
          gone = false;
          throw new ApiError(0, 'network', 'offline');
        }
        throw new ApiError(404, 'not_found', 'We couldn’t find that upload.', 'uploadId');
      }
      return create(body);
    };
    t.q.add([photo('a.jpg', 'abcdef')], TRIP);
    await t.settle();
    // Uploaded, but the save didn't get through.
    expect(t.entry('a.jpg')).toMatchObject({ status: 'waiting', offline: true });
    t.advance(2_500);
    t.q.kick();
    await t.settle();
    // The server had thrown it away: the file went up again and saved.
    expect(t.entry('a.jpg').status).toBe('done');
    expect([...t.uploads.uploads.keys()]).toEqual(['up1', 'up2']);
    expect(t.created.at(-1)?.uploadId).toBe('up2');
  });

  it('lets Retry recover an entry that failed on a thrown-away upload', async () => {
    const store = memoryQueueStore();
    await store.putEntry(
      stored({
        id: 'stuck',
        name: 'clip.jpg',
        status: 'failed',
        error: 'We couldn’t find that upload.',
        uploaded: true,
        uploadId: 'gone',
        checked: true,
        kept: true,
      }),
    );
    await store.putFile('stuck', new File(['0123456789'], 'clip.jpg', { type: 'image/jpeg' }));
    const t = setup({ store });
    const create = t.deps.create;
    t.deps.create = async (body) => {
      if (body.uploadId === 'gone') throw new ApiError(404, 'not_found', 'Gone', 'uploadId');
      return create(body);
    };
    await t.q.ready;
    t.q.retry('stuck');
    await t.settle();
    expect(t.entry('clip.jpg').status).toBe('done');
    expect(t.uploads.uploads.size).toBe(1);
  });

  it('asks for the file again when the upload was thrown away and the file wasn’t kept', async () => {
    const store = memoryQueueStore();
    await store.putEntry(
      stored({ id: 'big', name: 'DJI_1.MP4', kind: 'video', uploaded: true, uploadId: 'gone' }),
    );
    const t = setup({ store });
    t.deps.create = async () => {
      throw new ApiError(404, 'not_found', 'Gone', 'uploadId');
    };
    await t.q.ready;
    t.q.kick();
    await t.settle();
    expect(t.entry('DJI_1.MP4')).toMatchObject({ status: 'needs-file', error: null });
  });

  it('doesn’t upload again when saving finds the trip gone, not the upload', async () => {
    const store = memoryQueueStore();
    await store.putEntry(
      stored({ id: 'trip', name: 'a.jpg', uploaded: true, uploadId: 'up9', checked: true }),
    );
    const t = setup({ store });
    t.deps.create = async () => {
      throw new ApiError(404, 'not_found', 'We couldn’t find that trip.');
    };
    await t.q.ready;
    t.q.kick();
    await t.settle();
    expect(t.entry('a.jpg')).toMatchObject({
      status: 'failed',
      error: 'We couldn’t find that trip.',
    });
    expect(t.uploads.uploads.size).toBe(0);
  });

  it('keeps a duplicate moved to another trip for after a restart', async () => {
    const store = memoryQueueStore();
    const first = setup({ store });
    first.known.set('h-same', { sha256: 'h-same', mediaId: 'm-1', uploader: PEOPLE.sandy! });
    const [id] = first.q.add([photo('same.jpg', 'same')], TRIP).ids;
    await first.settle();
    expect(first.entry('same.jpg').status).toBe('duplicate');
    first.setOnline(false);
    first.q.moveTo([id!], OTHER);
    await first.settle();
    first.q.stop();
    // Closed before it uploaded: back with its file, not asking for it.
    const second = setup({ store });
    await second.q.ready;
    expect(second.entry('same.jpg')).toMatchObject({ status: 'waiting', tripId: OTHER.id });
  });
});

/** Tabs of one browser: one Web Lock, and a channel that doesn't echo to the sender. */
function fakeBrowser() {
  const all = new Set<(m: TabMessage) => void>();
  const waiting: Array<{ granted: () => void; gone: boolean }> = [];
  let holder: { granted: () => void; gone: boolean } | null = null;
  const grantNext = () => {
    while (!holder && waiting.length) {
      const w = waiting.shift()!;
      if (w.gone) continue;
      holder = w;
      w.granted();
    }
  };
  // Like BroadcastChannel: entries arrive as copies, files as the same files.
  const copy = (m: TabMessage): TabMessage =>
    'entries' in m ? { ...m, entries: JSON.parse(JSON.stringify(m.entries)) } : m;
  return {
    tab(): QueueTabs {
      const mine = new Set<(m: TabMessage) => void>();
      return {
        lead(_name, granted) {
          const w = { granted, gone: false };
          waiting.push(w);
          grantNext();
          return () => {
            w.gone = true;
            if (holder === w) {
              holder = null;
              grantNext();
            }
          };
        },
        post(m) {
          for (const h of all) if (!mine.has(h)) setTimeout(() => h(copy(m)), 0);
        },
        listen(h) {
          mine.add(h);
          all.add(h);
          return () => {
            mine.delete(h);
            all.delete(h);
          };
        },
      };
    },
  };
}

/** What reached the server: name@trip, in the order uploads started. */
const names = (x: { uploads: ReturnType<typeof fakeUploads> }) =>
  [...x.uploads.uploads.values()].map((u) => `${u.meta.name}@${u.meta.tripId}`);

/** Lets both tabs' steps and broadcasts (a few times a second) go through. */
async function settleTabs(...tabs: Array<{ settle: () => Promise<void> }>) {
  for (let i = 0; i < 4; i++) {
    for (const t of tabs) await t.settle();
    await new Promise((r) => setTimeout(r, 120));
  }
}

describe('the upload queue in two tabs', () => {
  it('runs in one tab only, even for entries both read from the device', async () => {
    const store = memoryQueueStore();
    await store.putEntry(stored({ id: 'kept', name: 'kept.jpg', kept: true }));
    await store.putFile('kept', new File(['0123456789'], 'kept.jpg', { type: 'image/jpeg' }));
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    const b = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.q.lead();
    b.q.lead();
    await settleTabs(a, b);
    expect(a.q.isLeading).toBe(true);
    expect(b.q.isLeading).toBe(false);
    expect(a.uploads.uploads.size).toBe(1);
    expect(a.created).toHaveLength(1);
    expect(b.created).toHaveLength(0);
    // The other tab shows it done.
    expect(b.entry('kept.jpg').status).toBe('done');
  });

  it('passes files added in another tab to the one running the queue', async () => {
    const store = memoryQueueStore();
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    const b = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.q.lead();
    b.q.lead();
    await settleTabs(a, b);
    const { ids } = b.q.add([photo('a.jpg', 'aaa'), photo('b.jpg', 'bbbb')], TRIP);
    expect(ids).toHaveLength(2);
    expect(b.q.getView().waiting).toBe(2);
    await settleTabs(a, b);
    expect(a.uploads.uploads.size).toBe(2);
    expect(a.created.map((c) => c.tripId)).toEqual([TRIP.id, TRIP.id]);
    expect(b.created).toHaveLength(0);
    expect(b.q.getView().entries.map((e) => e.status)).toEqual(['done', 'done']);
    // Removing in either tab removes it from the queue.
    b.q.remove(ids[0]!);
    await settleTabs(a, b);
    expect(a.q.getView().entries.map((e) => e.name)).toEqual(['b.jpg']);
  });

  it('carries on in the next tab when the running one closes', async () => {
    const store = memoryQueueStore();
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    const b = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.setOnline(false);
    a.q.lead();
    b.q.lead();
    await settleTabs(a, b);
    // Dropped in tab B while tab A (no signal) runs the queue.
    b.q.add([video('clip.MOV', 'vvvvvv')], TRIP);
    await settleTabs(a, b);
    expect(a.q.getView().entries).toHaveLength(1);
    expect(a.uploads.uploads.size).toBe(0);
    // Tab A closes: B takes over and sends it.
    a.q.stop();
    await settleTabs(b);
    expect(b.q.isLeading).toBe(true);
    expect(b.entry('clip.MOV').status).toBe('done');
    expect(a.uploads.uploads.size).toBe(1);
  });

  it('stops in every tab when one signs out', async () => {
    const store = memoryQueueStore();
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    let cleared = false;
    a.q.onCleared = () => void (cleared = true);
    a.q.lead();
    await a.settle();
    browser.tab().post({ type: 'cleared', userId: 'me' });
    await settleTabs(a);
    expect(cleared).toBe(true);
    a.q.add([photo('late.jpg')], TRIP);
    await settleTabs(a);
    expect(a.uploads.uploads.size).toBe(0);
    expect(await store.entries('me')).toEqual([]);
  });
});

describe('the upload queue in several tabs, after review fixes', () => {
  /** A store whose entries read slowly once `slow` is on (IndexedDB with kept files). */
  function slowly(store: MediaQueueStore) {
    const s = { slow: false };
    const wrapped: MediaQueueStore = {
      ...store,
      entries: async (u) => {
        if (s.slow) await new Promise((r) => setTimeout(r, 300));
        return store.entries(u);
      },
    };
    return { s, store: wrapped };
  }

  it('takes on files added in another tab while it is still taking over', async () => {
    const store = memoryQueueStore();
    const slow = slowly(store);
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    const b = setup({ store: slow.store, tabs: browser.tab(), uploads: a.uploads });
    const c = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.q.lead();
    b.q.lead();
    c.q.lead();
    await settleTabs(a, b, c);
    slow.s.slow = true;
    // Tab A closes: B gets the lock and reads the queue back (slowly).
    a.q.stop();
    await new Promise((r) => setTimeout(r, 20));
    expect(b.q.isLeading).toBe(false);
    // Dropped in tab C meanwhile.
    c.q.add([photo('dropped.jpg', 'dddd')], TRIP);
    await new Promise((r) => setTimeout(r, 400));
    await settleTabs(b, c);
    expect(b.q.isLeading).toBe(true);
    expect([...a.uploads.uploads.values()].map((u) => u.meta.name)).toEqual(['dropped.jpg']);
    expect(b.entry('dropped.jpg').status).toBe('done');
    expect(c.entry('dropped.jpg').status).toBe('done');
  });

  it('runs taps from another tab made while it is still taking over', async () => {
    const store = memoryQueueStore();
    const slow = slowly(store);
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    const b = setup({ store: slow.store, tabs: browser.tab(), uploads: a.uploads });
    const c = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.setOnline(false);
    a.q.lead();
    b.q.lead();
    c.q.lead();
    await settleTabs(a, b, c);
    a.q.add([photo('gone.jpg', 'gggg')], TRIP);
    await settleTabs(a, b, c);
    expect(c.entry('gone.jpg').status).toBe('waiting');
    slow.s.slow = true;
    a.q.stop();
    await new Promise((r) => setTimeout(r, 20));
    expect(b.q.isLeading).toBe(false);
    // Removed in tab C while B takes over.
    c.q.remove(c.entry('gone.jpg').id);
    await new Promise((r) => setTimeout(r, 400));
    await settleTabs(b, c);
    expect(b.q.isLeading).toBe(true);
    expect(a.uploads.uploads.size).toBe(0);
    expect(b.q.getView().entries).toEqual([]);
    expect(await store.entries('me')).toEqual([]);
  });

  it('sends files added while no tab runs the queue again to the next one that does', async () => {
    const store = memoryQueueStore();
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    // Tab B's lock is granted a moment after A lets go (as with Web Locks).
    const bTabs = browser.tab();
    const b = setup({
      store,
      uploads: a.uploads,
      tabs: {
        ...bTabs,
        lead: (name, granted) => bTabs.lead(name, () => void setTimeout(granted, 50)),
      },
    });
    const c = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.q.lead();
    b.q.lead();
    c.q.lead();
    await settleTabs(a, b, c);
    a.q.stop();
    // Nobody runs the queue for a moment: the file is dropped in tab C then.
    c.q.add([photo('between.jpg', 'bbbb')], TRIP);
    await new Promise((r) => setTimeout(r, 100));
    await settleTabs(b, c);
    expect(b.q.isLeading).toBe(true);
    expect([...a.uploads.uploads.values()].map((u) => u.meta.name)).toEqual(['between.jpg']);
    expect(c.entry('between.jpg').status).toBe('done');
  });

  it('keeps the files it just added when an older state from the running tab arrives', async () => {
    const store = memoryQueueStore();
    // Storage full in tab A: the file isn't kept on the device, only in memory.
    const full: MediaQueueStore = {
      ...store,
      putFile: async () => {
        throw new Error('QuotaExceededError');
      },
    };
    const browser = fakeBrowser();
    const aTabs = browser.tab();
    let afterState: (() => void) | null = null;
    const a = setup({
      store: full,
      tabs: {
        ...aTabs,
        post(m) {
          aTabs.post(m);
          if (m.type === 'state' && afterState) {
            const f = afterState;
            afterState = null;
            f();
          }
        },
      },
    });
    const b = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.setOnline(false);
    a.q.lead();
    b.q.lead();
    await settleTabs(a, b);
    // Just after A posts a state, and before B has read it, a file is dropped in B.
    let added = '';
    afterState = () => {
      added = b.q.add([video('big.MOV', 'vvvvvvvv')], TRIP).ids[0]!;
    };
    a.q.add([photo('x.jpg', 'xx')], OTHER);
    // (A posts its state 200 ms after a change.)
    await new Promise((r) => setTimeout(r, 250));
    expect(added).not.toBe('');
    // The older state doesn't take the file (or its entry) away in B.
    expect(
      b.q
        .getView()
        .entries.map((e) => e.name)
        .sort(),
    ).toEqual(['big.MOV', 'x.jpg']);
    await settleTabs(a, b);
    expect(
      a.q
        .getView()
        .entries.map((e) => e.name)
        .sort(),
    ).toEqual(['big.MOV', 'x.jpg']);
    // Tab A closes before it could send them: B still has the file.
    a.q.stop();
    await settleTabs(b);
    expect(b.q.isLeading).toBe(true);
    expect(b.entry('big.MOV').status).toBe('done');
    expect([...a.uploads.uploads.values()].map((u) => u.meta.name)).toContain('big.MOV');
  });

  it("doesn't take back files removed just after another tab handed them over", async () => {
    const store = memoryQueueStore();
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    const b = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.setOnline(false);
    a.q.lead();
    b.q.lead();
    await settleTabs(a, b);
    b.q.add([photo('oops.jpg', 'oooo')], TRIP);
    await new Promise((r) => setTimeout(r, 20));
    // Removed in the running tab before its next state reached tab B.
    a.q.remove(a.entry('oops.jpg').id);
    await settleTabs(a, b);
    expect(a.q.getView().entries).toEqual([]);
    expect(b.q.getView().entries).toEqual([]);
    expect(await store.entries('me')).toEqual([]);
  });

  it("doesn't take back files removed before a second hand-over arrives", async () => {
    const store = memoryQueueStore();
    const browser = fakeBrowser();
    const aTabs = browser.tab();
    let afterState: (() => void) | null = null;
    let removeOnAdd = false;
    const a: ReturnType<typeof setup> = setup({
      store,
      tabs: {
        ...aTabs,
        post(m) {
          aTabs.post(m);
          if (m.type === 'state' && afterState) {
            const f = afterState;
            afterState = null;
            f();
          }
        },
        listen: (h) =>
          aTabs.listen((m) => {
            h(m);
            // Removed in the running tab as soon as it took the file on.
            if (m.type === 'add' && removeOnAdd) {
              removeOnAdd = false;
              a.q.remove(m.entries[0]!.id);
            }
          }),
      },
    });
    const b = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.setOnline(false);
    a.q.lead();
    b.q.lead();
    await settleTabs(a, b);
    // Added in B just after A posted a state: B hands it over again when that state arrives.
    afterState = () => {
      removeOnAdd = true;
      b.q.add([photo('oops.jpg', 'oooo')], TRIP);
    };
    a.q.add([photo('x.jpg', 'xx')], OTHER);
    await new Promise((r) => setTimeout(r, 250));
    await settleTabs(a, b);
    expect(a.q.getView().entries.map((e) => e.name)).toEqual(['x.jpg']);
    expect(b.q.getView().entries.map((e) => e.name)).toEqual(['x.jpg']);
    expect((await store.entries('me')).map((e) => e.name)).toEqual(['x.jpg']);
  });

  it('runs taps made in the tab that is itself taking over, once it runs the queue', async () => {
    const store = memoryQueueStore();
    const slow = slowly(store);
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    const b = setup({ store: slow.store, tabs: browser.tab(), uploads: a.uploads });
    a.setOnline(false);
    a.q.lead();
    b.q.lead();
    await settleTabs(a, b);
    a.q.add([photo('gone.jpg', 'gggg'), photo('moved.jpg', 'mmmm')], TRIP);
    await settleTabs(a, b);
    expect(b.entry('gone.jpg').status).toBe('waiting');
    slow.s.slow = true;
    a.q.stop();
    await new Promise((r) => setTimeout(r, 20));
    expect(b.q.isLeading).toBe(false);
    // Tapped in tab B while it reads the queue back.
    b.q.remove(b.entry('gone.jpg').id);
    expect(b.q.moveTo([b.entry('moved.jpg').id], OTHER)).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 400));
    await settleTabs(b);
    expect(b.q.isLeading).toBe(true);
    expect(names(a)).toEqual(['moved.jpg@trip-2']);
    expect(b.q.getView().entries.map((e) => `${e.name}:${e.status}`)).toEqual(['moved.jpg:done']);
  });

  it('gives the next tab a file too big to keep, from the tab that added it', async () => {
    const store = memoryQueueStore();
    // Not kept on the device (as with a video over the keep limit).
    const noFiles: MediaQueueStore = {
      ...store,
      putFile: async () => {
        throw new Error('too big');
      },
    };
    const browser = fakeBrowser();
    // Tabs take the lock in the order A, C, B: C is next, not B.
    const a = setup({ store: noFiles, tabs: browser.tab() });
    const c = setup({ store: noFiles, tabs: browser.tab(), uploads: a.uploads });
    const b = setup({ store: noFiles, tabs: browser.tab(), uploads: a.uploads });
    a.setOnline(false);
    a.q.lead();
    c.q.lead();
    b.q.lead();
    await settleTabs(a, b, c);
    b.q.add([video('big.MOV', 'vvvvvvvv')], TRIP);
    await settleTabs(a, b, c);
    expect(a.entry('big.MOV').status).toBe('waiting');
    a.q.stop();
    await settleTabs(b, c);
    await settleTabs(b, c);
    expect(c.q.isLeading).toBe(true);
    expect(names(a)).toEqual(['big.MOV@trip-1']);
    expect(c.entry('big.MOV').status).toBe('done');
    expect(b.entry('big.MOV').status).toBe('done');
  });

  it('gives the next tab files the closed tab never wrote down', async () => {
    // Each tab's own store (IndexedDB wouldn't open).
    const browser = fakeBrowser();
    const a = setup({ store: memoryQueueStore(), tabs: browser.tab() });
    const c = setup({ store: memoryQueueStore(), tabs: browser.tab(), uploads: a.uploads });
    const b = setup({ store: memoryQueueStore(), tabs: browser.tab(), uploads: a.uploads });
    a.setOnline(false);
    a.q.lead();
    c.q.lead();
    b.q.lead();
    await settleTabs(a, b, c);
    b.q.add([photo('p.jpg', 'pppp')], TRIP);
    await settleTabs(a, b, c);
    expect(c.entry('p.jpg').status).toBe('waiting');
    a.q.stop();
    await settleTabs(b, c);
    await settleTabs(b, c);
    expect(c.q.isLeading).toBe(true);
    expect(names(a)).toEqual(['p.jpg@trip-1']);
    expect(b.entry('p.jpg').status).toBe('done');
  });

  it("doesn't give the next tab a file removed in another tab", async () => {
    const browser = fakeBrowser();
    const a = setup({ store: memoryQueueStore(), tabs: browser.tab() });
    const c = setup({ store: memoryQueueStore(), tabs: browser.tab(), uploads: a.uploads });
    const b = setup({ store: memoryQueueStore(), tabs: browser.tab(), uploads: a.uploads });
    a.setOnline(false);
    a.q.lead();
    c.q.lead();
    b.q.lead();
    await settleTabs(a, b, c);
    b.q.add([photo('p.jpg', 'pppp')], TRIP);
    await settleTabs(a, b, c);
    // Removed in tab C; tab B, which added it, still has the file until a state says so.
    c.q.remove(c.entry('p.jpg').id);
    await settleTabs(a, b, c);
    expect(a.q.getView().entries).toEqual([]);
    expect(b.q.getView().entries).toEqual([]);
    a.q.stop();
    await settleTabs(b, c);
    await settleTabs(b, c);
    expect(c.q.isLeading).toBe(true);
    expect(a.uploads.uploads.size).toBe(0);
    expect(b.q.getView().entries).toEqual([]);
    expect(c.q.getView().entries).toEqual([]);
  });

  it('retries waiting uploads at once when another tab comes back on screen', async () => {
    const store = memoryQueueStore();
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    const b = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.q.lead();
    b.q.lead();
    await settleTabs(a, b);
    let fail = true;
    const create = a.uploads.create.bind(a.uploads);
    a.uploads.create = async (meta: UploadMeta) => {
      if (fail) throw new ApiError(0, 'network', 'offline');
      return create(meta);
    };
    a.q.add([photo('p.jpg', 'pppp')], TRIP);
    await settleTabs(a, b);
    expect(a.q.stored()[0]).toMatchObject({ status: 'waiting', attempts: 1 });
    fail = false;
    // The person comes back to tab B (A runs the queue, hidden).
    b.q.retryAll();
    await settleTabs(a, b);
    expect(a.q.stored()[0]!.status).toBe('done');
    expect(b.entry('p.jpg').status).toBe('done');
  });
});

describe('the upload queue in several tabs, after the second review', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('doesn’t run the queue from a takeover the tab let go of and asked again for', async () => {
    const store = memoryQueueStore();
    let slow = false;
    const slowStore: MediaQueueStore = {
      ...store,
      entries: async (u) => {
        const read = await store.entries(u);
        if (slow) await wait(300);
        return read;
      },
    };
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    const b = setup({ store: slowStore, tabs: browser.tab(), uploads: a.uploads });
    const c = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.setOnline(false);
    const unleadA = a.q.lead();
    const unleadB = b.q.lead();
    c.q.lead();
    await settleTabs(a, b, c);
    b.q.add([photo('one.jpg', 'oooo')], TRIP);
    await settleTabs(a, b, c);
    slow = true;
    // Tab A closes: B is granted the lock and reads the queue back (slowly).
    unleadA();
    a.q.stop();
    await wait(20);
    expect(b.q.isLeading).toBe(false);
    // B's app redirects meanwhile (SignedInEffects unmounts and mounts again): B lets go and
    // asks again, so C gets the lock.
    unleadB();
    b.q.lead();
    await wait(400);
    await settleTabs(b, c);
    expect(c.q.isLeading).toBe(true);
    expect(b.q.isLeading).toBe(false);
    expect(names(a)).toEqual(['one.jpg@trip-1']);
    expect(b.created.length + c.created.length).toBe(1);
  });

  /** Tabs A (running the queue, no signal), B (added remove.jpg) and C, with C or B next in line. */
  async function removedAtClose(next: 'b' | 'c', opts: { muteA?: boolean } = {}) {
    const store = memoryQueueStore();
    const browser = fakeBrowser();
    // Tab A's messages can be lost from some point (the tab closed before they left).
    const aTabs = browser.tab();
    const muted = { on: false };
    const a = setup({
      store,
      tabs: { ...aTabs, post: (m) => void (muted.on || aTabs.post(m)) },
    });
    const b = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    const c = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.setOnline(false);
    a.q.lead();
    for (const t of next === 'b' ? [b, c] : [c, b]) t.q.lead();
    await settleTabs(a, b, c);
    b.q.add([photo('oops.jpg', 'oooo')], TRIP);
    await settleTabs(a, b, c);
    expect(b.entry('oops.jpg').status).toBe('waiting');
    muted.on = !!opts.muteA;
    return { store, a, b, c };
  }

  for (const next of ['b', 'c'] as const) {
    it(`doesn’t upload a file removed just before the running tab closed (next: ${next})`, async () => {
      const { store, a, b, c } = await removedAtClose(next);
      // Removed in tab A, which is closed at once (before its next state would have gone).
      a.q.remove(a.entry('oops.jpg').id);
      await wait(10);
      expect(await store.entries('me')).toEqual([]);
      a.q.stop();
      await settleTabs(b, c);
      await settleTabs(b, c);
      expect(names(a)).toEqual([]);
      expect(b.q.getView().entries).toEqual([]);
      expect(c.q.getView().entries).toEqual([]);
    });

    it(`remembers a removal the other tabs never heard about (next: ${next})`, async () => {
      const { a, b, c } = await removedAtClose(next, { muteA: true });
      a.q.remove(a.entry('oops.jpg').id);
      await wait(10);
      a.q.stop();
      await settleTabs(b, c);
      await settleTabs(b, c);
      expect(names(a)).toEqual([]);
      expect((next === 'b' ? b : c).q.isLeading).toBe(true);
      expect(b.q.getView().entries).toEqual([]);
      expect(c.q.getView().entries).toEqual([]);
    });
  }

  it('tells the other tabs about a removal at once', async () => {
    const { a, b } = await removedAtClose('b');
    a.q.remove(a.entry('oops.jpg').id);
    await wait(20);
    expect(b.q.getView().entries).toEqual([]);
  });

  it('forgets the note that an entry was removed after a week', async () => {
    const store = memoryQueueStore();
    await store.bury('old', 'me', 1_000_000 - REMOVED_NOTE_MS - 1);
    await store.bury('new', 'me', 1_000_000 - 1);
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    a.q.lead();
    await settleTabs(a);
    expect(a.q.isLeading).toBe(true);
    expect((await store.buried('me')).map((n) => n.id)).toEqual(['new']);
  });
});

describe('the upload queue when the session ends', () => {
  const SIGN_IN = () => new ApiError(401, 'unauthorized', 'Please sign in.');

  /** A server whose session can end, then belong to someone else (who could upload). */
  function endingSession(t: ReturnType<typeof setup>, opts: { checks?: boolean } = {}) {
    const session = { who: 'me' as 'me' | 'nobody' | 'someone-else' };
    const create = t.uploads.create.bind(t.uploads);
    let creates = 0;
    t.uploads.create = async (meta: UploadMeta) => {
      creates++;
      if (session.who === 'nobody') throw SIGN_IN();
      return create(meta);
    };
    const check = t.deps.check;
    t.deps.check = async (tripId, hashes) => {
      if (session.who === 'nobody' && opts.checks !== false) throw SIGN_IN();
      return check(tripId, hashes);
    };
    let lost = 0;
    t.q.onSessionLost = () => void lost++;
    return { session, creates: () => creates, lost: () => lost };
  }

  it('stops at “please sign in” until the app says it’s still the same person', async () => {
    const t = setup();
    // The duplicate check goes through: the upload itself hears it.
    const s = endingSession(t, { checks: false });
    t.q.add([video('clip.MOV', 'vvvv')], TRIP);
    s.session.who = 'nobody';
    await t.settle();
    expect(s.creates()).toBe(1);
    expect(s.lost()).toBe(1);
    const lostAt = t.q.lostAt;
    expect(lostAt).toBeGreaterThan(0);
    // Not a failure, and no try counted.
    expect(t.q.stored()[0]).toMatchObject({ status: 'waiting', attempts: 0, error: null });
    // Someone else signs in in this browser: nothing goes with their sign-in.
    s.session.who = 'someone-else';
    t.advance(60_000);
    t.q.kick();
    t.q.retryAll();
    await t.settle();
    expect(s.creates()).toBe(1);
    expect(t.uploads.uploads.size).toBe(0);
    // An answer from before the queue last stopped doesn't count.
    t.q.resume(lostAt + 1);
    await t.settle();
    expect(t.uploads.uploads.size).toBe(0);
    // The app checked: it's the same person again.
    s.session.who = 'me';
    t.q.resume(lostAt);
    await t.settle();
    expect(t.q.lostAt).toBe(0);
    expect(t.entry('clip.MOV').status).toBe('done');
  });

  it('stops when checking for duplicates hears “please sign in”', async () => {
    const t = setup();
    const s = endingSession(t);
    s.session.who = 'nobody';
    t.q.add([photo('a.jpg', 'aaaa')], TRIP);
    await t.settle();
    expect(s.lost()).toBe(1);
    expect(t.q.stored()[0]).toMatchObject({ status: 'waiting', attempts: 0 });
    s.session.who = 'someone-else';
    t.advance(60_000);
    t.q.kick();
    await t.settle();
    expect(t.checks).toHaveLength(0);
    expect(s.creates()).toBe(0);
  });

  it('stops the running tab at once when another tab starts for someone else', async () => {
    const browser = fakeBrowser();
    const a = setup({ tabs: browser.tab() });
    const s = endingSession(a);
    a.q.lead();
    await settleTabs(a);
    a.uploads.holdName = 'clip.MOV';
    a.q.add([video('clip.MOV', 'vvvvvvvvvv')], TRIP);
    await a.ticks();
    expect(a.entry('clip.MOV').status).toBe('uploading');
    // Someone else signed in in another tab (its queue asks who runs it).
    const other = setup({ userId: 'someone-else', tabs: browser.tab() });
    other.q.lead();
    await a.ticks();
    expect(s.lost()).toBe(1);
    a.advance(60_000);
    a.q.kick();
    await a.settle();
    expect(a.entry('clip.MOV').status).toBe('waiting');
    expect(a.uploads.uploads.get('up1')!.data).toHaveLength(0);
    expect(a.created).toHaveLength(0);
  });

  it('in the tab that takes over an ended session, sends nothing as whoever signs in next', async () => {
    const store = memoryQueueStore();
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    const b = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    const s = endingSession(b);
    a.setOnline(false);
    const unleadA = a.q.lead();
    b.q.lead();
    await settleTabs(a, b);
    a.q.add([video('clip.MOV', 'vvvv')], TRIP);
    await settleTabs(a, b);
    // The session ends: tab A shows sign-in (lets go), hidden tab B takes over and hears it.
    s.session.who = 'nobody';
    unleadA();
    await settleTabs(b);
    expect(b.q.isLeading).toBe(true);
    expect(s.lost()).toBe(1);
    // Someone else signs in, in tab A.
    s.session.who = 'someone-else';
    b.advance(60_000);
    b.q.kick();
    await settleTabs(b);
    expect(a.uploads.uploads.size).toBe(0);
    expect(b.created).toHaveLength(0);
  });

  describe('asking the server who is signed in', () => {
    const bootstrap = (me: string | null) =>
      ({ setupRequired: false, me: me ? { id: me } : null }) as unknown as Bootstrap;

    async function lostQueue() {
      const t = setup();
      const s = endingSession(t);
      s.session.who = 'nobody';
      t.q.add([video('clip.MOV', 'vvvv')], TRIP);
      await t.settle();
      const client = new QueryClient();
      client.setQueryData(keys.bootstrap, bootstrap('me'));
      client.setQueryData(keys.home, { some: 'thing' });
      return { t, s, client };
    }

    it('carries on when it’s still the same person', async () => {
      const { t, s, client } = await lostQueue();
      s.session.who = 'me';
      await confirmSession(client, t.q, async () => bootstrap('me'));
      await t.settle();
      expect(t.entry('clip.MOV').status).toBe('done');
    });

    it('shows sign-in, or the person now signed in, and keeps the queue waiting', async () => {
      for (const who of [null, 'someone-else']) {
        const { t, client } = await lostQueue();
        await confirmSession(client, t.q, async () => bootstrap(who));
        await t.settle();
        expect(client.getQueryData<Bootstrap>(keys.bootstrap)?.me?.id ?? null).toBe(who);
        expect(client.getQueryData(keys.home)).toBeUndefined();
        expect(t.q.lostAt).toBeGreaterThan(0);
        expect(t.uploads.uploads.size).toBe(0);
      }
    });

    it('keeps waiting with no signal, or when it stopped again while asking', async () => {
      const { t, s, client } = await lostQueue();
      await confirmSession(client, t.q, async () => {
        throw new ApiError(0, 'network', 'offline');
      });
      expect(t.q.lostAt).toBeGreaterThan(0);
      s.session.who = 'me';
      await confirmSession(client, t.q, async () => {
        // Another tab started for someone else meanwhile.
        (t.q as unknown as { sessionLost: () => void }).sessionLost();
        return bootstrap('me');
      });
      await t.settle();
      expect(t.q.lostAt).toBeGreaterThan(0);
      expect(t.uploads.uploads.size).toBe(0);
    });
  });
});

describe('the upload queue in several tabs, holds', () => {
  /** Tab A runs the queue; tab B drops a photo (held 10 s, as DropZone does). */
  async function dropped() {
    const store = memoryQueueStore();
    const browser = fakeBrowser();
    const a = setup({ store, tabs: browser.tab() });
    const b = setup({ store, tabs: browser.tab(), uploads: a.uploads });
    a.q.lead();
    b.q.lead();
    await settleTabs(a, b);
    const { ids } = b.q.add([photo('p.jpg', 'pppp')], TRIP, NO_DETAILS, { holdMs: 10_000 });
    await settleTabs(a, b);
    return { store, a, b, ids };
  }

  it('keeps a “Change trip” hold when the running tab closes while the trip list is open', async () => {
    const { store, a, b, ids } = await dropped();
    b.q.hold(ids, 10 * 60_000);
    await settleTabs(a, b);
    expect((await store.entries('me'))[0]!.nextAt).toBe(1_000_000 + 10 * 60_000);
    // 20 s into choosing a trip.
    a.advance(20_000);
    b.advance(20_000);
    a.q.kick();
    await settleTabs(a, b);
    expect(a.uploads.uploads.size).toBe(0);
    // Tab A closes: B takes over and still holds it, so the chosen trip reaches it.
    a.q.stop();
    await settleTabs(b);
    expect(b.q.isLeading).toBe(true);
    expect(a.uploads.uploads.size).toBe(0);
    expect(b.q.moveTo(ids, OTHER)).toEqual(ids);
    b.q.hold(ids, 0);
    await settleTabs(b);
    expect(names(a)).toEqual([`p.jpg@${OTHER.id}`]);
  });

  it('keeps the drop’s own hold through a takeover, and starts once it ends', async () => {
    const { a, b } = await dropped();
    a.q.stop();
    await settleTabs(b);
    expect(b.q.isLeading).toBe(true);
    expect(a.uploads.uploads.size).toBe(0);
    b.advance(10_000);
    b.q.kick();
    await settleTabs(b);
    expect(names(a)).toEqual([`p.jpg@${TRIP.id}`]);
  });
});

describe('per-file details on add', () => {
  it('sends each file’s own caption, tags and hashtags without leaking to other files', async () => {
    const h = setup();
    h.q.add([photo('a.jpg', 'aaaa'), photo('b.jpg', 'bbbb')], TRIP, [
      { caption: 'First shot', tags: ['u1'], hashtags: ['sunset'] },
      { caption: 'Second shot', tags: ['u2'], hashtags: ['camp'] },
    ]);
    await h.settle();
    expect(h.created).toEqual([
      expect.objectContaining({
        caption: 'First shot',
        tags: ['u1'],
        hashtags: ['sunset'],
      }),
      expect.objectContaining({
        caption: 'Second shot',
        tags: ['u2'],
        hashtags: ['camp'],
      }),
    ]);
  });
});
