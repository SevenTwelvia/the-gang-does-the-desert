import {
  CHAT_TRASH_DAYS,
  LATE_MS,
  LIVE_LOCATION_IDLE_HOURS,
  formatClock,
  milesBetween,
  parseMessage,
  plainText,
  type ChatAttachment,
  type ChatFileRef,
  type ChatGif,
  type ChatMessage,
  type ChatPoll,
  type LinkPreview,
  type LiveLocation,
  type MessageKind,
  type PersonLite,
  type QuotedMessage,
  type Reaction,
  type ThreadSummary,
  type VoiceNote,
} from '@dg/shared';
import type { DB } from '../db';
import type { Services } from '../services';
import { currentTrip, toLite } from '../trips/repo';
import type { UserRow } from '../users/repo';
import {
  activeViewers,
  canPost,
  canSeeMessage,
  viewerFor,
  visibleSql,
  type Viewer,
} from './access';
import { resolveSystemPost, type StoredSystemPost } from './system';
import { attachmentMediaIds, chatMediaRefs } from '../media/repo';
import { messagesInPrizes } from '../prizes/access';

// The one place message rows become ChatMessage, plus the change numbers (rev), live events,
// the search index and the page queries.

export interface MessageRow {
  id: string;
  seq: number;
  rev: number;
  client_id: string | null;
  author_id: string | null;
  kind: MessageKind;
  body: string;
  data: string;
  reply_to: string | null;
  thread_id: string | null;
  in_chat: 0 | 1;
  trip_id: string | null;
  /** The trip an automatic post is about (kept after the trip is deleted). */
  about_trip: string | null;
  written_at: number;
  created_at: number;
  edited_at: number | null;
  deleted: 'unsent' | 'removed' | null;
  deleted_at: number | null;
  deleted_by: string | null;
  erased_at: number | null;
  title: string | null;
}

export type StoredGif =
  | {
      source: 'giphy';
      id: string;
      title: string;
      url: string;
      mp4: string | null;
      width: number;
      height: number;
    }
  | { source: 'house'; assetId: string; title: string; width: number; height: number };

export interface StoredVoice {
  durationMs: number;
  peaks: number[];
  status: VoiceNote['status'];
  /** The converted AAC/MP4 file, once ready. */
  fileId: string | null;
  /** The upload still to be converted (the chat-media job drops it once converted). */
  sourceFileId: string | null;
  transcript: VoiceNote['transcript'];
}

export interface StoredPoll {
  question: string;
  options: { id: string; text: string }[];
  closedAt: number | null;
}

/** messages.data: the kind-specific details. */
export interface MessageData {
  mentions?: { everyone: boolean; ids: string[] };
  /** The first link in the text, whose preview is looked up in link_previews. */
  link?: string | null;
  gif?: StoredGif;
  sticker?: { assetId: string };
  poll?: StoredPoll;
  voice?: StoredVoice;
  system?: StoredSystemPost;
  /** A Media item shared with "Share to chat" (its type, for summaries once it's gone). */
  media?: { id: string; type: 'photo' | 'video' };
}

export function parseData(json: string): MessageData {
  try {
    return JSON.parse(json) as MessageData;
  } catch {
    return {};
  }
}

export function getMessage(db: DB, id: string): MessageRow | undefined {
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined;
}

/** The main chat: everything except thread replies that weren't also sent to the chat. */
export const IN_MAIN = '(m.thread_id IS NULL OR m.in_chat = 1)';

export const fileRef = (id: string, mime: string): ChatFileRef => ({
  url: `/api/files/${id}`,
  mime,
});

// ---- Change numbers and live events ----

/** The newest change number. */
export function currentRev(db: DB): number {
  const row = db.prepare("SELECT value FROM app_state WHERE key = 'chat_rev'").get() as
    { value: string } | undefined;
  return row ? Number(row.value) : 0;
}

/** Takes the next change number. Call inside the transaction that makes the change. */
export function nextRev(db: DB): number {
  const row = db
    .prepare(
      `INSERT INTO app_state (key, value) VALUES ('chat_rev', '1')
       ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)
       RETURNING value`,
    )
    .get() as { value: string };
  return Number(row.value);
}

/** Marks a message changed (anything it shows). Inside the change's transaction. */
export function touch(db: DB, messageId: string): number {
  const rev = nextRev(db);
  db.prepare('UPDATE messages SET rev = ? WHERE id = ?').run(rev, messageId);
  touchRelated(db, messageId, rev);
  return rev;
}

/**
 * Messages that show part of this one change with it: its thread's first message (the reply
 * count and faces) and messages quoting it (the quote's text, or "Message deleted").
 */
export function touchRelated(db: DB, messageId: string, rev: number): void {
  db.prepare(
    `UPDATE messages SET rev = ? WHERE reply_to = ?
       OR id = (SELECT thread_id FROM messages WHERE id = ?)`,
  ).run(rev, messageId, messageId);
}

export function nextSeq(db: DB): number {
  return (db.prepare('SELECT coalesce(max(seq), 0) + 1 AS n FROM messages').get() as { n: number })
    .n;
}

/**
 * Tells open apps a message changed ({type:'chat', rev}), only those of people who can see it.
 * With `onlyUserId`, just that person (their own bookmark).
 */
export function announce(
  s: Services,
  m: Pick<MessageRow, 'written_at' | 'about_trip'>,
  rev: number,
  onlyUserId?: string,
  /** Only people who can post now (a live location's new position: not guests whose window
   * has closed). */
  postersOnly = false,
): void {
  const now = s.now();
  const users = new Map<string, UserRow | undefined>();
  const userStmt = s.db.prepare('SELECT * FROM users WHERE id = ?');
  s.hub.sendWhere(
    (userId) => {
      if (onlyUserId && userId !== onlyUserId) return false;
      if (!users.has(userId)) users.set(userId, userStmt.get(userId) as UserRow | undefined);
      const u = users.get(userId);
      if (!u || u.status !== 'active') return false;
      const view = viewerFor(s.db, u, now);
      return canSeeMessage(view, m) && (!postersOnly || canPost(view));
    },
    { type: 'chat', rev },
  );
}

/**
 * Marks messages changed from outside the chat routes (a video converted, a transcript made, a
 * preview fetched): bumps each one's rev, refreshes its search entry and tells open apps.
 */
export function touchMessages(s: Services, ids: string[]): void {
  for (const id of new Set(ids)) {
    const rev = s.db.transaction(() => {
      if (!getMessage(s.db, id)) return null;
      indexMessage(s.db, id);
      return touch(s.db, id);
    })();
    const row = getMessage(s.db, id);
    if (rev !== null && row) announce(s, row, rev);
  }
}

/** A link preview was fetched (or failed): the messages with that link update. */
export function linkPreviewChanged(s: Services, url: string): void {
  const ids = s.db
    .prepare(
      `SELECT id FROM messages WHERE json_extract(data, '$.link') = ?
         AND deleted IS NULL AND erased_at IS NULL`,
    )
    .all(url) as { id: string }[];
  touchMessages(
    s,
    ids.map((r) => r.id),
  );
}

// ---- Search index (chat_search: one row per searchable part) ----

/** Rewrites a message's search entry; nothing for unsent, removed or erased messages. */
export function indexMessage(db: DB, id: string): void {
  db.prepare('DELETE FROM chat_search WHERE message_id = ?').run(id);
  const m = getMessage(db, id);
  if (!m || m.deleted || m.erased_at) return;
  const data = parseData(m.data);
  const add = db.prepare('INSERT INTO chat_search (text, message_id, source) VALUES (?, ?, ?)');
  if (m.title) {
    const hasReplies =
      m.thread_id === null &&
      !!db
        .prepare('SELECT 1 FROM messages WHERE thread_id = ? AND deleted IS NULL LIMIT 1')
        .get(id);
    if (hasReplies) {
      add.run(m.title, id, 'thread_title');
    } else if (db.prepare('SELECT 1 FROM message_pins WHERE message_id = ?').get(id)) {
      add.run(m.title, id, 'pin_title');
    }
  }
  if (m.kind === 'system') {
    if (m.body) add.run(m.body, id, 'post');
    return;
  }
  const captions = (
    db
      .prepare(
        "SELECT caption FROM message_attachments WHERE message_id = ? AND caption != '' ORDER BY position",
      )
      .all(id) as { caption: string }[]
  ).map((r) => r.caption);
  const text = [m.body, ...captions].filter(Boolean).join('\n');
  if (text) add.run(text, id, 'text');
  const transcript = data.voice?.transcript;
  if (transcript?.status === 'done' && transcript.text) add.run(transcript.text, id, 'transcript');
  if (data.gif?.title) add.run(data.gif.title, id, 'gif');
  if (data.poll) {
    add.run([data.poll.question, ...data.poll.options.map((o) => o.text)].join('\n'), id, 'poll');
  }
}

// ---- Live locations ----

export interface LocationRow {
  message_id: string;
  user_id: string;
  lat: number | null;
  lon: number | null;
  accuracy_m: number | null;
  started_at: number;
  updated_at: number;
  ends_at: number | null;
  stopped_at: number | null;
}

const IDLE_MS = LIVE_LOCATION_IDLE_HOURS * 3_600_000;

/** Still sharing: not stopped, not past its end, and ("until stopped") updated lately. */
export function locationActive(l: LocationRow, now: number): boolean {
  if (l.stopped_at !== null) return false;
  if (l.ends_at !== null) return now < l.ends_at;
  return now < l.updated_at + IDLE_MS;
}

/**
 * Ends shares that ran out (past their end, or 12 hours without an update), and those of people
 * no longer in the group, and erases their position. Runs on reads and from maintenance; each
 * ended share is a change.
 */
export function endExpiredLocations(s: Services): number {
  const now = s.now();
  const due = s.db
    .prepare(
      `SELECT l.* FROM live_locations l JOIN users u ON u.id = l.user_id
       WHERE l.stopped_at IS NULL
         AND ((l.ends_at IS NOT NULL AND l.ends_at <= ?)
           OR (l.ends_at IS NULL AND l.updated_at <= ?)
           OR u.status != 'active')`,
    )
    .all(now, now - IDLE_MS) as LocationRow[];
  for (const l of due) endLocation(s, l.message_id, now);
  return due.length;
}

/**
 * Ends everything someone is sharing (they left, were removed, or lost the chat as a guest):
 * they can't press Stop sharing anymore, so the server does it for them.
 */
export function endUserLocations(s: Services, userId: string, now: number): void {
  const rows = s.db
    .prepare('SELECT message_id FROM live_locations WHERE user_id = ? AND stopped_at IS NULL')
    .all(userId) as { message_id: string }[];
  for (const r of rows) endLocation(s, r.message_id, now);
}

/** Stops a share now and erases its position. */
export function endLocation(s: Services, messageId: string, now: number): void {
  const rev = s.db.transaction(() => {
    const done = s.db
      .prepare(
        `UPDATE live_locations SET stopped_at = ?, lat = NULL, lon = NULL, accuracy_m = NULL
         WHERE message_id = ? AND stopped_at IS NULL`,
      )
      .run(now, messageId);
    return done.changes ? touch(s.db, messageId) : null;
  })();
  const row = getMessage(s.db, messageId);
  if (rev !== null && row) announce(s, row, rev);
}

// ---- Rows to ChatMessage ----

interface AttachmentRow {
  id: string;
  message_id: string;
  position: number;
  type: 'photo' | 'video';
  status: 'ready' | 'processing' | 'failed';
  source_file_id: string | null;
  file_id: string | null;
  poster_file_id: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  caption: string;
  add_to_media: 0 | 1;
  file_mime: string | null;
  poster_mime: string | null;
}

interface AssetRow {
  id: string;
  kind: 'emoji' | 'sticker' | 'gif';
  name: string;
  file_id: string;
  mime: string;
  width: number;
  height: number;
  added_by: string | null;
  added_at: number;
  removed_at: number | null;
  removed_by: string | null;
}

export function getAsset(db: DB, id: string): AssetRow | undefined {
  return db.prepare('SELECT * FROM chat_assets WHERE id = ?').get(id) as AssetRow | undefined;
}
export type { AssetRow };

/** SELECT … WHERE col IN (the ids), with the ids as one JSON parameter. */
function byIds<T>(db: DB, sql: string, ids: string[], ...params: unknown[]): T[] {
  if (!ids.length) return [];
  return db.prepare(sql).all(...params, JSON.stringify([...new Set(ids)])) as T[];
}
const IN_IDS = 'IN (SELECT value FROM json_each(?))';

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

function oneLine(s: string, max = 140): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return [...flat].length > max ? `${[...flat].slice(0, max - 1).join('')}…` : flat;
}

/**
 * A message in one line: its text (formatting marks and spoilers hidden), or what it holds
 * ("Photo", "Voice note · 0:18", "GIF · title", "Poll: …"). For quotes and pushes.
 */
export function messageSummary(
  m: Pick<MessageRow, 'kind' | 'body' | 'deleted'>,
  data: MessageData,
  attachments: { type: 'photo' | 'video' }[] = [],
  opts: { forPush?: boolean } = {},
): string {
  if (m.deleted === 'removed') return 'Removed by admin';
  if (m.deleted) return 'Message deleted';
  const text = m.body ? oneLine(plainText(parseMessage(m.body))) : '';
  switch (m.kind) {
    case 'text':
      if (!text && data.media) return data.media.type === 'video' ? 'Video' : 'Photo';
      return text;
    case 'media': {
      if (text) return text;
      const photos = attachments.filter((a) => a.type === 'photo').length;
      const videos = attachments.length - photos;
      if (attachments.length === 1) return photos ? 'Photo' : 'Video';
      if (!videos) return `${photos} photos`;
      if (!photos) return `${videos} videos`;
      return `${attachments.length} photos and videos`;
    }
    case 'voice':
      return `Voice note · ${formatClock(data.voice?.durationMs ?? 0)}`;
    case 'gif':
      return !opts.forPush && data.gif?.title ? `GIF · ${oneLine(data.gif.title, 60)}` : 'GIF';
    case 'sticker':
      return 'Sticker';
    case 'poll':
      return `Poll: ${oneLine(data.poll?.question ?? '')}`;
    case 'location':
      return opts.forPush ? 'Sharing live location' : 'Live location';
    case 'system':
      return oneLine(m.body);
  }
}

/** The people in the group (and those who left: their messages stay), by id. */
function peopleById(db: DB): Map<string, UserRow> {
  const rows = db.prepare('SELECT * FROM users').all() as UserRow[];
  return new Map(rows.map((u) => [u.id, u]));
}

/**
 * Turns rows into what the viewer gets, loading everything they show in a few queries:
 * authors, reactions, votes, pins, bookmarks, attachments, assets, previews, live locations,
 * thread summaries, quotes and "Seen by".
 */
export function toMessages(s: Services, v: Viewer, rows: MessageRow[]): ChatMessage[] {
  if (!rows.length) return [];
  const { db } = s;
  const now = s.now();
  const me = v.user.id;
  const ids = rows.map((r) => r.id);
  const data = new Map(rows.map((r) => [r.id, parseData(r.data)]));
  const users = peopleById(db);
  const lite = (id: string | null): PersonLite | null => {
    const u = id ? users.get(id) : undefined;
    return u ? toLite(u) : null;
  };

  const reactions = groupBy(
    byIds<{ message_id: string; user_id: string; emoji: string }>(
      db,
      `SELECT message_id, user_id, emoji FROM message_reactions WHERE message_id ${IN_IDS}
       ORDER BY created_at, rowid`,
      ids,
    ),
    (r) => r.message_id,
  );
  const pollIds = rows.filter((r) => r.kind === 'poll').map((r) => r.id);
  const votes = groupBy(
    byIds<{ message_id: string; option_id: string; n: number }>(
      db,
      `SELECT message_id, option_id, count(*) AS n FROM poll_votes WHERE message_id ${IN_IDS}
       GROUP BY message_id, option_id`,
      pollIds,
    ),
    (r) => r.message_id,
  );
  const myVotes = new Map(
    byIds<{ message_id: string; option_id: string }>(
      db,
      `SELECT message_id, option_id FROM poll_votes WHERE user_id = ? AND message_id ${IN_IDS}`,
      pollIds,
      me,
    ).map((r) => [r.message_id, r.option_id]),
  );
  const pins = new Map(
    byIds<{ message_id: string; pinned_by: string | null; pinned_at: number }>(
      db,
      `SELECT * FROM message_pins WHERE message_id ${IN_IDS}`,
      ids,
    ).map((r) => [r.message_id, r]),
  );
  const bookmarks = new Map(
    byIds<{ message_id: string; title: string | null }>(
      db,
      `SELECT message_id, title FROM message_bookmarks WHERE user_id = ? AND message_id ${IN_IDS}`,
      ids,
      me,
    ).map((r) => [r.message_id, r.title]),
  );
  const attachments = groupBy(
    byIds<AttachmentRow>(
      db,
      `SELECT a.*, f.mime AS file_mime, p.mime AS poster_mime FROM message_attachments a
       LEFT JOIN files f ON f.id = a.file_id LEFT JOIN files p ON p.id = a.poster_file_id
       WHERE a.message_id ${IN_IDS} ORDER BY a.message_id, a.position`,
      ids,
    ),
    (r) => r.message_id,
  );

  // Quoted messages, loaded with their own attachments (for a thumbnail).
  const quoted = new Map(
    byIds<MessageRow>(
      db,
      `SELECT * FROM messages WHERE id ${IN_IDS}`,
      rows.map((r) => r.reply_to).filter((x): x is string => !!x),
    ).map((r) => [r.id, r]),
  );
  const quotedAttachments = groupBy(
    byIds<AttachmentRow>(
      db,
      `SELECT a.*, f.mime AS file_mime, p.mime AS poster_mime FROM message_attachments a
       LEFT JOIN files f ON f.id = a.file_id LEFT JOIN files p ON p.id = a.poster_file_id
       WHERE a.message_id ${IN_IDS} ORDER BY a.message_id, a.position`,
      [...quoted.keys()],
    ),
    (r) => r.message_id,
  );
  const quotedData = new Map([...quoted.values()].map((r) => [r.id, parseData(r.data)]));

  const assetIds = [...data.values(), ...quotedData.values()].flatMap((d) => [
    ...(d.gif?.source === 'house' ? [d.gif.assetId] : []),
    ...(d.sticker ? [d.sticker.assetId] : []),
  ]);
  const assets = new Map(
    byIds<AssetRow>(db, `SELECT * FROM chat_assets WHERE id ${IN_IDS}`, assetIds).map((a) => [
      a.id,
      a,
    ]),
  );
  const voiceFiles = new Map(
    byIds<{ id: string; mime: string }>(
      db,
      `SELECT id, mime FROM files WHERE id ${IN_IDS}`,
      [...data.values()].map((d) => d.voice?.fileId).filter((x): x is string => !!x),
    ).map((f) => [f.id, f.mime]),
  );
  const previews = new Map(
    byIds<{
      url: string;
      status: string;
      site: string;
      title: string;
      description: string;
      image_file_id: string | null;
      image_mime: string | null;
    }>(
      db,
      `SELECT p.*, f.mime AS image_mime FROM link_previews p
       LEFT JOIN files f ON f.id = p.image_file_id WHERE p.url ${IN_IDS}`,
      [...data.values()].map((d) => d.link).filter((x): x is string => !!x),
    ).map((p) => [p.url, p]),
  );
  const locations = new Map(
    byIds<LocationRow>(
      db,
      `SELECT * FROM live_locations WHERE message_id ${IN_IDS}`,
      rows.filter((r) => r.kind === 'location').map((r) => r.id),
    ).map((l) => [l.message_id, l]),
  );
  const offRamp = (() => {
    if (!locations.size) return null;
    const t = currentTrip(db, now);
    return t && t.offramp_lat !== null && t.offramp_lon !== null
      ? { lat: t.offramp_lat, lon: t.offramp_lon }
      : null;
  })();

  // Thread summaries, counting only replies the viewer can see.
  const roots = rows.filter((r) => r.thread_id === null).map((r) => r.id);
  const vis = visibleSql(v, 'm');
  const threadReplies = groupBy(
    byIds<{ thread_id: string; author_id: string | null; written_at: number }>(
      db,
      `SELECT m.thread_id, m.author_id, m.written_at FROM messages m
       WHERE ${vis.sql} AND m.deleted IS NULL AND m.thread_id ${IN_IDS}
       ORDER BY m.written_at DESC, m.seq DESC`,
      roots,
      ...vis.params,
    ),
    (r) => r.thread_id,
  );

  // "Seen by": how many others have read up to each of the viewer's own messages.
  const mine = rows.filter((r) => r.author_id === me && r.kind !== 'system');
  const readers = mine.length
    ? (() => {
        const points = new Map(
          (
            db.prepare('SELECT user_id, last_read_seq FROM chat_members').all() as {
              user_id: string;
              last_read_seq: number;
            }[]
          ).map((r) => [r.user_id, r.last_read_seq]),
        );
        return activeViewers(s)
          .filter((x) => x.user.id !== me)
          .map((x) => ({ viewer: x, seq: points.get(x.user.id) ?? 0 }));
      })()
    : [];

  // Media: each attachment's item ("Also in Media") and shared items, as this viewer sees them.
  const mediaIds = attachmentMediaIds(
    s,
    v,
    [...attachments.values()].flat().map((a) => a.id),
  );
  const mediaRefs = chatMediaRefs(
    s,
    v,
    rows
      .filter((r) => r.deleted === null && r.erased_at === null)
      .map((r) => data.get(r.id)!.media)
      .filter((m): m is NonNullable<MessageData['media']> => !!m),
  );

  const thumbOf = (r: MessageRow, d: MessageData, atts: AttachmentRow[]): string | null => {
    if (r.deleted) return null;
    const a = atts.find((x) => x.status === 'ready' && (x.type === 'photo' || x.poster_file_id));
    if (a) return `/api/files/${a.type === 'photo' ? a.file_id : a.poster_file_id}`;
    if (d.gif) return gifOf(d.gif, assets)?.url ?? null;
    if (d.sticker) {
      const asset = assets.get(d.sticker.assetId);
      return asset ? `/api/files/${asset.file_id}` : null;
    }
    return null;
  };

  const viewerCanPost = canPost(v);
  // Used in Prizes: the writer can't edit (a quote) or unsend it (requirements §4).
  const inPrizes = messagesInPrizes(
    db,
    rows.filter((r) => r.author_id === me && r.deleted === null).map((r) => r.id),
  );
  return rows.map((r): ChatMessage => {
    const d = data.get(r.id)!;
    const gone = r.deleted !== null || r.erased_at !== null;
    const atts = gone ? [] : (attachments.get(r.id) ?? []);
    const pin = pins.get(r.id);
    const q = r.reply_to ? quoted.get(r.reply_to) : undefined;
    let replyTo: QuotedMessage | null = null;
    if (q) {
      const qd = quotedData.get(q.id)!;
      const qAtts = quotedAttachments.get(q.id) ?? [];
      replyTo = canSeeMessage(v, q)
        ? {
            id: q.id,
            author: lite(q.author_id),
            kind: q.kind,
            summary: messageSummary(q, qd, qAtts),
            thumb: thumbOf(q, qd, qAtts),
            deleted: q.deleted !== null,
          }
        : {
            id: q.id,
            author: null,
            kind: q.kind,
            summary: 'An earlier message',
            thumb: null,
            deleted: false,
          };
    }
    const replies = threadReplies.get(r.id) ?? [];
    let thread: ThreadSummary | null = null;
    if (r.thread_id === null && replies.length) {
      const people: PersonLite[] = [];
      for (const reply of replies) {
        const p = lite(reply.author_id);
        if (p && !people.some((x) => x.id === p.id)) people.push(p);
        if (people.length === 3) break;
      }
      thread = { count: replies.length, lastAt: replies[0]!.written_at, people };
    }
    const mentionIds = gone ? [] : (d.mentions?.ids ?? []);
    const everyone = !gone && !!d.mentions?.everyone;
    const isAuthor = r.author_id !== null && r.author_id === me;
    const restorable =
      r.deleted !== null &&
      r.erased_at === null &&
      (r.deleted_at ?? 0) + CHAT_TRASH_DAYS * 86_400_000 > now;
    return {
      id: r.id,
      seq: r.seq,
      clientId: isAuthor ? r.client_id : null,
      author: lite(r.author_id),
      kind: r.kind,
      text: gone || r.kind === 'system' ? '' : r.body,
      writtenAt: r.written_at,
      createdAt: r.created_at,
      late: r.created_at - r.written_at >= LATE_MS,
      editedAt: r.edited_at,
      deleted: r.deleted,
      replyTo,
      threadId: r.thread_id,
      alsoInChat: r.thread_id !== null && r.in_chat === 1,
      thread,
      mentions: {
        everyone,
        people: mentionIds.map((id) => lite(id)).filter((p): p is PersonLite => !!p),
      },
      mentionsMe: everyone || mentionIds.includes(me),
      reactions: gone ? [] : reactionsOf(reactions.get(r.id) ?? [], users, me),
      attachments: atts.map((a) => attachmentOf(a, mediaIds.get(a.id) ?? null)),
      voice: !gone && d.voice ? voiceOf(d.voice, voiceFiles) : null,
      gif: !gone && d.gif ? gifOf(d.gif, assets) : null,
      sticker: !gone && d.sticker ? stickerOf(d.sticker.assetId, assets) : null,
      poll:
        !gone && d.poll
          ? pollOf(d.poll, votes.get(r.id) ?? [], myVotes.get(r.id) ?? null, {
              canClose: isAuthor && d.poll.closedAt === null && viewerCanPost,
            })
          : null,
      location:
        !gone && locations.has(r.id)
          ? locationOf(locations.get(r.id)!, me, now, offRamp, viewerCanPost)
          : null,
      preview: !gone && d.link ? previewOf(previews.get(d.link)) : null,
      system: !gone && d.system ? resolveSystemPost(d.system, (id) => lite(id) ?? undefined) : null,
      media: !gone && d.media ? (mediaRefs.get(d.media.id) ?? null) : null,
      pinned: !gone && pin ? { by: lite(pin.pinned_by), at: pin.pinned_at } : null,
      title: (!gone && pin) || thread ? (r.title ?? null) : null,
      bookmarked: !gone && bookmarks.has(r.id),
      bookmarkTitle: !gone ? (bookmarks.get(r.id) ?? null) : null,
      seenCount:
        isAuthor && r.kind !== 'system'
          ? readers.filter((x) => x.seq >= r.seq && canSeeMessage(x.viewer, r)).length
          : null,
      canEdit:
        isAuthor &&
        !gone &&
        (r.kind === 'text' || r.kind === 'media') &&
        viewerCanPost &&
        inPrizes.get(r.id) !== 'message',
      canUnsend: isAuthor && !gone && !inPrizes.has(r.id),
      canRemove: v.admin && !gone && !isAuthor,
      canRestore: restorable && (v.admin || (r.deleted === 'unsent' && isAuthor && viewerCanPost)),
    };
  });
}

export function toMessage(s: Services, v: Viewer, row: MessageRow): ChatMessage {
  return toMessages(s, v, [row])[0]!;
}

function reactionsOf(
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

function attachmentOf(a: AttachmentRow, mediaId: string | null): ChatAttachment {
  return {
    id: a.id,
    type: a.type,
    status: a.status,
    file: a.status === 'ready' && a.file_id ? fileRef(a.file_id, a.file_mime ?? '') : null,
    poster: a.poster_file_id ? fileRef(a.poster_file_id, a.poster_mime ?? 'image/jpeg') : null,
    width: a.width,
    height: a.height,
    durationMs: a.duration_ms,
    caption: a.caption,
    addToMedia: a.add_to_media === 1,
    mediaId,
  };
}

function voiceOf(v: StoredVoice, files: Map<string, string>): VoiceNote {
  return {
    status: v.status,
    file:
      v.status === 'ready' && v.fileId
        ? fileRef(v.fileId, files.get(v.fileId) ?? 'audio/mp4')
        : null,
    durationMs: v.durationMs,
    peaks: v.peaks,
    transcript: v.transcript,
  };
}

function gifOf(g: StoredGif, assets: Map<string, AssetRow>): ChatGif | null {
  if (g.source === 'giphy') return { ...g };
  const a = assets.get(g.assetId);
  if (!a) return null;
  const url = `/api/files/${a.file_id}`;
  return {
    source: 'house',
    id: a.id,
    title: g.title || a.name,
    url,
    mp4: a.mime === 'video/mp4' ? url : null,
    width: g.width,
    height: g.height,
  };
}

function stickerOf(assetId: string, assets: Map<string, AssetRow>) {
  const a = assets.get(assetId);
  if (!a) return null;
  return { id: a.id, name: a.name, url: `/api/files/${a.file_id}`, removed: a.removed_at !== null };
}

function pollOf(
  p: StoredPoll,
  votes: { option_id: string; n: number }[],
  myVote: string | null,
  opts: { canClose: boolean },
): ChatPoll {
  const options = p.options.map((o) => ({
    id: o.id,
    text: o.text,
    votes: votes.find((x) => x.option_id === o.id)?.n ?? 0,
  }));
  return {
    question: p.question,
    options,
    total: options.reduce((n, o) => n + o.votes, 0),
    myVote,
    closedAt: p.closedAt,
    canClose: opts.canClose,
  };
}

function locationOf(
  l: LocationRow,
  me: string,
  now: number,
  offRamp: { lat: number; lon: number } | null,
  /** Guests whose window has closed still see the share, but not where the person is now. */
  viewerCanPost: boolean,
): LiveLocation {
  const active = locationActive(l, now);
  const shown = active && (viewerCanPost || l.user_id === me);
  const here = shown && l.lat !== null && l.lon !== null ? { lat: l.lat, lon: l.lon } : null;
  return {
    active,
    endsAt: l.ends_at,
    lat: here?.lat ?? null,
    lon: here?.lon ?? null,
    accuracyM: shown ? l.accuracy_m : null,
    updatedAt: l.updated_at,
    milesToOffRamp: here && offRamp ? Math.round(milesBetween(here, offRamp) * 10) / 10 : null,
    mine: l.user_id === me,
  };
}

function previewOf(
  p:
    | {
        url: string;
        status: string;
        site: string;
        title: string;
        description: string;
        image_file_id: string | null;
        image_mime: string | null;
      }
    | undefined,
): LinkPreview | null {
  if (!p || p.status !== 'ready') return null;
  return {
    url: p.url,
    site: p.site,
    title: p.title,
    description: p.description,
    image: p.image_file_id ? fileRef(p.image_file_id, p.image_mime ?? 'image/jpeg') : null,
  };
}

// ---- Pages, changes and unread counts ----

export interface Place {
  writtenAt: number;
  seq: number;
}

/**
 * A page of the main chat in chat order: the newest, or `limit` before or after a place.
 * hasBefore/hasAfter say whether there's more that way.
 */
export function pageMessages(
  s: Services,
  v: Viewer,
  opts: { before?: Place; after?: Place; limit: number },
): { rows: MessageRow[]; hasBefore: boolean; hasAfter: boolean } {
  const vis = visibleSql(v, 'm');
  const base = `SELECT m.* FROM messages m WHERE ${IN_MAIN} AND ${vis.sql}`;
  const { limit } = opts;
  if (opts.after) {
    const rows = s.db
      .prepare(`${base} AND (m.written_at, m.seq) > (?, ?) ORDER BY m.written_at, m.seq LIMIT ?`)
      .all(...vis.params, opts.after.writtenAt, opts.after.seq, limit + 1) as MessageRow[];
    const hasAfter = rows.length > limit;
    return {
      rows: rows.slice(0, limit),
      hasAfter,
      hasBefore: existsBefore(s, v, opts.after, true),
    };
  }
  const rows = (
    opts.before
      ? s.db
          .prepare(
            `${base} AND (m.written_at, m.seq) < (?, ?) ORDER BY m.written_at DESC, m.seq DESC LIMIT ?`,
          )
          .all(...vis.params, opts.before.writtenAt, opts.before.seq, limit + 1)
      : s.db
          .prepare(`${base} ORDER BY m.written_at DESC, m.seq DESC LIMIT ?`)
          .all(...vis.params, limit + 1)
  ) as MessageRow[];
  const hasBefore = rows.length > limit;
  return {
    rows: rows.slice(0, limit).reverse(),
    hasBefore,
    hasAfter: opts.before ? existsAfter(s, v, opts.before, true) : false,
  };
}

function existsBefore(s: Services, v: Viewer, p: Place, inclusive: boolean): boolean {
  const vis = visibleSql(v, 'm');
  return !!s.db
    .prepare(
      `SELECT 1 FROM messages m WHERE ${IN_MAIN} AND ${vis.sql}
         AND (m.written_at, m.seq) ${inclusive ? '<=' : '<'} (?, ?) LIMIT 1`,
    )
    .get(...vis.params, p.writtenAt, p.seq);
}

function existsAfter(s: Services, v: Viewer, p: Place, inclusive: boolean): boolean {
  const vis = visibleSql(v, 'm');
  return !!s.db
    .prepare(
      `SELECT 1 FROM messages m WHERE ${IN_MAIN} AND ${vis.sql}
         AND (m.written_at, m.seq) ${inclusive ? '>=' : '>'} (?, ?) LIMIT 1`,
    )
    .get(...vis.params, p.writtenAt, p.seq);
}

/** The page around a message: about half before it (with it) and half after. */
export function pageAround(
  s: Services,
  v: Viewer,
  target: MessageRow,
  limit: number,
): { rows: MessageRow[]; hasBefore: boolean; hasAfter: boolean } {
  const at = { writtenAt: target.written_at, seq: target.seq };
  const afterCount = Math.floor((limit - 1) / 2);
  const older = pageMessages(s, v, {
    before: { writtenAt: at.writtenAt, seq: at.seq + 1 },
    limit: limit - afterCount,
  });
  const newer = pageMessages(s, v, { after: at, limit: afterCount });
  return {
    rows: [...older.rows, ...newer.rows],
    hasBefore: older.hasBefore,
    hasAfter: afterCount > 0 ? newer.hasAfter : existsAfter(s, v, at, false),
  };
}

/** Too many changes to send: the app reloads instead. */
export const CHANGES_MAX = 500;

/** Messages (main chat and threads) changed after `since`, in chat order. */
export function changedSince(
  s: Services,
  v: Viewer,
  since: number,
): { rows: MessageRow[]; reset: boolean } {
  const vis = visibleSql(v, 'm');
  const rows = s.db
    .prepare(
      `SELECT m.* FROM messages m WHERE m.rev > ? AND ${vis.sql}
       ORDER BY m.written_at, m.seq LIMIT ?`,
    )
    .all(since, ...vis.params, CHANGES_MAX + 1) as MessageRow[];
  return rows.length > CHANGES_MAX ? { rows: [], reset: true } : { rows, reset: false };
}

/**
 * How far someone has read. Before they first read anything, it's where the chat was when they
 * joined: new members can scroll all past chat, but it isn't new to them. (No row is stored for
 * that, so "Seen by" on older messages doesn't list them.)
 */
export function lastReadSeq(db: DB, userId: string): number {
  const row = db
    .prepare('SELECT last_read_seq, read_at FROM chat_members WHERE user_id = ?')
    .get(userId) as { last_read_seq: number; read_at: number | null } | undefined;
  if (row && row.read_at !== null) return row.last_read_seq;
  const joined = db
    .prepare(
      `SELECT m.seq FROM messages m JOIN users u ON u.id = ?
       WHERE m.created_at < u.created_at ORDER BY m.seq DESC LIMIT 1`,
    )
    .get(userId) as { seq: number } | undefined;
  return Math.max(row?.last_read_seq ?? 0, joined?.seq ?? 0);
}

/** Unread: main-chat messages the viewer can see, after their read point, not theirs, not deleted. */
function unreadWhere(db: DB, v: Viewer): { sql: string; params: (number | string)[] } {
  const vis = visibleSql(v, 'm');
  return {
    sql: `${IN_MAIN} AND ${vis.sql} AND m.seq > ? AND m.deleted IS NULL
      AND (m.author_id IS NULL OR m.author_id != ?)`,
    params: [...vis.params, lastReadSeq(db, v.user.id), v.user.id],
  };
}

export function unreadCount(s: Services, v: Viewer): number {
  const w = unreadWhere(s.db, v);
  return (
    s.db.prepare(`SELECT count(*) AS n FROM messages m WHERE ${w.sql}`).get(...w.params) as {
      n: number;
    }
  ).n;
}

/** Where opening the chat jumps to: the first unread message in chat order. */
export function firstUnreadId(s: Services, v: Viewer): string | null {
  const w = unreadWhere(s.db, v);
  const row = s.db
    .prepare(`SELECT m.id FROM messages m WHERE ${w.sql} ORDER BY m.written_at, m.seq LIMIT 1`)
    .get(...w.params) as { id: string } | undefined;
  return row?.id ?? null;
}
