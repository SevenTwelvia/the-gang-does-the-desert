// The outbox step that uploads a message's photos and videos (chatPrepare.ts), against a fake
// /api/uploads.

import { describe, expect, it } from 'vitest';
import type { UploadStatus } from '@dg/shared/client';
import { ApiError } from '../api/client';
import { prepareMedia, type MediaFile, type MediaPrepareData } from './chatPrepare';
import type { UploadMeta, UploadTransport } from './upload';

function fakeServer() {
  const uploads = new Map<string, { size: number; received: number }>();
  let n = 0;
  const status = (id: string): UploadStatus => {
    const u = uploads.get(id)!;
    return {
      id,
      size: u.size,
      received: u.received,
      chunkBytes: 1024,
      done: u.received === u.size,
    };
  };
  const t = {
    creates: 0,
    uploads,
    async create(meta: UploadMeta) {
      t.creates++;
      const id = `new${++n}`;
      uploads.set(id, { size: meta.size, received: 0 });
      return status(id);
    },
    async status(id: string) {
      if (!uploads.has(id)) throw new ApiError(404, 'not_found', 'That upload is gone.');
      return status(id);
    },
    async put(id: string, offset: number, piece: Blob) {
      const u = uploads.get(id)!;
      u.received = offset + piece.size;
      return status(id);
    },
  };
  return t satisfies UploadTransport & Record<string, unknown>;
}

const file = (over: Partial<MediaFile>): MediaFile => ({
  blob: new Blob(['abcdef']),
  type: 'photo',
  mime: 'image/jpeg',
  width: 800,
  height: 600,
  durationMs: null,
  caption: '',
  poster: null,
  uploadId: null,
  done: false,
  ...over,
});

describe('uploading a message’s photos', () => {
  it('uploads again a finished file the server has since thrown away', async () => {
    const server = fakeServer();
    // Photo 1 is still on the server; photo 2 finished a day ago and was purged since.
    server.uploads.set('kept', { size: 6, received: 6 });
    const data: MediaPrepareData = {
      files: [
        file({ uploadId: 'kept', done: true, caption: 'one' }),
        file({ uploadId: 'purged', done: true, caption: 'two' }),
      ],
      addToMedia: false,
    };
    const saved: MediaPrepareData[] = [];
    const out = await prepareMedia(
      { clientId: 'c1', prepare: { kind: 'chat-media', data } },
      { save: async (d) => void saved.push(d as MediaPrepareData) },
      server,
    );
    expect(server.creates).toBe(1);
    expect(out.uploads).toEqual([
      { id: 'kept', caption: 'one' },
      { id: 'new1', caption: 'two' },
    ]);
    // The new id is kept, so a retry after this doesn't start over.
    expect(saved.at(-1)!.files.map((f) => [f.uploadId, f.done])).toEqual([
      ['kept', true],
      ['new1', true],
    ]);
  });
});
