// Prizes in the rest of the app, in words: Home's vote tile and winners strip, Past trip's Winners
// tab, Trip setup's close-time stepper, the profile's trophies, and what Chat and Media offer
// ("Nominate for Photo of the Trip", "Use as prize evidence"). Pure, so it's unit-tested
// (elsewhere.test.ts).

import {
  nomineeTitle,
  type CategoryKinds,
  type HomePrizes,
  type PrizeResult,
  type PrizeTargets,
  type Reign,
  type Trophy,
} from '@dg/shared/client';
import { campClock, campDay, closeLabel } from './text';

// ---- Home ----

/** Home's "Vote" quick action: "3 left · 1 skipped" over "closes Sat 10 PM", and its name. */
export function voteTileText(
  p: NonNullable<HomePrizes['progress']>,
  closesAt: number,
  timeZone: string,
): { top: string; bottom: string; label: string; waiting: boolean } {
  const closes = `closes ${closeLabel(closesAt, timeZone, true)}`;
  const total = p.voted + p.skipped + p.waiting;
  let top: string;
  if (!total) top = 'No nominees yet';
  else if (!p.waiting) top = p.skipped ? `All done · ${p.skipped} skipped` : 'All voted';
  else
    top = [`${p.waiting} left`, p.skipped ? `${p.skipped} skipped` : '']
      .filter(Boolean)
      .join(' · ');
  return { top, bottom: closes, label: `Vote · ${top} · ${closes}`, waiting: p.waiting > 0 };
}

/** "Big Mike + Chef"; co-winners "Rattler & Sunny"; nobody: "No votes" or "No nominees". */
export function winnerNames(r: Pick<PrizeResult, 'winners' | 'rows'>): string {
  if (!r.winners.length) return r.rows.length ? 'No votes' : 'No nominees';
  return r.winners.map((w) => nomineeTitle(w)).join(' & ');
}

/** "2028 winners" and "Ceremony Sat, Jan 29 · ballots revealed" over Home's strip. */
export function winnersHeading(
  year: number | string,
  ceremonyAt: number | null,
  timeZone: string,
): { title: string; sub: string } {
  return {
    title: `${year} winners`,
    sub: ceremonyAt
      ? `Ceremony ${campDay(ceremonyAt, timeZone)} · ballots revealed`
      : 'Ballots revealed',
  };
}

/** "10 awards · Funniest was a tie" (Past trip's Winners tab). */
export function awardsSummary(
  results: ReadonlyArray<Pick<PrizeResult, 'name' | 'winners'>>,
): string {
  const won = results.filter((r) => r.winners.length > 0);
  const ties = won.filter((r) => r.winners.length > 1);
  if (!won.length) return 'No winners this time';
  const awards = won.length === 1 ? '1 award' : `${won.length} awards`;
  if (!ties.length) return awards;
  if (ties.length === 1) return `${awards} · ${ties[0]!.name} was a tie`;
  return `${awards} · ${ties.length} ties`;
}

/** The results Home's strip shows: those with a winner, in ceremony order. */
export function stripResults<T extends Pick<PrizeResult, 'winners'>>(results: readonly T[]): T[] {
  return results.filter((r) => r.winners.length > 0);
}

/** A winner's line under its category on Home and Past trip: the server's note, else the votes. */
export function resultNote(r: Pick<PrizeResult, 'note' | 'winners' | 'rows'>): string {
  // "No nominees" / "No votes" is already the winner's line.
  if (!r.winners.length) return '';
  if (r.note) return r.note;
  const top = r.rows[0]?.votes ?? 0;
  return r.winners.length && top ? `${top} ${top === 1 ? 'vote' : 'votes'}` : '';
}

// ---- Best of strips ----

/**
 * The photo awards a trip's revealed results gave, by media id ("Photo of the Trip"), for the
 * winning tiles in Home's and Past trip's Best of. Only categories for photos and videos when
 * their kinds are known (Past trip has the list; Home's results don't say), and never a loser
 * award. A photo that won two keeps the first, in ceremony order.
 */
export function photoAwards(
  results: readonly PrizeResult[] | null | undefined,
  kinds?: ReadonlyMap<string, CategoryKinds>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of results ?? []) {
    if (r.loser || (kinds && kinds.get(r.categoryId) !== 'media')) continue;
    for (const w of r.winners) {
      if (w.kind === 'media' && w.media && !out.has(w.media.id)) out.set(w.media.id, r.name);
    }
  }
  return out;
}

// ---- Trip setup ----

/** The ± buttons move the close time by half an hour. */
export const CLOSE_STEP_MS = 30 * 60_000;

/**
 * The close time one step earlier (-1) or later (+1), or null when it can't go there: not before
 * voting opens or into the past (that's "Close voting now" in Prizes), and not past the latest.
 * Once voting has closed, later steps from now, so one tap opens voting again for half an hour
 * (requirements §9: moving it later after it closed opens voting again).
 */
export function stepClose(
  v: { opensAt: number; closesAt: number; latest: number },
  by: -1 | 1,
  now: number,
): number | null {
  const base = by > 0 ? Math.max(v.closesAt, now) : v.closesAt;
  const next = base + by * CLOSE_STEP_MS;
  if (by < 0) return next > v.opensAt && next > now ? next : null;
  return next <= v.latest ? next : null;
}

/** "Sat, Jan 29 · 10:00 PM" at camp. */
export function closesText(ms: number, timeZone: string): string {
  return `${campDay(ms, timeZone)} · ${campClock(ms, timeZone, true)}`;
}

// ---- Profile ----

/** A trophy's line and its name for screen readers ("Trophy: Drunk King 2027, Mirage. …"). */
export function trophyText(
  t: Trophy,
  reign: Pick<Reign, 'until'> | null,
): { title: string; sub: string; label: string } {
  const extra = [
    t.loser ? 'Loser award.' : '',
    t.shared ? 'Shared.' : '',
    t.reigning ? (reign?.until ?? 'Reigning') : '',
  ].filter(Boolean);
  return {
    title: t.categoryName,
    sub: `${t.year} · ${t.tripName}`,
    label: [`Trophy: ${t.categoryName} ${t.year}, ${t.tripName}.`, ...extra].join(' '),
  };
}

// ---- Chat and Media: what they offer ----

export type NominateOption = PrizeTargets['nominate'][number];

/** Categories the photo or message can still go into (not nominated there already). */
export function nominateOptions(t: PrizeTargets | undefined): NominateOption[] {
  return (t?.nominate ?? []).filter((c) => !c.already);
}

/** "Nominate for Quote of the Trip" (one category) or "Nominate for a prize" (several); null: none. */
export function nominateLabel(t: PrizeTargets | undefined): string | null {
  const open = nominateOptions(t);
  if (!open.length) return null;
  return open.length === 1 ? `Nominate for ${open[0]!.name}` : 'Nominate for a prize';
}

/** Categories with nominees it can still be evidence for (each nominee marks `already`). */
export function evidenceOptions(t: PrizeTargets | undefined): PrizeTargets['evidence'] {
  return (t?.evidence ?? []).filter((c) => c.nominees.some((n) => !n.already));
}

/** "Use as prize evidence" shows only when there's a nominee to add it to. */
export function canUseAsEvidence(t: PrizeTargets | undefined): boolean {
  return evidenceOptions(t).length > 0;
}
