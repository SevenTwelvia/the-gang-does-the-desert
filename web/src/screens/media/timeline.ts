// Pure rules for the Media screens (no React): the filters, stepping through a list in the
// viewer, hashtags as typed, sizes and the trash's days left. Tested in timeline.test.ts.

import {
  dayLabel,
  tripDayNumber,
  HASHTAGS_PER_ITEM_MAX,
  HASHTAG_MAX,
  MEDIA_TRASH_DAYS,
  normalizeHashtag,
  type MediaTile,
  type PersonLite,
} from '@dg/shared/client';

// ---- Trips ----

// The dates are calendar days, built as noon UTC and formatted in UTC, so no time zone (New
// Zealand's UTC+13 included) moves them to another day.
const rangeFmt = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "Jan 27 – 31, 2028"-ish: a trip's dates, for the trip picker. */
export function tripDates(t: { startDate: string; endDate: string }): string {
  const at = (d: string) => {
    const [y, m, day] = d.split('-').map(Number);
    return Date.UTC(y!, m! - 1, day!, 12);
  };
  return rangeFmt.formatRange(at(t.startDate), at(t.endDate));
}

// ---- Filters ----

export type MediaTypeFilter = 'all' | 'photo' | 'video';

export interface MediaFilter {
  /** Uploaded by (a person's id). */
  by: string | null;
  /** A person tagged in it. */
  who: string | null;
  /** A hashtag (stored form, no #). */
  tag: string | null;
  favOnly: boolean;
  type: MediaTypeFilter;
  /** Desktop's search box: caption, people and hashtags. */
  q: string;
}

export const NO_FILTER: MediaFilter = {
  by: null,
  who: null,
  tag: null,
  favOnly: false,
  type: 'all',
  q: '',
};

export function isFiltered(f: MediaFilter): boolean {
  return !!(f.by || f.who || f.tag || f.favOnly || f.type !== 'all' || f.q.trim());
}

/** The filters as the URL keeps them (so closing the viewer comes back to the same view). */
export function filterFromParams(p: URLSearchParams): MediaFilter {
  const type = p.get('type');
  return {
    by: p.get('by') || null,
    who: p.get('who') || null,
    tag: p.get('tag') || null,
    favOnly: p.get('fav') === '1',
    type: type === 'photo' || type === 'video' ? type : 'all',
    q: p.get('q') ?? '',
  };
}

/** Writes the filters into the URL's query, leaving its other keys (the trip) alone. */
export function filterToParams(f: MediaFilter, base: URLSearchParams): URLSearchParams {
  const p = new URLSearchParams(base);
  const set = (k: string, v: string | null) => (v ? p.set(k, v) : p.delete(k));
  set('by', f.by);
  set('who', f.who);
  set('tag', f.tag);
  set('fav', f.favOnly ? '1' : null);
  set('type', f.type === 'all' ? null : f.type);
  set('q', f.q || null);
  return p;
}

/**
 * Whether a tile passes the filters. `names` maps people's ids to nicknames for the search box,
 * which matches the caption, who uploaded it, who's in it ("you" for the viewer) and #hashtags.
 */
export function matchesFilter(
  t: MediaTile,
  f: MediaFilter,
  names: ReadonlyMap<string, string>,
  meId: string,
): boolean {
  if (f.by && t.uploader.id !== f.by) return false;
  if (f.who && !t.tagged.includes(f.who)) return false;
  if (f.tag && !t.hashtags.includes(f.tag)) return false;
  if (f.favOnly && !t.favorited) return false;
  if (f.type !== 'all' && t.type !== f.type) return false;
  const q = f.q.trim().toLowerCase();
  if (!q) return true;
  const words = [
    t.caption,
    t.uploader.nickname,
    ...t.hashtags.map((h) => `#${h}`),
    ...t.tagged.map((id) => names.get(id) ?? ''),
    t.tagged.includes(meId) || t.uploader.id === meId ? 'you' : '',
  ];
  const hay = words.join(' ').toLowerCase();
  // Every word typed must appear somewhere ("sandy ridge").
  return q.split(/\s+/).every((w) => hay.includes(w));
}

/** "Everyone", "By Sandy", "With you", "By Sandy · with Chef". */
export function peopleFilterLabel(
  f: Pick<MediaFilter, 'by' | 'who'>,
  people: ReadonlyMap<string, string>,
  meId: string,
): string {
  const name = (id: string) => (id === meId ? 'you' : (people.get(id) ?? 'someone'));
  const by = f.by ? `By ${f.by === meId ? 'you' : name(f.by)}` : '';
  const who = f.who ? `${by ? 'with' : 'With'} ${name(f.who)}` : '';
  return [by, who].filter(Boolean).join(' · ') || 'Everyone';
}

/** "9 photos" unfiltered (the day's own label); "3 of 9" when filters hide some. */
export function dayCountLabel(shown: number, total: number, own: string, filtered: boolean) {
  return filtered ? `${shown} of ${total}` : own;
}

/**
 * The trip's hashtags, with the one being filtered on first if it isn't among them (a link to a
 * hashtag no ready item carries now), so its chip is there to turn it off.
 */
export function withPickedTag<T extends { tag: string; count: number }>(
  tags: T[],
  picked: string | null,
): Array<{ tag: string; count: number }> {
  return picked && !tags.some((t) => t.tag === picked)
    ? [{ tag: picked, count: 0 }, ...tags]
    : tags;
}

/** People who uploaded or are tagged in some of these tiles, in the given order. */
export function peopleIn(tiles: MediaTile[], people: PersonLite[], how: 'by' | 'who') {
  const ids = new Set<string>();
  for (const t of tiles) {
    if (how === 'by') ids.add(t.uploader.id);
    else for (const id of t.tagged) ids.add(id);
  }
  return people.filter((p) => ids.has(p.id));
}

// ---- Stepping through a list (the viewer) ----

/** What the viewer steps through: the ids of the list it was opened from, in its order. */
export interface ViewerList {
  ids: string[];
  /** Where it came from: the timeline (labels by day), Best of, the trash… */
  kind: 'timeline' | 'best' | 'trash' | 'other';
  /** The screen to go back to (with its filters). */
  from: string;
}

/** Best of as a list to step through, from a strip (Home, Past trip) or the Best of screen. */
export function bestOfList(tiles: ReadonlyArray<Pick<MediaTile, 'id' | 'status'>>, from: string) {
  const list: ViewerList = {
    ids: tiles.filter((t) => t.status !== 'failed').map((t) => t.id),
    kind: 'best',
    from,
  };
  return list;
}

export function isViewerList(x: unknown): x is ViewerList {
  if (!x || typeof x !== 'object') return false;
  const v = x as Partial<ViewerList>;
  return Array.isArray(v.ids) && typeof v.from === 'string' && typeof v.kind === 'string';
}

export function neighbours(
  ids: readonly string[],
  id: string,
): { index: number; prev: string | null; next: string | null } {
  const index = ids.indexOf(id);
  if (index < 0) return { index, prev: null, next: null };
  return {
    index,
    prev: index > 0 ? ids[index - 1]! : null,
    next: index < ids.length - 1 ? ids[index + 1]! : null,
  };
}

/**
 * The viewer's heading: "Day 1 · 6 of 9" (the item's place on its day, among the list's items),
 * "Best of · 3 of 12", or null when the item isn't in the list.
 */
export function positionLabel(
  list: ViewerList,
  id: string,
  tiles: ReadonlyMap<string, Pick<MediaTile, 'day'>>,
  dayName: (day: string) => string,
): string | null {
  const index = list.ids.indexOf(id);
  if (index < 0) return null;
  if (list.kind === 'timeline') {
    const day = tiles.get(id)?.day;
    if (day) {
      const same = list.ids.filter((x) => tiles.get(x)?.day === day);
      return `${dayName(day)} · ${same.indexOf(id) + 1} of ${same.length}`;
    }
  }
  const where = list.kind === 'best' ? 'Best of · ' : list.kind === 'trash' ? 'Deleted · ' : '';
  return `${where}${index + 1} of ${list.ids.length}`;
}

/** "Day 1" inside the trip's dates; other days keep their date ("Wed, Jan 26"). */
export function dayShortName(
  day: string,
  trip: { startDate: string; endDate: string } | null | undefined,
): string {
  if (!trip || day < trip.startDate || day > trip.endDate) return dayLabel(day);
  return `Day ${tripDayNumber(trip.startDate, day)}`;
}

/** A swipe's direction from where the finger went down and came up (null: not a swipe). */
export function swipeDirection(dx: number, dy: number, min = 50): 'prev' | 'next' | null {
  if (Math.abs(dx) < min || Math.abs(dx) < Math.abs(dy) * 1.5) return null;
  return dx < 0 ? 'next' : 'prev';
}

// ---- Hashtags as typed ----

/**
 * Hashtags typed into one box ("#stars dust, drylake"): the usable ones (stored form, no
 * repeats, at most 10) and the words that can't be hashtags.
 */
export function parseHashtags(text: string): { tags: string[]; bad: string[] } {
  const tags: string[] = [];
  const bad: string[] = [];
  for (const word of text.split(/[\s,]+/)) {
    if (!word || /^#+$/.test(word)) continue;
    const tag = normalizeHashtag(word);
    if (!tag) bad.push(word);
    else if (!tags.includes(tag)) tags.push(tag);
  }
  return { tags: tags.slice(0, HASHTAGS_PER_ITEM_MAX), bad };
}

/** What's wrong with typed hashtags, or null. */
export function hashtagProblem(text: string): string | null {
  const { tags, bad } = parseHashtags(text);
  if (bad.length) {
    return `“${bad[0]}” can’t be a hashtag: use letters, numbers and _ (up to ${HASHTAG_MAX}).`;
  }
  const all = new Set(
    text
      .split(/[\s,]+/)
      .map(normalizeHashtag)
      .filter(Boolean),
  );
  if (all.size > tags.length) return `Up to ${HASHTAGS_PER_ITEM_MAX} hashtags.`;
  return null;
}

/** Suggestions for the hashtag box: the trip's tags that start with the word being typed. */
export function hashtagSuggestions(
  text: string,
  trip: ReadonlyArray<{ tag: string }>,
  max = 8,
): string[] {
  const words = text.split(/[\s,]+/);
  const last = (words[words.length - 1] ?? '').replace(/^#+/, '').toLowerCase();
  const chosen = new Set(parseHashtags(text).tags);
  return trip
    .map((t) => t.tag)
    .filter((t) => !chosen.has(t) && (!last || t.startsWith(last)))
    .slice(0, max);
}

/** Adds a suggestion: it replaces the word being typed. */
export function addHashtag(text: string, tag: string): string {
  const trimmed = text.replace(/[^\s,]*$/, '');
  const head = trimmed && !/[\s,]$/.test(trimmed) ? `${trimmed} ` : trimmed;
  return `${head}#${tag} `;
}

/** The hashtags as the box shows them: "#stars #dust ". */
export function hashtagText(tags: readonly string[]): string {
  return tags.length ? `${tags.map((t) => `#${t}`).join(' ')} ` : '';
}

/** "Best of 2028": the trip's year. */
export function bestOfTitle(trip: { startDate: string }): string {
  return `Best of ${trip.startDate.slice(0, 4)}`;
}

// ---- Sizes and days ----

/** "2.4 GB", "830 MB", "12 KB". */
export function formatBytes(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let n = Math.max(0, bytes);
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  if (i === 0) return `${Math.round(n)} ${n === 1 ? 'byte' : 'bytes'}`;
  const shown = n < 10 ? Math.round(n * 10) / 10 : Math.round(n);
  return `${shown} ${units[i]}`;
}

const DAY = 24 * 60 * 60 * 1000;

/** Whole days left before something deleted at `deletedAt` is erased (at least 0). */
export function trashDaysLeft(deletedAt: number, now: number): number {
  return Math.max(0, Math.ceil((deletedAt + MEDIA_TRASH_DAYS * DAY - now) / DAY));
}

/** "Erased in 12 days", "Erased tomorrow", "Erased today". */
export function trashLeftLabel(deletedAt: number, now: number): string {
  const n = trashDaysLeft(deletedAt, now);
  if (n <= 0) return 'Erased today';
  if (n === 1) return 'Erased tomorrow';
  return `Erased in ${n} days`;
}

/** A trash tile's note: "29 days left", "1 day left", "Last day". */
export function daysLeftLabel(deletedAt: number, now: number): string {
  const n = trashDaysLeft(deletedAt, now);
  if (n <= 0) return 'Last day';
  return n === 1 ? '1 day left' : `${n} days left`;
}

/** A random id for a share's clientId (letters, digits, - and _). */
export function randomClientId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(
    bytes,
    (b) => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'[b & 63],
  ).join('');
}
