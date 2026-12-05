// The outbox steps that upload a message's files before it's posted (lib/outbox.ts
// registerPrepare): photos and videos ('chat-media') and voice notes ('chat-voice'). The files
// wait in the outbox (IndexedDB keeps Blobs), and each upload's id is saved as soon as it starts,
// so after no signal or an app restart it resumes where it stopped. Imported by App, so the
// steps exist on any screen.

import { ApiError } from '../api/client';
import { registerPrepare, type OutboxItem, type PrepareContext } from './outbox';
import { httpTransport, runUpload, setUploadProgress, type UploadTransport } from './upload';

export interface MediaFile {
  blob: Blob;
  type: 'photo' | 'video';
  mime: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  caption: string;
  /** A video's first frame, for the bubble while it uploads. */
  poster: Blob | null;
  uploadId: string | null;
  done: boolean;
}

export interface MediaPrepareData {
  files: MediaFile[];
  addToMedia: boolean;
}

export interface VoicePrepareData {
  blob: Blob;
  mime: string;
  durationMs: number;
  peaks: number[];
  uploadId: string | null;
}

export const MEDIA_PREPARE = 'chat-media';
export const VOICE_PREPARE = 'chat-voice';

const LOST = 'The files weren’t kept on this device. Delete this one and send them again.';

function checkBlob(b: unknown): asserts b is Blob {
  // A browser without IndexedDB keeps the outbox in localStorage, which can't hold files.
  if (!(b instanceof Blob)) throw new ApiError(400, 'bad_request', LOST);
}

const num = (n: number | null) => (n && n > 0 ? Math.round(n) : undefined);

/** Uploads a message's photos and videos, one after another, and says which to attach. */
export async function prepareMedia(
  item: Pick<OutboxItem, 'clientId' | 'prepare'>,
  ctx: PrepareContext,
  transport: UploadTransport = httpTransport(),
): Promise<{ uploads: Array<{ id: string; caption: string }>; addToMedia: boolean }> {
  const data = item.prepare?.data as MediaPrepareData | undefined;
  if (!data?.files?.length) throw new ApiError(400, 'bad_request', LOST);
  const files = data.files.map((f) => ({ ...f }));
  const save = () => ctx.save({ ...data, files: files.map((f) => ({ ...f })) });
  const total = files.reduce((n, f) => n + (f.blob instanceof Blob ? f.blob.size : 0), 0) || 1;
  let before = 0;
  try {
    for (const f of files) {
      checkBlob(f.blob);
      const size = f.blob.size;
      // Always asked again, even for a file that finished uploading: the server throws away
      // a finished upload no message has used within a day, and then this starts it afresh
      // (the file is still here). One that's still there answers "done" straight away.
      const id = await runUpload({
        transport,
        blob: f.blob,
        meta: {
          purpose: 'chat',
          mime: f.mime,
          ...(num(f.width) ? { width: num(f.width) } : {}),
          ...(num(f.height) ? { height: num(f.height) } : {}),
          ...(f.durationMs !== null && f.durationMs >= 0
            ? { durationMs: Math.round(f.durationMs) }
            : {}),
        },
        id: f.uploadId,
        signal: ctx.signal,
        onStarted: async (newId) => {
          f.uploadId = newId;
          f.done = false;
          await save();
        },
        onProgress: (received) => setUploadProgress(item.clientId, (before + received) / total),
      });
      if (f.uploadId !== id || !f.done) {
        f.uploadId = id;
        f.done = true;
        await save();
      }
      before += size;
      setUploadProgress(item.clientId, before / total);
    }
  } finally {
    // The bubble shows "Sending…" again while the message itself goes.
    setUploadProgress(item.clientId, null);
  }
  return {
    uploads: files.map((f) => ({ id: f.uploadId!, caption: f.caption })),
    addToMedia: data.addToMedia,
  };
}

/** Uploads a voice note and says how to attach it. */
export async function prepareVoice(
  item: Pick<OutboxItem, 'clientId' | 'prepare'>,
  ctx: PrepareContext,
  transport: UploadTransport = httpTransport(),
): Promise<{ voice: { upload: string; durationMs: number; peaks: number[] } }> {
  const data = item.prepare?.data as VoicePrepareData | undefined;
  if (!data) throw new ApiError(400, 'bad_request', LOST);
  checkBlob(data.blob);
  let uploadId = data.uploadId;
  try {
    uploadId = await runUpload({
      transport,
      blob: data.blob,
      meta: { purpose: 'voice', mime: data.mime, durationMs: Math.round(data.durationMs) },
      id: uploadId,
      signal: ctx.signal,
      onStarted: async (id) => {
        uploadId = id;
        await ctx.save({ ...data, uploadId: id });
      },
      onProgress: (received, size) => setUploadProgress(item.clientId, received / (size || 1)),
    });
  } finally {
    setUploadProgress(item.clientId, null);
  }
  return {
    voice: { upload: uploadId, durationMs: Math.round(data.durationMs), peaks: data.peaks },
  };
}

// Uploads go for the message's writer only (refused if someone else has signed in here since).
registerPrepare(MEDIA_PREPARE, (item, ctx) =>
  prepareMedia(item, ctx, httpTransport(undefined, item.userId)),
);
registerPrepare(VOICE_PREPARE, (item, ctx) =>
  prepareVoice(item, ctx, httpTransport(undefined, item.userId)),
);
