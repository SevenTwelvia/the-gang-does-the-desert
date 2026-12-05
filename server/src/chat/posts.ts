import { tx } from '../db';
import type { Services } from '../services';
import { toLite } from '../trips/repo';
import { getUser } from '../users/repo';
import { newId } from '../util/crypto';
import { announce, getMessage, indexMessage, nextRev, nextSeq, type MessageRow } from './repo';
import { resolveSystemPost, systemPostText, type StoredSystemPost } from './system';

export { systemPostText, type StoredSystemPost } from './system';

/**
 * Saves an automatic post (requirements §8: nickname changes, money, trips, the countdown) and
 * tells open apps. Its body is the plain sentence, for search. Automatic posts never push: the
 * money or trip alert behind them already did. With a trip, guests see it only if they can see
 * that trip. Returns the saved row.
 */
export function postSystem(s: Services, post: StoredSystemPost, tripId: string | null): MessageRow {
  const now = s.now();
  const id = newId();
  const body = systemPostText(
    resolveSystemPost(post, (personId) => {
      const u = getUser(s.db, personId);
      return u ? toLite(u) : undefined;
    }),
  );
  const rev = tx(s.db, () => {
    const rev = nextRev(s.db);
    s.db
      .prepare(
        `INSERT INTO messages (id, seq, rev, author_id, kind, body, data, trip_id, written_at, created_at)
         VALUES (?, ?, ?, NULL, 'system', ?, ?, ?, ?, ?)`,
      )
      .run(id, nextSeq(s.db), rev, body, JSON.stringify({ system: post }), tripId, now, now);
    indexMessage(s.db, id);
    return rev;
  });
  const row = getMessage(s.db, id)!;
  announce(s, row, rev);
  return row;
}

/**
 * Posts once per key (the countdown, reminders): returns null when that key was already posted.
 * Keys carry what makes the post unique, e.g. `countdown:<tripId>:2027-01-20`.
 */
export function postSystemOnce(
  s: Services,
  key: string,
  post: StoredSystemPost,
  tripId: string | null,
): MessageRow | null {
  const fresh = s.db
    .prepare('INSERT OR IGNORE INTO chat_posts_sent (key, sent_at) VALUES (?, ?)')
    .run(key, s.now());
  return fresh.changes ? postSystem(s, post, tripId) : null;
}

/**
 * Posts after the change behind it is saved, never failing it: a post that can't be made is
 * logged instead. With a key, posts once per key (see postSystemOnce).
 */
export function postSystemSafely(
  s: Services,
  post: StoredSystemPost,
  tripId: string | null,
  key?: string,
): void {
  try {
    if (key) postSystemOnce(s, key, post, tripId);
    else postSystem(s, post, tripId);
  } catch (err) {
    s.log.error({ post: post.type, err: (err as Error).message }, 'Automatic chat post failed');
  }
}
