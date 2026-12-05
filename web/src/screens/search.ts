// What the Search screen (design/mockups/Search.dc.html) works out without React: the tabs and
// their counts, which results each section shows, the words to highlight, the line under a
// result, and the recent searches kept on this phone (8 per person). Tested in search.test.ts.

import { formatMoney, type SearchResults } from '@dg/shared/client';

export type SearchTab = 'all' | 'chat' | 'money' | 'people';

/** Results a section shows on the All tab before "See all". */
export const SECTION_PREVIEW = 3;
/** Recent searches kept per person. */
export const RECENT_MAX = 8;

export interface TabOption {
  value: SearchTab;
  label: string;
}

/** "All 8", "Chat 3", "Money 1", "People 1": the tabs, with how many each holds. */
export function searchTabs(r: SearchResults): TabOption[] {
  const chat = r.chat.length;
  const money = r.pools.length;
  const people = r.people.length;
  return [
    { value: 'all', label: `All ${chat + money + people}` },
    { value: 'chat', label: `Chat ${chat}` },
    { value: 'money', label: `Money ${money}` },
    { value: 'people', label: `People ${people}` },
  ];
}

export function totalResults(r: SearchResults): number {
  return r.chat.length + r.pools.length + r.people.length;
}

export interface SectionPlan<T> {
  /** The results to show. */
  shown: T[];
  /** How many there are in all. */
  total: number;
  /** "See all" goes to this section's tab. */
  seeAll: boolean;
}

/** On All, each section shows its first few with "See all"; on its own tab, all of them. */
export function planSection<T>(
  items: readonly T[],
  tab: SearchTab,
  own: SearchTab,
): SectionPlan<T> | null {
  if (!items.length) return null;
  if (tab !== 'all' && tab !== own) return null;
  if (tab === own) return { shown: [...items], total: items.length, seeAll: false };
  return {
    shown: items.slice(0, SECTION_PREVIEW),
    total: items.length,
    seeAll: items.length > SECTION_PREVIEW,
  };
}

/** The words a search looks for (as the server splits them), for highlighting. */
export function searchWordsOf(q: string): string[] {
  return q
    .split(/\s+/)
    .map((w) => w.replace(/["*^:(){}[\]]/g, '').trim())
    .filter(Boolean)
    .slice(0, 12);
}

export interface Piece {
  s: string;
  hit: boolean;
}

/** Splits text into pieces, marking where any of the words appear (ignoring case). */
export function highlight(text: string, words: readonly string[]): Piece[] {
  const lower = text.toLocaleLowerCase('en');
  const ws = [...new Set(words.map((w) => w.toLocaleLowerCase('en')).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  // Only when lowercasing kept every letter in place (true for nearly all text).
  if (!ws.length || lower.length !== text.length) return text ? [{ s: text, hit: false }] : [];
  const out: Piece[] = [];
  let plain = '';
  let i = 0;
  while (i < text.length) {
    const w = ws.find((x) => lower.startsWith(x, i));
    if (w) {
      if (plain) out.push({ s: plain, hit: false });
      plain = '';
      const last = out[out.length - 1];
      if (last?.hit) last.s += text.slice(i, i + w.length);
      else out.push({ s: text.slice(i, i + w.length), hit: true });
      i += w.length;
    } else {
      plain += text[i];
      i++;
    }
  }
  if (plain) out.push({ s: plain, hit: false });
  return out;
}

/** A long text cut so the first match shows: "…the tumbleweed took the tent". */
export function excerpt(text: string, words: readonly string[], lead = 24): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const lower = flat.toLocaleLowerCase('en');
  let at = -1;
  for (const w of words) {
    const i = lower.indexOf(w.toLocaleLowerCase('en'));
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at <= lead) return flat;
  const from = flat.lastIndexOf(' ', at - lead);
  return `…${flat.slice(from < 0 ? at - lead : from + 1)}`;
}

/** What the end of a chat result's line says about where the words were found. */
export function matchedInText(matchedIn: string): string | null {
  switch (matchedIn) {
    case 'transcript':
      return 'voice-note transcript';
    case 'gif':
      return 'GIF title';
    case 'poll':
      return 'poll';
    case 'post':
      return 'automatic post';
    default:
      return null;
  }
}

const weekdayTime = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
});
const monthDayYear = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

/** "Thu 5:12 PM" within the last week; "Jan 24" this year; "Jan 24, 2026" before. */
export function resultWhen(ms: number, now: number): string {
  if (now - ms < 6 * 86_400_000 && ms <= now + 60_000)
    return weekdayTime.format(ms).replace(',', '');
  return new Date(ms).getFullYear() === new Date(now).getFullYear()
    ? monthDay.format(ms)
    : monthDayYear.format(ms);
}

/** "Sunny · Thu 5:12 PM · GIF title". */
export function chatResultLine(
  hit: SearchResults['chat'][number],
  meId: string,
  now: number,
): string {
  const m = hit.message;
  const who = m.author ? (m.author.id === meId ? 'You' : m.author.nickname) : 'Auto post';
  const where = matchedInText(hit.matchedIn);
  return [who, resultWhen(m.writtenAt, now), where === 'automatic post' ? null : where]
    .filter(Boolean)
    .join(' · ');
}

const POOL_MODES: Record<SearchResults['pools'][number]['mode'], string> = {
  pledge: 'pledges',
  even: 'split evenly',
  optin: 'opt-in',
};

/** "$20.00" and "Tumbleweed collects · opt-in" (with the trip when it's another one). */
export function poolResultLines(
  p: SearchResults['pools'][number],
  meId: string,
  currentTripId: string | null,
): { amount: string; sub: string } {
  const who = p.collector.id === meId ? 'You collect' : `${p.collector.nickname} collects`;
  const trip = currentTripId && p.tripId !== currentTripId ? p.tripName : null;
  return {
    amount: p.goalCents > 0 ? formatMoney(p.goalCents) : '',
    sub: [who, POOL_MODES[p.mode], trip].filter(Boolean).join(' · '),
  };
}

/** "Member" or "Guest". */
export function personResultLine(p: SearchResults['people'][number], meId: string): string {
  if (p.id === meId) return 'You';
  return p.kind === 'guest' ? 'Guest' : 'Member';
}

// ---- Recent searches, kept on this phone for each person ----

export interface RecentStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const recentKey = (meId: string) => `dg.recentSearches.${meId}`;

function storage(): RecentStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadRecent(meId: string, store: RecentStore | null = storage()): string[] {
  try {
    const raw = JSON.parse(store?.getItem(recentKey(meId)) ?? '[]') as unknown;
    return Array.isArray(raw)
      ? raw.filter((s): s is string => typeof s === 'string' && !!s.trim()).slice(0, RECENT_MAX)
      : [];
  } catch {
    return [];
  }
}

/** Puts a search first (once, ignoring case), keeping the newest 8. */
export function addRecent(list: readonly string[], q: string): string[] {
  const t = q.trim().replace(/\s+/g, ' ');
  if (!t) return [...list];
  const key = t.toLocaleLowerCase('en');
  return [t, ...list.filter((s) => s.toLocaleLowerCase('en') !== key)].slice(0, RECENT_MAX);
}

export function saveRecent(
  meId: string,
  list: readonly string[],
  store: RecentStore | null = storage(),
): void {
  try {
    if (list.length) store?.setItem(recentKey(meId), JSON.stringify(list.slice(0, RECENT_MAX)));
    else store?.removeItem(recentKey(meId));
  } catch {
    // Private browsing can refuse; recent searches just aren't kept.
  }
}
