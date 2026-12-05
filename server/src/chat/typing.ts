import type { LiveClientMessage } from '@dg/shared';
import type { LiveConnection } from '../live/hub';
import type { Services } from '../services';
import type { UserRow } from '../users/repo';
import { activeViewers, canPost, canSeeMessage, viewerFor } from './access';
import { getMessage } from './repo';

/** One "typing" relay per person every 2 seconds (the app sends one every 3 at most). */
const TYPING_EVERY_MS = 2000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Reads what an open app sent; anything that isn't a LiveClientMessage is ignored (null). */
export function parseClientMessage(raw: string): LiveClientMessage | null {
  if (raw.length > 1000) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  if (o.type === 'typing') {
    const threadId = o.threadId ?? null;
    if (threadId !== null && (typeof threadId !== 'string' || !ID.test(threadId))) return null;
    return { type: 'typing', threadId };
  }
  if (o.type === 'viewing' && typeof o.chat === 'boolean') return { type: 'viewing', chat: o.chat };
  return null;
}

/**
 * Handles a message from someone's open app: "viewing" marks the connection (so chat pushes
 * skip it); "typing" goes to everyone else who can see the chat now, as
 * {type:'typing', userId, nickname, threadId}.
 */
export function onClientMessage(
  s: Services,
  userId: string,
  conn: LiveConnection,
  m: LiveClientMessage,
): void {
  if (m.type === 'viewing') {
    conn.viewing = m.chat;
    return;
  }
  const user = s.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
  if (!user || user.status !== 'active') return;
  const key = `typing:${userId}`;
  if (s.limits.count(key, TYPING_EVERY_MS) > 0) return;
  const now = s.now();
  const v = viewerFor(s.db, user, now);
  if (!canPost(v)) return;
  let threadId: string | null = null;
  if (m.threadId) {
    const t = getMessage(s.db, m.threadId);
    if (!t || !canSeeMessage(v, t)) return;
    threadId = t.thread_id ?? t.id;
  }
  s.limits.hit(key, TYPING_EVERY_MS);
  // Whatever is being typed lands now: people who can see a message written now.
  const here = { written_at: now, trip_id: null };
  const others = new Set(
    activeViewers(s)
      .filter((x) => x.user.id !== userId && canSeeMessage(x, here))
      .map((x) => x.user.id),
  );
  s.hub.sendWhere((id) => others.has(id), {
    type: 'typing',
    userId,
    nickname: user.nickname,
    threadId,
  });
}
