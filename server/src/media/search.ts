import type { MediaSearchHit } from '@dg/shared';
import type { DB } from '../db';
import type { Services } from '../services';
import { getTrip } from '../trips/repo';
import { getMediaItem, visibleSql, type MediaRow, type MediaViewer } from './access';
import { toTiles } from './repo';

/** Results in Media (requirements §12: newest first, up to 50 per kind). */
const MAX = 50;

/**
 * Rewrites an item's search entry (media_search): its caption, its hashtags and the names of
 * the people tagged. Only ready items not in the trash are searchable; the search itself checks
 * who may see each one.
 */
export function indexMedia(db: DB, id: string): void {
  db.prepare('DELETE FROM media_search WHERE media_id = ?').run(id);
  const row = getMediaItem({ db }, id);
  if (!row || row.status !== 'ready' || row.deleted_at !== null) return;
  const tags = (
    db.prepare('SELECT tag FROM media_hashtags WHERE media_id = ? ORDER BY rowid').all(id) as {
      tag: string;
    }[]
  ).map((t) => `#${t.tag}`);
  const names = (
    db
      .prepare(
        `SELECT u.nickname, u.first_name, u.last_name FROM media_tags t
         JOIN users u ON u.id = t.user_id WHERE t.media_id = ?`,
      )
      .all(id) as { nickname: string; first_name: string; last_name: string }[]
  ).map((u) => `${u.nickname} ${u.first_name} ${u.last_name}`);
  const text = [row.caption, tags.join(' '), names.join('\n')].filter(Boolean).join('\n');
  if (text) db.prepare('INSERT INTO media_search (text, media_id) VALUES (?, ?)').run(text, id);
}

/** Someone was renamed: the items they're tagged in find them by their new name. */
export function reindexPerson(db: DB, userId: string): void {
  const ids = db.prepare('SELECT media_id FROM media_tags WHERE user_id = ?').all(userId) as {
    media_id: string;
  }[];
  for (const r of ids) indexMedia(db, r.media_id);
}

/** An FTS5 query from the words typed (chat/search.ts searchWords): each quoted, the last a prefix. */
function ftsQuery(words: string[]): string | null {
  if (!words.length) return null;
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' ');
}

/** Lowercase and without accents, for telling where a hit matched. */
function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('en');
}

function matchesAny(text: string, words: string[]): boolean {
  const h = fold(text);
  return words.some((w) => {
    const word = fold(w.replace(/^#+/, ''));
    return !!word && h.includes(word);
  });
}

/**
 * Media in the app-wide search: captions, hashtags and people tagged, for items the viewer can
 * see, newest first.
 */
export function searchMedia(s: Services, v: MediaViewer, words: string[]): MediaSearchHit[] {
  const match = ftsQuery(words);
  if (!match) return [];
  const vis = visibleSql(v, 'm');
  const rows = s.db
    .prepare(
      `SELECT m.* FROM media_search ms JOIN media_items m ON m.id = ms.media_id
       WHERE media_search MATCH ? AND ${vis.sql}
       ORDER BY m.taken_at DESC, m.id DESC LIMIT ?`,
    )
    .all(match, ...vis.params, MAX) as MediaRow[];
  const tiles = toTiles(s, v, rows);
  const names = new Map<string, string>();
  return tiles.map((item, i) => {
    const row = rows[i]!;
    if (!names.has(row.trip_id)) names.set(row.trip_id, getTrip(s.db, row.trip_id)?.name ?? '');
    const matchedIn: MediaSearchHit['matchedIn'] = matchesAny(row.caption, words)
      ? 'caption'
      : matchesAny(item.hashtags.join(' '), words)
        ? 'hashtag'
        : 'person';
    return { item, tripName: names.get(row.trip_id)!, matchedIn };
  });
}
