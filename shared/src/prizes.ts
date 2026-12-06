// Prizes: the Desert Olympics (requirements §9; design/briefs/PRIZES-BUILD.md). The shapes the
// server sends, the limits both sides check, and the pure rules (the voting window, phases,
// who counts as "part of" a nominee, tallies, co-winners and the leaderboard), so the app and
// the server agree. No zod here: the web app imports this through @dg/shared/client.

import { addDays, zonedTime } from './dates';
import { FORBIDDEN_CHARS, charCount } from './text';
import type { PersonLite } from './trips';

// ---- Limits ----

export const CATEGORY_NAME_MAX = 40;
export const CATEGORY_DESCRIPTION_MAX = 100;
/** One emoji (a few code points for flags, skin tones and joined emoji). */
export const CATEGORY_EMOJI_MAX_CHARS = 16;
/** Categories on one trip's list. */
export const CATEGORIES_MAX = 30;
/** Open suggestions on one trip, and per person. */
export const SUGGESTIONS_MAX = 60;
export const SUGGESTIONS_PER_PERSON_MAX = 10;
/** A write-in's "who or what". */
export const WRITEIN_MAX = 60;
/** A nominee's "for" line ("the taco bar"). */
export const NOMINEE_FOR_MAX = 80;
/** A written reason (evidence). */
export const REASON_MAX = 280;
/** Nominees in one category, and pieces of evidence on one nominee. */
export const NOMINEES_PER_CATEGORY_MAX = 40;
export const EVIDENCE_PER_NOMINEE_MAX = 30;
/** A team: 2 or more people going, up to 10. */
export const TEAM_MIN = 2;
export const TEAM_MAX = 10;
/** "Use as prize evidence" from Media's select mode: up to this many at once. */
export const EVIDENCE_BATCH_MAX = 20;

/** Voting closes at this time (minutes after midnight, camp time) the night before the trip ends. */
export const VOTING_CLOSE_MINUTES = 22 * 60;
/** Organizers can move the close time no later than this many days after the trip ends. */
export const VOTING_CLOSE_MAX_DAYS_AFTER = 7;
/** TV codes: 6 characters from CODE_ALPHABET, valid this long (or until the ceremony ends + 1 h). */
export const TV_CODE_LENGTH = 6;
export const TV_CODE_HOURS = 12;
/** The TV screen asks the server for the ceremony this often. */
export const TV_POLL_MS = 1500;

// ---- Kinds ----

/**
 * What a category accepts (requirements §14a: a per-category setting). 'people': people,
 * teams and write-ins; 'media': photos and videos from the trip's Media ("Photo of the Trip");
 * 'message': chat messages ("Quote of the Trip"); 'any': everything.
 */
export type CategoryKinds = 'any' | 'people' | 'media' | 'message';
export type NomineeKind = 'person' | 'team' | 'writein' | 'media' | 'message';

export function kindAllowed(kinds: CategoryKinds, kind: NomineeKind): boolean {
  if (kinds === 'any') return true;
  if (kinds === 'media') return kind === 'media';
  if (kinds === 'message') return kind === 'message';
  return kind === 'person' || kind === 'team' || kind === 'writein';
}

/** "Nominees are chat messages." under a category's name ('any' and 'people': null). */
export function kindsNote(kinds: CategoryKinds): string | null {
  if (kinds === 'media') return 'Nominees are photos and videos.';
  if (kinds === 'message') return 'Nominees are chat messages.';
  return null;
}

/**
 * Where a trip's Desert Olympics are:
 * - none: no categories on the list (organizers add some);
 * - setup: before voting opens (suggestions until the list is finalized; the list locks when
 *   voting opens);
 * - voting: from the trip's first day until the close time;
 * - closed: voting has closed; results are secret until the ceremony;
 * - live: the ceremony is running;
 * - done: the ceremony finished (or an organizer revealed all): the Hall of Fame shows it.
 */
export type PrizePhase = 'none' | 'setup' | 'voting' | 'closed' | 'live' | 'done';

/** Voting opens at midnight, camp time, on the trip's first day. */
export function votingOpensAt(t: { startDate: string; timeZone: string }): number {
  return zonedTime(t.startDate, 0, t.timeZone);
}

/**
 * The default close: 10 PM camp time the night before the trip ends (requirements §9). A
 * one-day trip closes at 10 PM on its only day.
 */
export function defaultVotingClose(t: {
  startDate: string;
  endDate: string;
  timeZone: string;
}): number {
  const night = t.endDate > t.startDate ? addDays(t.endDate, -1) : t.startDate;
  return zonedTime(night, VOTING_CLOSE_MINUTES, t.timeZone);
}

/** The latest close organizers may pick: the end of the 7th day after the trip, camp time. */
export function latestVotingClose(t: { endDate: string; timeZone: string }): number {
  return zonedTime(addDays(t.endDate, VOTING_CLOSE_MAX_DAYS_AFTER + 1), 0, t.timeZone) - 60_000;
}

export function prizePhase(p: {
  categoryCount: number;
  opensAt: number;
  closesAt: number;
  ceremony: 'none' | 'live' | 'done';
  now: number;
}): PrizePhase {
  if (p.ceremony === 'done') return 'done';
  if (p.ceremony === 'live') return 'live';
  if (p.categoryCount === 0) return 'none';
  if (p.now < p.opensAt) return 'setup';
  if (p.now < p.closesAt) return 'voting';
  return 'closed';
}

// ---- Text checks (the server's schemas are built from these) ----

export type CheckedPrizeText = { ok: true; value: string } | { ok: false; error: string };

function line(what: string, max: number, required: boolean) {
  return (input: string): CheckedPrizeText => {
    const value = input.replace(/\s+/g, ' ').trim();
    if (!value && required) return { ok: false, error: `Add a ${what}.` };
    if (FORBIDDEN_CHARS.test(value))
      return { ok: false, error: `That ${what} has odd characters.` };
    if (charCount(value) > max)
      return { ok: false, error: `Keep the ${what} to ${max} characters.` };
    return { ok: true, value };
  };
}

export const checkCategoryName = line('name', CATEGORY_NAME_MAX, true);
export const checkCategoryDescription = line('description', CATEGORY_DESCRIPTION_MAX, false);
export const checkWriteIn = line('name', WRITEIN_MAX, true);
export const checkNomineeFor = line('"for" line', NOMINEE_FOR_MAX, false);
export const checkReason = line('reason', REASON_MAX, true);

/** One emoji: no letters or digits, nothing but the emoji itself. */
export function checkCategoryEmoji(input: string): CheckedPrizeText {
  const value = input.trim();
  if (!value) return { ok: false, error: 'Pick an emoji.' };
  if (value.length > CATEGORY_EMOJI_MAX_CHARS || /[\s\p{L}\p{N}]/u.test(value.replace(/️|‍/g, '')))
    return { ok: false, error: 'Pick one emoji.' };
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(value))
    return { ok: false, error: 'Pick one emoji.' };
  // Exactly one: a ZWJ family, a skin tone or a flag is one grapheme; '🔥😂' is two.
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)];
  if (graphemes.length !== 1) return { ok: false, error: 'Pick one emoji.' };
  return { ok: true, value };
}

// ---- Who's part of a nominee ----

/**
 * The people a nominee is "about": the person, the team's people, the uploader of a photo or
 * video, the writer of a chat message (write-ins: nobody). Nobody may nominate, vote for, or
 * add evidence to a nominee they're part of (requirements §9).
 */
export function nomineePeopleIds(n: {
  kind: NomineeKind;
  people: Array<{ id: string }>;
}): string[] {
  return n.kind === 'writein' ? [] : n.people.map((p) => p.id);
}

export function isPartOf(n: { kind: NomineeKind; people: Array<{ id: string }> }, userId: string) {
  return nomineePeopleIds(n).includes(userId);
}

/** "Big Mike + Chef", "Tumbleweed", "The new shade canopy", "Smokey" (a quote's writer). */
export function nomineeTitle(n: {
  kind: NomineeKind;
  people: Array<{ nickname: string }>;
  name: string;
}): string {
  if (n.kind === 'writein') return n.name;
  return n.people.map((p) => p.nickname).join(' + ') || n.name;
}

// ---- Tallies ----

export interface TallyRow {
  nomineeId: string;
  votes: number;
}

/**
 * Votes per nominee (every nominee listed, most votes first, then the order they were added)
 * and the winners: every nominee with the most votes (a tie makes co-winners, requirements
 * §9). No votes at all: no winner.
 */
export function tally(
  nomineeIds: string[],
  votes: Array<{ nomineeId: string | null }>,
): { rows: TallyRow[]; winners: string[]; ballots: number; skipped: number } {
  const counts = new Map(nomineeIds.map((id) => [id, 0]));
  let skipped = 0;
  for (const v of votes) {
    if (v.nomineeId === null) skipped++;
    else if (counts.has(v.nomineeId)) counts.set(v.nomineeId, counts.get(v.nomineeId)! + 1);
  }
  const order = new Map(nomineeIds.map((id, i) => [id, i]));
  const rows = [...counts]
    .map(([nomineeId, n]) => ({ nomineeId, votes: n }))
    .sort((a, b) => b.votes - a.votes || order.get(a.nomineeId)! - order.get(b.nomineeId)!);
  const top = rows[0]?.votes ?? 0;
  const winners = top > 0 ? rows.filter((r) => r.votes === top).map((r) => r.nomineeId) : [];
  const ballots = rows.reduce((s, r) => s + r.votes, 0) + skipped;
  return { rows, winners, ballots, skipped };
}

// ---- What the server sends ----

/** A piece of evidence on a nominee. */
export interface PrizeEvidence {
  id: string;
  kind: 'reason' | 'media' | 'message';
  /** A written reason. */
  body: string;
  /** A photo or video: null fields when the viewer can't see it (hidden, deleted…). */
  media: PrizeMediaRef | null;
  message: PrizeMessageRef | null;
  by: PersonLite;
  createdAt: number;
  /** Whoever added it, the trip's organizers and admins, until voting closes. */
  canRemove: boolean;
}

export interface PrizeMediaRef {
  id: string;
  type: 'photo' | 'video';
  /** Null: the viewer can't see it now ("Photo unavailable"). */
  thumb: string | null;
  caption: string;
  uploader: PersonLite;
  durationMs: number | null;
}

export interface PrizeMessageRef {
  id: string;
  author: PersonLite;
  /** The text as it was when it was nominated or added (Hall of Fame quotes stay intact). '' when unavailable. */
  text: string;
  /** "voice note" for a voice note's transcript, else null. */
  note: string | null;
  writtenAt: number;
  /** The viewer can't see this message (a guest outside their window) or it was removed. */
  unavailable: boolean;
}

export interface PrizeNominee {
  id: string;
  categoryId: string;
  kind: NomineeKind;
  /** The person, the team, the uploader, or the writer (write-ins: empty). */
  people: PersonLite[];
  /** A write-in's "who or what"; otherwise the title worked out from people. */
  name: string;
  /** "the taco bar"; for a write-in, optional. */
  forText: string;
  media: PrizeMediaRef | null;
  message: PrizeMessageRef | null;
  addedBy: PersonLite;
  addedAt: number;
  evidence: PrizeEvidence[];
  /** The viewer is part of it: can't vote for it or add evidence ("You're on this team"). */
  mine: boolean;
  can: { vote: boolean; addEvidence: boolean; remove: boolean };
}

export interface PrizeCategorySummary {
  id: string;
  position: number;
  name: string;
  description: string;
  emoji: string;
  loser: boolean;
  kinds: CategoryKinds;
  /** Winners wear the crown until the next ceremony (Drunk King). */
  crown: boolean;
  nomineeCount: number;
  /** The viewer's ballot: their pick, a skip, or nothing yet. */
  myVote: { nomineeId: string; title: string } | 'skipped' | null;
  /** Who reigns from the last ceremony, for crown categories ("Smokey reigns"). */
  reigning: PersonLite[];
}

export interface PrizeSuggestion {
  id: string;
  name: string;
  description: string;
  emoji: string;
  by: PersonLite;
  plusOnes: number;
  mine: boolean;
  /** The viewer +1'd it. */
  plussed: boolean;
  createdAt: number;
  /** Its writer, organizers and admins, while suggestions are open. */
  canRemove: boolean;
}

/** GET /api/prizes?trip=: one trip's Desert Olympics. */
export interface PrizesView {
  trip: {
    id: string;
    name: string;
    startDate: string;
    endDate: string;
    timeZone: string;
    year: number;
    cover: string | null;
  };
  phase: PrizePhase;
  opensAt: number;
  closesAt: number;
  /** An organizer or admin moved the close time. */
  closeMoved: boolean;
  /** The list was finalized (suggestions closed); it locks when voting opens anyway. */
  finalized: boolean;
  categories: PrizeCategorySummary[];
  /** Before voting opens (empty after). Most +1s first. */
  suggestions: PrizeSuggestion[];
  /** The viewer's ballot: categories voted, skipped and waiting (people going, while voting). */
  progress: { voted: number; skipped: number; waiting: number } | null;
  /** Going people who've voted or skipped in at least one category ("6 of 14 have voted"). */
  turnout: { voted: number; going: number };
  ceremony: {
    status: 'none' | 'live' | 'done';
    host: PersonLite | null;
    startedAt: number | null;
    finishedAt: number | null;
  };
  /** Once done: the winners, in ceremony order (the Hall of Fame has the ballots). */
  results: PrizeResult[] | null;
  can: {
    /** People going, while voting is open. */
    vote: boolean;
    nominate: boolean;
    /** Members and people going, before the list is final. */
    suggest: boolean;
    /** Organizers and admins: add, edit, remove and reorder categories, before voting opens. */
    editList: boolean;
    /**
     * Organizers and admins, while the list is empty and an earlier trip has one: copy it
     * ("Copy last trip's categories").
     */
    copyCategories: boolean;
    /** Organizers and admins: finalize (or reopen) suggestions, before voting opens. */
    finalize: boolean;
    /** Organizers and admins: move the close time, until the ceremony starts. */
    moveClose: boolean;
    /** Organizers and admins, once voting has closed (until done). */
    runCeremony: boolean;
  };
}

/** GET /api/prizes/categories/:id: one category to vote in. */
export interface PrizeCategoryView {
  /** The category's trip (pickers need it; times show in camp time). */
  trip: { id: string; name: string; timeZone: string };
  category: PrizeCategorySummary;
  /** 1-based place on the list, and the list's length ("Category 1 of 10"). */
  index: number;
  count: number;
  phase: PrizePhase;
  closesAt: number;
  nominees: PrizeNominee[];
  /** The ids before and after on the list (to step through). */
  prevId: string | null;
  nextId: string | null;
  can: { vote: boolean; nominate: boolean };
  /** Done: the tally and ballots for this category. */
  result: PrizeResult | null;
}

/** One category's outcome, once revealed. */
export interface PrizeResult {
  categoryId: string;
  name: string;
  emoji: string;
  loser: boolean;
  crown: boolean;
  /** What the category takes ('media': a Photo of the Trip, which Best of marks). */
  kinds: CategoryKinds;
  /** Co-winners when tied; empty with no votes or no nominees. */
  winners: PrizeNominee[];
  /** Each nominee's votes and who cast them, most first. */
  rows: Array<{ nominee: PrizeNominee; votes: number; voters: PersonLite[] }>;
  skipped: PersonLite[];
  ballots: number;
  /** A playful second line: "Takes the crown from Smokey", "Again. Two years running", "Co-winners · a tie"… */
  note: string;
}

/** One step of the ceremony (GET /api/prizes/ceremony?trip=, and the TV). Only what's revealed. */
export interface CeremonyView {
  trip: { id: string; name: string; year: number };
  status: 'none' | 'live' | 'done';
  /** When voting closes: a screen open before then refetches, so organizers get Start ceremony. */
  closesAt: number;
  host: PersonLite | null;
  /** The viewer is the host (drives it), or could take over (organizers and admins). */
  isHost: boolean;
  canHost: boolean;
  /** 1-based award number and how many awards (categories with nominees). */
  award: number;
  awards: number;
  stage: 'drum' | 'winner' | 'ballots';
  category: {
    id: string;
    name: string;
    description: string;
    emoji: string;
    loser: boolean;
  } | null;
  /** Every nominee (from the drumroll on). */
  nominees: PrizeNominee[];
  /** "14 ballots" (from the drumroll on: no counts per nominee until the winner). */
  ballots: number;
  /** From 'winner' on. */
  winners: PrizeNominee[] | null;
  winnerVotes: number | null;
  /** From 'ballots' on. */
  result: PrizeResult | null;
  /** The last step: the host's next press finishes the ceremony. */
  last: boolean;
}

/** One year in the Hall of Fame. */
export interface HallYear {
  /** timeZone: camp's, for "revealed Sat, Jan 29". */
  trip: {
    id: string;
    name: string;
    year: number;
    startDate: string;
    endDate: string;
    timeZone: string;
  };
  /** When its results were revealed. */
  revealedAt: number;
  results: PrizeResult[];
}

export interface LeaderboardRow {
  person: PersonLite;
  /** Awards won (a team or tied win is one each), loser awards included. */
  wins: number;
  losers: number;
  /** "Camp Chef ×2 · Best Camp Addition 2028", most recent first. */
  summary: string;
  trophies: Trophy[];
  reigning: boolean;
}

/** GET /api/prizes/hall: every revealed year (newest first) and the all-time leaderboard. */
export interface HallOfFame {
  years: HallYear[];
  leaderboard: LeaderboardRow[];
  since: number | null;
}

/** A trophy in someone's trophy case. */
export interface Trophy {
  categoryId: string;
  categoryName: string;
  emoji: string;
  loser: boolean;
  tripId: string;
  tripName: string;
  year: number;
  /** Won with others (a team, or co-winners). */
  shared: boolean;
  /** Reigning now (a crown category from the latest ceremony). */
  reigning: boolean;
}

/** Reigning crown wearers: their flair next to their name until the next ceremony. */
export interface Reign {
  userId: string;
  emoji: string;
  /** "Drunk King 2027". */
  title: string;
  /** "Reigning until the 2028 ceremony" / "Reigning until the next ceremony". */
  until: string;
}

/** The Prizes badge (requirements §10: "a vote is waiting"). */
export interface PrizesBadge {
  /** Categories the viewer hasn't voted in or skipped, while voting is open and they're going. */
  waiting: number;
  /** The ceremony is live now (Prizes shows "Follow along"). */
  live: boolean;
  tripId: string | null;
  /**
   * When voting opens and closes on that trip (null: no trip). Open apps refetch at these
   * times: opening at midnight and closing at 10 PM happen by the clock, with no event.
   */
  opensAt: number | null;
  closesAt: number | null;
}

/** Home's Prizes part for the current trip. */
export interface HomePrizes {
  tripId: string;
  phase: PrizePhase;
  closesAt: number;
  progress: { voted: number; skipped: number; waiting: number } | null;
  /** Done: winners for the strip (Home after the trip). */
  results: PrizeResult[] | null;
  ceremonyAt: number | null;
  /** Voting closed with no nominees: no ceremony is coming ("No nominees this time"). */
  nothingToReveal: boolean;
}

/** Search: a nominee or piece of evidence (write-in names, "for" lines, reasons). */
export interface PrizeSearchHit {
  tripId: string;
  tripName: string;
  categoryId: string;
  categoryName: string;
  emoji: string;
  nomineeId: string;
  /** "Evidence for Tumbleweed" or "Nominee: The new shade canopy". */
  title: string;
  /** The matched text. */
  text: string;
  /** "2 photos by Sparky". */
  detail: string;
  thumb: string | null;
  matchedIn: 'reason' | 'nominee';
}

/**
 * What the viewer can do with a photo, video or chat message (GET /api/prizes/targets):
 * categories it can be nominated in, and nominees it can be evidence for.
 */
export interface PrizeTargets {
  tripId: string | null;
  nominate: Array<{ categoryId: string; name: string; emoji: string; already: boolean }>;
  evidence: Array<{
    categoryId: string;
    name: string;
    emoji: string;
    nominees: Array<{ id: string; title: string; forText: string; already: boolean }>;
  }>;
}

/** Pickers for the nominate and evidence sheets (GET /api/prizes/pick). */
export interface PrizePickList {
  media: PrizeMediaRef[];
  messages: PrizeMessageRef[];
  /** People going (guests too), for person and team nominees. */
  people: PersonLite[];
}

// ---- Leaderboard (pure) ----

/**
 * Builds the leaderboard from trophies (one per person per category won). Most wins first, then
 * fewer loser awards, then nickname. `summary` groups repeat wins: "Camp Chef ×2 · Best Camp
 * Addition 2028".
 */
export function leaderboard(
  wins: Array<{ person: PersonLite; trophy: Trophy }>,
): Omit<LeaderboardRow, 'reigning'>[] {
  const by = new Map<string, { person: PersonLite; trophies: Trophy[] }>();
  for (const w of wins) {
    const row = by.get(w.person.id) ?? { person: w.person, trophies: [] };
    row.trophies.push(w.trophy);
    by.set(w.person.id, row);
  }
  return [...by.values()]
    .map(({ person, trophies }) => {
      trophies.sort((a, b) => b.year - a.year || a.categoryName.localeCompare(b.categoryName));
      const groups = new Map<string, Trophy[]>();
      for (const t of trophies)
        groups.set(t.categoryName, [...(groups.get(t.categoryName) ?? []), t]);
      const summary = [...groups]
        .map(([name, ts]) => (ts.length > 1 ? `${name} ×${ts.length}` : `${name} ${ts[0]!.year}`))
        .join(' · ');
      return {
        person,
        wins: trophies.length,
        losers: trophies.filter((t) => t.loser).length,
        summary,
        trophies,
      };
    })
    .sort(
      (a, b) =>
        b.wins - a.wins ||
        a.losers - b.losers ||
        a.person.nickname.localeCompare(b.person.nickname, 'en', { sensitivity: 'base' }),
    );
}

/** "31 h 45 m left", "45 m left", "Closed". */
export function timeLeft(closesAt: number, now: number): string {
  const ms = closesAt - now;
  if (ms <= 0) return 'Closed';
  const mins = Math.ceil(ms / 60_000);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h >= 48) return `${Math.floor(h / 24)} days left`;
  return h > 0 ? `${h} h ${m} m left` : `${m} m left`;
}
