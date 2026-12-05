// Resumable uploads (requirements §4, design/briefs/CHAT-BUILD.md): a file goes up in pieces of
// UPLOAD_CHUNK_BYTES (POST /api/uploads, then PUT /api/uploads/:id?offset=N), and picks up from
// what the server already has ('received', from GET /api/uploads/:id) after a lost connection
// or an app restart. A 409 means the server has a different amount: carry on from there. The
// steps take a transport, so the resume logic is tested with a fake one (upload.test.ts).

import type { UploadStatus } from '@dg/shared/client';
import { ApiError } from '../api/client';

export interface UploadMeta {
  purpose: 'chat' | 'voice' | 'media';
  mime: string;
  size: number;
  width?: number;
  height?: number;
  durationMs?: number;
  /** Media uploads: the trip it goes to, and the file's name (kept for downloads). */
  tripId?: string;
  name?: string;
}

/** Talking to the server; each call throws an ApiError when it fails. */
export interface UploadTransport {
  create(meta: UploadMeta, signal?: AbortSignal): Promise<UploadStatus>;
  status(id: string, signal?: AbortSignal): Promise<UploadStatus>;
  /** Sends one piece; a 409 answers with the server's own status (a Conflict). */
  put(id: string, offset: number, piece: Blob, signal?: AbortSignal): Promise<UploadStatus>;
}

/** The server has a different amount than the piece assumed. */
export class Conflict extends Error {
  constructor(readonly status: UploadStatus | null) {
    super('The upload moved on.');
    this.name = 'Conflict';
  }
}

const OFFLINE = 'Can’t reach the app right now. Check your connection and try again.';

/** The real transport, over fetch (any fetch, so tests can pass their own). */
export function httpTransport(
  fetcher: typeof fetch = (...a) => fetch(...a),
  /** The person uploading: the server refuses (401) if someone else has signed in since. */
  as?: string,
): UploadTransport {
  const call = async (
    method: string,
    path: string,
    body: BodyInit | undefined,
    type: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<UploadStatus> => {
    const headers: Record<string, string> = { 'x-requested-with': 'fetch' };
    if (type) headers['content-type'] = type;
    if (as) headers['x-dg-user'] = as;
    let res: Response;
    try {
      res = await fetcher(path, {
        method,
        headers,
        body,
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new ApiError(0, 'network', OFFLINE);
    }
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (res.status === 409) {
      const s = data as Partial<UploadStatus> | null;
      throw new Conflict(s && typeof s.received === 'number' ? (s as UploadStatus) : null);
    }
    if (!res.ok) {
      const e = (data as { error?: { code?: string; message?: string } } | null)?.error;
      if (res.status >= 502 && res.status <= 504)
        throw new ApiError(res.status, 'network', OFFLINE);
      // "Too many uploads": how long the server asks to wait (seconds), as api/client.ts reads it.
      const retry = Number(res.headers.get('retry-after'));
      throw new ApiError(
        res.status,
        (e?.code ?? 'server_error') as ApiError['code'],
        e?.message ?? 'The upload didn’t go through.',
        undefined,
        Number.isFinite(retry) && retry > 0 ? retry : undefined,
      );
    }
    return data as UploadStatus;
  };
  return {
    create: (meta, signal) =>
      call('POST', '/api/uploads', JSON.stringify(meta), 'application/json', signal),
    status: (id, signal) =>
      call('GET', `/api/uploads/${encodeURIComponent(id)}`, undefined, undefined, signal),
    put: (id, offset, piece, signal) =>
      call(
        'PUT',
        `/api/uploads/${encodeURIComponent(id)}?offset=${offset}`,
        piece,
        'application/octet-stream',
        signal,
      ),
  };
}

/** The next piece to send after `received` bytes (null when everything is there). */
export function nextPiece(
  received: number,
  size: number,
  chunkBytes: number,
): { start: number; end: number } | null {
  if (received >= size) return null;
  const start = Math.max(0, received);
  return { start, end: Math.min(size, start + chunkBytes) };
}

export interface UploadRun {
  transport: UploadTransport;
  blob: Blob;
  meta: Omit<UploadMeta, 'size'>;
  /** An upload started earlier (picked up where it stopped), or null for a new one. */
  id: string | null;
  /** A new upload was started: keep its id, so a restart resumes it. */
  onStarted?: (id: string) => void | Promise<void>;
  /** Bytes the server has so far. */
  onProgress?: (received: number, size: number) => void;
  signal?: AbortSignal;
}

/** Pieces that may go by without the server moving forward before giving up on this try. */
const STUCK_MAX = 3;

/**
 * Sends a file, resuming an earlier upload when there is one, and returns its id once the
 * server has all of it. Errors are ApiErrors (no signal, or a refusal) for the outbox to judge.
 */
export async function runUpload(run: UploadRun): Promise<string> {
  const { transport: t, blob, signal } = run;
  const size = blob.size;
  let status: UploadStatus | null = null;
  if (run.id) {
    try {
      status = await t.status(run.id, signal);
      if (status.size !== size) status = null;
    } catch (err) {
      // Gone (thrown away after two idle days) or not ours: start over.
      if (!(err instanceof ApiError) || (err.status !== 404 && err.status !== 403)) throw err;
      status = null;
    }
  }
  if (!status) {
    status = await t.create({ ...run.meta, size }, signal);
    await run.onStarted?.(status.id);
  }
  run.onProgress?.(status.received, size);
  let stuck = 0;
  while (!status.done) {
    signal?.throwIfAborted();
    const piece = nextPiece(status.received, size, status.chunkBytes);
    if (!piece) {
      // Everything's there but it isn't marked done yet: ask again.
      status = await t.status(status.id, signal);
      if (!status.done && ++stuck >= STUCK_MAX) {
        throw new ApiError(0, 'network', 'The upload didn’t finish. It tries again by itself.');
      }
      continue;
    }
    const before = status.received;
    try {
      status = await t.put(
        status.id,
        piece.start,
        blob.slice(piece.start, piece.end, 'application/octet-stream'),
        signal,
      );
    } catch (err) {
      if (!(err instanceof Conflict)) throw err;
      // The server has a different amount (a piece that arrived twice, or one that was lost).
      status = err.status ?? (await t.status(status.id, signal));
    }
    stuck = status.received > before || status.done ? 0 : stuck + 1;
    if (stuck >= STUCK_MAX) {
      throw new ApiError(0, 'network', 'The upload didn’t finish. It tries again by itself.');
    }
    run.onProgress?.(status.received, size);
  }
  return status.id;
}

// ---- Progress, for the bubbles of messages still uploading ----

const progress = new Map<string, number>();
const listeners = new Set<() => void>();

/** How far a pending message's uploads have got (0–1). */
export function setUploadProgress(clientId: string, fraction: number | null): void {
  if (fraction === null) progress.delete(clientId);
  else progress.set(clientId, Math.max(0, Math.min(1, fraction)));
  listeners.forEach((l) => l());
}

export function uploadProgress(clientId: string): number | null {
  return progress.get(clientId) ?? null;
}

export function subscribeUploadProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
