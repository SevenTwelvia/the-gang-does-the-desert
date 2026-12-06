import {
  BEST_OF_MAX,
  BEST_OF_MIN_FAVORITES,
  campDay,
  type ChatMediaRef,
  type MediaComment,
  type MediaItem,
  type MediaTakedown,
  type MediaTile,
  type PersonLite,
  type Reaction,
} from '@dg/shared';
import { canPost, canSeeMessage, viewerFor } from '../chat/access';
import type { DB } from '../db';
import type { Services } from '../services';
import { canEditTrip, getTrip, toLite, tz, type TripRow } from '../trips/repo';
import type { UserRow } from '../users/repo';
import { mediaPrizeUses } from '../prizes/access';
import {
  canManage,
  canSeeInTrash,
  canSeeItem,
  getMediaItem,
  ownPendingSql,
  visibleSql,
  type MediaRow,
  type MediaViewer,
} from './access';

// The one place media_items rows become MediaTile / MediaItem (batch-loaded: a whole grid takes
// a few queries, not a few per tile), plus Best of, the cover fallback and erasing.

/** SELECT … WHERE col IN (the ids), with the ids as one JSON parameter. */
export function byIds<T>(db: DB, sql: string, ids: string[], ...params: unknown[]): T[] {
  if (!ids.length) return [];
  return db.prepare(sql).all(...params, JSON.stringify([...new Set(ids)])) as T[];
}
export const IN_IDS = 'IN (SELECT value FROM json_each(?))';

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

export const fileUrl = (id: string) => `/api/files/${id}`;

/** Everyone (people who left keep their name on what they uploaded), by id. */
export function peopleById(db: DB): Map<string, UserRow> {
  const rows = db.prepare('SELECT * FROM users').all() as UserRow[];
  return new Map(rows.map((u) => [u.id, u]));
}

const UNKNOWN: PersonLite = {
  id: '',
  nickname: 'Someone',
  firstName: '',
  lastName: '',
  color: '#78716c',
  avatarUrl: null,
  kind: 'member',
};

interface FileLink {
  media_id: string;
  file_id: string;
  role: 'original' | 'thumb' | 'display' | 'poster' | 'video' | 'rendition';
  mime: string;
  size: number;
}

/** Everything tiles show, loaded for a whole list at once. */
interface TileData {
  users: Map<string, UserRow>;
  trips: Map<string, TripRow | undefined>;
  hashtags: Map<string, string[]>;
  tags: Map<string, string[]>;
  favorites: Map<string, number>;
  mine: Set<string>;
  comments: Map<string, number>;
  files: Map<string, FileLink[]>;
}

function loadTileData(s: Pick<Services, 'db'>, v: MediaViewer, rows: MediaRow[]): TileData {
  const { db } = s;
  const ids = rows.map((r) => r.id);
  const trips = new Map<string, TripRow | undefined>();
  for (const r of rows) if (!trips.has(r.trip_id)) trips.set(r.trip_id, getTrip(db, r.trip_id));
  const hashtags = new Map<string, string[]>();
  for (const r of byIds<{ media_id: string; tag: string }>(
    db,
    `SELECT media_id, tag FROM media_hashtags WHERE media_id ${IN_IDS} ORDER BY rowid`,
    ids,
  )) {
    const list = hashtags.get(r.media_id);
    if (list) list.push(r.tag);
    else hashtags.set(r.media_id, [r.tag]);
  }
  const tags = new Map<string, string[]>();
  for (const r of byIds<{ media_id: string; user_id: string }>(
    db,
    `SELECT media_id, user_id FROM media_tags WHERE media_id ${IN_IDS} ORDER BY created_at, rowid`,
    ids,
  )) {
    const list = tags.get(r.media_id);
    if (list) list.push(r.user_id);
    else tags.set(r.media_id, [r.user_id]);
  }
  const favorites = new Map(
    byIds<{ media_id: string; n: number }>(
      db,
      `SELECT media_id, count(*) AS n FROM media_favorites WHERE media_id ${IN_IDS} GROUP BY media_id`,
      ids,
    ).map((r) => [r.media_id, r.n]),
  );
  const mine = new Set(
    byIds<{ media_id: string }>(
      db,
      `SELECT media_id FROM media_favorites WHERE user_id = ? AND media_id ${IN_IDS}`,
      ids,
      v.user.id,
    ).map((r) => r.media_id),
  );
  const comments = new Map(
    byIds<{ media_id: string; n: number }>(
      db,
      `SELECT media_id, count(*) AS n FROM media_comments
       WHERE deleted_at IS NULL AND media_id ${IN_IDS} GROUP BY media_id`,
      ids,
    ).map((r) => [r.media_id, r.n]),
  );
  const files = groupBy(
    byIds<FileLink>(
      db,
      `SELECT l.media_id, l.file_id, l.role, f.mime, f.size FROM media_files l
       JOIN files f ON f.id = l.file_id WHERE l.media_id ${IN_IDS}`,
      ids,
    ),
    (r) => r.media_id,
  );
  return {
    users: peopleById(db),
    trips,
    hashtags,
    tags,
    favorites,
    mine,
    comments,
    files,
  };
}

function lite(users: Map<string, UserRow>, id: string | null): PersonLite | null {
  const u = id ? users.get(id) : undefined;
  return u ? toLite(u) : null;
}

function roleFile(d: TileData, id: string, role: FileLink['role']): FileLink | undefined {
  return d.files.get(id)?.find((f) => f.role === role);
}

function tileOf(d: TileData, v: MediaViewer, r: MediaRow): MediaTile {
  const trip = d.trips.get(r.trip_id);
  const ready = r.status === 'ready';
  // The grid's picture: the thumbnail (a video's comes from its poster); the bigger copy as a
  // fallback for anything missing one.
  const thumb = ready
    ? (roleFile(d, r.id, 'thumb') ?? roleFile(d, r.id, 'display') ?? roleFile(d, r.id, 'poster'))
    : undefined;
  return {
    id: r.id,
    tripId: r.trip_id,
    type: r.type,
    status: r.status,
    thumb: thumb ? fileUrl(thumb.file_id) : null,
    width: r.width,
    height: r.height,
    durationMs: r.duration_ms,
    takenAt: r.taken_at,
    day: campDay(r.taken_at, trip ? tz(trip) : 'America/Los_Angeles'),
    caption: r.caption,
    uploader: lite(d.users, r.uploader_id) ?? UNKNOWN,
    hashtags: d.hashtags.get(r.id) ?? [],
    tagged: d.tags.get(r.id) ?? [],
    favorites: d.favorites.get(r.id) ?? 0,
    favorited: d.mine.has(r.id),
    comments: d.comments.get(r.id) ?? 0,
    hidden: r.hidden_at !== null,
    fromChat: r.source === 'chat',
    mine: r.uploader_id === v.user.id,
    deletedAt: r.deleted_at,
  };
}

/** Rows to grid tiles, in the order given. */
export function toTiles(s: Pick<Services, 'db'>, v: MediaViewer, rows: MediaRow[]): MediaTile[] {
  if (!rows.length) return [];
  const d = loadTileData(s, v, rows);
  return rows.map((r) => tileOf(d, v, r));
}

export function reactionsOf(
  rows: { user_id: string; emoji: string }[],
  users: Map<string, UserRow>,
  me: string,
): Reaction[] {
  const out = new Map<string, Reaction>();
  for (const r of rows) {
    let x = out.get(r.emoji);
    if (!x) out.set(r.emoji, (x = { emoji: r.emoji, count: 0, mine: false, names: [] }));
    x.count++;
    if (r.user_id === me) x.mine = true;
    const name = users.get(r.user_id)?.nickname;
    if (name && x.names.length < 20) x.names.push(name);
  }
  return [...out.values()];
}

/** The extension a chat file downloads with ("chat-photo.jpg"). */
function chatFileName(type: 'photo' | 'video', mime: string): string {
  const ext: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'video/mp4': 'mp4',
    'video/quicktime': 'mov',
    'video/webm': 'webm',
  };
  return `chat-${type}.${ext[mime] ?? (type === 'photo' ? 'jpg' : 'mp4')}`;
}

/**
 * The chat file a chat item's original is: the photo, or the converted video (the upload as
 * sent until it's converted). Null when the chat no longer has it.
 */
export function chatOriginal(
  db: DB,
  row: Pick<MediaRow, 'attachment_id' | 'type'>,
): { fileId: string; name: string; size: number; mime: string } | null {
  if (!row.attachment_id) return null;
  const a = db
    .prepare('SELECT file_id, source_file_id FROM message_attachments WHERE id = ?')
    .get(row.attachment_id) as
    { file_id: string | null; source_file_id: string | null } | undefined;
  const fileId = a?.file_id ?? a?.source_file_id;
  if (!fileId) return null;
  const f = db.prepare('SELECT mime, size FROM files WHERE id = ?').get(fileId) as
    { mime: string; size: number } | undefined;
  if (!f) return null;
  return { fileId, name: chatFileName(row.type, f.mime), size: f.size, mime: f.mime };
}

/** Where an item is used, so it can't be deleted until it's changed there. */
export function inUseOf(db: DB, id: string): string[] {
  const out: string[] = [];
  if (db.prepare('SELECT 1 FROM trips WHERE cover_media_id = ?').get(id)) out.push('Trip cover');
  // "Prize nominee" / "Prize evidence" (requirements §4: remove it there before deleting).
  out.push(...mediaPrizeUses(db, id));
  return out;
}

/** One item for the viewer (in Media, or in the trash for the uploader and admins). */
export function toItem(s: Services, v: MediaViewer, r: MediaRow): MediaItem {
  const { db } = s;
  const d = loadTileData(s, v, [r]);
  const tile = tileOf(d, v, r);
  const users = d.users;
  const me = v.user.id;
  const ready = r.status === 'ready';
  const deleted = r.deleted_at !== null;
  const manage = canManage(v, r) && v.user.status === 'active';
  const display = ready ? (roleFile(d, r.id, 'display') ?? roleFile(d, r.id, 'poster')) : undefined;

  let video: MediaItem['video'] = null;
  if (r.type === 'video') {
    const hls = db.prepare('SELECT 1 FROM media_renditions WHERE media_id = ? LIMIT 1').get(r.id);
    const mp4 = roleFile(d, r.id, 'video');
    video = {
      hls: ready && hls ? `/api/media/items/${r.id}/hls/master.m3u8` : null,
      mp4: ready && mp4 ? fileUrl(mp4.file_id) : null,
    };
  }

  let original: MediaItem['original'] = null;
  const originalUrl = `/api/media/items/${r.id}/original`;
  if (r.source === 'upload') {
    if (r.original_file_id && r.status !== 'duplicate') {
      original = {
        url: originalUrl,
        name: r.original_name || `${r.type}`,
        size: r.original_size,
        mime: r.original_mime,
      };
    }
  } else {
    const c = chatOriginal(db, r);
    if (c) original = { url: originalUrl, name: c.name, size: c.size, mime: c.mime };
  }

  const reactions = reactionsOf(
    db
      .prepare(
        'SELECT user_id, emoji FROM media_reactions WHERE media_id = ? ORDER BY created_at, rowid',
      )
      .all(r.id) as { user_id: string; emoji: string }[],
    users,
    me,
  );
  const comments = db
    .prepare(
      `SELECT * FROM media_comments WHERE media_id = ? AND deleted_at IS NULL
       ORDER BY created_at, rowid`,
    )
    .all(r.id) as { id: string; author_id: string; body: string; created_at: number }[];
  const commentList: MediaComment[] = comments.map((c) => ({
    id: c.id,
    author: lite(users, c.author_id) ?? UNKNOWN,
    body: c.body,
    createdAt: c.created_at,
    canDelete: !deleted && (c.author_id === me || manage),
  }));

  // The chat message it came from, only for someone who can see that message.
  let chatMessageId: string | null = null;
  if (r.source === 'chat' && r.message_id) {
    const m = db
      .prepare('SELECT written_at, about_trip, deleted, erased_at FROM messages WHERE id = ?')
      .get(r.message_id) as
      | {
          written_at: number;
          about_trip: string | null;
          deleted: string | null;
          erased_at: number | null;
        }
      | undefined;
    if (m && !m.deleted && !m.erased_at && canSeeMessage(viewerFor(db, v.user, v.now), m)) {
      chatMessageId = r.message_id;
    }
  }

  let duplicateOf: MediaItem['duplicateOf'] = null;
  if (r.status === 'duplicate' && r.duplicate_of) {
    // Named only to someone who can see it (not hidden from them, not in the trash).
    const first = getMediaItem(s, r.duplicate_of);
    if (first && canSeeItem(s, v, first)) {
      duplicateOf = { id: first.id, uploader: lite(users, first.uploader_id) ?? UNKNOWN };
    }
  }

  const takedownRows = db
    .prepare(
      `SELECT * FROM media_takedowns WHERE media_id = ? AND resolved_at IS NULL
       ORDER BY created_at, rowid`,
    )
    .all(r.id) as { id: string; requester_id: string; reason: string; created_at: number }[];
  const myTakedown = takedownRows.find((t) => t.requester_id === me);
  const open: MediaTakedown[] = manage
    ? takedownRows.map((t) => ({
        id: t.id,
        requester: lite(users, t.requester_id) ?? UNKNOWN,
        reason: t.reason,
        createdAt: t.created_at,
      }))
    : [];

  const live = ready && !deleted && canSeeItem(s, v, r) && v.user.status === 'active';
  const trip = d.trips.get(r.trip_id);
  return {
    ...tile,
    display: display ? fileUrl(display.file_id) : null,
    video,
    original,
    reactions,
    taggedPeople: tile.tagged.map((id) => lite(users, id)).filter((p): p is PersonLite => !!p),
    commentList,
    takenSource: r.taken_source,
    chatMessageId,
    inUse: inUseOf(db, r.id),
    deletedAt: r.deleted_at,
    duplicateOf,
    takedowns: {
      mine: myTakedown ? { requestedAt: myTakedown.created_at } : null,
      open,
    },
    can: {
      manage: manage && (canSeeItem(s, v, r) || canSeeInTrash(s, v, r)),
      tag: live,
      comment: live,
      react: live,
      requestTakedown: live && r.uploader_id !== me && !myTakedown,
      share: live && r.hidden_at === null && canPost(viewerFor(db, v.user, v.now)),
      setCover:
        live &&
        r.type === 'photo' &&
        r.hidden_at === null &&
        !!trip &&
        canEditTrip(db, v.user, trip),
    },
  };
}

// ---- Lists ----

/** Best of a trip: up to `limit` items with at least 2 favorites, most first (requirements
 * §14a). Ties go to the item that reached its count first, then the earlier capture. Hidden
 * items never count. */
export function bestOfRows(
  s: Pick<Services, 'db'>,
  v: MediaViewer,
  tripId: string,
  limit = BEST_OF_MAX,
): MediaRow[] {
  const vis = visibleSql(v, 'm');
  return s.db
    .prepare(
      `SELECT m.* FROM media_items m
       JOIN (SELECT media_id, count(*) AS n, max(created_at) AS reached FROM media_favorites
             GROUP BY media_id) f ON f.media_id = m.id
       WHERE m.trip_id = ? AND m.hidden_at IS NULL AND f.n >= ? AND ${vis.sql}
       ORDER BY f.n DESC, f.reached, m.taken_at, m.id LIMIT ?`,
    )
    .all(tripId, BEST_OF_MIN_FAVORITES, ...vis.params, limit) as MediaRow[];
}

/** How many ready items of each trip the viewer sees. */
export function readyCounts(s: Pick<Services, 'db'>, v: MediaViewer): Map<string, number> {
  const vis = visibleSql(v, 'm');
  const rows = s.db
    .prepare(
      `SELECT m.trip_id, count(*) AS n FROM media_items m WHERE ${vis.sql} GROUP BY m.trip_id`,
    )
    .all(...vis.params) as { trip_id: string; n: number }[];
  return new Map(rows.map((r) => [r.trip_id, r.n]));
}

// ---- Chat (ChatAttachment.mediaId and ChatMessage.media) ----

/** The Media item of each of these chat attachments that the viewer can see. */
export function attachmentMediaIds(
  s: Pick<Services, 'db'>,
  v: MediaViewer,
  attachmentIds: string[],
): Map<string, string> {
  // One query for a whole page (the same rules as canSeeItem: ready ones the viewer sees, and
  // their own still processing).
  const vis = visibleSql(v, 'm');
  const own = ownPendingSql(v, 'm');
  const rows = byIds<{ id: string; attachment_id: string }>(
    s.db,
    `SELECT m.id, m.attachment_id FROM media_items m
     WHERE (${vis.sql} OR ${own.sql}) AND m.attachment_id ${IN_IDS}`,
    attachmentIds,
    ...vis.params,
    ...own.params,
  );
  return new Map(rows.map((r) => [r.attachment_id, r.id]));
}

/**
 * Items shared in the chat ("Share to chat"), as each viewer sees them: people who can't see one
 * (another trip, hidden, deleted, erased) get it as unavailable, with nothing about it shown.
 */
export function chatMediaRefs(
  s: Pick<Services, 'db'>,
  v: MediaViewer,
  refs: { id: string; type?: 'photo' | 'video' }[],
): Map<string, ChatMediaRef> {
  const vis = visibleSql(v, 'm');
  // Only the type of one the viewer can't see (nothing else about it).
  const types = new Map(
    byIds<{ id: string; type: 'photo' | 'video' }>(
      s.db,
      `SELECT id, type FROM media_items WHERE id ${IN_IDS}`,
      refs.map((r) => r.id),
    ).map((r) => [r.id, r.type]),
  );
  const visible = byIds<MediaRow>(
    s.db,
    `SELECT m.* FROM media_items m WHERE ${vis.sql} AND m.id ${IN_IDS}`,
    refs.map((r) => r.id),
    ...vis.params,
  );
  const rows = new Map(visible.map((r) => [r.id, r]));
  const tiles = new Map(toTiles(s, v, visible).map((t) => [t.id, t]));
  const tripNames = new Map<string, string>();
  const tripName = (id: string) => {
    if (!tripNames.has(id)) tripNames.set(id, getTrip(s.db, id)?.name ?? '');
    return tripNames.get(id)!;
  };
  const out = new Map<string, ChatMediaRef>();
  for (const ref of refs) {
    const row = rows.get(ref.id);
    const tile = tiles.get(ref.id);
    if (row && tile) {
      out.set(ref.id, {
        id: ref.id,
        type: row.type,
        thumb: tile.thumb,
        caption: row.caption,
        tripName: tripName(row.trip_id),
        durationMs: row.duration_ms,
        available: true,
      });
    } else {
      out.set(ref.id, {
        id: ref.id,
        type: types.get(ref.id) ?? ref.type ?? 'photo',
        thumb: null,
        caption: '',
        tripName: '',
        durationMs: null,
        available: false,
      });
    }
  }
  return out;
}

// ---- Erasing ----

/**
 * Erases items for good: their own files (Media's copies and uploaded originals; a chat item's
 * files stay the chat's), streams, tags, hashtags, favorites, reactions, comments, take-down
 * requests, search entries and rows, and the trip cover if one was it. Returns the trips touched.
 */
export function eraseMediaItems(s: Services, ids: string[]): Set<string> {
  const trips = new Set<string>();
  if (!ids.length) return trips;
  const { db } = s;
  const files: string[] = [];
  db.transaction(() => {
    for (const id of ids) {
      const row = getMediaItem(s, id);
      if (!row) continue;
      trips.add(row.trip_id);
      const owned = db
        .prepare('SELECT file_id FROM media_files WHERE media_id = ? AND owned = 1')
        .all(id) as { file_id: string }[];
      const renditions = db
        .prepare('SELECT file_id FROM media_renditions WHERE media_id = ?')
        .all(id) as { file_id: string }[];
      for (const table of [
        'media_files',
        'media_renditions',
        'media_tags',
        'media_hashtags',
        'media_favorites',
        'media_reactions',
        'media_comments',
        'media_takedowns',
        'media_tag_alerts',
      ]) {
        db.prepare(`DELETE FROM ${table} WHERE media_id = ?`).run(id);
      }
      db.prepare('DELETE FROM media_search WHERE media_id = ?').run(id);
      // Later copies dropped as duplicates of this one no longer point at it.
      db.prepare('UPDATE media_items SET duplicate_of = NULL WHERE duplicate_of = ?').run(id);
      const cover = db
        .prepare('SELECT id, cover_file_id FROM trips WHERE cover_media_id = ?')
        .all(id) as { id: string; cover_file_id: string | null }[];
      for (const t of cover) {
        db.prepare(
          'UPDATE trips SET cover_media_id = NULL, cover_file_id = NULL, accent = NULL WHERE id = ?',
        ).run(t.id);
      }
      if (mediaPrizeUses(db, id).length) {
        // A nominee or evidence in Prizes points at it (only a chat item whose message an admin
        // removed gets here): the row stays as a trace ("Photo unavailable"), its files and
        // what described it (caption, file name, hash, colour) go.
        db.prepare(
          `UPDATE media_items SET original_file_id = NULL, caption = '', original_name = '',
             sha256 = NULL, accent = NULL, deleted_at = coalesce(deleted_at, ?) WHERE id = ?`,
        ).run(s.now(), id);
      } else {
        db.prepare('DELETE FROM media_items WHERE id = ?').run(id);
      }
      const own = new Set([...owned, ...renditions].map((f) => f.file_id));
      if (row.source === 'upload' && row.original_file_id) own.add(row.original_file_id);
      // A file another item (or the chat) still shows stays.
      for (const f of own) {
        const still = db.prepare('SELECT 1 FROM media_files WHERE file_id = ?').get(f);
        const chat = db.prepare('SELECT 1 FROM message_files WHERE file_id = ?').get(f);
        if (!still && !chat) files.push(f);
      }
    }
    for (const f of files) s.files.remove(f);
  })();
  return trips;
}
