import type { FastifyInstance } from 'fastify';
import { searchQuerySchema, type SearchResults } from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { parse } from '../http/errors';
import { parseItems, type PoolRow } from '../money/repo';
import type { Services } from '../services';
import { toLite, visibleTrips } from '../trips/repo';
import type { UserRow } from '../users/repo';
import { chatViewer, visibleSql, type Viewer } from './access';
import { toMessages, type MessageRow } from './repo';
import { searchMedia } from '../media/search';
import { searchPrizes } from '../prizes/search';

/** Results per kind (requirements §12: newest first, up to 50 per kind). */
const MAX = 50;

/** The words someone typed, without FTS5's own syntax. */
export function searchWords(q: string): string[] {
  return q
    .normalize('NFC')
    .split(/\s+/)
    .map((w) => w.replace(/["*^:(){}[\]]/g, '').trim())
    .filter(Boolean)
    .slice(0, 12);
}

/** An FTS5 query: each word quoted (so nothing in it is syntax), the last one as a prefix. */
export function ftsQuery(words: string[]): string | null {
  if (!words.length) return null;
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' ');
}

/** Lowercase and without accents, for matching pools and people in plain code. */
function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('en');
}

/** Every word is in it (and there's at least one word: nothing typed matches nothing). */
function matchesAll(haystack: string, words: string[]): boolean {
  const h = fold(haystack);
  return words.length > 0 && words.every((w) => h.includes(fold(w)));
}

export function searchChat(s: Services, v: Viewer, words: string[]): SearchResults['chat'] {
  const match = ftsQuery(words);
  if (!match) return [];
  const vis = visibleSql(v, 'm');
  // Several parts of one message can match (its text and its transcript): keep the first.
  const rows = s.db
    .prepare(
      `SELECT m.*, cs.source AS matched FROM chat_search cs JOIN messages m ON m.id = cs.message_id
       WHERE chat_search MATCH ? AND m.deleted IS NULL AND m.erased_at IS NULL AND ${vis.sql}
       ORDER BY m.written_at DESC, m.seq DESC, cs.source LIMIT ?`,
    )
    .all(match, ...vis.params, MAX * 4) as (MessageRow & { matched: string })[];
  const seen = new Set<string>();
  const unique = rows.filter((r) => !seen.has(r.id) && !!seen.add(r.id)).slice(0, MAX);
  const messages = toMessages(s, v, unique);
  return messages.map((message, i) => ({ message, matchedIn: unique[i]!.matched }));
}

function searchPools(s: Services, v: Viewer, words: string[]): SearchResults['pools'] {
  const trips = visibleTrips(s.db, v.user, v.now);
  const users = s.db.prepare('SELECT * FROM users WHERE id = ?');
  const out: SearchResults['pools'] = [];
  for (const trip of trips) {
    const pools = s.db
      .prepare(
        'SELECT * FROM pools WHERE trip_id = ? AND deleted_at IS NULL ORDER BY created_at DESC',
      )
      .all(trip.id) as PoolRow[];
    for (const p of pools) {
      const items = parseItems(p.items)
        .map((i) => i.name)
        .join(' ');
      if (!matchesAll(`${p.name} ${p.notes} ${items}`, words)) continue;
      const collector = users.get(p.collector_id) as UserRow | undefined;
      if (!collector) continue;
      out.push({
        tripId: trip.id,
        poolId: p.id,
        name: p.name,
        collector: toLite(collector),
        mode: p.mode,
        goalCents: p.final_cents ?? p.goal_cents,
        tripName: trip.name,
      });
      if (out.length === MAX) return out;
    }
  }
  return out;
}

function searchPeople(s: Services, words: string[]): SearchResults['people'] {
  const rows = s.db
    .prepare("SELECT * FROM users WHERE status = 'active' ORDER BY nickname COLLATE NOCASE")
    .all() as UserRow[];
  return rows
    .filter((u) => matchesAll(`${u.nickname} ${u.first_name} ${u.last_name}`, words))
    .slice(0, MAX)
    .map(toLite);
}

/**
 * App-wide search (requirements §4): chat (text, transcripts, GIF titles, polls, automatic
 * posts), pools on trips the person can see, people, and Media (captions, hashtags, people
 * tagged) and Prizes (write-in names, "for" lines and reasons).
 */
export function registerSearchRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/search', async (req): Promise<SearchResults> => {
    const v = chatViewer(s, requireAuth(req).user);
    const { q, kind } = parse(searchQuerySchema, req.query);
    const words = searchWords(q);
    // Only symbols (`"*"`, `(`): there's nothing to look for.
    if (!words.length) return { query: q, chat: [], pools: [], people: [], media: [], prizes: [] };
    const want = (k: 'chat' | 'money' | 'people' | 'media' | 'prizes') =>
      kind === 'all' || kind === k;
    return {
      query: q,
      chat: want('chat') ? searchChat(s, v, words) : [],
      pools: want('money') ? searchPools(s, v, words) : [],
      people: want('people') ? searchPeople(s, words) : [],
      // The chat's viewer is also Media's (same fields: guests' trips in tripIds).
      media: want('media') ? searchMedia(s, v, words) : [],
      // Write-in names, "for" lines and reasons on trips the searcher can see.
      prizes: want('prizes') ? searchPrizes(s, v, words) : [],
    };
  });
}
