import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  MEDIA_ZIP_PICK_MAX,
  dayLabel,
  daysBetween,
  mediaZipQuerySchema,
  zonedParts,
} from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { parseRange } from '../chat/files';
import { badRequest, forbidden, notFound, parse } from '../http/errors';
import type { Services } from '../services';
import { tz, type TripRow } from '../trips/repo';
import {
  canSeeItem,
  getMediaItem,
  mediaViewer,
  requireItem,
  requireTrip,
  visibleSql,
  type MediaRow,
} from './access';
import { HLS_MIME, masterPlaylist, variantPlaylist, type RenditionRow } from './hls';
import { originalStream } from './location';
import { chatOriginal } from './repo';
import { planZip, safeName, uniqueNames, zipStream, type ZipInput } from './zip';

// Downloads (design/briefs/MEDIA-BUILD.md "Viewing and downloading"): an item's original (the
// uploaded file with its own name, or a chat item's chat file), a video's HLS playlists (their
// files come from /api/files with Range), and zips of originals. Originals leave out where they
// were taken (location.ts: GPS blanked, nothing else changed). Anything the viewer can't see
// answers 404.

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'video/3gpp': '3gp',
  'video/x-msvideo': 'avi',
  'video/mp2t': 'ts',
};

/** "attachment" with the file's own name: plain ASCII for old browsers, UTF-8 for the rest. */
export function attachmentHeader(name: string): string {
  const clean = safeName(name, 150);
  const ascii = clean
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/["\\%]/g, '_')
    .trim();
  // Nothing readable left before the extension ("🌵.mov"): "download.mov".
  const fallback = !ascii || ascii.startsWith('.') ? `download${ascii}` : ascii;
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** The stored file an item downloads as its original, with its name. */
function originalOf(
  s: Services,
  row: MediaRow,
): { fileId: string; name: string; mime: string } | null {
  if (row.source === 'chat') {
    const c = chatOriginal(s.db, row);
    return c ? { fileId: c.fileId, name: c.name, mime: c.mime } : null;
  }
  if (!row.original_file_id || row.status === 'duplicate') return null;
  const ext = EXT[row.original_mime] ?? (row.type === 'video' ? 'mp4' : 'jpg');
  return {
    fileId: row.original_file_id,
    name: row.original_name || `${row.id}.${ext}`,
    mime: row.original_mime || 'application/octet-stream',
  };
}

/**
 * Sends a stored file as a download, with Range (a 10 GB original resumes): 206 for a range,
 * 416 past the end, otherwise the whole file, streamed.
 */
function sendDownload(
  s: Services,
  req: FastifyRequest,
  reply: FastifyReply,
  file: { fileId: string; name: string; mime: string },
): FastifyReply {
  const row = s.files.row(file.fileId);
  if (!row) throw notFound('We couldn’t find that photo or video.');
  reply.header('accept-ranges', 'bytes');
  reply.header('cache-control', 'private, no-cache');
  reply.header('content-disposition', attachmentHeader(file.name));
  reply.header('x-content-type-options', 'nosniff');
  // Downloaded, never shown in the page; only known photo and video types keep their type (an
  // SVG or HTML "photo" would be a plain download).
  reply.type(EXT[file.mime] ? file.mime : 'application/octet-stream');
  const header = req.headers.range;
  if (typeof header === 'string' && header) {
    const range = row.size > 0 ? parseRange(header, row.size) : null;
    if (!range) {
      reply.header('content-range', `bytes */${row.size}`);
      return reply.code(416).send();
    }
    const stream = originalStream(s, file.fileId, range.start, range.end);
    if (!stream) throw notFound();
    reply.code(206);
    reply.header('content-range', `bytes ${range.start}-${range.end}/${row.size}`);
    reply.header('content-length', String(range.end - range.start + 1));
    return reply.send(stream);
  }
  reply.header('content-length', String(row.size));
  if (!row.size) return reply.send('');
  const stream = originalStream(s, file.fileId, 0, row.size - 1);
  if (!stream) throw notFound();
  return reply.send(stream);
}

/** A day's folder in a zip, like the timeline: "Day 1 - Thu, Jan 27", or before or after. */
export function dayFolder(date: string, trip: Pick<TripRow, 'start_date' | 'end_date'>): string {
  if (date < trip.start_date) return `${dayLabel(date)} - before the trip`;
  if (date > trip.end_date) return `${dayLabel(date)} - after`;
  return `Day ${daysBetween(trip.start_date, date) + 1} - ${dayLabel(date)}`;
}

/** The zip's entries for these items (timeline order), with safe, unique names. */
export function zipEntries(
  s: Services,
  trip: TripRow,
  rows: MediaRow[],
): Array<ZipInput & { fileId: string }> {
  const zone = tz(trip);
  const tripFolder = safeName(trip.name, 80, 'Trip');
  // Everyone's nickname at once (a whole trip can be thousands of items from a few people).
  const nicks = new Map(
    (
      s.db.prepare('SELECT id, nickname FROM users').all() as { id: string; nickname: string }[]
    ).map((u) => [u.id, u.nickname]),
  );
  const picked = rows.flatMap((row) => {
    const original = originalOf(s, row);
    const file = original ? s.files.row(original.fileId) : undefined;
    if (!original || !file) return [];
    const at = zonedParts(row.taken_at, zone);
    const [year, month, day] = at.date.split('-').map(Number) as [number, number, number];
    const who = nicks.get(row.uploader_id) ?? '';
    const hhmm = `${String(at.hour).padStart(2, '0')}${String(at.minute).padStart(2, '0')}`;
    const name = safeName(
      `${hhmm} ${safeName(who, 40, 'Someone')} - ${safeName(original.name, 100)}`,
      150,
    );
    return [
      {
        name: `${tripFolder}/${safeName(dayFolder(at.date, trip), 60)}/${name}`,
        size: file.size,
        time: { year, month, day, hour: at.hour, minute: at.minute, second: at.second },
        fileId: original.fileId,
      },
    ];
  });
  const names = uniqueNames(picked.map((p) => p.name));
  return picked.map((p, i) => ({ ...p, name: names[i]! }));
}

export function registerMediaDownloadRoutes(app: FastifyInstance, s: Services): void {
  /** The original as uploaded (chat items: the chat's file), with its own name and Range. */
  app.get('/api/media/items/:id/original', async (req, reply) => {
    const v = mediaViewer(s, requireAuth(req).user);
    const { id } = req.params as { id: string };
    const row = requireItem(s, v, id, { trash: true });
    const original = originalOf(s, row);
    if (!original) throw notFound('We couldn’t find that photo or video.');
    return sendDownload(s, req, reply, original);
  });

  /** HLS: the master playlist, or one size's ("360.m3u8"). Chat videos have none (MP4). */
  app.get('/api/media/items/:id/hls/:file', async (req, reply) => {
    const v = mediaViewer(s, requireAuth(req).user);
    const { id, file } = req.params as { id: string; file: string };
    // In the trash too (the uploader and admins can still play it there, as its files allow).
    const row = requireItem(s, v, id, { trash: true });
    if (row.status !== 'ready' || row.type !== 'video') throw notFound();
    const rows = s.db
      .prepare('SELECT * FROM media_renditions WHERE media_id = ? ORDER BY label')
      .all(row.id) as RenditionRow[];
    if (!rows.length) throw notFound();
    let body: string;
    if (file === 'master.m3u8') body = masterPlaylist(row.id, rows);
    else {
      const label = /^(\d{3,4})\.m3u8$/.exec(file)?.[1];
      const r = label ? rows.find((x) => String(x.label) === label) : undefined;
      if (!r) throw notFound();
      body = variantPlaylist(r);
    }
    // Who may see it can change (hidden, deleted): asked again each time.
    reply.header('cache-control', 'private, no-cache');
    reply.type(HLS_MIME);
    return body;
  });

  /**
   * A zip of originals: the chosen items (each must be one the viewer can see), or every one
   * they can see in the trip. Streamed, with its length up front.
   */
  app.get('/api/media/zip', async (req, reply) => {
    const v = mediaViewer(s, requireAuth(req).user);
    const q = parse(mediaZipQuerySchema, req.query);
    const trip = requireTrip(s, v, q.trip);
    let rows: MediaRow[];
    if (q.ids.length) {
      const ids = [...new Set(q.ids)];
      if (ids.length > MEDIA_ZIP_PICK_MAX) {
        throw badRequest(
          v.admin
            ? `Pick up to ${MEDIA_ZIP_PICK_MAX} at a time, or download the whole trip.`
            : `Pick up to ${MEDIA_ZIP_PICK_MAX} at a time.`,
        );
      }
      rows = ids.map((id) => {
        const row = getMediaItem(s, id);
        if (!row || row.trip_id !== trip.id || !canSeeItem(s, v, row)) {
          throw notFound('We couldn’t find that photo or video.');
        }
        return row;
      });
      rows.sort((a, b) => a.taken_at - b.taken_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    } else {
      if (!v.admin) throw forbidden('Only admins can download the whole trip.');
      const vis = visibleSql(v);
      rows = s.db
        .prepare(
          `SELECT m.* FROM media_items m WHERE m.trip_id = ? AND ${vis.sql}
           ORDER BY m.taken_at, m.id`,
        )
        .all(trip.id, ...vis.params) as MediaRow[];
    }
    const entries = zipEntries(s, trip, rows);
    const plan = planZip(entries);
    const stream = zipStream(plan, (i) => {
      const e = entries[i]!;
      return originalStream(s, e.fileId, 0, e.size - 1);
    });
    reply.header('content-length', String(plan.total));
    reply.header('cache-control', 'private, no-store');
    reply.header('content-disposition', attachmentHeader(`${safeName(trip.name, 80, 'Trip')}.zip`));
    reply.type('application/zip');
    return reply.send(stream);
  });
}
