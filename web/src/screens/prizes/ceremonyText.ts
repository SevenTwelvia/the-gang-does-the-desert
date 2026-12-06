// The ceremony and the Hall of Fame in words: the host's button, the drumroll line, what screen
// readers hear at each step, the Hall of Fame's year labels and ballot lines. Pure, so they're
// unit-tested (ceremonyText.test.ts).

import {
  CODE_ALPHABET,
  TV_CODE_LENGTH,
  dayLabel,
  normalizeCode,
  nomineeTitle,
  zonedParts,
  type CeremonyView,
  type HallYear,
  type LeaderboardRow,
  type PrizeNominee,
  type PrizeResult,
} from '@dg/shared/client';

export type CeremonyStage = CeremonyView['stage'];

/**
 * Voting has closed with no nominee anywhere: nothing to reveal, so the ceremony never starts
 * (requirements §12). Before the close it's still to come: nominees can still be added.
 */
export function noCeremonyComing(
  v: Pick<CeremonyView, 'status' | 'awards' | 'closesAt'>,
  now: number,
): boolean {
  return v.status === 'none' && v.awards === 0 && now >= v.closesAt;
}

/** What the host's main button says and does at this step. */
export function hostAction(v: Pick<CeremonyView, 'stage' | 'last' | 'category'>): {
  label: string;
  action: 'next' | 'finish';
} {
  if (!v.category) return { label: 'Finish the ceremony', action: 'finish' };
  if (v.last) return { label: 'Finish the ceremony', action: 'next' };
  if (v.stage === 'drum') return { label: 'Reveal the winner', action: 'next' };
  if (v.stage === 'winner') return { label: 'Reveal the ballots', action: 'next' };
  return { label: 'Next award', action: 'next' };
}

/** Whether Back has anywhere to go (the first award's drumroll is the start). */
export function canGoBack(v: Pick<CeremonyView, 'award' | 'stage' | 'category'>): boolean {
  return !!v.category && (v.award > 1 || v.stage !== 'drum');
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "5 nominees. 14 ballots. One winner." */
export function drumLine(v: Pick<CeremonyView, 'nominees' | 'ballots'>): string {
  return `${plural(v.nominees.length, 'nominee')}. ${plural(v.ballots, 'ballot')}. One winner.`;
}

/** "14 ballots". */
export function ballotsText(n: number): string {
  return plural(n, 'ballot');
}

/** "7 votes" (co-winners each had that many). */
export function votesText(n: number): string {
  return plural(n, 'vote');
}

/** "Big Mike + Chef", or co-winners "Rattler and Sunny". */
export function winnersTitle(winners: Array<Pick<PrizeNominee, 'kind' | 'people' | 'name'>>) {
  return winners.map((w) => nomineeTitle(w)).join(' and ');
}

/** A nominee's second line on the big screen: its "for", a quote, a caption, or "a write-in". */
export function nomineeLine(
  n: Pick<PrizeNominee, 'kind' | 'forText' | 'media' | 'message'>,
): string {
  if (n.forText) return n.forText;
  if (n.kind === 'message' && n.message?.text) return `“${n.message.text}”`;
  if (n.kind === 'media' && n.media?.caption) return n.media.caption;
  if (n.kind === 'writein') return 'a write-in';
  return '';
}

/** What screen readers hear when the step changes (the region is aria-live). */
export function announcement(v: CeremonyView): string {
  if (v.status === 'none') return 'The ceremony hasn’t started yet.';
  if (v.status === 'done') return 'The ceremony is over. The winners are in.';
  if (!v.category) return 'No awards to present.';
  const head = `Award ${v.award} of ${v.awards}: ${v.category.name}.`;
  if (v.stage === 'drum') return `${head} Drumroll. ${drumLine(v)}`;
  const w = v.winners ?? [];
  if (v.stage === 'winner') {
    if (!w.length) return `${head} No votes, so no winner.`;
    return `${head} And the winner is ${winnersTitle(w)}, with ${votesText(v.winnerVotes ?? 0)}.`;
  }
  return `${head} Ballots revealed: who voted for whom.`;
}

/** The three steps under each award, for the progress chips. */
export const STAGES: ReadonlyArray<{ stage: CeremonyStage; label: string }> = [
  { stage: 'drum', label: 'Drumroll' },
  { stage: 'winner', label: 'Winner' },
  { stage: 'ballots', label: 'Ballots' },
];

/** "Host: press for next, reveal the winner" (the presenter's on-screen button). */
export function presenterNextLabel(v: Pick<CeremonyView, 'stage' | 'last' | 'category'>): string {
  return `Host: press for next, ${hostAction(v).label.toLowerCase()}`;
}

// ---- The Hall of Fame ----

/** "2028 · Golden Hour" (the year switcher). */
export function yearLabel(y: Pick<HallYear, 'trip'>): string {
  return `${y.trip.year} · ${y.trip.name}`;
}

/** "Sat, Jan 29" at camp. */
export function revealedDay(y: Pick<HallYear, 'trip' | 'revealedAt'>): string {
  return dayLabel(zonedParts(y.revealedAt, y.trip.timeZone).date);
}

/** "14 ballots, no self-votes · revealed Sat, Jan 29". */
export function ballotsLine(r: Pick<PrizeResult, 'ballots'>, revealed: string): string {
  return `${plural(r.ballots, 'ballot')}, no self-votes · revealed ${revealed}`;
}

/** A result's headline: the winners, or why there are none. */
export function resultTitle(r: Pick<PrizeResult, 'winners' | 'rows'>): string {
  if (r.winners.length) return winnersTitle(r.winners);
  return r.rows.length ? 'No votes' : 'No nominees';
}

/**
 * The line after the winners: the server's note, unless it only repeats the quote (a quote
 * winner shows the quote on its own line).
 */
export function resultNote(r: Pick<PrizeResult, 'note' | 'winners' | 'rows'>): string {
  const quote = r.winners.length === 1 ? r.winners[0]!.message?.text : undefined;
  if (!r.note || (quote && r.note.includes(quote))) return '';
  // "No nominees · No nominees" says it twice.
  if (r.note === resultTitle({ winners: r.winners, rows: r.rows })) return '';
  return r.note;
}

/** The quote a Quote of the Trip winner said (one message winner only). */
export function resultQuote(r: Pick<PrizeResult, 'winners'>): string | null {
  const w = r.winners.length === 1 ? r.winners[0]! : null;
  return w?.kind === 'message' && w.message?.text && !w.message.unavailable
    ? `“${w.message.text}”`
    : null;
}

/** The leaderboard's shown rows: the top five, or everyone. */
export function leaderboardRows(rows: LeaderboardRow[], all: boolean, top = 5): LeaderboardRow[] {
  return all ? rows : rows.slice(0, top);
}

/** "reigning Drunk King" for the crown's label (the first reigning trophy's category). */
export function reignLabel(row: Pick<LeaderboardRow, 'reigning' | 'trophies'>): string | null {
  if (!row.reigning) return null;
  const t = row.trophies.find((x) => x.reigning);
  return t ? `reigning ${t.categoryName}` : 'reigning';
}

/** The leaderboard's second line, with loser awards marked: "… · 1 loser award". */
export function leaderSummary(row: Pick<LeaderboardRow, 'summary' | 'losers'>): string {
  if (!row.losers) return row.summary;
  return `${row.summary} · ${plural(row.losers, 'loser award')}`;
}

/** The year to show first: the one asked for (?trip=), else the newest. */
export function initialYear(years: Array<Pick<HallYear, 'trip'>>, asked?: string): string | null {
  return (years.find((y) => y.trip.id === asked) ?? years[0])?.trip.id ?? null;
}

// ---- The TV ----

/** What the TV's code box keeps: the code's own characters, normalized, at most TV_CODE_LENGTH. */
export function cleanTvCode(input: string): string {
  return [...normalizeCode(input)]
    .filter((c) => CODE_ALPHABET.includes(c))
    .join('')
    .slice(0, TV_CODE_LENGTH);
}
