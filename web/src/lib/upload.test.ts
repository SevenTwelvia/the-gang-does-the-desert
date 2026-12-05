import { describe, expect, it, vi } from 'vitest';
import type { UploadStatus } from '@dg/shared/client';
import { ApiError } from '../api/client';
import {
  Conflict,
  httpTransport,
  nextPiece,
  runUpload,
  setUploadProgress,
  subscribeUploadProgress,
  uploadProgress,
  type UploadMeta,
  type UploadTransport,
} from './upload';

/** A server in memory: keeps what arrived, answers like /api/uploads. */
function fakeServer(chunkBytes = 4) {
  const uploads = new Map<string, { size: number; data: number[] }>();
  let n = 0;
  const status = (id: string): UploadStatus => {
    const u = uploads.get(id)!;
    return {
      id,
      size: u.size,
      received: u.data.length,
      chunkBytes,
      done: u.data.length === u.size,
    };
  };
  const t = {
    creates: 0,
    puts: [] as number[],
    /** Next put throws this (once). */
    failNext: null as Error | null,
    /** Next put is "lost": the server keeps it but the answer never comes. */
    loseNext: false,
    uploads,
    async create(meta: UploadMeta) {
      t.creates++;
      const id = `up${++n}`;
      uploads.set(id, { size: meta.size, data: [] });
      return status(id);
    },
    async status(id: string) {
      if (!uploads.has(id)) throw new ApiError(404, 'not_found', 'Gone');
      return status(id);
    },
    async put(id: string, offset: number, piece: Blob) {
      t.puts.push(offset);
      if (t.failNext) {
        const e = t.failNext;
        t.failNext = null;
        throw e;
      }
      const u = uploads.get(id)!;
      if (offset !== u.data.length) throw new Conflict(status(id));
      u.data.push(...new Uint8Array(await piece.arrayBuffer()));
      if (t.loseNext) {
        t.loseNext = false;
        throw new ApiError(0, 'network', 'offline');
      }
      return status(id);
    },
  };
  return t satisfies UploadTransport & Record<string, unknown>;
}

const bytes = (n: number) => new Blob([new Uint8Array(Array.from({ length: n }, (_, i) => i))]);
const META = { purpose: 'chat' as const, mime: 'image/jpeg' };

describe('upload pieces', () => {
  it('works out the next piece from what the server has', () => {
    expect(nextPiece(0, 10, 4)).toEqual({ start: 0, end: 4 });
    expect(nextPiece(8, 10, 4)).toEqual({ start: 8, end: 10 });
    expect(nextPiece(10, 10, 4)).toBeNull();
  });
});

describe('resumable uploads', () => {
  it('sends a file in pieces and reports progress', async () => {
    const t = fakeServer();
    const seen: number[] = [];
    const started = vi.fn();
    const id = await runUpload({
      transport: t,
      blob: bytes(10),
      meta: META,
      id: null,
      onStarted: started,
      onProgress: (r) => seen.push(r),
    });
    expect(started).toHaveBeenCalledWith(id);
    expect(t.puts).toEqual([0, 4, 8]);
    expect(t.uploads.get(id)!.data).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(seen).toEqual([0, 4, 8, 10]);
  });

  it('picks up where it stopped after losing signal', async () => {
    const t = fakeServer();
    t.failNext = null;
    // The first try gets two pieces in, then the connection drops.
    let calls = 0;
    const flaky: UploadTransport = {
      ...t,
      put: async (id, offset, piece) => {
        if (++calls === 3) throw new ApiError(0, 'network', 'offline');
        return t.put(id, offset, piece);
      },
    };
    let saved: string | null = null;
    await expect(
      runUpload({
        transport: flaky,
        blob: bytes(10),
        meta: META,
        id: null,
        onStarted: (id) => {
          saved = id;
        },
      }),
    ).rejects.toMatchObject({ code: 'network' });
    expect(saved).toBe('up1');
    t.puts.length = 0;
    const id = await runUpload({ transport: t, blob: bytes(10), meta: META, id: saved });
    expect(id).toBe('up1');
    expect(t.creates).toBe(1);
    // Only the last piece was sent again.
    expect(t.puts).toEqual([8]);
    expect(t.uploads.get(id)!.data).toHaveLength(10);
  });

  it('follows the server when a piece arrived but its answer was lost (409)', async () => {
    const t = fakeServer();
    t.loseNext = true;
    let saved: string | null = null;
    await expect(
      runUpload({
        transport: t,
        blob: bytes(10),
        meta: META,
        id: null,
        onStarted: (id) => {
          saved = id;
        },
      }),
    ).rejects.toBeInstanceOf(ApiError);
    // Resuming from a stale count: the server answers 409 with what it has.
    const stale: UploadTransport = {
      ...t,
      status: async (id) => ({ ...(await t.status(id)), received: 0 }),
    };
    const id = await runUpload({ transport: stale, blob: bytes(10), meta: META, id: saved });
    expect(t.uploads.get(id)!.data).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(t.puts.slice(1)).toEqual([0, 4, 8]);
  });

  it('starts over when the earlier upload is gone or was for another file', async () => {
    const t = fakeServer();
    const gone = await runUpload({ transport: t, blob: bytes(6), meta: META, id: 'missing' });
    expect(gone).toBe('up1');
    const other = await runUpload({ transport: t, blob: bytes(9), meta: META, id: 'up1' });
    expect(other).toBe('up2');
    expect(t.creates).toBe(2);
  });

  it('passes refusals on for the outbox to judge', async () => {
    const t = fakeServer();
    t.failNext = new ApiError(413, 'bad_request', 'Too big');
    await expect(
      runUpload({ transport: t, blob: bytes(6), meta: META, id: null }),
    ).rejects.toMatchObject({ status: 413 });
  });

  it('gives up on this try when the server stops moving forward', async () => {
    const t = fakeServer();
    const stuck: UploadTransport = {
      ...t,
      put: async (id) => t.status(id),
    };
    await expect(
      runUpload({ transport: stuck, blob: bytes(6), meta: META, id: null }),
    ).rejects.toMatchObject({ code: 'network' });
  });
});

describe('the upload transport', () => {
  const ok = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const st: UploadStatus = { id: 'u1', size: 10, received: 4, chunkBytes: 4, done: false };

  it('creates, asks and sends pieces with the right requests', async () => {
    const fetcher = vi.fn(async () => ok(st));
    const t = httpTransport(fetcher as unknown as typeof fetch);
    await t.create({ purpose: 'voice', mime: 'audio/webm', size: 10, durationMs: 4000 });
    await t.status('u1');
    await t.put('u1', 4, new Blob([new Uint8Array(4)]));
    const calls = fetcher.mock.calls as unknown as [string, RequestInit][];
    expect(calls[0]![0]).toBe('/api/uploads');
    expect(calls[0]![1].method).toBe('POST');
    expect(JSON.parse(calls[0]![1].body as string)).toMatchObject({ purpose: 'voice', size: 10 });
    expect(calls[1]![0]).toBe('/api/uploads/u1');
    expect(calls[2]![0]).toBe('/api/uploads/u1?offset=4');
    expect((calls[2]![1].headers as Record<string, string>)['content-type']).toBe(
      'application/octet-stream',
    );
  });

  it('says who every request is for, when told (x-dg-user)', async () => {
    const fetcher = vi.fn(async () => ok(st));
    const t = httpTransport(fetcher as unknown as typeof fetch, 'user-1');
    await t.create({ purpose: 'voice', mime: 'audio/webm', size: 10, durationMs: 4000 });
    await t.status('u1');
    await t.put('u1', 4, new Blob([new Uint8Array(4)]));
    const calls = fetcher.mock.calls as unknown as [string, RequestInit][];
    for (const [, init] of calls) {
      expect((init.headers as Record<string, string>)['x-dg-user']).toBe('user-1');
    }
    const plain = vi.fn(async () => ok(st));
    await httpTransport(plain as unknown as typeof fetch).status('u1');
    const [, init] = (plain.mock.calls as unknown as [string, RequestInit][])[0]!;
    expect((init.headers as Record<string, string>)['x-dg-user']).toBeUndefined();
  });

  it('turns a 409 into the server’s own status', async () => {
    const t = httpTransport((async () => ok(st, 409)) as unknown as typeof fetch);
    const err = await t.put('u1', 0, new Blob(['x'])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Conflict);
    expect((err as Conflict).status?.received).toBe(4);
  });

  it('treats no signal and a sleeping server as worth retrying', async () => {
    const offline = httpTransport((async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch);
    await expect(offline.status('u1')).rejects.toMatchObject({ status: 0, code: 'network' });
    const gateway = httpTransport(
      (async () => new Response('', { status: 502 })) as unknown as typeof fetch,
    );
    await expect(gateway.status('u1')).rejects.toMatchObject({ code: 'network' });
    const refused = httpTransport((async () =>
      ok({ error: { code: 'bad_request', message: 'Too big' } }, 413)) as unknown as typeof fetch);
    await expect(refused.status('u1')).rejects.toMatchObject({ status: 413, message: 'Too big' });
  });

  it('passes on how long a 429 asks to wait', async () => {
    const t = httpTransport(
      (async () =>
        new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'Slow down' } }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '600' },
        })) as unknown as typeof fetch,
    );
    await expect(
      t.create({ purpose: 'media', mime: 'image/jpeg', size: 10, tripId: 't', name: 'a.jpg' }),
    ).rejects.toMatchObject({ status: 429, code: 'rate_limited', retryAfter: 600 });
  });
});

describe('upload progress', () => {
  it('keeps each pending message’s progress and tells listeners', () => {
    const l = vi.fn();
    const off = subscribeUploadProgress(l);
    setUploadProgress('c1', 0.5);
    expect(uploadProgress('c1')).toBe(0.5);
    setUploadProgress('c1', 2);
    expect(uploadProgress('c1')).toBe(1);
    setUploadProgress('c1', null);
    expect(uploadProgress('c1')).toBeNull();
    expect(l).toHaveBeenCalledTimes(3);
    off();
  });
});
