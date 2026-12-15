import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  BEST_OF_MAX,
  MEDIA_TRASH_DAYS,
  TAGS_PER_ITEM_MAX,
  cleanHashtags,
  createMediaSchema,
  editMediaSchema,
  mediaCheckSchema,
  mediaCommentSchema,
  mediaFavoriteSchema,
  mediaHiddenSchema,
  mediaKindOf,
  mediaQuerySchema,
  mediaTagSchema,
  reactSchema,
  resolveTakedownSchema,
  shareMediaSchema,
  takedownSchema,
  type ChatMessage,
  type MediaBadge,
  type MediaCheckResult,
  type MediaItem,
  type MediaTile,
  type MediaTimeline,
  type PersonLite,
} from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { chatViewer, requirePost } from '../chat/access';
import { toMessage } from '../chat/repo';
import { sendMessage } from '../chat/send';
import { tx } from '../db';
import {
  HttpError,
  badRequest,
  conflict,
  forbidden,
  notFound,
  parse,
  tooMany,
} from '../http/errors';
import { prizeItemsChanged } from '../prizes/events';
import type { Services } from '../services';
import {
  canSeeTrip,
  currentTrip,
  dates,
  fallbackCover,
  getTrip,
  pickCurrentTrip,
  toLite,
  visibleTrips,
  type TripRow,
} from '../trips/repo';
import { getUser, type UserRow } from '../users/repo';
import { getUpload } from '../uploads/repo';
import { newId } from '../util/crypto';
import {
  canManage,
  canSeeItem,
  canSeeTripMedia,
  canUploadTo,
  getMediaItem,
  mediaViewer,
  ownPendingSql,
  requireItem,
  requireTrip,
  visibleSql,
  type MediaRow,
  type MediaViewer,
} from './access';
import { manyMediaRefsChanged, mediaRefsChanged } from './chatLink';
import { mediaChanged } from './events';
import { MEDIA_PHOTOS_JOB, MEDIA_VIDEOS_JOB } from './jobs';
import {
  notifyComment,
  notifyPendingTags,
  notifyTagged,
  notifyTakedown,
  notifyTakedownDone,
} from './notify';
import {
  bestOfRows,
  eraseMediaItems,
  inUseOf,
  peopleById,
  readyCounts,
  toItem,
  toTiles,
} from './repo';
import { indexMedia } from './search';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Reactions one person may leave on one item (as in the chat). */
const REACTIONS_PER_PERSON = 20;
const COMMENTS_PER_MINUTE = 20;
const TAKEDOWNS_PER_HOUR = 20;
/** Tagging others tells them (a push each), so one person can't flood someone. */
const TAGS_PER_MINUTE = 60;
/** Favorites, reactions and caption or hashtag edits: each one refreshes every open app. */
const EDITS_PER_MINUTE = 120;
/** Best of on the timeline and Home: its first few. */
const BEST_OF_PREVIEW = 4;
/** Capture times from the phone (File.lastModified) before this are ignored. */
const EARLIEST_TAKEN = Date.UTC(2000, 0, 1);

const ITEM_GONE = 'We couldn’t find that photo or video.';
/**
 * The upload to save is gone (thrown away after a day, or never this person's). Marked with the
 * `uploadId` field so the web queue can tell it from a missing trip and upload the file again.
 */
const uploadNotFound = () =>
  new HttpError(404, 'not_found', 'We couldn’t find that upload.', { field: 'uploadId' });

/** Media's view of the signed-in person (still in the group). */
export function viewerOf(s: Services, req: FastifyRequest): MediaViewer {
  return mediaViewer(s, requireAuth(req).user);
}

const idParam = (req: FastifyRequest) => (req.params as { id: string }).id;

/** Ready items others added since the viewer last opened Media, on trips they can see. */
export function mediaBadge(s: Services, v: MediaViewer): MediaBadge {
  const member = s.db
    .prepare('SELECT seen_at FROM media_members WHERE user_id = ?')
    .get(v.user.id) as { seen_at: number } | undefined;
  // Never before they joined: a row made by the daily digest has seen_at 0 until Media opens.
  const since = Math.max(member?.seen_at ?? 0, v.user.created_at);
  const vis = visibleSql(v, 'm');
  const row = s.db
    .prepare(
      `SELECT count(*) AS n FROM media_items m WHERE ${vis.sql} AND m.uploader_id != ?
         AND m.ready_at > ?`,
    )
    .get(...vis.params, v.user.id, since) as { n: number };
  return { count: row.n };
}

/** Everyone who can see a trip (and so can be tagged in its Media), nickname order. */
export function taggablePeople(s: Services, trip: TripRow): UserRow[] {
  const now = s.now();
  const rows = s.db
    .prepare("SELECT * FROM users WHERE status = 'active' ORDER BY nickname COLLATE NOCASE")
    .all() as UserRow[];
  return rows.filter((u) => canSeeTrip(s.db, u, trip, now));
}

/** The trip Media opens on: the one asked for, else the current trip (if the viewer sees it). */
function tripFor(s: Services, v: MediaViewer, tripId: string | undefined): TripRow {
  if (tripId) return requireTrip(s, v, tripId);
  const current = currentTrip(s.db, v.now);
  const trip =
    current && canSeeTrip(s.db, v.user, current, v.now)
      ? current
      : pickCurrentTrip(visibleTrips(s.db, v.user, v.now), v.now);
  if (!trip) throw notFound('There’s no trip yet.');
  return requireTrip(s, v, trip.id);
}

const byNickname = (a: PersonLite, b: PersonLite) =>
  a.nickname.localeCompare(b.nickname, 'en', { sensitivity: 'base' });

/** One trip's Media: the timeline, Best of, filters and totals. */
export function timeline(s: Services, v: MediaViewer, trip: TripRow): MediaTimeline {
  const { db } = s;
  const vis = visibleSql(v, 'm');
  const own = ownPendingSql(v, 'm');
  const rows = db
    .prepare(
      `SELECT m.* FROM media_items m WHERE m.trip_id = ? AND (${vis.sql} OR ${own.sql})
       ORDER BY m.taken_at, m.id`,
    )
    .all(trip.id, ...vis.params, ...own.params) as MediaRow[];
  const items = toTiles(s, v, rows);
  const ready = items.filter((i) => i.status === 'ready');
  const best = bestOfRows(s, v, trip.id);
  const byId = new Map(items.map((i) => [i.id, i]));
  const counts = readyCounts(s, v);

  const hashtagCounts = new Map<string, number>();
  for (const i of ready)
    for (const h of i.hashtags) hashtagCounts.set(h, (hashtagCounts.get(h) ?? 0) + 1);
  const users = peopleById(db);
  const people = (ids: Iterable<string>) =>
    [...new Set(ids)]
      .map((id) => users.get(id))
      .filter((u): u is UserRow => !!u)
      .map(toLite)
      .sort(byNickname);
  const trash = db
    .prepare(`SELECT count(*) AS n FROM media_items m WHERE m.trip_id = ? AND ${trashSql(v)}`)
    .get(trip.id, ...trashParams(v)) as { n: number };
  const readyRows = rows.filter((r) => r.status === 'ready');
  return {
    trip: { id: trip.id, name: trip.name, ...dates(trip) },
    trips: visibleTrips(db, v.user, v.now)
      .filter((t) => v.member || v.tripIds.has(t.id))
      .map((t) => ({
        id: t.id,
        name: t.name,
        startDate: t.start_date,
        endDate: t.end_date,
        count: counts.get(t.id) ?? 0,
      })),
    items,
    bestOf: {
      count: best.length,
      preview: best
        .slice(0, BEST_OF_PREVIEW)
        .map((r) => byId.get(r.id)!)
        .filter(Boolean),
    },
    hashtags: [...hashtagCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([tag, count]) => ({ tag, count })),
    uploaders: people(ready.map((i) => i.uploader.id)),
    tagged: people(ready.flatMap((i) => i.tagged)),
    taggable: taggablePeople(s, trip).map(toLite),
    canUpload: canUploadTo(s, v, trip),
    totals: {
      photos: ready.filter((i) => i.type === 'photo').length,
      videos: ready.filter((i) => i.type === 'video').length,
      originalBytes: readyRows.reduce((n, r) => n + r.original_size, 0),
    },
    trashCount: trash.n,
  };
}

/**
 * Items in the trash ("Recently deleted") a viewer sees (alias `m`): admins only, everyone's
 * ready ones and their own (someone else's processing or failed item isn't shown, as before it
 * was deleted); a chat item only while its message is there. Params: trashParams.
 */
function trashSql(v: MediaViewer): string {
  if (!v.admin) return '0';
  return `m.deleted_at IS NOT NULL
    AND (m.uploader_id = ? OR m.status = 'ready')
    AND (m.source = 'upload' OR EXISTS (SELECT 1 FROM messages x WHERE x.id = m.message_id
      AND x.deleted IS NULL AND x.erased_at IS NULL))`;
}
const trashParams = (v: MediaViewer) => (v.admin ? [v.user.id] : []);

/** Home's Media for the current trip: how many the viewer sees, and the top of Best of. */
export function homeMedia(s: Services, user: UserRow, trip: TripRow | undefined) {
  if (!trip || user.status !== 'active') return null;
  const v = mediaViewer(s, user);
  if (!(v.member || v.tripIds.has(trip.id))) return null;
  return {
    tripId: trip.id,
    count: readyCounts(s, v).get(trip.id) ?? 0,
    bestOf: toTiles(s, v, bestOfRows(s, v, trip.id, BEST_OF_PREVIEW)),
  };
}

/** Ready items someone uploaded that the viewer can see ("48 uploads" on their profile). */
export function uploadsBy(s: Services, viewer: UserRow, personId: string): number {
  if (viewer.status !== 'active') return 0;
  const v = mediaViewer(s, viewer);
  const vis = visibleSql(v, 'm');
  return (
    s.db
      .prepare(`SELECT count(*) AS n FROM media_items m WHERE ${vis.sql} AND m.uploader_id = ?`)
      .get(...vis.params, personId) as { n: number }
  ).n;
}

/** The item's trip still has a cover of its own, or shows this one as its fallback. */
function coverMaybeChanged(s: Services, tripId: string, before: string | null): void {
  const after = fallbackCover(s.db, tripId)?.mediaId ?? null;
  if (after !== before) s.hub.broadcast({ type: 'trips-changed' });
}

const fallbackId = (s: Services, tripId: string) => {
  const trip = getTrip(s.db, tripId);
  return trip && !trip.cover_file_id ? (fallbackCover(s.db, tripId)?.mediaId ?? null) : null;
};

export function registerMediaRoutes(app: FastifyInstance, s: Services): void {
  const item = (v: MediaViewer, id: string): MediaItem => {
    const row = getMediaItem(s, id);
    if (!row) throw notFound(ITEM_GONE);
    return toItem(s, v, row);
  };
  /** Something about an item changed: open apps refetch, and chat messages showing it update. */
  const changed = (row: MediaRow, opts: { refs?: boolean; cover?: string | null } = {}) => {
    mediaChanged(s, row.trip_id);
    if (opts.refs) {
      mediaRefsChanged(s, row.id, row.message_id);
      // Prizes shows it too (as a nominee or evidence): open Prizes screens catch up.
      prizeItemsChanged(s, { mediaIds: [row.id] });
    }
    if (opts.cover !== undefined) coverMaybeChanged(s, row.trip_id, opts.cover);
  };
  /** Items the viewer can act on: ready, visible, not in the trash. */
  const liveItem = (v: MediaViewer, id: string): MediaRow => {
    const row = requireItem(s, v, id);
    if (row.status !== 'ready') throw conflict('It’s still processing. Try again in a moment.');
    return row;
  };
  /** Favorites, reactions and edits share a per-person limit (each refreshes every open app). */
  const editLimit = (v: MediaViewer) => {
    if (s.limits.hit(`media-edit:${v.user.id}`, MINUTE) > EDITS_PER_MINUTE) {
      throw tooMany('That’s a lot of changes at once. Try again in a minute.');
    }
  };
  const manageItem = (v: MediaViewer, id: string, opts: { trash?: boolean } = {}): MediaRow => {
    const row = requireItem(s, v, id, opts);
    if (!canManage(v, row)) throw forbidden('Only the uploader or an admin can do that.');
    return row;
  };

  // ---- Lists ----

  app.get('/api/media', async (req): Promise<MediaTimeline> => {
    const v = viewerOf(s, req);
    const { trip } = parse(mediaQuerySchema, req.query);
    return timeline(s, v, tripFor(s, v, trip));
  });

  app.get('/api/media/best', async (req): Promise<{ items: MediaTile[] }> => {
    const v = viewerOf(s, req);
    const { trip } = parse(mediaQuerySchema, req.query);
    const t = tripFor(s, v, trip);
    return { items: toTiles(s, v, bestOfRows(s, v, t.id, BEST_OF_MAX)) };
  });

  app.get('/api/media/trash', async (req): Promise<{ items: MediaTile[] }> => {
    const v = viewerOf(s, req);
    if (!v.admin) throw forbidden('Only admins can open Recently deleted.');
    const { trip } = parse(mediaQuerySchema, req.query);
    const t = tripFor(s, v, trip);
    const rows = s.db
      .prepare(
        `SELECT m.* FROM media_items m WHERE m.trip_id = ? AND ${trashSql(v)}
         ORDER BY m.deleted_at DESC, m.id`,
      )
      .all(t.id, ...trashParams(v)) as MediaRow[];
    return { items: toTiles(s, v, rows) };
  });

  app.get('/api/media/badge', async (req): Promise<MediaBadge> => mediaBadge(s, viewerOf(s, req)));

  app.post('/api/media/seen', async (req): Promise<MediaBadge> => {
    const v = viewerOf(s, req);
    s.db
      .prepare(
        `INSERT INTO media_members (user_id, seen_at) VALUES (?, ?)
         ON CONFLICT (user_id) DO UPDATE SET seen_at = excluded.seen_at`,
      )
      .run(v.user.id, s.now());
    return { count: 0 };
  });

  /** Which of these files (by SHA-256) are already in the trip, and who uploaded them. */
  app.post('/api/media/check', async (req): Promise<MediaCheckResult> => {
    const v = viewerOf(s, req);
    const input = parse(mediaCheckSchema, req.body);
    const trip = requireTrip(s, v, input.tripId);
    const rows = s.db
      .prepare(
        `SELECT m.id, m.sha256, m.uploader_id FROM media_items m
         WHERE m.trip_id = ? AND m.deleted_at IS NULL AND m.status IN ('ready', 'processing')
           AND m.sha256 IN (SELECT value FROM json_each(?))
         ORDER BY m.created_at`,
      )
      .all(trip.id, JSON.stringify([...new Set(input.hashes)])) as {
      id: string;
      sha256: string;
      uploader_id: string;
    }[];
    const users = peopleById(s.db);
    const seen = new Set<string>();
    const duplicates: MediaCheckResult['duplicates'] = [];
    for (const r of rows) {
      if (seen.has(r.sha256)) continue;
      const row = getMediaItem(s, r.id)!;
      // Someone else's item still processing (or hidden from this person) isn't named.
      if (!canSeeItem(s, v, row) && row.uploader_id !== v.user.id) continue;
      const u = users.get(r.uploader_id);
      if (!u) continue;
      seen.add(r.sha256);
      duplicates.push({ sha256: r.sha256, mediaId: r.id, uploader: toLite(u) });
    }
    return { duplicates };
  });

  // ---- Adding ----

  /** A finished Media upload becomes an item (one per upload; asking again returns it). */
  app.post('/api/media', async (req, reply): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const input = parse(createMediaSchema, req.body);
    const trip = requireTrip(s, v, input.tripId);
    if (!canUploadTo(s, v, trip)) throw forbidden('You can’t add to this trip’s Media.');
    const me = v.user.id;
    const existing = s.db
      .prepare('SELECT * FROM media_items WHERE upload_id = ?')
      .get(input.uploadId) as MediaRow | undefined;
    if (existing) {
      if (existing.uploader_id !== me) throw uploadNotFound();
      return toItem(s, v, existing);
    }
    const upload = getUpload(s.db, input.uploadId);
    if (!upload || upload.user_id !== me) throw uploadNotFound();
    if (upload.purpose !== 'media') throw badRequest('That upload isn’t for Media.', 'uploadId');
    if (upload.trip_id !== trip.id) {
      throw badRequest('That upload is for another trip.', 'uploadId');
    }
    if (upload.done_at === null) throw conflict('That upload isn’t finished yet.');
    if (upload.used_at !== null) throw badRequest('That upload is already used.', 'uploadId');
    const type = mediaKindOf({ type: upload.mime, name: upload.name ?? '' });
    if (!type) throw badRequest('That isn’t a photo or video Media takes.', 'uploadId');
    const now = s.now();
    const hinted =
      input.lastModified !== undefined &&
      input.lastModified >= EARLIEST_TAKEN &&
      input.lastModified <= now;
    // Only people who can see the trip can be tagged; anyone else is left out.
    const taggable = new Set(taggablePeople(s, trip).map((u) => u.id));
    const tags = [...new Set(input.tags)].filter((id) => taggable.has(id));
    const hashtags = cleanHashtags(input.hashtags);
    const id = newId();
    const made = tx(s.db, () => {
      const again = s.db.prepare('SELECT * FROM media_items WHERE upload_id = ?').get(upload.id) as
        MediaRow | undefined;
      if (again) return again;
      s.db
        .prepare(
          `INSERT INTO media_items (id, trip_id, uploader_id, type, source, upload_id, status,
             original_file_id, original_name, original_mime, original_size, width, height,
             duration_ms, taken_at, taken_source, client_modified_at, caption, created_at,
             updated_at)
           VALUES (?, ?, ?, ?, 'upload', ?, 'processing', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          trip.id,
          me,
          type,
          upload.id,
          upload.file_id,
          upload.name ?? '',
          upload.mime,
          upload.size,
          upload.width,
          upload.height,
          upload.duration_ms,
          hinted ? input.lastModified! : now,
          hinted ? 'file' : 'upload',
          input.lastModified ?? null,
          input.caption,
          now,
          now,
        );
      s.db
        .prepare(
          "INSERT INTO media_files (file_id, media_id, role, owned) VALUES (?, ?, 'original', 1)",
        )
        .run(upload.file_id, id);
      const addTag = s.db.prepare(
        'INSERT OR IGNORE INTO media_tags (media_id, user_id, tagged_by, created_at) VALUES (?, ?, ?, ?)',
      );
      for (const t of tags.slice(0, TAGS_PER_ITEM_MAX)) addTag.run(id, t, me, now);
      const addHashtag = s.db.prepare(
        'INSERT OR IGNORE INTO media_hashtags (media_id, tag) VALUES (?, ?)',
      );
      for (const h of hashtags) addHashtag.run(id, h);
      s.db.prepare('UPDATE uploads SET used_at = ? WHERE id = ?').run(now, upload.id);
      return null;
    });
    if (made) return toItem(s, v, made);
    // Photos (quick) and videos (long) each have their own job. People tagged hear about it
    // once it's ready.
    s.jobs.kick(type === 'photo' ? MEDIA_PHOTOS_JOB : MEDIA_VIDEOS_JOB);
    const row = getMediaItem(s, id)!;
    changed(row);
    reply.code(201);
    return toItem(s, v, row);
  });

  // ---- One item ----

  app.get('/api/media/items/:id', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const trash = (req.query as { trash?: string }).trash === '1';
    return toItem(s, v, requireItem(s, v, idParam(req), { trash }));
  });

  app.patch('/api/media/items/:id', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const row = manageItem(v, idParam(req));
    const input = parse(editMediaSchema, req.body);
    editLimit(v);
    tx(s.db, () => {
      if (input.caption !== undefined) {
        s.db.prepare('UPDATE media_items SET caption = ? WHERE id = ?').run(input.caption, row.id);
      }
      if (input.hashtags !== undefined) {
        s.db.prepare('DELETE FROM media_hashtags WHERE media_id = ?').run(row.id);
        const add = s.db.prepare(
          'INSERT OR IGNORE INTO media_hashtags (media_id, tag) VALUES (?, ?)',
        );
        for (const h of cleanHashtags(input.hashtags)) add.run(row.id, h);
      }
      s.db.prepare('UPDATE media_items SET updated_at = ? WHERE id = ?').run(s.now(), row.id);
      indexMedia(s.db, row.id);
    });
    changed(row, { refs: input.caption !== undefined });
    return item(v, row.id);
  });

  app.put('/api/media/items/:id/tags', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const row = liveItem(v, idParam(req));
    const { userId, on } = parse(mediaTagSchema, req.body);
    const has = s.db
      .prepare('SELECT 1 FROM media_tags WHERE media_id = ? AND user_id = ?')
      .get(row.id, userId);
    if (on === !!has) return item(v, row.id);
    if (on && userId !== v.user.id) {
      if (s.limits.hit(`media-tag:${v.user.id}`, MINUTE) > TAGS_PER_MINUTE) {
        throw tooMany('That’s a lot of tagging. Try again in a minute.');
      }
    }
    if (on) {
      const person = getUser(s.db, userId);
      const trip = getTrip(s.db, row.trip_id)!;
      if (!person || person.status !== 'active' || !canSeeTrip(s.db, person, trip, v.now)) {
        throw notFound('We couldn’t find that person on this trip.');
      }
      const count = s.db
        .prepare('SELECT count(*) AS n FROM media_tags WHERE media_id = ?')
        .get(row.id) as { n: number };
      if (count.n >= TAGS_PER_ITEM_MAX) throw badRequest('That’s as many people as one can hold.');
    } else if (userId !== v.user.id && !canManage(v, row)) {
      throw forbidden('Only the person tagged, the uploader or an admin can remove a tag.');
    }
    tx(s.db, () => {
      if (on) {
        s.db
          .prepare(
            'INSERT OR IGNORE INTO media_tags (media_id, user_id, tagged_by, created_at) VALUES (?, ?, ?, ?)',
          )
          .run(row.id, userId, v.user.id, s.now());
      } else {
        s.db
          .prepare('DELETE FROM media_tags WHERE media_id = ? AND user_id = ?')
          .run(row.id, userId);
      }
      indexMedia(s.db, row.id);
    });
    if (on) notifyTagged(s, row, userId, v.user.id);
    changed(row);
    return item(v, row.id);
  });

  app.put('/api/media/items/:id/favorite', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const row = liveItem(v, idParam(req));
    const { on } = parse(mediaFavoriteSchema, req.body);
    editLimit(v);
    const before = fallbackId(s, row.trip_id);
    const res = on
      ? s.db
          .prepare(
            'INSERT OR IGNORE INTO media_favorites (media_id, user_id, created_at) VALUES (?, ?, ?)',
          )
          .run(row.id, v.user.id, s.now())
      : s.db
          .prepare('DELETE FROM media_favorites WHERE media_id = ? AND user_id = ?')
          .run(row.id, v.user.id);
    if (res.changes) {
      // Best of, and a trip without a cover of its own shows its most-favorited photo.
      const trip = getTrip(s.db, row.trip_id);
      changed(row, trip && !trip.cover_file_id ? { cover: before } : {});
    }
    return item(v, row.id);
  });

  app.put('/api/media/items/:id/reactions', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const row = liveItem(v, idParam(req));
    const { emoji, on } = parse(reactSchema, req.body);
    const has = s.db
      .prepare('SELECT 1 FROM media_reactions WHERE media_id = ? AND user_id = ? AND emoji = ?')
      .get(row.id, v.user.id, emoji);
    if (on === !!has) return item(v, row.id);
    editLimit(v);
    if (on) {
      const count = s.db
        .prepare('SELECT count(*) AS n FROM media_reactions WHERE media_id = ? AND user_id = ?')
        .get(row.id, v.user.id) as { n: number };
      if (count.n >= REACTIONS_PER_PERSON) throw tooMany('That’s plenty of reactions.');
      s.db
        .prepare(
          'INSERT INTO media_reactions (media_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)',
        )
        .run(row.id, v.user.id, emoji, s.now());
    } else {
      s.db
        .prepare('DELETE FROM media_reactions WHERE media_id = ? AND user_id = ? AND emoji = ?')
        .run(row.id, v.user.id, emoji);
    }
    changed(row);
    return item(v, row.id);
  });

  // ---- Comments ----

  app.post('/api/media/items/:id/comments', async (req, reply): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const row = liveItem(v, idParam(req));
    const { body } = parse(mediaCommentSchema, req.body);
    if (s.limits.hit(`media-comment:${v.user.id}`, MINUTE) > COMMENTS_PER_MINUTE) {
      throw tooMany('That’s a lot of comments at once. Try again in a minute.');
    }
    s.db
      .prepare(
        'INSERT INTO media_comments (id, media_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(newId(), row.id, v.user.id, body, s.now());
    notifyComment(s, row, v.user, body);
    changed(row);
    reply.code(201);
    return item(v, row.id);
  });

  /** A comment on an item the viewer can see, that they may delete or restore. */
  const ownComment = (v: MediaViewer, id: string) => {
    const c = s.db.prepare('SELECT * FROM media_comments WHERE id = ?').get(id) as
      { id: string; media_id: string; author_id: string; deleted_at: number | null } | undefined;
    if (!c) throw notFound('We couldn’t find that comment.');
    const row = requireItem(s, v, c.media_id);
    if (c.author_id !== v.user.id && !canManage(v, row)) {
      throw forbidden('Only the writer, the uploader or an admin can delete a comment.');
    }
    return { c, row };
  };

  app.delete('/api/media/comments/:id', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const { c, row } = ownComment(v, idParam(req));
    if (c.deleted_at === null) {
      s.db
        .prepare('UPDATE media_comments SET deleted_at = ?, deleted_by = ? WHERE id = ?')
        .run(s.now(), v.user.id, c.id);
      changed(row);
    }
    return item(v, row.id);
  });

  app.post('/api/media/comments/:id/restore', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const { c, row } = ownComment(v, idParam(req));
    if (c.deleted_at !== null) {
      s.db
        .prepare('UPDATE media_comments SET deleted_at = NULL, deleted_by = NULL WHERE id = ?')
        .run(c.id);
      changed(row);
    }
    return item(v, row.id);
  });

  // ---- Hide, delete, restore ----

  /** Resolves every open take-down request on an item, telling each requester. */
  const resolveTakedowns = (row: MediaRow, outcome: 'hidden' | 'deleted', by: UserRow) => {
    const open = s.db
      .prepare(
        `UPDATE media_takedowns SET resolved_at = ?, resolved_by = ?, outcome = ?
         WHERE media_id = ? AND resolved_at IS NULL RETURNING requester_id`,
      )
      .all(s.now(), by.id, outcome, row.id) as { requester_id: string }[];
    return () => {
      for (const t of open) notifyTakedownDone(s, row, t.requester_id, outcome, by);
    };
  };

  app.put('/api/media/items/:id/hidden', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const row = manageItem(v, idParam(req));
    const { hidden } = parse(mediaHiddenSchema, req.body);
    if (hidden === (row.hidden_at !== null)) return item(v, row.id);
    const now = s.now();
    const before = fallbackId(s, row.trip_id);
    let tell = () => undefined as void;
    let coverCleared = false;
    tx(s.db, () => {
      s.db
        .prepare('UPDATE media_items SET hidden_at = ?, hidden_by = ?, updated_at = ? WHERE id = ?')
        .run(hidden ? now : null, hidden ? v.user.id : null, now, row.id);
      if (hidden) {
        tell = resolveTakedowns(row, 'hidden', v.user);
        // A hidden photo can't stay the trip's cover (everyone sees covers): the trip goes back
        // to its fallback.
        const cover = s.db
          .prepare(
            'UPDATE trips SET cover_media_id = NULL, cover_file_id = NULL, accent = NULL, updated_at = ? WHERE cover_media_id = ?',
          )
          .run(now, row.id);
        if (cover.changes) {
          coverCleared = true;
          s.db
            .prepare(
              'INSERT INTO trip_edits (id, trip_id, actor_id, changes, created_at) VALUES (?, ?, ?, ?, ?)',
            )
            .run(
              newId(),
              row.trip_id,
              v.user.id,
              JSON.stringify([
                { field: 'Cover', from: 'photo from Media', to: 'none (it was hidden)' },
              ]),
              now,
            );
        }
      }
    });
    tell();
    changed(row, { refs: true, cover: before });
    if (coverCleared) s.hub.broadcast({ type: 'trips-changed' });
    // People tagged while it was hidden from them hear about it now.
    if (!hidden) notifyPendingTags(s, row.id);
    return item(v, row.id);
  });

  app.delete('/api/media/items/:id', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const id = idParam(req);
    const existing = getMediaItem(s, id);
    if (existing?.deleted_at != null && canManage(v, existing)) {
      // Deleting again answers the same (only admins can still open it in the trash).
      if (v.admin) return toItem(s, v, requireItem(s, v, id, { trash: true }));
      if (!canSeeTripMedia(v, existing.trip_id)) throw notFound(ITEM_GONE);
      return toItem(s, v, existing);
    }
    const row = manageItem(v, id);
    const inUse = inUseOf(s.db, row.id);
    if (inUse.includes('Trip cover')) {
      throw new HttpError(
        409,
        'conflict',
        'Used as the trip cover · change the cover before deleting',
      );
    }
    if (inUse.includes('Prize nominee') || inUse.includes('Prize evidence')) {
      throw new HttpError(
        409,
        'conflict',
        'Used as prize evidence · remove it there before deleting',
      );
    }
    const now = s.now();
    const before = fallbackId(s, row.trip_id);
    let tell = () => undefined as void;
    tx(s.db, () => {
      s.db
        .prepare(
          'UPDATE media_items SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ?',
        )
        .run(now, v.user.id, now, row.id);
      s.db.prepare('DELETE FROM media_search WHERE media_id = ?').run(row.id);
      tell = resolveTakedowns(row, 'deleted', v.user);
    });
    tell();
    changed(row, { refs: true, cover: before });
    return toItem(s, v, getMediaItem(s, row.id)!);
  });

  app.post('/api/media/items/:id/restore', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const row = manageItem(v, idParam(req), { trash: true });
    if (row.deleted_at === null) return item(v, row.id);
    if (row.deleted_at + MEDIA_TRASH_DAYS * DAY <= s.now()) {
      throw conflict('That was erased after 30 days in the trash.');
    }
    const before = fallbackId(s, row.trip_id);
    tx(s.db, () => {
      s.db
        .prepare(
          'UPDATE media_items SET deleted_at = NULL, deleted_by = NULL, updated_at = ? WHERE id = ?',
        )
        .run(s.now(), row.id);
      indexMedia(s.db, row.id);
    });
    changed(row, { refs: true, cover: before });
    // People tagged while it was in the trash hear about it now.
    notifyPendingTags(s, row.id);
    // Deleted while still processing: the job skipped it, so it carries on now.
    if (row.status === 'processing') {
      s.jobs.kick(
        row.type === 'video' && row.source === 'upload' ? MEDIA_VIDEOS_JOB : MEDIA_PHOTOS_JOB,
      );
    }
    return item(v, row.id);
  });

  /**
   * Admins erase items in the trash now, without waiting out the 30 days: one, or every one of a
   * trip's ("Erase all"). Erased for good, with their own files.
   */
  const erase = (rows: MediaRow[]): void => {
    if (!rows.length) return;
    const before = new Map(rows.map((r) => [r.trip_id, fallbackId(s, r.trip_id)]));
    eraseMediaItems(
      s,
      rows.map((r) => r.id),
    );
    manyMediaRefsChanged(
      s,
      rows.map((r) => ({ id: r.id, message_id: r.message_id })),
    );
    prizeItemsChanged(s, { mediaIds: rows.map((r) => r.id) });
    for (const [tripId, cover] of before) {
      mediaChanged(s, tripId);
      coverMaybeChanged(s, tripId, cover);
    }
  };

  app.post('/api/media/items/:id/erase', async (req): Promise<{ erased: string[] }> => {
    const v = viewerOf(s, req);
    if (!v.admin) throw forbidden('Only admins can erase things for good.');
    const row = requireItem(s, v, idParam(req), { trash: true });
    if (row.deleted_at === null) throw conflict('Delete it first, then erase it.');
    erase([row]);
    return { erased: [row.id] };
  });

  app.post('/api/media/trash/erase', async (req): Promise<{ erased: string[] }> => {
    const v = viewerOf(s, req);
    if (!v.admin) throw forbidden('Only admins can erase things for good.');
    const { trip } = parse(mediaQuerySchema, req.query);
    const t = tripFor(s, v, trip);
    const rows = s.db
      .prepare(`SELECT m.* FROM media_items m WHERE m.trip_id = ? AND ${trashSql(v)}`)
      .all(t.id, ...trashParams(v)) as MediaRow[];
    erase(rows);
    return { erased: rows.map((r) => r.id) };
  });

  // ---- Take-down requests (private: the requester, the uploader and admins) ----

  app.post('/api/media/items/:id/takedown', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    const row = liveItem(v, idParam(req));
    if (row.uploader_id === v.user.id) {
      throw forbidden('It’s yours: hide or delete it instead.');
    }
    const { reason } = parse(takedownSchema, req.body);
    const open = s.db
      .prepare(
        'SELECT 1 FROM media_takedowns WHERE media_id = ? AND requester_id = ? AND resolved_at IS NULL',
      )
      .get(row.id, v.user.id);
    if (open) return item(v, row.id);
    if (s.limits.hit(`media-takedown:${v.user.id}`, HOUR) > TAKEDOWNS_PER_HOUR) {
      throw tooMany('That’s a lot of requests. Try again later.');
    }
    s.db
      .prepare(
        'INSERT INTO media_takedowns (id, media_id, requester_id, reason, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(newId(), row.id, v.user.id, reason, s.now());
    notifyTakedown(s, row, v.user, reason);
    changed(row);
    return item(v, row.id);
  });

  app.post('/api/media/takedowns/:id/resolve', async (req): Promise<MediaItem> => {
    const v = viewerOf(s, req);
    parse(resolveTakedownSchema, req.body);
    const t = s.db.prepare('SELECT * FROM media_takedowns WHERE id = ?').get(idParam(req)) as
      | { id: string; media_id: string; requester_id: string; resolved_at: number | null }
      | undefined;
    if (!t) throw notFound('We couldn’t find that request.');
    const row = getMediaItem(s, t.media_id);
    // Only the uploader and admins know about requests: anyone else gets a 404.
    if (!row || !canManage(v, row)) throw notFound('We couldn’t find that request.');
    requireItem(s, v, row.id, { trash: true });
    if (t.resolved_at === null) {
      s.db
        .prepare(
          "UPDATE media_takedowns SET resolved_at = ?, resolved_by = ?, outcome = 'kept' WHERE id = ?",
        )
        .run(s.now(), v.user.id, t.id);
      notifyTakedownDone(s, row, t.requester_id, 'kept', v.user);
      changed(row);
    }
    return toItem(s, v, getMediaItem(s, row.id)!);
  });

  // ---- Share to chat ----

  app.post('/api/media/items/:id/share', async (req, reply): Promise<ChatMessage> => {
    const user = requireAuth(req).user;
    const v = mediaViewer(s, user);
    const cv = chatViewer(s, user);
    const input = parse(shareMediaSchema, req.body);
    // A repeat (same clientId) returns the message already posted.
    const sent = s.db
      .prepare('SELECT 1 FROM messages WHERE author_id = ? AND client_id = ?')
      .get(user.id, input.clientId);
    const row = liveItem(v, idParam(req));
    if (!sent) {
      if (row.hidden_at !== null) throw conflict('Hidden photos and videos can’t be shared.');
      requirePost(cv);
    }
    const { row: message, created } = sendMessage(
      s,
      cv,
      {
        clientId: input.clientId,
        text: input.text,
        mentions: [],
        uploads: [],
        addToMedia: false,
        alsoInChat: false,
      },
      { media: { id: row.id, type: row.type } },
    );
    reply.code(created ? 201 : 200);
    return toMessage(s, cv, message);
  });
}
