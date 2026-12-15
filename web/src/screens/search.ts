// What the Search screen (design/mockups/Search.dc.html) works out without React: the tabs and
// their counts, which results each section shows, the words to highlight, the line under a
// result, and the recent searches kept on this phone (8 per person). Tested in search.test.ts.

import { dayLabel, formatMoney, type PersonLite, type SearchResults } from '@dg/shared/client';

export type SearchTab = 'all' | 'chat' | 'media' | 'money' | 'prizes' | 'people';

/** Results a section shows on the All tab before "See all". */
export const SECTION_PREVIEW = 3;
/** Recent searches kept per person. */
export const RECENT_MAX = 8;
/** The search field's hint: everything it finds, photos included (Search mockup). */
export const SEARCH_PLACEHOLDER = 'Chat, photos, pools, people…';

export interface TabOption {
  value: SearchTab;
  label: string;
}

/**
 * "All 8", "Chat 3", "Media 2", "Money 1", "Prizes 1", "People 1": the tabs, with how many each
 * holds.
 */
export function searchTabs(r: SearchResults): TabOption[] {
  const chat = r.chat.length;
  const media = r.media.length;
  const money = r.pools.length;
  const prizes = r.prizes.length;
  const people = r.people.length;
  return [
    { value: 'all', label: `All ${totalResults(r)}` },
    { value: 'chat', label: `Chat ${chat}` },
    { value: 'media', label: `Media ${media}` },
    { value: 'money', label: `Money ${money}` },
    { value: 'prizes', label: `Games ${prizes}` },
    { value: 'people', label: `People ${people}` },
  ];
}

export function totalResults(r: SearchResults): number {
  return r.chat.length + r.media.length + r.pools.length + r.prizes.length + r.people.length;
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
    case 'thread_title':
      return 'thread title';
    case 'pin_title':
      return 'pin title';
    case 'bookmark_title':
      return 'your bookmark';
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

/** Where tapping a chat search hit goes: directly into the thread for thread-title matches. */
export function chatResultPath(hit: SearchResults['chat'][number]): string {
  const m = hit.message;
  if (hit.matchedIn === 'thread_title') {
    return `/chat/thread/${encodeURIComponent(m.id)}`;
  }
  return m.threadId && !m.alsoInChat
    ? `/chat/thread/${encodeURIComponent(m.threadId)}?m=${encodeURIComponent(m.id)}`
    : `/chat?m=${encodeURIComponent(m.id)}`;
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

/**
 * "Sandy · Thu, Jan 27 · tagged Tumbleweed": who uploaded it, its day, and what matched when it
 * wasn't the caption (the people tagged that match, found among the People results, or the
 * hashtags), plus the trip when it's another one.
 */
export function mediaResultLine(
  hit: SearchResults['media'][number],
  meId: string,
  currentTripId: string | null,
  people: readonly PersonLite[],
  words: readonly string[],
): string {
  const t = hit.item;
  const who = t.uploader.id === meId ? 'You' : t.uploader.nickname;
  const lower = words.map((w) => w.toLocaleLowerCase('en').replace(/^#/, ''));
  let matched: string | null = null;
  if (hit.matchedIn === 'person') {
    const names = people
      .filter((p) => t.tagged.includes(p.id))
      .map((p) => (p.id === meId ? 'you' : p.nickname));
    matched = names.length ? `tagged ${names.join(', ')}` : 'people tagged';
  } else if (hit.matchedIn === 'hashtag') {
    const tags = t.hashtags.filter((h) => lower.some((w) => h.includes(w)));
    matched = (tags.length ? tags : t.hashtags).map((h) => `#${h}`).join(' ') || null;
  }
  const trip = currentTripId && t.tripId !== currentTripId ? hit.tripName : null;
  return [who, dayLabel(t.day), trip, matched].filter(Boolean).join(' · ');
}

/** A result's main line: its caption, or what it is. */
export function mediaResultTitle(hit: SearchResults['media'][number]): string {
  const caption = hit.item.caption.trim().split('\n')[0] ?? '';
  return caption || (hit.item.type === 'video' ? 'Video' : 'Photo');
}

/**
 * A Prizes result (Search mockup): "Evidence for Tumbleweed", the matched words in quotes, and
 * "🏕️ Best Camp Addition · 2 photos by Sparky" (with the trip when it's another one). It opens
 * the category.
 */
export function prizeResultLines(
  hit: SearchResults['prizes'][number],
  currentTripId: string | null,
): { title: string; quote: string; sub: string; to: string } {
  const trip = currentTripId && hit.tripId !== currentTripId ? hit.tripName : null;
  return {
    title: hit.title,
    quote: hit.text ? `“${hit.text}”` : '',
    sub: [`${hit.emoji} ${hit.categoryName}`, hit.detail, trip].filter(Boolean).join(' · '),
    to: `/games/c/${encodeURIComponent(hit.categoryId)}?trip=${encodeURIComponent(hit.tripId)}`,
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
