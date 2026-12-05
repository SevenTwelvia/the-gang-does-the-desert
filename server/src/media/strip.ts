import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { UPLOAD_CHUNK_BYTES } from '@dg/shared';
import { tx } from '../db';
import type { Services } from '../services';
import type { MediaRow } from './access';
import { applyPatches, locationPatches } from './location';

// "GPS location is removed on upload" (requirements §7, owner, Dec 5): before an uploaded
// original is processed, it's rewritten once with its location blanked (location.ts: the same
// bytes, with the places that say where it was taken overwritten, so it keeps its length and
// everything else) as a new stored file, and the upload as it came is deleted. The item keeps
// the uploaded file's SHA-256, so picking the same file again is still a duplicate.

/** What stripping left: the original to process, and the uploaded file's hash once known. */
export interface Stripped {
  fileId: string;
  /** The uploaded file's SHA-256 (null: not worked out here, so the caller hashes the file). */
  sha256: string | null;
}

/**
 * Strips the location from an item's uploaded original, once. A failed read throws (the job tries
 * again later); nothing is changed until the new file is complete.
 */
export async function stripLocation(s: Services, row: MediaRow): Promise<Stripped> {
  const old = row.original_file_id!;
  if (row.location_stripped_at !== null) return { fileId: old, sha256: row.sha256 };
  const file = s.files.row(old);
  if (!file) throw new Error('The upload is gone.');
  const patches = locationPatches((a, b) => s.files.readRange(old, a, b), file.size);
  if (!patches.length) {
    // Nothing to blank: the upload stays as it came.
    s.db
      .prepare('UPDATE media_items SET location_stripped_at = ? WHERE id = ?')
      .run(s.now(), row.id);
    return { fileId: old, sha256: null };
  }

  const source = s.files.stream(old, 0, Math.max(0, file.size - 1));
  if (!source) throw new Error('The upload is gone.');
  const hash = crypto.createHash('sha256');
  const tap = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk);
      done(null, chunk);
    },
  });
  const f = s.files.beginPieces();
  let written = 0;
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  const flush = (all: boolean) => {
    // Pieces start on a chunk boundary and only the last may be short.
    while (pendingBytes >= UPLOAD_CHUNK_BYTES || (all && pendingBytes > 0)) {
      const joined = Buffer.concat(pending);
      const take = all ? joined.length : UPLOAD_CHUNK_BYTES;
      s.files.writePiece({ ...f, size: file.size }, written, joined.subarray(0, take));
      written += take;
      pending = take < joined.length ? [joined.subarray(take)] : [];
      pendingBytes = joined.length - take;
    }
  };
  try {
    source.once('error', (err) => tap.destroy(err));
    const patched = applyPatches(source.pipe(tap), patches, 0);
    await pipeline(patched, async function (chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        pending.push(Buffer.from(chunk));
        pendingBytes += chunk.length;
        if (pendingBytes >= UPLOAD_CHUNK_BYTES) {
          flush(false);
          // Nothing above waits on I/O: let the server answer between pieces (a 10 GB video).
          await nextTurn();
        }
      }
      flush(true);
    });
    if (written !== file.size) throw new Error('The upload changed size while it was read.');
  } catch (err) {
    source.destroy();
    s.files.discardPieces(f.fileId);
    throw err;
  }

  const sha256 = hash.digest('hex');
  s.files.finishPieces(
    f,
    { kind: file.kind, mime: file.mime, size: file.size, createdBy: file.created_by },
    s.now(),
  );
  const swapped = tx(s.db, () => {
    const done = s.db
      .prepare(
        `UPDATE media_items SET original_file_id = ?, sha256 = coalesce(sha256, ?),
           location_stripped_at = ? WHERE id = ? AND original_file_id = ?`,
      )
      .run(f.fileId, sha256, s.now(), row.id, old).changes;
    if (!done) return false;
    s.db
      .prepare(
        "UPDATE media_files SET file_id = ? WHERE media_id = ? AND file_id = ? AND role = 'original'",
      )
      .run(f.fileId, row.id, old);
    return true;
  });
  // The item moved on meanwhile (deleted, say): the new copy isn't needed.
  if (!swapped) {
    s.files.remove(f.fileId);
    throw new Error('The item changed while its location was removed.');
  }
  // The upload as it came, with its location, is gone for good (unless something else uses it).
  const used =
    s.db.prepare('SELECT 1 FROM media_files WHERE file_id = ?').get(old) ??
    s.db.prepare('SELECT 1 FROM message_files WHERE file_id = ?').get(old);
  if (!used) s.files.remove(old);
  row.original_file_id = f.fileId;
  row.sha256 = row.sha256 ?? sha256;
  row.location_stripped_at = s.now();
  return { fileId: f.fileId, sha256 };
}
