import type { FastifyInstance } from 'fastify';
import {
  CHAT_TRASH_DAYS,
  GIPHY_RATING,
  PIN_BANNER_COUNT,
  changesQuerySchema,
  editMessageSchema,
  firstLink,
  messagesQuerySchema,
  muteSchema,
  parseCursor,
  reactSchema,
  readSchema,
  sendMessageSchema,
  setTitleSchema,
  tripStatus,
  voteSchema,
  type ChatBadge,
  type ChatChanges,
  type ChatMessage,
  type ChatMute,
  type ChatState,
  type GuestWindow,
  type MessagePage,
  type PersonLite,
  type SeenBy,
  type ThreadListItem,
  type ThreadView,
} from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { whisperReady } from '../config';
import { tx } from '../db';
import { badRequest, conflict, forbidden, parse, tooMany } from '../http/errors';
import type { Services } from '../services';
import { canSeeTrip, currentTrip, dates, toLite } from '../trips/repo';
import type { UserRow } from '../users/repo';
import {
  activeViewers,
  canPost,
  canSeeMessage,
  chatViewer,
  openGuestWindows,
  requirePost,
  visibleSql,
  type Viewer,
  type VisibleRow,
} from './access';
import { registerLocationRoutes, liveShares } from './locations';
import { isMuted } from './notify';
import { visibleOnlineIds } from './presence';
import { MESSAGE_IN_USE, TRANSCRIPT_IN_USE, messagesInPrizes } from '../prizes/access';
import { prizeItemsChanged } from '../prizes/events';
import { reigning } from '../prizes/repo';
import {
  announce,
  changedSince,
  currentRev,
  endExpiredLocations,
  endLocation,
  firstUnreadId,
  getMessage,
  indexMessage,
  lastReadSeq,
  pageAround,
  pageMessages,
  parseData,
  toMessage,
  toMessages,
  touch,
  unreadCount,
  type MessageRow,
} from './repo';
import {
  askPreview,
  cleanMentions,
  kickMedia,
  notePreview,
  seeMessage,
  seeThread,
  sendMessage,
} from './send';
import {
  createChatItems,
  messageCovers,
  messageMediaChanged,
  restoreChatItems,
} from '../media/chatLink';

const DAY = 24 * 3_600_000;
/** Reactions one person may leave on one message. */
const REACTIONS_PER_PERSON = 20;

interface MemberRow {
  user_id: string;
  last_read_seq: number;
  read_at: number | null;
  muted_until: number | null;
  mentions_only: 0 | 1;
}

function memberRow(s: Services, userId: string): MemberRow | undefined {
  return s.db.prepare('SELECT * FROM chat_members WHERE user_id = ?').get(userId) as
    MemberRow | undefined;
}

function muteOf(row: MemberRow | undefined, now: number): ChatMute {
  return {
    until: !isMuted(row, now) ? null : row!.muted_until === -1 ? 'forever' : row!.muted_until,
    mentionsOnly: row?.mentions_only === 1,
  };
}

/** Saves a change to one message, gives it the next rev and tells who can see it. */
function change(s: Services, m: MessageRow, fn: () => void, onlyUserId?: string): void {
  const rev = tx(s.db, () => {
    fn();
    return touch(s.db, m.id);
  });
  announce(s, getMessage(s.db, m.id)!, rev, onlyUserId);
}

/** Visible, not unsent or removed: what reacting, voting and pinning need. */
function liveMessage(s: Services, v: Viewer, id: string): MessageRow {
  const m = seeMessage(s, v, id);
  if (m.deleted || m.erased_at) throw conflict('That message was deleted.');
  return m;
}

function pinnedRows(s: Services, v: Viewer, limit = -1): MessageRow[] {
  const vis = visibleSql(v, 'm');
  return s.db
    .prepare(
      `SELECT m.* FROM message_pins p JOIN messages m ON m.id = p.message_id
       WHERE ${vis.sql} AND m.deleted IS NULL ORDER BY p.pinned_at DESC, p.rowid DESC LIMIT ?`,
    )
    .all(...vis.params, limit) as MessageRow[];
}

function bookmarkRows(s: Services, v: Viewer): MessageRow[] {
  const vis = visibleSql(v, 'm');
  return s.db
    .prepare(
      `SELECT m.* FROM message_bookmarks b JOIN messages m ON m.id = b.message_id
       WHERE b.user_id = ? AND ${vis.sql} AND m.deleted IS NULL
       ORDER BY b.created_at DESC, b.rowid DESC`,
    )
    .all(v.user.id, ...vis.params) as MessageRow[];
}

/** Members, by nickname. */
function memberList(s: Services): PersonLite[] {
  const rows = s.db
    .prepare(
      "SELECT * FROM users WHERE status = 'active' AND kind = 'member' ORDER BY nickname COLLATE NOCASE",
    )
    .all() as UserRow[];
  return rows.map(toLite);
}

/** Members see guests who can see the chat now; guests see their own windows. */
function windowsFor(s: Services, v: Viewer): GuestWindow[] {
  return v.member ? openGuestWindows(s) : v.windows;
}

/** A thread's first message as a guest who can't see it gets it: no writer, words or extras. */
function hiddenRoot(m: ChatMessage): ChatMessage {
  return {
    ...m,
    clientId: null,
    author: null,
    kind: 'text',
    text: '',
    late: false,
    editedAt: null,
    deleted: null,
    replyTo: null,
    mentions: { everyone: false, people: [] },
    mentionsMe: false,
    reactions: [],
    attachments: [],
    voice: null,
    gif: null,
    sticker: null,
    poll: null,
    location: null,
    preview: null,
    system: null,
    media: null,
    pinned: null,
    title: null,
    bookmarked: false,
    bookmarkTitle: null,
    seenCount: null,
    canEdit: false,
    canUnsend: false,
    canRemove: false,
    canRestore: false,
  };
}

function hasLiveThreadReplies(s: Services, messageId: string): boolean {
  return !!s.db
    .prepare('SELECT 1 FROM messages WHERE thread_id = ? AND deleted IS NULL LIMIT 1')
    .get(messageId);
}

export function registerChatRoutes(app: FastifyInstance, s: Services): void {
  const viewer = (req: Parameters<typeof requireAuth>[0]) => chatViewer(s, requireAuth(req).user);
  const message = (v: Viewer, id: string) => toMessage(s, v, getMessage(s.db, id)!);
  const msgId = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get('/api/chat', async (req): Promise<ChatState> => {
    const v = viewer(req);
    endExpiredLocations(s);
    const now = s.now();
    const member = memberRow(s, v.user.id);
    const open = openGuestWindows(s);
    const trip = currentTrip(s.db, now);
    const vis = visibleSql(v, 'm');
    const pinCount = (
      s.db
        .prepare(
          `SELECT count(*) AS n FROM message_pins p JOIN messages m ON m.id = p.message_id
           WHERE ${vis.sql} AND m.deleted IS NULL`,
        )
        .get(...vis.params) as { n: number }
    ).n;
    const threadCount = (
      s.db
        .prepare(
          `SELECT count(DISTINCT m.thread_id) AS n FROM messages m
           WHERE m.thread_id IS NOT NULL AND m.deleted IS NULL AND ${vis.sql}`,
        )
        .get(...vis.params) as { n: number }
    ).n;
    return {
      lastReadSeq: lastReadSeq(s.db, v.user.id),
      unread: unreadCount(s, v),
      firstUnreadId: firstUnreadId(s, v),
      pins: toMessages(s, v, pinnedRows(s, v, PIN_BANNER_COUNT)),
      pinCount,
      bookmarkCount: bookmarkRows(s, v).length,
      threadCount,
      mute: muteOf(member, now),
      memberCount: memberList(s).length,
      guestCount: new Set(open.map((w) => w.person.id)).size,
      guestWindows: windowsFor(s, v),
      canPost: canPost(v),
      isGuest: !v.member,
      giphy: s.config.giphyApiKey
        ? { apiKey: s.config.giphyApiKey, base: s.config.giphyBase, rating: GIPHY_RATING }
        : null,
      transcripts: whisperReady(s.config),
      addToMediaDefault: !!trip && tripStatus(dates(trip), now) === 'during',
      rev: currentRev(s.db),
      // Crown wearers from the latest revealed ceremony (on a trip this person can see).
      reigning: reigning(s, v),
      online: visibleOnlineIds(s, v),
    };
  });

  app.get('/api/chat/badge', async (req): Promise<ChatBadge> => {
    const v = viewer(req);
    endExpiredLocations(s);
    return { unread: unreadCount(s, v), live: liveShares(s, v) };
  });

  app.get('/api/chat/messages', async (req): Promise<MessagePage> => {
    const v = viewer(req);
    endExpiredLocations(s);
    const q = parse(messagesQuerySchema, req.query);
    let page;
    if (q.around) {
      let target = seeMessage(s, v, q.around);
      // A reply only in its thread sits in the chat at its thread's first message.
      if (target.thread_id && target.in_chat === 0) target = seeMessage(s, v, target.thread_id);
      page = pageAround(s, v, target, q.limit);
    } else {
      const before = q.before ? parseCursor(q.before) : undefined;
      const after = q.after ? parseCursor(q.after) : undefined;
      if (before === null || after === null) throw badRequest('That isn’t a place in the chat.');
      page = pageMessages(s, v, {
        ...(before ? { before } : {}),
        ...(after && !before ? { after } : {}),
        limit: q.limit,
      });
    }
    return {
      messages: toMessages(s, v, page.rows),
      hasBefore: page.hasBefore,
      hasAfter: page.hasAfter,
    };
  });

  app.get('/api/chat/changes', async (req): Promise<ChatChanges> => {
    const v = viewer(req);
    endExpiredLocations(s);
    const { since } = parse(changesQuerySchema, req.query);
    // Read the number first: anything changing meanwhile comes again next time.
    const rev = currentRev(s.db);
    const { rows, reset } = changedSince(s, v, since);
    return { messages: toMessages(s, v, rows), rev, reset };
  });

  app.post('/api/chat/messages', async (req, reply): Promise<ChatMessage> => {
    const v = viewer(req);
    const input = parse(sendMessageSchema, req.body);
    const { row, created } = sendMessage(s, v, input);
    reply.code(created ? 201 : 200);
    return toMessage(s, v, row);
  });

  app.patch('/api/chat/messages/:id', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    const m = liveMessage(s, v, msgId(req));
    if (m.author_id !== v.user.id) throw forbidden('Only the writer can edit a message.');
    if (m.kind !== 'text' && m.kind !== 'media') {
      throw badRequest('Only text and captions can be edited.');
    }
    // A quote in Prizes keeps the words people voted on.
    if (messagesInPrizes(s.db, [m.id]).get(m.id) === 'message') throw conflict(MESSAGE_IN_USE);
    requirePost(v);
    const input = parse(editMessageSchema, req.body);
    const data = parseData(m.data);
    const mentions = cleanMentions(s, input.text, input.mentions, m);
    if (mentions.everyone || mentions.ids.length) data.mentions = mentions;
    else delete data.mentions;
    data.link = firstLink(input.text);
    let previewNeeded = false;
    change(s, m, () => {
      previewNeeded = notePreview(s, data.link ?? null);
      s.db
        .prepare('UPDATE messages SET body = ?, data = ?, edited_at = ? WHERE id = ?')
        .run(input.text, JSON.stringify(data), s.now(), m.id);
      indexMessage(s.db, m.id);
    });
    // Edits notify nobody.
    askPreview(s, v.user.id, data.link ?? null, previewNeeded);
    return message(v, m.id);
  });

  // Unsend (the writer) or remove (an admin): both go to the 30-day trash and unpin.
  app.delete('/api/chat/messages/:id', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    const m = seeMessage(s, v, msgId(req));
    if (m.deleted || m.erased_at) return message(v, m.id);
    const mine = m.author_id === v.user.id;
    if (!mine && !v.admin) throw forbidden('Only the writer or an admin can delete a message.');
    // Used in Prizes (the message, or one of its photos or videos): its writer can't unsend
    // it; an admin can still remove someone else's.
    if (mine && messagesInPrizes(s.db, [m.id]).has(m.id)) throw conflict(MESSAGE_IN_USE);
    const now = s.now();
    const covers = messageCovers(s, m.id);
    change(s, m, () => {
      s.db
        .prepare('UPDATE messages SET deleted = ?, deleted_at = ?, deleted_by = ? WHERE id = ?')
        .run(mine ? 'unsent' : 'removed', now, v.user.id, m.id);
      s.db.prepare('DELETE FROM message_pins WHERE message_id = ?').run(m.id);
      if (m.thread_id !== null || !hasLiveThreadReplies(s, m.id)) {
        s.db.prepare('UPDATE messages SET title = NULL WHERE id = ?').run(m.id);
      }
      indexMessage(s.db, m.id);
      if (m.thread_id) indexMessage(s.db, m.thread_id);
    });
    if (m.kind === 'location') endLocation(s, m.id, now);
    // Its photos and videos in Media leave with it (until it's restored).
    messageMediaChanged(s, m.id, covers);
    // Prizes shows it (or one of its photos or videos) as unavailable now.
    prizeItemsChanged(s, { messageIds: [m.id] });
    return message(v, m.id);
  });

  app.post('/api/chat/messages/:id/restore', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    const m = seeMessage(s, v, msgId(req));
    if (!m.deleted) return message(v, m.id);
    if (m.erased_at || (m.deleted_at ?? 0) + CHAT_TRASH_DAYS * DAY <= s.now()) {
      throw conflict('That message was erased after 30 days in the trash.');
    }
    const writer = m.deleted === 'unsent' && m.author_id === v.user.id && canPost(v);
    if (!writer && !v.admin) {
      throw forbidden(
        m.deleted === 'removed'
          ? 'Only an admin can restore a removed message.'
          : 'Only the writer or an admin can restore it.',
      );
    }
    const covers = messageCovers(s, m.id);
    change(s, m, () => {
      s.db
        .prepare(
          'UPDATE messages SET deleted = NULL, deleted_at = NULL, deleted_by = NULL WHERE id = ?',
        )
        .run(m.id);
      indexMessage(s.db, m.id);
      if (m.thread_id) indexMessage(s.db, m.thread_id);
    });
    // Videos and voice notes wait in the trash; converting carries on now.
    if (m.kind === 'voice' || m.kind === 'media') kickMedia(s);
    messageMediaChanged(s, m.id, covers);
    // Back in Prizes too, where it's used there.
    prizeItemsChanged(s, { messageIds: [m.id] });
    return message(v, m.id);
  });

  /**
   * "Add to Media" from the actions sheet: the writer adds a sent message's photos and videos
   * to the current trip's Media (those not already there).
   */
  app.post('/api/chat/messages/:id/add-to-media', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    const m = liveMessage(s, v, msgId(req));
    if (m.author_id !== v.user.id) throw forbidden('Only the writer can add these to Media.');
    if (m.kind !== 'media') throw badRequest('Only photos and videos go to Media.');
    const trip = currentTrip(s.db, v.now);
    if (!trip || !canSeeTrip(s.db, v.user, trip, v.now)) {
      throw conflict('There’s no trip of yours to add them to.');
    }
    const marked = s.db
      .prepare(
        'UPDATE message_attachments SET add_to_media = 1 WHERE message_id = ? AND add_to_media = 0',
      )
      .run(m.id);
    // Ones the writer deleted in Media come back from its trash; already made items change
    // nothing; the message updates either way ("Also in Media").
    const restored = restoreChatItems(s, m.id, v.user.id);
    if (!createChatItems(s, m.id) && !restored && marked.changes) change(s, m, () => undefined);
    return message(v, m.id);
  });

  app.put('/api/chat/messages/:id/reactions', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    requirePost(v);
    const m = liveMessage(s, v, msgId(req));
    const { emoji, on } = parse(reactSchema, req.body);
    const has = s.db
      .prepare('SELECT 1 FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
      .get(m.id, v.user.id, emoji);
    if (on === !!has) return message(v, m.id);
    if (on) {
      const count = s.db
        .prepare('SELECT count(*) AS n FROM message_reactions WHERE message_id = ? AND user_id = ?')
        .get(m.id, v.user.id) as { n: number };
      if (count.n >= REACTIONS_PER_PERSON) throw tooMany('That’s plenty of reactions.');
    }
    change(s, m, () => {
      if (on) {
        s.db
          .prepare(
            'INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)',
          )
          .run(m.id, v.user.id, emoji, s.now());
      } else {
        s.db
          .prepare(
            'DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?',
          )
          .run(m.id, v.user.id, emoji);
      }
    });
    return message(v, m.id);
  });

  app.put('/api/chat/messages/:id/vote', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    requirePost(v);
    const m = liveMessage(s, v, msgId(req));
    const poll = parseData(m.data).poll;
    if (m.kind !== 'poll' || !poll) throw badRequest('That isn’t a poll.');
    if (poll.closedAt !== null) throw conflict('This poll is closed.');
    const { optionId } = parse(voteSchema, req.body);
    if (optionId !== null && !poll.options.some((o) => o.id === optionId)) {
      throw badRequest('That isn’t one of the choices.', 'optionId');
    }
    change(s, m, () => {
      if (optionId === null) {
        s.db
          .prepare('DELETE FROM poll_votes WHERE message_id = ? AND user_id = ?')
          .run(m.id, v.user.id);
      } else {
        s.db
          .prepare(
            `INSERT INTO poll_votes (message_id, user_id, option_id, created_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (message_id, user_id) DO UPDATE SET option_id = excluded.option_id,
               created_at = excluded.created_at`,
          )
          .run(m.id, v.user.id, optionId, s.now());
      }
    });
    return message(v, m.id);
  });

  app.post('/api/chat/messages/:id/close-poll', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    const m = liveMessage(s, v, msgId(req));
    const data = parseData(m.data);
    if (m.kind !== 'poll' || !data.poll) throw badRequest('That isn’t a poll.');
    if (m.author_id !== v.user.id) throw forbidden('Only whoever started the poll can close it.');
    requirePost(v);
    if (data.poll.closedAt !== null) return message(v, m.id);
    data.poll.closedAt = s.now();
    change(s, m, () => {
      s.db.prepare('UPDATE messages SET data = ? WHERE id = ?').run(JSON.stringify(data), m.id);
    });
    return message(v, m.id);
  });

  // Anyone who can post pins or unpins any message. Pinning posts nothing.
  app.put('/api/chat/messages/:id/pin', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    requirePost(v);
    const m = liveMessage(s, v, msgId(req));
    if (s.db.prepare('SELECT 1 FROM message_pins WHERE message_id = ?').get(m.id)) {
      return message(v, m.id);
    }
    change(s, m, () => {
      s.db
        .prepare('INSERT INTO message_pins (message_id, pinned_by, pinned_at) VALUES (?, ?, ?)')
        .run(m.id, v.user.id, s.now());
      indexMessage(s.db, m.id);
    });
    return message(v, m.id);
  });

  app.delete('/api/chat/messages/:id/pin', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    requirePost(v);
    const m = seeMessage(s, v, msgId(req));
    if (!s.db.prepare('SELECT 1 FROM message_pins WHERE message_id = ?').get(m.id)) {
      return message(v, m.id);
    }
    change(s, m, () => {
      s.db.prepare('DELETE FROM message_pins WHERE message_id = ?').run(m.id);
      // Unpinning a non-thread message clears its shared title so it doesn't linger.
      if (m.thread_id !== null || !hasLiveThreadReplies(s, m.id)) {
        s.db.prepare('UPDATE messages SET title = NULL WHERE id = ?').run(m.id);
      }
      indexMessage(s.db, m.id);
    });
    return message(v, m.id);
  });

  // Shared title for a pinned message or a thread root. Anyone who can post can name or clear it.
  app.put('/api/chat/messages/:id/title', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    requirePost(v);
    const m = seeMessage(s, v, msgId(req));
    if (m.erased_at) throw conflict('That message was deleted.');
    const pinned =
      !m.deleted && !!s.db.prepare('SELECT 1 FROM message_pins WHERE message_id = ?').get(m.id);
    const hasThread = m.thread_id === null && hasLiveThreadReplies(s, m.id);
    if (!pinned && !hasThread) {
      throw conflict('Pin the message or start a thread before naming it.');
    }
    const { title } = parse(setTitleSchema, req.body);
    if ((m.title ?? null) === title) return message(v, m.id);
    change(s, m, () => {
      s.db.prepare('UPDATE messages SET title = ? WHERE id = ?').run(title, m.id);
      indexMessage(s.db, m.id);
    });
    return message(v, m.id);
  });

  // Bookmarks are private: only the person's own apps hear about them.
  app.put('/api/chat/messages/:id/bookmark', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    const m = liveMessage(s, v, msgId(req));
    const added = s.db
      .prepare(
        'INSERT OR IGNORE INTO message_bookmarks (user_id, message_id, created_at) VALUES (?, ?, ?)',
      )
      .run(v.user.id, m.id, s.now());
    if (added.changes) change(s, m, () => undefined, v.user.id);
    return message(v, m.id);
  });

  app.put('/api/chat/messages/:id/bookmark/title', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    const m = liveMessage(s, v, msgId(req));
    const existing = s.db
      .prepare('SELECT title FROM message_bookmarks WHERE user_id = ? AND message_id = ?')
      .get(v.user.id, m.id) as { title: string | null } | undefined;
    if (!existing) throw conflict('Bookmark the message first.');
    const { title } = parse(setTitleSchema, req.body);
    if ((existing.title ?? null) === title) return message(v, m.id);
    change(
      s,
      m,
      () => {
        s.db
          .prepare('UPDATE message_bookmarks SET title = ? WHERE user_id = ? AND message_id = ?')
          .run(title, v.user.id, m.id);
      },
      v.user.id,
    );
    return message(v, m.id);
  });

  app.delete('/api/chat/messages/:id/bookmark', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    const m = seeMessage(s, v, msgId(req));
    const gone = s.db
      .prepare('DELETE FROM message_bookmarks WHERE user_id = ? AND message_id = ?')
      .run(v.user.id, m.id);
    if (gone.changes) change(s, m, () => undefined, v.user.id);
    return message(v, m.id);
  });

  // The sender can delete their voice note's transcript.
  app.delete('/api/chat/messages/:id/transcript', async (req): Promise<ChatMessage> => {
    const v = viewer(req);
    const m = liveMessage(s, v, msgId(req));
    const data = parseData(m.data);
    if (m.kind !== 'voice' || !data.voice) throw badRequest('That isn’t a voice note.');
    if (m.author_id !== v.user.id) throw forbidden('Only the sender can delete the transcript.');
    // A voice note's quote in Prizes is its transcript: it stays what was voted on.
    if (messagesInPrizes(s.db, [m.id]).get(m.id) === 'message') {
      throw conflict(TRANSCRIPT_IN_USE);
    }
    if (data.voice.transcript.status === 'deleted') return message(v, m.id);
    data.voice.transcript = { status: 'deleted' };
    change(s, m, () => {
      s.db.prepare('UPDATE messages SET data = ? WHERE id = ?').run(JSON.stringify(data), m.id);
      indexMessage(s.db, m.id);
    });
    return message(v, m.id);
  });

  app.get('/api/chat/messages/:id/seen', async (req): Promise<SeenBy> => {
    const v = viewer(req);
    const m = seeMessage(s, v, msgId(req));
    const points = new Map(
      (
        s.db.prepare('SELECT user_id, last_read_seq FROM chat_members').all() as {
          user_id: string;
          last_read_seq: number;
        }[]
      ).map((r) => [r.user_id, r.last_read_seq]),
    );
    const people = activeViewers(s)
      .filter((x) => x.user.id !== m.author_id && (points.get(x.user.id) ?? 0) >= m.seq)
      .filter((x) => canSeeMessage(x, m))
      .map((x) => toLite(x.user))
      .sort((a, b) => a.nickname.localeCompare(b.nickname, 'en', { sensitivity: 'base' }));
    return { people };
  });

  app.get('/api/chat/threads', async (req): Promise<{ threads: ThreadListItem[] }> => {
    const v = viewer(req);
    const vis = visibleSql(v, 'm');
    const summaryRows = s.db
      .prepare(
        `SELECT m.thread_id AS id, max(m.written_at) AS last_at, max(m.seq) AS last_seq
         FROM messages m
         WHERE m.thread_id IS NOT NULL AND m.deleted IS NULL AND ${vis.sql}
         GROUP BY m.thread_id
         ORDER BY last_at DESC, last_seq DESC
         LIMIT 100`,
      )
      .all(...vis.params) as { id: string; last_at: number; last_seq: number }[];
    if (!summaryRows.length) return { threads: [] };
    const ids = summaryRows.map((r) => r.id);
    const rootRows = s.db
      .prepare(
        `SELECT * FROM messages WHERE erased_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(ids)) as MessageRow[];
    const rowById = new Map(rootRows.map((r) => [r.id, r]));
    const msgById = new Map(toMessages(s, v, rootRows).map((m) => [m.id, m]));
    const threads: ThreadListItem[] = [];
    for (const r of summaryRows) {
      const row = rowById.get(r.id);
      const msg = msgById.get(r.id);
      if (!row || !msg || !msg.thread) continue;
      const rootVisible = canSeeMessage(v, row);
      threads.push({
        root: rootVisible ? msg : hiddenRoot(msg),
        ...(rootVisible ? {} : { rootHidden: true }),
        count: msg.thread.count,
        lastAt: msg.thread.lastAt,
        people: msg.thread.people,
      });
    }
    return { threads };
  });

  app.get('/api/chat/threads/:id', async (req): Promise<ThreadView> => {
    const v = viewer(req);
    const { root, rootVisible } = seeThread(s, v, msgId(req));
    const vis = visibleSql(v, 'm');
    const replies = s.db
      .prepare(
        `SELECT m.* FROM messages m WHERE m.thread_id = ? AND ${vis.sql}
         ORDER BY m.written_at, m.seq`,
      )
      .all(root.id, ...vis.params) as MessageRow[];
    const [first, ...rest] = toMessages(s, v, [root, ...replies]);
    if (rootVisible) return { root: first!, replies: rest };
    // A guest sees the replies written in their window, but not the first message, written
    // before it: only where it sits and its thread summary (of the replies they can see).
    return { root: hiddenRoot(first!), replies: rest, rootHidden: true };
  });

  app.get('/api/chat/pins', async (req): Promise<{ messages: ChatMessage[] }> => {
    const v = viewer(req);
    return { messages: toMessages(s, v, pinnedRows(s, v)) };
  });

  app.get('/api/chat/bookmarks', async (req): Promise<{ messages: ChatMessage[] }> => {
    const v = viewer(req);
    return { messages: toMessages(s, v, bookmarkRows(s, v)) };
  });

  // The read point only moves forward. Others' apps update "Seen by" from the chat-read event.
  app.post('/api/chat/read', async (req): Promise<{ lastReadSeq: number; unread: number }> => {
    const v = viewer(req);
    const { seq } = parse(readSchema, req.body);
    // Never past the newest message this person can see (a guest learns nothing about what's
    // written outside their window).
    const vis = visibleSql(v, 'm');
    const top = (
      s.db
        .prepare(`SELECT coalesce(max(m.seq), 0) AS n FROM messages m WHERE ${vis.sql}`)
        .get(...vis.params) as { n: number }
    ).n;
    const before = lastReadSeq(s.db, v.user.id);
    const next = Math.max(before, Math.min(seq, top));
    if (next > before) {
      s.db
        .prepare(
          `INSERT INTO chat_members (user_id, last_read_seq, read_at) VALUES (?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET last_read_seq = excluded.last_read_seq,
             read_at = excluded.read_at`,
        )
        .run(v.user.id, next, s.now());
      // Only to people who can see the message at the new read point.
      const at = s.db
        .prepare(
          'SELECT written_at, about_trip FROM messages WHERE seq <= ? ORDER BY seq DESC LIMIT 1',
        )
        .get(next) as VisibleRow | undefined;
      const viewers = new Map(activeViewers(s).map((x) => [x.user.id, x]));
      if (at) {
        s.hub.sendWhere(
          (userId) => {
            const x = viewers.get(userId);
            return !!x && canSeeMessage(x, at);
          },
          { type: 'chat-read', userId: v.user.id, seq: next },
        );
      }
    }
    return { lastReadSeq: next, unread: unreadCount(s, v) };
  });

  app.put('/api/chat/mute', async (req): Promise<ChatMute> => {
    const v = viewer(req);
    const input = parse(muteSchema, req.body);
    const until = input.until === 'forever' ? -1 : input.until;
    s.db
      .prepare(
        `INSERT INTO chat_members (user_id, muted_until, mentions_only) VALUES (?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET muted_until = excluded.muted_until,
           mentions_only = excluded.mentions_only`,
      )
      .run(v.user.id, until, input.mentionsOnly ? 1 : 0);
    // The person's other devices show the new mute.
    s.hub.send(v.user.id, { type: 'chat', rev: currentRev(s.db) });
    return muteOf(memberRow(s, v.user.id), s.now());
  });

  app.get(
    '/api/chat/members',
    async (req): Promise<{ members: PersonLite[]; guests: GuestWindow[]; online: string[] }> => {
      const v = viewer(req);
      return {
        members: memberList(s),
        guests: windowsFor(s, v),
        online: visibleOnlineIds(s, v),
      };
    },
  );

  registerLocationRoutes(app, s);
}
