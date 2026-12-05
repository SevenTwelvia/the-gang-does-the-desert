import type { z } from 'zod';
import {
  checkMessageText,
  clampWrittenAt,
  findMentions,
  firstLink,
  type MessageKind,
  type sendMessageSchema,
} from '@dg/shared';
import { whisperReady } from '../config';
import { tx } from '../db';
import { sniffImage } from '../files/store';
import { HttpError, badRequest, conflict, notFound, tooMany } from '../http/errors';
import type { Services } from '../services';
import { getUpload, type UploadRow } from '../uploads/repo';
import type { UserRow } from '../users/repo';
import { newId } from '../util/crypto';
import { canSeeMessage, requirePost, viewerFor, type Viewer } from './access';
import {
  announce,
  endLocation,
  getAsset,
  getMessage,
  indexMessage,
  nextRev,
  nextSeq,
  touchRelated,
  type MessageData,
  type MessageRow,
  type StoredGif,
} from './repo';
import { pushNewMessage } from './notify';

type SendInput = z.output<typeof sendMessageSchema>;

/** Messages one person may send per minute (a burst from the outbox fits). */
const SENDS_PER_MINUTE = 60;
/** Link previews are fetched again after a week. */
const PREVIEW_STALE_MS = 7 * 24 * 3_600_000;

export const MESSAGE_NOT_FOUND = 'We couldn’t find that message.';

/** A message the viewer can see, or a 404. */
export function seeMessage(s: Services, v: Viewer, id: string): MessageRow {
  const m = getMessage(s.db, id);
  if (!m || !canSeeMessage(v, m)) throw notFound(MESSAGE_NOT_FOUND);
  return m;
}

/**
 * Who a message mentions: the ids sent, kept only for people who can see the message and whose
 * "@Nickname" is in the text, plus @everyone from the text.
 */
export function cleanMentions(
  s: Services,
  text: string,
  ids: string[],
  m: Pick<MessageRow, 'written_at' | 'trip_id'>,
): { everyone: boolean; ids: string[] } {
  const now = s.now();
  const people = [...new Set(ids)]
    .map((id) => s.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined)
    .filter((u): u is UserRow => !!u && u.status === 'active')
    .filter((u) => canSeeMessage(viewerFor(s.db, u, now), m));
  const found = findMentions(text, people);
  return {
    everyone: found.some((f) => f.everyone),
    ids: [...new Set(found.map((f) => f.personId).filter((x): x is string => !!x))],
  };
}

/** GIPHY GIFs must come from GIPHY's own picture servers (or, in tests, the fake). */
export function isGiphyMedia(s: Services, url: string): boolean {
  const fake = s.config.outsideServicesUrl;
  if (fake) return url.startsWith(`${new URL(fake).origin}/`);
  return /^https:\/\/(media\d*|i)\.giphy\.com\//.test(url);
}

/**
 * Saves the first link's preview row ('pending' when new) and says whether it needs fetching
 * (new, or older than a week). Inside the message's transaction.
 */
export function notePreview(s: Services, url: string | null): boolean {
  if (!url) return false;
  const now = s.now();
  const added = s.db
    .prepare(
      "INSERT OR IGNORE INTO link_previews (url, status, fetched_at) VALUES (?, 'pending', ?)",
    )
    .run(url, now);
  if (added.changes) return true;
  const row = s.db
    .prepare('SELECT status, fetched_at FROM link_previews WHERE url = ?')
    .get(url) as { status: string; fetched_at: number };
  return row.status !== 'pending' && row.fetched_at <= now - PREVIEW_STALE_MS;
}

/** Tells the preview fetcher (if any) about a link, without letting it break the send. */
export function askPreview(s: Services, url: string | null, needed: boolean): void {
  if (!url || !needed) return;
  try {
    s.chat.onPreviewNeeded(url);
  } catch {
    /* previews are a nice-to-have */
  }
}

/** Starts the chat-media job (videos and voice notes) when it's there (wave 2 adds it). */
export function kickMedia(s: Services): void {
  if (s.db.prepare("SELECT 1 FROM jobs WHERE name = 'chat-media'").get()) s.jobs.kick('chat-media');
}

function finishedUpload(s: Services, userId: string, id: string, purpose: 'chat' | 'voice') {
  const u = getUpload(s.db, id);
  if (!u || u.user_id !== userId || u.purpose !== purpose) {
    throw badRequest('That upload is gone. Attach it again.', 'uploads');
  }
  if (u.done_at === null) throw conflict('That upload isn’t finished yet.');
  if (u.used_at !== null) throw conflict('That upload is already in a message.');
  return u;
}

function kindOf(input: SendInput): MessageKind {
  if (input.uploads.length) return 'media';
  if (input.voice) return 'voice';
  if (input.gif) return 'gif';
  if (input.sticker) return 'sticker';
  if (input.poll) return 'poll';
  if (input.location) return 'location';
  return 'text';
}

/**
 * Sends a message (requirements §8). A repeated clientId from the same person returns the
 * message already saved. Returns the row and whether it's new.
 */
export function sendMessage(
  s: Services,
  v: Viewer,
  input: SendInput,
): { row: MessageRow; created: boolean } {
  const me = v.user.id;
  const existing = s.db
    .prepare('SELECT * FROM messages WHERE author_id = ? AND client_id = ?')
    .get(me, input.clientId) as MessageRow | undefined;
  if (existing) return { row: existing, created: false };
  requirePost(v);
  if (s.limits.hit(`chat-send:${me}`, 60_000) > SENDS_PER_MINUTE) {
    throw tooMany('That’s a lot of messages at once. Try again in a minute.');
  }
  const now = s.now();
  let writtenAt = clampWrittenAt(input.writtenAt, now);
  // A guest's late message still has to land inside their window, or they couldn't see it.
  if (!canSeeMessage(v, { written_at: writtenAt, trip_id: null })) writtenAt = now;

  let threadId: string | null = null;
  if (input.threadId) {
    const t = seeMessage(s, v, input.threadId);
    // Replying to a reply stays in the same thread: threadId is always the first message.
    threadId = (t.thread_id ? seeMessage(s, v, t.thread_id) : t).id;
  }
  if (input.replyTo) {
    const q = getMessage(s.db, input.replyTo);
    if (!q || !canSeeMessage(v, q))
      throw notFound('We couldn’t find the message you’re replying to.');
  }

  const kind = kindOf(input);
  const place = { written_at: writtenAt, trip_id: null };
  const text = input.text;
  const data: MessageData = {};
  if (text) {
    const mentions = cleanMentions(s, text, input.mentions, place);
    if (mentions.everyone || mentions.ids.length) data.mentions = mentions;
    data.link = firstLink(text);
  }
  if (input.gif) data.gif = gifData(s, input.gif);
  if (input.sticker) {
    const a = getAsset(s.db, input.sticker);
    if (!a || a.kind !== 'sticker' || a.removed_at !== null) {
      throw badRequest('That sticker isn’t available anymore.', 'sticker');
    }
    data.sticker = { assetId: a.id };
  }
  if (input.poll) {
    data.poll = {
      question: input.poll.question,
      options: input.poll.options.map((t, i) => ({ id: `o${i + 1}`, text: t })),
      closedAt: null,
    };
  }
  const captions = input.uploads.map((u) => {
    const c = checkMessageText(u.caption);
    if (!c.ok) throw badRequest(c.error, 'uploads');
    return c.value;
  });

  const id = newId();
  let needsMedia = false;
  let previewNeeded = false;
  const rev = tx(s.db, () => {
    // Uploads are checked inside the transaction so one can't land in two messages.
    const uploads = input.uploads.map((u) => finishedUpload(s, me, u.id, 'chat'));
    let voiceUpload: UploadRow | null = null;
    if (input.voice) {
      voiceUpload = finishedUpload(s, me, input.voice.upload, 'voice');
      data.voice = {
        durationMs: input.voice.durationMs,
        peaks: input.voice.peaks,
        status: 'processing',
        fileId: null,
        sourceFileId: voiceUpload.file_id,
        transcript: { status: whisperReady(s.config) ? 'pending' : 'unavailable' },
      };
      needsMedia = true;
    }
    previewNeeded = notePreview(s, data.link ?? null);
    const rev = nextRev(s.db);
    s.db
      .prepare(
        `INSERT INTO messages (id, seq, rev, client_id, author_id, kind, body, data, reply_to,
           thread_id, in_chat, written_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        nextSeq(s.db),
        rev,
        input.clientId,
        me,
        kind,
        text,
        JSON.stringify(data),
        input.replyTo ?? null,
        threadId,
        threadId && !input.alsoInChat ? 0 : 1,
        writtenAt,
        now,
      );
    uploads.forEach((u, i) => {
      if (attach(s, id, u, i, captions[i]!, input.addToMedia)) needsMedia = true;
    });
    for (const u of [...uploads, ...(voiceUpload ? [voiceUpload] : [])]) {
      s.db.prepare('UPDATE uploads SET used_at = ? WHERE id = ?').run(now, u.id);
    }
    if (input.location) {
      const l = input.location;
      s.db
        .prepare(
          `INSERT INTO live_locations (message_id, user_id, lat, lon, accuracy_m, started_at,
             updated_at, ends_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          me,
          l.lat,
          l.lon,
          l.accuracyM,
          now,
          now,
          l.minutes ? now + l.minutes * 60_000 : null,
        );
    }
    indexMessage(s.db, id);
    touchRelated(s.db, id, rev);
    return rev;
  });
  const row = getMessage(s.db, id)!;
  announce(s, row, rev);
  // One live location per person: a new share ends the one before.
  if (input.location) {
    const before = s.db
      .prepare(
        'SELECT message_id FROM live_locations WHERE user_id = ? AND message_id != ? AND stopped_at IS NULL',
      )
      .all(me, id) as { message_id: string }[];
    for (const b of before) endLocation(s, b.message_id, now);
  }
  pushNewMessage(s, row);
  if (needsMedia) kickMedia(s);
  askPreview(s, data.link ?? null, previewNeeded);
  return { row, created: true };
}

function gifData(s: Services, gif: NonNullable<SendInput['gif']>): StoredGif {
  if (gif.source === 'giphy') {
    if (!isGiphyMedia(s, gif.url) || (gif.mp4 !== null && !isGiphyMedia(s, gif.mp4))) {
      throw badRequest('GIFs come from GIPHY or the house GIFs.', 'gif');
    }
    return { ...gif };
  }
  const a = getAsset(s.db, gif.id);
  if (!a || a.kind !== 'gif' || a.removed_at !== null) {
    throw badRequest('That GIF isn’t available anymore.', 'gif');
  }
  return { source: 'house', assetId: a.id, title: a.name, width: a.width, height: a.height };
}

/**
 * Adds one finished upload to a message: photos (checked by their first bytes) are ready at
 * once; videos wait for the chat-media job. Returns whether it needs converting.
 */
function attach(
  s: Services,
  messageId: string,
  u: UploadRow,
  position: number,
  caption: string,
  addToMedia: boolean,
): boolean {
  const attachmentId = newId();
  const insert = s.db.prepare(
    `INSERT INTO message_attachments (id, message_id, position, type, status, source_file_id,
       file_id, width, height, duration_ms, caption, add_to_media)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  if (u.mime.startsWith('video/')) {
    insert.run(
      attachmentId,
      messageId,
      position,
      'video',
      'processing',
      u.file_id,
      null,
      u.width,
      u.height,
      u.duration_ms,
      caption,
      addToMedia ? 1 : 0,
    );
    return true;
  }
  const head = s.files.readRange(u.file_id, 0, 15);
  const mime = head ? sniffImage(head) : null;
  if (!mime) {
    throw new HttpError(400, 'bad_request', 'Photos must be JPEG, PNG or WebP.', {
      field: 'uploads',
    });
  }
  s.db
    .prepare('UPDATE files SET mime = ?, kind = ? WHERE id = ?')
    .run(mime, 'chat-photo', u.file_id);
  insert.run(
    attachmentId,
    messageId,
    position,
    'photo',
    'ready',
    null,
    u.file_id,
    u.width,
    u.height,
    null,
    caption,
    addToMedia ? 1 : 0,
  );
  s.db
    .prepare(
      "INSERT INTO message_files (file_id, message_id, role, attachment_id) VALUES (?, ?, 'photo', ?)",
    )
    .run(u.file_id, messageId, attachmentId);
  return false;
}
