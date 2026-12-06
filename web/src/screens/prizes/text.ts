// Prizes in words: close times at camp, ballot lines, progress, nominee lines, and the small
// list moves the organizer tools make. Pure, so they're unit-tested (text.test.ts).

import {
  daysBetween,
  dayLabel,
  todayIn,
  weekdayShort,
  zonedParts,
  zonedTime,
  type CategoryKinds,
  type PrizeCategorySummary,
  type PrizeNominee,
  type PrizePhase,
} from '@dg/shared/client';

/**
 * Voting closed and no category got a nominee: nothing to reveal, so no ceremony is coming
 * (requirements §12). The phase stays 'closed' for good; a later close time opens voting again.
 */
export function noCeremony(v: {
  phase: PrizePhase;
  categories: ReadonlyArray<Pick<PrizeCategorySummary, 'nomineeCount'>>;
}): boolean {
  return v.phase === 'closed' && v.categories.every((c) => c.nomineeCount === 0);
}

/** "10 PM", "10:30 PM" at camp; `minutes` always shows them ("10:00 PM"). */
export function campClock(ms: number, timeZone: string, minutes = false): string {
  const p = zonedParts(ms, timeZone);
  const h = p.hour % 12 === 0 ? 12 : p.hour % 12;
  const ampm = p.hour < 12 ? 'AM' : 'PM';
  return p.minute || minutes ? `${h}:${String(p.minute).padStart(2, '0')} ${ampm}` : `${h} ${ampm}`;
}

/** "Sat 10:00 PM" (the ballot's hero), or "Sat 10 PM" with `short` (a category's line). */
export function closeLabel(ms: number, timeZone: string, short = false): string {
  return `${weekdayShort(zonedParts(ms, timeZone).date)} ${campClock(ms, timeZone, !short)}`;
}

/** "Thu, Jan 27" at camp. */
export function campDay(ms: number, timeZone: string): string {
  return dayLabel(zonedParts(ms, timeZone).date);
}

/** "today", "tomorrow", "in 10 days" (camp days). */
export function inDays(ms: number, timeZone: string, now: number): string {
  const n = daysBetween(todayIn(timeZone, now), zonedParts(ms, timeZone).date);
  if (n <= 0) return 'today';
  if (n === 1) return 'tomorrow';
  return `in ${n} days`;
}

/** The ballot's line for one category. */
export function myVoteText(
  c: Pick<PrizeCategorySummary, 'myVote' | 'kinds'> & { nomineeCount?: number },
): {
  text: string;
  pick: string | null;
} {
  if (c.myVote === 'skipped') return { text: 'Skipped · you can still vote', pick: null };
  if (c.myVote) return { text: 'Your pick: ', pick: c.myVote.title };
  const only =
    c.kinds === 'message'
      ? ' · chat messages only'
      : c.kinds === 'media'
        ? ' · photos and videos only'
        : '';
  if (c.nomineeCount === 0) return { text: `No nominees yet${only}`, pick: null };
  return { text: `Not voted${only}`, pick: null };
}

/** The same line for a ballot that can't change (voting closed, or not going). */
export function myPickText(c: Pick<PrizeCategorySummary, 'myVote'>): string {
  if (c.myVote === 'skipped') return 'You skipped it';
  if (c.myVote) return `Your pick: ${c.myVote.title}`;
  return 'No vote from you';
}

export interface Progress {
  voted: number;
  skipped: number;
  waiting: number;
}

/** "You’ve voted in 6 of 10", "1 skipped · 3 to go", and the bar's label. */
export function progressText(p: Progress): { title: string; sub: string; label: string } {
  const total = p.voted + p.skipped + p.waiting;
  // Categories without nominees don't count until someone adds one.
  if (!total) {
    return {
      title: 'Nothing to vote on yet',
      sub: 'Add the first nominee',
      label: 'No nominees yet',
    };
  }
  const sub = [
    p.skipped ? `${p.skipped} skipped` : '',
    p.waiting ? `${p.waiting} to go` : 'All done',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    title: `You’ve voted in ${p.voted} of ${total}`,
    sub,
    label: `${p.voted} voted, ${p.skipped} skipped, ${p.waiting} not voted yet`,
  };
}

/** The bar's segments, in order: voted, skipped, waiting. */
export function progressSegments(p: Progress): Array<'voted' | 'skipped' | 'waiting'> {
  return [
    ...Array<'voted'>(p.voted).fill('voted'),
    ...Array<'skipped'>(p.skipped).fill('skipped'),
    ...Array<'waiting'>(p.waiting).fill('waiting'),
  ];
}

const KIND_WORD: Record<PrizeNominee['kind'], string> = {
  person: '',
  team: 'Team',
  writein: 'Write-in',
  media: '',
  message: '',
};

/** A nominee's second line: "the taco bar · Team", "the canopy itself · Write-in". */
export function nomineeSub(n: Pick<PrizeNominee, 'kind' | 'forText' | 'media'>): string {
  const parts = [n.forText, KIND_WORD[n.kind]];
  if (n.kind === 'media' && !n.forText) parts.push(n.media?.caption ?? '');
  return parts.filter(Boolean).join(' · ');
}

/** "You’re on this team, so you can’t vote for it." and friends. */
export function mineText(kind: PrizeNominee['kind']): { strong: string; rest: string } {
  if (kind === 'team') return { strong: 'You’re on this team,', rest: 'so you can’t vote for it.' };
  if (kind === 'media')
    return { strong: 'It’s your photo or video,', rest: 'so you can’t vote for it.' };
  if (kind === 'message')
    return { strong: 'It’s your message,', rest: 'so you can’t vote for it.' };
  return { strong: 'That’s you,', rest: 'so you can’t vote for yourself.' };
}

/** "Nominees are photos and videos." in the list; the kinds' names in the organizer's picker. */
export const KINDS_OPTIONS: ReadonlyArray<{ value: CategoryKinds; label: string }> = [
  { value: 'any', label: 'Anything' },
  { value: 'people', label: 'People' },
  { value: 'media', label: 'Photos' },
  { value: 'message', label: 'Quotes' },
];

/** The list with one id moved up (-1) or down (+1); unchanged at the ends. */
export function moveId(ids: string[], id: string, by: -1 | 1): string[] {
  const i = ids.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= ids.length) return ids;
  const next = [...ids];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/** A moment as the close-time form shows it at camp: a date and a 24-hour "HH:MM". */
export function toCampInputs(ms: number, timeZone: string): { date: string; time: string } {
  const p = zonedParts(ms, timeZone);
  return {
    date: p.date,
    time: `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`,
  };
}

/** The moment a camp date and "HH:MM" mean, or null when either isn't filled in properly. */
export function fromCampInputs(date: string, time: string, timeZone: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !m) return null;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  if (minutes >= 24 * 60) return null;
  return zonedTime(date, minutes, timeZone);
}

/** "0:42" for a video's length. */
export function clipLength(ms: number | null): string {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "Fri 1:15 PM" at camp, for a quoted message. */
export function writtenLabel(ms: number, timeZone: string): string {
  return `${weekdayShort(zonedParts(ms, timeZone).date)} ${campClock(ms, timeZone, true)}`;
}

/** "Winner: Big Mike + Chef" style names for a result's winners (co-winners joined). */
export function winnersText(winners: Array<{ title: string }>): string {
  if (!winners.length) return 'No votes';
  return winners.map((w) => w.title).join(' and ');
}
