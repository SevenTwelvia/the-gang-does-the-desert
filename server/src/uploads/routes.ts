import type { FastifyInstance } from 'fastify';
import {
  MEDIA_MAX_BYTES,
  UPLOAD_CHUNK_BYTES,
  createUploadSchema,
  FORBIDDEN_CHARS,
  isRawPhoto,
  mediaKindOf,
  uploadPieceQuerySchema,
  type ApiErrorBody,
  type UploadStatus,
} from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { chatViewer, requirePost } from '../chat/access';
import { tx } from '../db';
import { HttpError, badRequest, forbidden, notFound, parse, tooMany } from '../http/errors';
import { canUploadTo, mediaViewer, requireTrip } from '../media/access';
import type { Services } from '../services';
import { newId } from '../util/crypto';
import { baseMime, getUpload, piecesOf, uploadLimit, uploadStatus, type UploadRow } from './repo';

const HOUR = 3_600_000;
/** New uploads per person per hour (a big batch of photos fits easily). */
const UPLOADS_PER_HOUR = 200;
/** Media uploads per person per hour: a whole camera card's worth. */
const MEDIA_UPLOADS_PER_HOUR = 2000;
/** Unfinished uploads one person may have going at once. */
const OPEN_MAX = 40;
/** Retry-After when too many uploads are open at once. */
const OPEN_RETRY_SECONDS = 60;

/** One person's upload, or a 404 (nobody else's uploads exist for them). */
function ownUpload(s: Services, userId: string, id: string): UploadRow {
  const u = getUpload(s.db, id);
  if (!u || u.user_id !== userId) throw notFound('We couldn’t find that upload.');
  return u;
}

/** A file's name as kept for downloads: no folders or control characters. */
function cleanName(name: string | undefined): string {
  return (name ?? '')
    .split(/[\\/]/)
    .pop()!
    .replace(new RegExp(FORBIDDEN_CHARS.source, 'g'), '')
    .trim()
    .slice(0, 255);
}

const RAW = 'RAW photos aren’t supported. Export them as JPEG or HEIC first.';

/**
 * Resumable uploads for chat photos, videos and voice notes, and Media's full-quality photos and
 * videos: POST starts one, PUT sends a piece at `offset` (409 with the status when the server
 * has a different amount), GET says how much arrived so the phone resumes from there.
 */
export function registerUploadRoutes(app: FastifyInstance, s: Services): void {
  app.post('/api/uploads', async (req, reply): Promise<UploadStatus> => {
    const { user } = requireAuth(req);
    const input = parse(createUploadSchema, req.body);
    const mime = baseMime(input.mime);
    let tripId: string | null = null;
    let name: string | null = null;
    if (input.purpose === 'media') {
      // Media: anyone who can see the trip uploads to it (guests too, after their chat closed).
      const v = mediaViewer(s, user);
      if (!input.tripId) throw badRequest('Choose a trip for these.', 'tripId');
      const trip = requireTrip(s, v, input.tripId);
      if (!canUploadTo(s, v, trip)) throw forbidden('You can’t add to this trip’s Media.');
      name = cleanName(input.name);
      // Phones send no type for some HEIC and camera files: the name decides, and the
      // processing job checks the bytes.
      if (!mediaKindOf({ type: mime === 'application/octet-stream' ? '' : mime, name })) {
        throw badRequest(
          isRawPhoto(name) ? RAW : 'That isn’t a photo or video Media takes.',
          'mime',
        );
      }
      if (input.size > MEDIA_MAX_BYTES) {
        throw new HttpError(413, 'bad_request', 'That’s over the 10 GB limit for one file.');
      }
      tripId = trip.id;
    } else {
      requirePost(chatViewer(s, user));
      const limit = uploadLimit(input.purpose, mime);
      if (typeof limit === 'string') throw badRequest(limit, 'mime');
      if (input.size > limit) throw new HttpError(413, 'bad_request', 'That’s too big to send.');
    }
    const open = s.db
      .prepare('SELECT count(*) AS n FROM uploads WHERE user_id = ? AND done_at IS NULL')
      .get(user.id) as { n: number };
    // Only accepted creates count, and Retry-After says how long until one more is allowed
    // (the web queue pauses as a whole for that long).
    const [key, max] =
      input.purpose === 'media'
        ? [`upload-media:${user.id}`, MEDIA_UPLOADS_PER_HOUR]
        : [`upload:${user.id}`, UPLOADS_PER_HOUR];
    if (s.limits.count(key, HOUR) >= max) {
      throw tooMany(
        'That’s a lot of uploads at once. Try again in a bit.',
        Math.max(1, Math.ceil(s.limits.retryAfter(key, HOUR) / 1000)),
      );
    }
    if (open.n >= OPEN_MAX) {
      // Open uploads close as the uploader's own queue finishes them.
      throw tooMany('That’s a lot of uploads at once. Try again in a bit.', OPEN_RETRY_SECONDS);
    }
    s.limits.hit(key, HOUR);
    const now = s.now();
    const id = newId();
    const f = s.files.beginPieces();
    s.db
      .prepare(
        `INSERT INTO uploads (id, user_id, purpose, mime, size, file_id, wrapped_key, nonce_prefix,
           width, height, duration_ms, trip_id, name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        user.id,
        input.purpose,
        mime,
        input.size,
        f.fileId,
        f.wrappedKey,
        f.noncePrefix,
        input.width ?? null,
        input.height ?? null,
        input.durationMs ?? null,
        tripId,
        name,
        now,
        now,
      );
    reply.code(201);
    return uploadStatus(getUpload(s.db, id)!);
  });

  app.get('/api/uploads/:id', async (req): Promise<UploadStatus> => {
    const { user } = requireAuth(req);
    return uploadStatus(ownUpload(s, user.id, (req.params as { id: string }).id));
  });

  void app.register(async (pieces) => {
    // Pieces are raw bytes; a little room over a piece for nothing else.
    pieces.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: UPLOAD_CHUNK_BYTES + 64 * 1024 },
      (_req, body, done) => done(null, body),
    );
    pieces.put(
      '/api/uploads/:id',
      { bodyLimit: UPLOAD_CHUNK_BYTES + 64 * 1024 },
      async (req, reply): Promise<UploadStatus | (UploadStatus & ApiErrorBody)> => {
        const { user } = requireAuth(req);
        const u = ownUpload(s, user.id, (req.params as { id: string }).id);
        const { offset } = parse(uploadPieceQuerySchema, req.query);
        const bytes = req.body;
        if (!Buffer.isBuffer(bytes)) throw badRequest('Send the piece as raw bytes.');
        if (u.done_at !== null) return uploadStatus(u);
        if (offset !== u.received) {
          reply.code(409);
          return {
            ...uploadStatus(u),
            error: { code: 'conflict', message: `Send the piece starting at ${u.received}.` },
          };
        }
        const end = offset + bytes.length;
        const expected = Math.min(UPLOAD_CHUNK_BYTES, u.size - offset);
        if (bytes.length !== expected) {
          throw badRequest(
            end > u.size
              ? 'That’s more than the upload’s size.'
              : `Pieces are ${UPLOAD_CHUNK_BYTES} bytes, except the last.`,
          );
        }
        s.files.writePiece(piecesOf(u), offset, bytes);
        const now = s.now();
        const done = end === u.size;
        // Only move forward from where this piece started, in case two copies of it raced.
        tx(s.db, () => {
          const moved = s.db
            .prepare(
              `UPDATE uploads SET received = ?, updated_at = ?, done_at = ? WHERE id = ? AND received = ?`,
            )
            .run(end, now, done ? now : null, u.id, offset);
          if (done && moved.changes) {
            s.files.finishPieces(
              piecesOf(u),
              { kind: `upload-${u.purpose}`, mime: u.mime, size: u.size, createdBy: user.id },
              now,
            );
          }
        });
        return uploadStatus(getUpload(s.db, u.id)!);
      },
    );
  });
}
