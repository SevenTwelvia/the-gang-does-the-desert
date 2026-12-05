import type { FastifyReply, FastifyRequest } from 'fastify';
import { notFound } from '../http/errors';
import type { Services } from '../services';
import type { UserRow } from '../users/repo';
import { canSeeMessage, viewerFor } from './access';
import { getMessage } from './repo';

/**
 * Whether a stored file belongs to the chat, and if so whether this person may have it:
 * photos, videos, posters and voice notes go to people who can see their message (not once it's
 * unsent, removed or erased); custom emoji, stickers, house GIFs and link preview pictures to
 * anyone in the group. Null: not a chat file.
 */
export function chatFileAllowed(s: Services, user: UserRow, fileId: string): boolean | null {
  const link = s.db
    .prepare('SELECT message_id FROM message_files WHERE file_id = ?')
    .get(fileId) as { message_id: string } | undefined;
  if (link) {
    const m = getMessage(s.db, link.message_id);
    if (!m || m.deleted || m.erased_at || user.status !== 'active') return false;
    return canSeeMessage(viewerFor(s.db, user, s.now()), m);
  }
  const shared =
    s.db.prepare('SELECT 1 FROM chat_assets WHERE file_id = ?').get(fileId) ??
    s.db.prepare('SELECT 1 FROM link_previews WHERE image_file_id = ?').get(fileId);
  if (shared) return user.status === 'active';
  return null;
}

/** "bytes=0-99", "bytes=100-" or "bytes=-500" against a size; null when it can't be served. */
export function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start: number;
  let end: number;
  if (!m[1]) {
    const suffix = Number(m[2]);
    if (!suffix) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start > end || start >= size) return null;
  return { start, end };
}

/**
 * Sends a stored file with Range support (videos and voice notes seek): 206 with
 * content-range for a range, 416 for one past the end, otherwise the whole file, streamed.
 */
export function sendRanged(
  s: Services,
  req: FastifyRequest,
  reply: FastifyReply,
  fileId: string,
): FastifyReply {
  const row = s.files.row(fileId);
  if (!row) throw notFound();
  reply.header('accept-ranges', 'bytes');
  reply.header('cache-control', 'private, max-age=31536000, immutable');
  reply.type(row.mime);
  const header = req.headers.range;
  if (typeof header === 'string' && header) {
    const range = parseRange(header, row.size);
    if (!range) {
      reply.header('content-range', `bytes */${row.size}`);
      return reply.code(416).send();
    }
    const stream = s.files.stream(fileId, range.start, range.end);
    if (!stream) throw notFound();
    reply.code(206);
    reply.header('content-range', `bytes ${range.start}-${range.end}/${row.size}`);
    reply.header('content-length', String(range.end - range.start + 1));
    return reply.send(stream);
  }
  const stream = s.files.stream(fileId, 0, row.size - 1);
  if (!stream) throw notFound();
  reply.header('content-length', String(row.size));
  return reply.send(stream);
}
