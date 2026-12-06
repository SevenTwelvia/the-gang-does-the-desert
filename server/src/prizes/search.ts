import { nomineeTitle, type NomineeKind, type PrizeSearchHit } from '@dg/shared';
import { canSeeItem, type MediaRow } from '../media/access';
import { byIds, IN_IDS, peopleById } from '../media/repo';
import type { Services } from '../services';
import { visibleTrips } from '../trips/repo';
import type { PrizeViewer } from './access';

/** Results per kind (requirements §12: newest first, up to 50 per kind). */
const MAX = 50;

/** Lowercase and without accents, for matching in plain code (like pools and people). */
function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('en');
}

function matchesAll(haystack: string, words: string[]): boolean {
  const h = fold(haystack);
  return words.length > 0 && words.every((w) => h.includes(fold(w)));
}

interface Row {
  nominee_id: string;
  category_id: string;
  trip_id: string;
  kind: NomineeKind;
  name: string;
  for_text: string;
  media_id: string | null;
  created_by: string;
  created_at: number;
  category_name: string;
  emoji: string;
  trip_name: string;
}

/**
 * Prizes in the app-wide search (requirements §4): write-in names, "for" lines and written
 * reasons, on trips the searcher can see, newest first. Nothing about votes is searchable.
 */
export function searchPrizes(s: Services, v: PrizeViewer, words: string[]): PrizeSearchHit[] {
  if (!words.length) return [];
  const trips = visibleTrips(s.db, v.user, v.now).map((t) => t.id);
  if (!trips.length) return [];
  const nominees = byIds<Row>(
    s.db,
    `SELECT n.id AS nominee_id, n.category_id, n.trip_id, n.kind, n.name, n.for_text, n.media_id,
       n.created_by, n.created_at, c.name AS category_name, c.emoji, t.name AS trip_name
     FROM prize_nominees n JOIN prize_categories c ON c.id = n.category_id
     JOIN trips t ON t.id = n.trip_id WHERE n.trip_id ${IN_IDS}
     ORDER BY n.created_at DESC, n.rowid DESC`,
    trips,
  );
  const byId = new Map(nominees.map((n) => [n.nominee_id, n]));
  const evidence = byIds<{
    id: string;
    nominee_id: string;
    kind: 'reason' | 'media' | 'message';
    body: string;
    media_id: string | null;
    created_by: string;
    created_at: number;
  }>(
    s.db,
    `SELECT * FROM prize_evidence WHERE nominee_id ${IN_IDS} ORDER BY created_at DESC, rowid DESC`,
    nominees.map((n) => n.nominee_id),
  );
  const people = new Map<string, string[]>();
  for (const r of byIds<{ nominee_id: string; user_id: string }>(
    s.db,
    `SELECT p.nominee_id, p.user_id FROM prize_nominee_people p JOIN users u ON u.id = p.user_id
     WHERE p.nominee_id ${IN_IDS} ORDER BY u.nickname COLLATE NOCASE`,
    nominees.map((n) => n.nominee_id),
  )) {
    people.set(r.nominee_id, [...(people.get(r.nominee_id) ?? []), r.user_id]);
  }
  const users = peopleById(s.db);
  const nick = (id: string) => users.get(id)?.nickname ?? 'Someone';
  const title = (n: Row) =>
    nomineeTitle({
      kind: n.kind,
      name: n.name,
      people: (people.get(n.nominee_id) ?? []).map((id) => ({ nickname: nick(id) })),
    });

  // A picture for the hit: the nominee's photo, or the first evidence photo the viewer sees.
  const mediaRows = new Map(
    byIds<MediaRow>(
      s.db,
      `SELECT * FROM media_items WHERE id ${IN_IDS}`,
      [...nominees, ...evidence].map((r) => r.media_id).filter((x): x is string => !!x),
    ).map((m) => [m.id, m]),
  );
  const thumbOf = (mediaIds: (string | null)[]): string | null => {
    for (const id of mediaIds) {
      const m = id ? mediaRows.get(id) : undefined;
      if (!m || !canSeeItem(s, v, m)) continue;
      const f = s.db
        .prepare(
          `SELECT file_id FROM media_files WHERE media_id = ? AND role IN ('thumb', 'display', 'poster')
           ORDER BY CASE role WHEN 'thumb' THEN 0 WHEN 'display' THEN 1 ELSE 2 END LIMIT 1`,
        )
        .get(m.id) as { file_id: string } | undefined;
      if (f) return `/api/files/${f.file_id}`;
    }
    return null;
  };

  // Each writer's photos on each nominee, grouped once ("2 photos by Sparky").
  const mediaBy = new Map<string, typeof evidence>();
  for (const e of evidence) {
    if (e.kind !== 'media') continue;
    const key = `${e.nominee_id}\u0000${e.created_by}`;
    const list = mediaBy.get(key);
    if (list) list.push(e);
    else mediaBy.set(key, [e]);
  }

  // Hits keep their candidate photos; only the newest MAX get a picture looked up.
  const hits: Array<Omit<PrizeSearchHit, 'thumb'> & { at: number; media: (string | null)[] }> = [];
  const base = (n: Row) => ({
    tripId: n.trip_id,
    tripName: n.trip_name,
    categoryId: n.category_id,
    categoryName: n.category_name,
    emoji: n.emoji,
    nomineeId: n.nominee_id,
  });
  for (const n of nominees) {
    const text = [n.kind === 'writein' ? n.name : '', n.for_text].filter(Boolean).join(' · ');
    if (!text || !matchesAll(text, words)) continue;
    hits.push({
      ...base(n),
      title: `Nominee: ${title(n)}`,
      text,
      detail: `Added by ${nick(n.created_by)}`,
      media: [n.media_id],
      matchedIn: 'nominee',
      at: n.created_at,
    });
  }
  for (const e of evidence) {
    if (e.kind !== 'reason' || !matchesAll(e.body, words)) continue;
    const n = byId.get(e.nominee_id);
    if (!n) continue;
    // "2 photos by Sparky": what else the reason's writer added to this nominee.
    const theirs = mediaBy.get(`${e.nominee_id}\u0000${e.created_by}`) ?? [];
    const photos = theirs.length;
    hits.push({
      ...base(n),
      title: `Evidence for ${title(n)}`,
      text: e.body,
      detail: photos
        ? `${photos} ${photos === 1 ? 'photo' : 'photos'} by ${nick(e.created_by)}`
        : `By ${nick(e.created_by)}`,
      media: theirs.map((x) => x.media_id),
      matchedIn: 'reason',
      at: e.created_at,
    });
  }
  return hits
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX)
    .map(({ at: _at, media, ...hit }) => ({ ...hit, thumb: thumbOf(media) }));
}
