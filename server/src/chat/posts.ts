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
        `INSERT INTO messages (id, seq, rev, author_id, kind, body, data, trip_id, about_trip,
           written_at, created_at)
         VALUES (?, ?, ?, NULL, 'system', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        nextSeq(s.db),
        rev,
        body,
        JSON.stringify({ system: post }),
        tripId,
        tripId,
        now,
        now,
      );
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
 * The only automatic posts the chat still gets: a new trip, nickname changes and the ceremony
 * starting. The rest (money, countdowns, trip edits and reminders, voting open/closing/closed,
 * results) were too much noise in the chat; each already sends its own alert, so nothing is lost.
 */
export const CHAT_POST_TYPES: ReadonlySet<StoredSystemPost['type']> = new Set([
  'trip_created',
  'nickname',
  'prizes_ceremony',
]);

/**
 * Posts after the change behind it is saved, never failing it: a post that can't be made is
 * logged instead. With a key, posts once per key (see postSystemOnce). Types not in
 * CHAT_POST_TYPES are skipped.
 */
export function postSystemSafely(
  s: Services,
  post: StoredSystemPost,
  tripId: string | null,
  key?: string,
): void {
  if (!CHAT_POST_TYPES.has(post.type)) return;
  try {
    if (key) postSystemOnce(s, key, post, tripId);
    else postSystem(s, post, tripId);
  } catch (err) {
    s.log.error({ post: post.type, err: (err as Error).message }, 'Automatic chat post failed');
  }
}

/** Bumped whenever the wording of automatic posts changes, so stored bodies are redone once. */
const WORDING = '2';

/**
 * Rewrites stored automatic posts' bodies (what search matches) in the current wording, once
 * per wording change, at startup: search then finds a post by the words it shows. Returns how
 * many changed.
 */
export function rewordSystemPosts(s: Services): number {
  const done = s.db
    .prepare("SELECT value FROM app_state WHERE key = 'system_post_wording'")
    .get() as { value: string } | undefined;
  if (done?.value === WORDING) return 0;
  const person = (personId: string) => {
    const u = getUser(s.db, personId);
    return u ? toLite(u) : undefined;
  };
  const rows = s.db
    .prepare("SELECT id, body, data FROM messages WHERE kind = 'system' AND erased_at IS NULL")
    .all() as { id: string; body: string; data: string }[];
  let changed = 0;
  tx(s.db, () => {
    for (const r of rows) {
      const stored = (JSON.parse(r.data) as { system?: StoredSystemPost }).system;
      if (!stored) continue;
      const body = systemPostText(resolveSystemPost(stored, person));
      if (body === r.body) continue;
      s.db.prepare('UPDATE messages SET body = ? WHERE id = ?').run(body, r.id);
      indexMessage(s.db, r.id);
      changed++;
    }
    s.db
      .prepare(
        "INSERT INTO app_state (key, value) VALUES ('system_post_wording', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      )
      .run(WORDING);
  });
  return changed;
}
