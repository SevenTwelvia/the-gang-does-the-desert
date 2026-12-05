import { MESSAGE_MAX } from '@dg/shared';
import type { PushMessage } from '../notifications/push';
import type { Services } from '../services';
import { notifyPrefs, type UserRow } from '../users/repo';
import { activeViewers, canSeeMessage } from './access';
import { messageSummary, parseData, type MessageRow } from './repo';

interface MuteRow {
  user_id: string;
  muted_until: number | null;
  mentions_only: 0 | 1;
}

/** Muted now: for good (-1) or until a time still ahead. */
export function isMuted(row: Pick<MuteRow, 'muted_until'> | undefined, now: number): boolean {
  if (!row || row.muted_until === null) return false;
  return row.muted_until === -1 || row.muted_until > now;
}

/**
 * Who gets a push for a new message (requirements §8 and §12): everyone who can see it except
 * the writer (thread-only replies: just the thread's first writer and its repliers, plus anyone
 * @mentioned by name, since @mentions always notify), unless the chat is on their screen now, or
 * (without an @mention of them or @everyone) they turned Chat off, muted the chat or chose
 * mentions only. Guests only for messages inside their window.
 */
export function pushRecipients(
  s: Services,
  m: MessageRow,
): Array<{ user: UserRow; mentioned: boolean }> {
  if (m.kind === 'system' || !m.author_id) return [];
  const now = s.now();
  const data = parseData(m.data);
  const ids = new Set(data.mentions?.ids ?? []);
  const everyone = !!data.mentions?.everyone;
  let inThread: Set<string> | null = null;
  if (m.thread_id && m.in_chat === 0) {
    const rows = s.db
      .prepare(
        `SELECT author_id FROM messages WHERE (id = ? OR thread_id = ?) AND author_id IS NOT NULL`,
      )
      .all(m.thread_id, m.thread_id) as { author_id: string }[];
    inThread = new Set(rows.map((r) => r.author_id));
  }
  const mutes = new Map(
    (s.db.prepare('SELECT * FROM chat_members').all() as MuteRow[]).map((r) => [r.user_id, r]),
  );
  const out: Array<{ user: UserRow; mentioned: boolean }> = [];
  for (const v of activeViewers(s)) {
    const u = v.user;
    if (u.id === m.author_id) continue;
    // @everyone in a thread-only reply stays with the thread; a personal @mention doesn't.
    if (inThread && !inThread.has(u.id) && !ids.has(u.id)) continue;
    if (!canSeeMessage(v, m)) continue;
    if (s.hub.isViewing(u.id)) continue;
    const mentioned = everyone || ids.has(u.id);
    if (!mentioned) {
      const mute = mutes.get(u.id);
      if (!notifyPrefs(u).chat || isMuted(mute, now) || mute?.mentions_only === 1) continue;
    }
    out.push({ user: u, mentioned });
  }
  return out;
}

/**
 * Where tapping a message's push opens: the message in the chat, or, for a reply only in its
 * thread, the thread at that reply (the web app's messagePath does the same).
 */
export function messageUrl(m: Pick<MessageRow, 'id' | 'thread_id' | 'in_chat'>): string {
  const id = encodeURIComponent(m.id);
  return m.thread_id && m.in_chat === 0
    ? `/chat/thread/${encodeURIComponent(m.thread_id)}?m=${id}`
    : `/chat?m=${id}`;
}

/** What the lock screen shows: who, and the text (spoilers hidden) or what was sent. */
export function pushFor(
  m: MessageRow,
  author: Pick<UserRow, 'nickname'>,
  attachments: { type: 'photo' | 'video' }[],
  mentioned: boolean,
): PushMessage {
  const body = messageSummary(m, parseData(m.data), attachments, { forPush: true });
  return {
    title: mentioned ? `${author.nickname} mentioned you` : author.nickname,
    body: body.slice(0, Math.min(MESSAGE_MAX, 300)),
    url: messageUrl(m),
    tag: 'chat',
    kind: 'message',
    name: author.nickname,
  };
}

/** Pushes a new message to the people it should reach. Fire and forget. */
export function pushNewMessage(s: Services, m: MessageRow): void {
  if (!m.author_id) return;
  const author = s.db.prepare('SELECT * FROM users WHERE id = ?').get(m.author_id) as
    UserRow | undefined;
  if (!author) return;
  const attachments = s.db
    .prepare('SELECT type FROM message_attachments WHERE message_id = ? ORDER BY position')
    .all(m.id) as { type: 'photo' | 'video' }[];
  for (const r of pushRecipients(s, m)) {
    // No category here: the Chat switch was checked above, since mentions get through it.
    void s.push
      .sendToUser(r.user.id, pushFor(m, author, attachments, r.mentioned))
      .catch(() => undefined);
  }
}
