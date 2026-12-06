import {
  isPartOf,
  leaderboard,
  nomineePeopleIds,
  nomineeTitle,
  parseMessage,
  plainText,
  tally,
  type CategoryKinds,
  type HallOfFame,
  type HallYear,
  type HomePrizes,
  type NomineeKind,
  type PersonLite,
  type PrizeCategorySummary,
  type PrizeCategoryView,
  type PrizeEvidence,
  type PrizeMediaRef,
  type PrizeMessageRef,
  type PrizeNominee,
  type PrizeResult,
  type PrizesBadge,
  type PrizesView,
  type PrizeSuggestion,
  type Reign,
  type Trophy,
} from '@dg/shared';
import { canSeeMessage, viewerFor, type Viewer } from '../chat/access';
import { parseData, type MessageRow } from '../chat/repo';
import type { DB } from '../db';
import { notFound } from '../http/errors';
import { canSeeItem, type MediaRow } from '../media/access';
import { byIds, IN_IDS, peopleById } from '../media/repo';
import type { Services } from '../services';
import {
  allTrips,
  canSeeTrip,
  coverOf,
  getTrip,
  goingCount,
  toLite,
  tz,
  type TripRow,
} from '../trips/repo';
import type { UserRow } from '../users/repo';
import { newId } from '../util/crypto';
import {
  hasNominees,
  prizeCan,
  prizeTrip,
  prizesTrip,
  requireTrip,
  revealedCategoryIds,
  votingOpen,
  type PrizeCan,
  type PrizeTrip,
  type PrizeViewer,
} from './access';

// The one place prize rows become the shared shapes (batch-loaded: a category's nominees with
// their evidence, photos and messages take a few queries, not a few per nominee), plus results
// (tally() with co-winners), the Hall of Fame, trophies, crowns and the second line under
// winners. Results are only ever built for categories the ceremony has revealed.

// ---- Rows ----

export interface CategoryRow {
  id: string;
  trip_id: string;
  position: number;
  name: string;
  description: string;
  emoji: string;
  loser: 0 | 1;
  kinds: CategoryKinds;
  crown: 0 | 1;
  copied_from: string | null;
  created_by: string | null;
  created_at: number;
}

export interface NomineeRow {
  id: string;
  category_id: string;
  trip_id: string;
  kind: NomineeKind;
  name: string;
  for_text: string;
  media_id: string | null;
  message_id: string | null;
  quote: string;
  dedupe_key: string;
  created_by: string;
  created_at: number;
}

export interface EvidenceRow {
  id: string;
  nominee_id: string;
  kind: 'reason' | 'media' | 'message';
  body: string;
  media_id: string | null;
  message_id: string | null;
  created_by: string;
  created_at: number;
}

export interface SuggestionRow {
  id: string;
  trip_id: string;
  name: string;
  description: string;
  emoji: string;
  created_by: string;
  created_at: number;
  status: 'open' | 'added' | 'removed';
  category_id: string | null;
}

export function getCategory(db: DB, id: string): CategoryRow | undefined {
  return db.prepare('SELECT * FROM prize_categories WHERE id = ?').get(id) as
    CategoryRow | undefined;
}

export function getNominee(db: DB, id: string): NomineeRow | undefined {
  return db.prepare('SELECT * FROM prize_nominees WHERE id = ?').get(id) as NomineeRow | undefined;
}

/** A trip's categories in list (and ceremony) order. */
export function categoriesOf(db: DB, tripId: string): CategoryRow[] {
  return db
    .prepare('SELECT * FROM prize_categories WHERE trip_id = ? ORDER BY position, created_at, id')
    .all(tripId) as CategoryRow[];
}

/** Nominees of these categories, in the order they were added. */
function nomineeRows(db: DB, categoryIds: string[]): NomineeRow[] {
  return byIds<NomineeRow>(
    db,
    `SELECT * FROM prize_nominees WHERE category_id ${IN_IDS} ORDER BY created_at, rowid`,
    categoryIds,
  );
}

/** The people each nominee is about (person, team, uploader, writer), nickname order. */
function nomineePeople(db: DB, nomineeIds: string[]): Map<string, string[]> {
  const rows = byIds<{ nominee_id: string; user_id: string }>(
    db,
    `SELECT p.nominee_id, p.user_id FROM prize_nominee_people p JOIN users u ON u.id = p.user_id
     WHERE p.nominee_id ${IN_IDS} ORDER BY u.nickname COLLATE NOCASE, u.id`,
    nomineeIds,
  );
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.nominee_id, [...(out.get(r.nominee_id) ?? []), r.user_id]);
  return out;
}

const UNKNOWN: PersonLite = {
  id: '',
  nickname: 'Someone',
  firstName: '',
  lastName: '',
  color: '#8a8580',
  avatarUrl: null,
  kind: 'member',
};

function liteOf(users: Map<string, UserRow>, id: string | null): PersonLite {
  const u = id ? users.get(id) : undefined;
  return u ? toLite(u) : UNKNOWN;
}

// ---- Nominees, with their evidence ----

/** Whether the whole group sees an item (the TV, which has no account, sees only those). */
function groupSees(db: DB, row: MediaRow): boolean {
  if (row.status !== 'ready' || row.hidden_at !== null || row.deleted_at !== null) return false;
  if (row.source !== 'chat') return true;
  const m = row.message_id
    ? (db.prepare('SELECT deleted, erased_at FROM messages WHERE id = ?').get(row.message_id) as
        { deleted: string | null; erased_at: number | null } | undefined)
    : undefined;
  return !!m && m.deleted === null && m.erased_at === null;
}

interface RefData {
  users: Map<string, UserRow>;
  media: Map<string, PrizeMediaRef>;
  messages: Map<string, { row: MessageRow; voice: boolean }>;
  /**
   * As the whole group sees it (the TV, the ceremony): the chat views of the trip's guests who
   * are going (the people in the room with a window), each of whom must see a quoted message.
   * Null: only the viewer's own view counts.
   */
  guests: Viewer[] | null;
}

/** How nominee photos are shown: `group` shows only what the whole group sees, whoever asks. */
export interface ShownTo {
  group?: boolean;
}

/**
 * Media refs for these items, as the viewer sees them (thumb null: "Photo unavailable"), or as
 * the whole group does (no viewer). With `group` (the ceremony, which a room full of people
 * watches on the host's screen), only what both the viewer and the whole group see.
 */
function mediaRefs(
  s: Pick<Services, 'db'>,
  v: PrizeViewer | null,
  ids: string[],
  users: Map<string, UserRow>,
  shown: ShownTo = {},
): Map<string, PrizeMediaRef> {
  const rows = byIds<MediaRow>(s.db, `SELECT * FROM media_items WHERE id ${IN_IDS}`, ids);
  const files = byIds<{ media_id: string; role: string; file_id: string }>(
    s.db,
    `SELECT media_id, role, file_id FROM media_files WHERE media_id ${IN_IDS}
       AND role IN ('thumb', 'display', 'poster')`,
    ids,
  );
  const out = new Map<string, PrizeMediaRef>();
  for (const r of rows) {
    // As the group sees it, and never more than the viewer may.
    const sees = v
      ? canSeeItem(s, v, r) && (!shown.group || groupSees(s.db, r))
      : groupSees(s.db, r);
    const mine = files.filter((f) => f.media_id === r.id);
    const file =
      mine.find((f) => f.role === 'thumb') ??
      mine.find((f) => f.role === 'display') ??
      mine.find((f) => f.role === 'poster');
    out.set(r.id, {
      id: r.id,
      type: r.type,
      thumb: sees && file ? `/api/files/${file.file_id}` : null,
      caption: sees ? r.caption : '',
      uploader: liteOf(users, r.uploader_id),
      durationMs: r.duration_ms,
    });
  }
  return out;
}

/** The chat views of a trip's active guests who are going (whose phones follow the ceremony). */
function goingGuestViewers(db: DB, tripId: string, now: number): Viewer[] {
  const rows = db
    .prepare(
      `SELECT u.* FROM trip_guests g
       JOIN users u ON u.id = g.user_id
       JOIN rsvps r ON r.trip_id = g.trip_id AND r.user_id = g.user_id
       WHERE g.trip_id = ? AND r.status = 'going' AND u.status = 'active'`,
    )
    .all(tripId) as UserRow[];
  return rows.map((u) => viewerFor(db, u, now));
}

function loadRefs(
  s: Pick<Services, 'db'>,
  v: PrizeViewer | null,
  pt: PrizeTrip,
  mediaIds: string[],
  messageIds: string[],
  shown: ShownTo = {},
): RefData {
  const users = peopleById(s.db);
  const msgs = byIds<MessageRow>(s.db, `SELECT * FROM messages WHERE id ${IN_IDS}`, messageIds);
  const group = !v || !!shown.group;
  return {
    users,
    media: mediaRefs(s, v, mediaIds, users, shown),
    messages: new Map(msgs.map((m) => [m.id, { row: m, voice: m.kind === 'voice' }])),
    guests: group && msgs.length ? goingGuestViewers(s.db, pt.row.id, pt.now) : null,
  };
}

/**
 * A message as Prizes shows it: the words kept when it was used, unless the viewer can't see it
 * (or, shown to the group, any guest going on the trip can't: a guest in the room never sees a
 * quote from outside their window on the TV or the host's screen).
 */
function messageRef(
  d: RefData,
  v: PrizeViewer | null,
  id: string,
  kept: string,
): PrizeMessageRef | null {
  const m = d.messages.get(id);
  if (!m) return null;
  const gone = m.row.deleted !== null || m.row.erased_at !== null;
  const unavailable =
    gone ||
    (v ? !canSeeMessage(v, m.row) : false) ||
    (d.guests ? !d.guests.every((g) => canSeeMessage(g, m.row)) : false);
  return {
    id,
    author: liteOf(d.users, m.row.author_id),
    text: unavailable ? '' : kept,
    note: m.voice ? 'voice note' : null,
    writtenAt: m.row.written_at,
    unavailable,
  };
}

/**
 * Nominees of these categories (each with its evidence), as the viewer sees them; `viewer` null
 * is the TV (nobody: nothing is "mine" and nothing can be done).
 */
export function loadNominees(
  s: Pick<Services, 'db'>,
  v: PrizeViewer | null,
  pt: PrizeTrip,
  categoryIds: string[],
  can: PrizeCan | null,
  shown: ShownTo = {},
): Map<string, PrizeNominee[]> {
  const { db } = s;
  const rows = nomineeRows(db, categoryIds);
  const ids = rows.map((r) => r.id);
  const people = nomineePeople(db, ids);
  const evidence = byIds<EvidenceRow>(
    db,
    `SELECT * FROM prize_evidence WHERE nominee_id ${IN_IDS} ORDER BY created_at, rowid`,
    ids,
  );
  const d = loadRefs(
    s,
    v,
    pt,
    [...rows, ...evidence].map((r) => r.media_id).filter((x): x is string => !!x),
    [...rows, ...evidence].map((r) => r.message_id).filter((x): x is string => !!x),
    shown,
  );
  const me = v?.user.id ?? null;
  const open = votingOpen(pt);
  const manages = (by: string) => !!v && open && (by === me || !!can?.organizer);
  const out = new Map<string, PrizeNominee[]>(categoryIds.map((id) => [id, []]));
  for (const r of rows) {
    const who = (people.get(r.id) ?? []).map((id) => liteOf(d.users, id));
    const base = { kind: r.kind, people: who };
    const mine = !!me && isPartOf(base, me);
    const ev: PrizeEvidence[] = evidence
      .filter((e) => e.nominee_id === r.id)
      .map((e) => ({
        id: e.id,
        kind: e.kind,
        body: e.kind === 'reason' ? e.body : '',
        media: e.media_id ? (d.media.get(e.media_id) ?? null) : null,
        message: e.message_id ? messageRef(d, v, e.message_id, e.body) : null,
        by: liteOf(d.users, e.created_by),
        createdAt: e.created_at,
        canRemove: manages(e.created_by),
      }));
    out.get(r.category_id)?.push({
      id: r.id,
      categoryId: r.category_id,
      kind: r.kind,
      people: who,
      name: r.kind === 'writein' ? r.name : nomineeTitle({ ...base, name: r.name }),
      forText: r.for_text,
      media: r.media_id ? (d.media.get(r.media_id) ?? null) : null,
      message: r.message_id ? messageRef(d, v, r.message_id, r.quote) : null,
      addedBy: liteOf(d.users, r.created_by),
      addedAt: r.created_at,
      evidence: ev,
      mine,
      can: {
        vote: !!can?.vote && !mine,
        addEvidence: !!can?.nominate && !mine,
        remove: manages(r.created_by),
      },
    });
  }
  return out;
}

/** "Big Mike + Chef" for each nominee id (the viewer's own picks). */
function titlesOf(db: DB, nomineeIds: string[]): Map<string, string> {
  const rows = byIds<NomineeRow>(db, `SELECT * FROM prize_nominees WHERE id ${IN_IDS}`, nomineeIds);
  const people = nomineePeople(db, nomineeIds);
  const users = peopleById(db);
  return new Map(
    rows.map((r) => [
      r.id,
      nomineeTitle({
        kind: r.kind,
        name: r.name,
        people: (people.get(r.id) ?? []).map((id) => liteOf(users, id)),
      }),
    ]),
  );
}

// ---- Tallies and results (revealed categories only) ----

interface Ballot {
  category_id: string;
  user_id: string;
  nominee_id: string | null;
  updated_at: number;
}

function ballotsOf(db: DB, categoryIds: string[]): Ballot[] {
  return byIds<Ballot>(
    db,
    `SELECT category_id, user_id, nominee_id, updated_at FROM prize_votes
     WHERE category_id ${IN_IDS} ORDER BY updated_at, user_id`,
    categoryIds,
  );
}

/** How many ballots (votes and skips) a category has: the drumroll's "14 ballots". */
export function ballotCount(db: DB, categoryId: string): number {
  return (
    db.prepare('SELECT count(*) AS n FROM prize_votes WHERE category_id = ?').get(categoryId) as {
      n: number;
    }
  ).n;
}

/** The winning nominee ids of a category (no votes: none). Revealed categories only. */
function winnersOf(db: DB, categoryId: string): string[] {
  const ids = nomineeRows(db, [categoryId]).map((r) => r.id);
  return tally(
    ids,
    ballotsOf(db, [categoryId]).map((b) => ({ nomineeId: b.nominee_id })),
  ).winners;
}

/** Who a set of winning nominees is: each winner's people (write-ins by name). */
function winnerKey(db: DB, nomineeIds: string[]): { people: Set<string>; names: Set<string> } {
  const rows = byIds<NomineeRow>(db, `SELECT * FROM prize_nominees WHERE id ${IN_IDS}`, nomineeIds);
  const people = nomineePeople(db, nomineeIds);
  const out = { people: new Set<string>(), names: new Set<string>() };
  for (const r of rows) {
    if (r.kind === 'writein') out.names.add(r.name.toLocaleLowerCase('en'));
    else for (const id of people.get(r.id) ?? []) out.people.add(id);
  }
  return out;
}

const sameKey = (a: ReturnType<typeof winnerKey>, b: ReturnType<typeof winnerKey>) =>
  a.people.size + a.names.size > 0 &&
  a.people.size === b.people.size &&
  a.names.size === b.names.size &&
  [...a.people].every((x) => b.people.has(x)) &&
  [...a.names].every((x) => b.names.has(x));

/**
 * The earlier trip's same category, if its results are out: the one it was copied from, else
 * (added again, from a suggestion, or copied from a trip whose results never came out) the one
 * with the same name at the latest revealed ceremony before this trip, as the ballot's "reigns"
 * line finds it. adjacent: that trip is the one right before this trip (no trip in between, done
 * or not), so the same winner is "two years running".
 */
function previousCategory(
  db: DB,
  cat: CategoryRow,
): { cat: CategoryRow; adjacent: boolean } | null {
  const trip = getTrip(db, cat.trip_id);
  if (!trip) return null;
  // allTrips is newest first (start date, then created): the first earlier one is right before.
  const before = allTrips(db).find((t) => t.id !== trip.id && t.start_date < trip.start_date);
  const found = (prev: CategoryRow) => ({ cat: prev, adjacent: prev.trip_id === before?.id });
  const copied = cat.copied_from ? getCategory(db, cat.copied_from) : undefined;
  if (copied && isDone(db, copied.trip_id)) return found(copied);
  const earlier = doneTrips(db).find((t) => t.id !== trip.id && t.start_date < trip.start_date);
  if (!earlier) return null;
  const name = cat.name.toLocaleLowerCase('en');
  const same = categoriesOf(db, earlier.id).find((c) => c.name.toLocaleLowerCase('en') === name);
  return same ? found(same) : null;
}

const isDone = (db: DB, tripId: string) =>
  !!db.prepare("SELECT 1 FROM prize_ceremonies WHERE trip_id = ? AND status = 'done'").get(tripId);

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * The playful second line under winners (requirements §12): the crown taken or kept, the same
 * winner as last trip, a tie, a guest, else the "for" line, the quote or the caption, else the
 * votes. Only winners (and earlier, already revealed winners) are named.
 */
function noteFor(
  db: DB,
  cat: CategoryRow,
  winners: PrizeNominee[],
  votes: number,
  hasNominees: boolean,
  users: Map<string, UserRow>,
  sees: (trip: TripRow) => boolean,
): string {
  if (!hasNominees) return 'No nominees';
  if (!winners.length) return 'No votes';
  const found = previousCategory(db, cat);
  let prev = found?.cat ?? null;
  // Guests don't learn about trips they can't see: no crown or "two years running" from one.
  if (prev) {
    const prevTrip = getTrip(db, prev.trip_id);
    if (!prevTrip || !sees(prevTrip)) prev = null;
  }
  const now = winnerKey(
    db,
    winners.map((w) => w.id),
  );
  if (prev) {
    const before = winnersOf(db, prev.id);
    const was = winnerKey(db, before);
    if (cat.crown === 1 && prev.crown === 1 && before.length) {
      if (sameKey(now, was)) return 'Keeps the crown';
      // Only earlier winners with no share of this win lost the crown: someone who won again
      // (in a tie, or on a bigger team) still wears it.
      const dropped = [
        ...[...was.people]
          .filter((id) => !now.people.has(id))
          .map((id) => liteOf(users, id).nickname),
        ...titlesOfWriteins(db, before).filter((n) => !now.names.has(n.toLocaleLowerCase('en'))),
      ];
      if (dropped.length) return `Takes the crown from ${dropped.join(' + ')}`;
      // Everyone who had it still does, with someone new beside them: one team grown is the
      // crown kept; a tie says it's a tie.
      if (winners.length === 1) return 'Keeps the crown';
    }
    // Only about the trip right before: a win from two trips back isn't "two years running".
    if (found?.adjacent && before.length && sameKey(now, was)) return 'Again. Two years running';
  }
  if (winners.length > 1) return 'Co-winners · a tie';
  const w = winners[0]!;
  if (w.people.some((p) => p.kind === 'guest') && w.kind !== 'media' && w.kind !== 'message')
    return 'Our guest. Guests can win too';
  if (w.forText) return w.forText;
  if (w.message && !w.message.unavailable && w.message.text) return `“${w.message.text}”`;
  if (w.media?.caption) return w.media.caption;
  return plural(votes, 'vote');
}

function titlesOfWriteins(db: DB, nomineeIds: string[]): string[] {
  return byIds<NomineeRow>(db, `SELECT * FROM prize_nominees WHERE id ${IN_IDS}`, nomineeIds)
    .filter((r) => r.kind === 'writein')
    .map((r) => r.name);
}

/**
 * Results for these categories of one trip (list order), for the viewer (null: the TV). Only
 * categories the ceremony has revealed are built (the rest are left out, whatever is asked):
 * the ceremony decides what's revealed (prize_ceremonies.revealed, or every category once done).
 */
export function loadResults(
  s: Pick<Services, 'db' | 'now'>,
  tripId: string,
  viewer: PrizeViewer | null,
  opts: { categoryIds?: string[]; can?: PrizeCan | null; group?: boolean } = {},
): PrizeResult[] {
  const { db } = s;
  const trip = getTrip(db, tripId);
  if (!trip) return [];
  const revealed = revealedCategoryIds(db, tripId);
  const wanted = opts.categoryIds ? new Set(opts.categoryIds) : null;
  const cats = categoriesOf(db, tripId).filter(
    (c) => revealed.has(c.id) && (!wanted || wanted.has(c.id)),
  );
  if (!cats.length) return [];
  const pt = prizeTrip(s, trip, viewer?.now ?? s.now());
  const nominees = loadNominees(
    s,
    viewer,
    pt,
    cats.map((c) => c.id),
    opts.can ?? null,
    { group: opts.group },
  );
  const ballots = ballotsOf(
    db,
    cats.map((c) => c.id),
  );
  const users = peopleById(db);
  const now = viewer?.now ?? s.now();
  // Earlier trips are named only to people who can see them. The TV (no viewer) and the host's
  // screen in presenter mode (group) are watched by the room, so only if every guest of this
  // trip can see the earlier one too.
  const guests =
    viewer && !opts.group
      ? []
      : (db
          .prepare(
            'SELECT u.* FROM trip_guests g JOIN users u ON u.id = g.user_id WHERE g.trip_id = ?',
          )
          .all(tripId) as UserRow[]);
  const sees = (other: TripRow) =>
    (!viewer || canSeeTrip(db, viewer.user, other, viewer.now)) &&
    guests.every((g) => canSeeTrip(db, g, other, now));
  return cats.map((cat) => {
    const list = nominees.get(cat.id) ?? [];
    const mine = ballots.filter((b) => b.category_id === cat.id);
    const t = tally(
      list.map((n) => n.id),
      mine.map((b) => ({ nomineeId: b.nominee_id })),
    );
    const byId = new Map(list.map((n) => [n.id, n]));
    const winners = t.winners.map((id) => byId.get(id)!);
    const rows = t.rows.map((r) => ({
      nominee: byId.get(r.nomineeId)!,
      votes: r.votes,
      voters: mine.filter((b) => b.nominee_id === r.nomineeId).map((b) => liteOf(users, b.user_id)),
    }));
    return {
      categoryId: cat.id,
      name: cat.name,
      emoji: cat.emoji,
      loser: cat.loser === 1,
      crown: cat.crown === 1,
      kinds: cat.kinds,
      winners,
      rows,
      skipped: mine.filter((b) => b.nominee_id === null).map((b) => liteOf(users, b.user_id)),
      ballots: t.ballots,
      note: noteFor(db, cat, winners, t.rows[0]?.votes ?? 0, list.length > 0, users, sees),
    };
  });
}

// ---- Wins across years: trophies, crowns, the leaderboard (done ceremonies only) ----

interface Win {
  trip: TripRow;
  cat: CategoryRow;
  /** Everyone who won it (team members and co-winners). */
  people: string[];
}

/**
 * Trips whose results are out (the ceremony finished or everything was revealed), newest first.
 * A trip with no nominee anywhere awarded nothing (the ceremony refuses it; older data may hold
 * one): it isn't a Hall of Fame year and doesn't end anyone's crown.
 */
function doneTrips(db: DB): TripRow[] {
  return db
    .prepare(
      `SELECT t.* FROM trips t JOIN prize_ceremonies c ON c.trip_id = t.id
       WHERE c.status = 'done'
         AND EXISTS (SELECT 1 FROM prize_nominees n WHERE n.trip_id = t.id)
       ORDER BY t.start_date DESC, t.created_at DESC`,
    )
    .all() as TripRow[];
}

function winsOf(db: DB, trips: TripRow[]): Win[] {
  const out: Win[] = [];
  for (const trip of trips) {
    const cats = categoriesOf(db, trip.id);
    const ids = cats.map((c) => c.id);
    const noms = nomineeRows(db, ids);
    const people = nomineePeople(
      db,
      noms.map((n) => n.id),
    );
    const ballots = ballotsOf(db, ids);
    for (const cat of cats) {
      const list = noms.filter((n) => n.category_id === cat.id);
      const t = tally(
        list.map((n) => n.id),
        ballots.filter((b) => b.category_id === cat.id).map((b) => ({ nomineeId: b.nominee_id })),
      );
      if (!t.winners.length) continue;
      const who = new Set<string>();
      for (const id of t.winners) {
        const n = list.find((x) => x.id === id)!;
        const ps = (people.get(id) ?? []).map((pid) => ({ id: pid }));
        for (const pid of nomineePeopleIds({ kind: n.kind, people: ps })) who.add(pid);
      }
      out.push({ trip, cat, people: [...who] });
    }
  }
  return out;
}

const yearOf = (t: Pick<TripRow, 'start_date'>) => Number(t.start_date.slice(0, 4));

/** The latest revealed trip (its crown winners reign) and the trip after it, if any. */
function reignTrips(db: DB): { reign: TripRow; next: TripRow | null } | null {
  const reign = doneTrips(db)[0];
  if (!reign) return null;
  const next =
    allTrips(db)
      .filter((t) => t.start_date > reign.start_date)
      .sort((a, b) => a.start_date.localeCompare(b.start_date))[0] ?? null;
  return { reign, next };
}

/**
 * Who wears a crown now: winners of crown categories at the latest revealed ceremony, until the
 * next trip's results are revealed. Only from a trip the viewer can see.
 */
export function reigning(s: Pick<Services, 'db'>, v: PrizeViewer): Reign[] {
  const r = reignTrips(s.db);
  if (!r || !canSeeTrip(s.db, v.user, r.reign, v.now)) return [];
  // The next trip's year only for someone who can see that trip: to anyone else it would tell
  // them a trip they're not on exists.
  const until =
    r.next && canSeeTrip(s.db, v.user, r.next, v.now)
      ? `Reigning until the ${yearOf(r.next)} ceremony`
      : 'Reigning until the next ceremony';
  const out: Reign[] = [];
  for (const w of winsOf(s.db, [r.reign])) {
    if (w.cat.crown !== 1) continue;
    for (const userId of w.people) {
      out.push({
        userId,
        emoji: w.cat.emoji,
        title: `${w.cat.name} ${yearOf(r.reign)}`,
        until,
      });
    }
  }
  return out;
}

/** Someone's trophies (newest first) on trips the viewer can see. */
export function trophies(s: Pick<Services, 'db'>, v: PrizeViewer, userId: string): Trophy[] {
  const r = reignTrips(s.db);
  const trips = doneTrips(s.db).filter((t) => canSeeTrip(s.db, v.user, t, v.now));
  return winsOf(s.db, trips)
    .filter((w) => w.people.includes(userId))
    .map((w) => trophyOf(w, r?.reign.id ?? null));
}

function trophyOf(w: Win, reignTripId: string | null): Trophy {
  return {
    categoryId: w.cat.id,
    categoryName: w.cat.name,
    emoji: w.cat.emoji,
    loser: w.cat.loser === 1,
    tripId: w.trip.id,
    tripName: w.trip.name,
    year: yearOf(w.trip),
    shared: w.people.length > 1,
    reigning: w.cat.crown === 1 && w.trip.id === reignTripId,
  };
}

/**
 * "9 votes cast": votes (not skips) in categories whose results are out, on trips the viewer can
 * see. Ballots are secret until the ceremony reveals their category, so a vote on an open (or
 * closed, unrevealed) category never moves the count, and removing a nominee before the reveal
 * can't show who had voted for it.
 */
export function votesCast(s: Pick<Services, 'db'>, v: PrizeViewer, userId: string): number {
  const { db } = s;
  const trips = db
    .prepare(
      `SELECT DISTINCT c.trip_id AS id FROM prize_votes pv
       JOIN prize_categories c ON c.id = pv.category_id
       WHERE pv.user_id = ? AND pv.nominee_id IS NOT NULL`,
    )
    .all(userId) as { id: string }[];
  let n = 0;
  for (const { id } of trips) {
    const trip = getTrip(db, id);
    if (!trip || !canSeeTrip(db, v.user, trip, v.now)) continue;
    const revealed = [...revealedCategoryIds(db, id)];
    if (!revealed.length) continue;
    n += (
      db
        .prepare(
          `SELECT count(*) AS n FROM prize_votes WHERE user_id = ? AND nominee_id IS NOT NULL
             AND category_id IN (SELECT value FROM json_each(?))`,
        )
        .get(userId, JSON.stringify(revealed)) as { n: number }
    ).n;
  }
  return n;
}

/** GET /api/prizes/hall: each revealed year the viewer can see, newest first, and the leaderboard. */
export function hallOfFame(s: Services, v: PrizeViewer): HallOfFame {
  const { db } = s;
  const trips = doneTrips(db).filter((t) => canSeeTrip(db, v.user, t, v.now));
  const years: HallYear[] = trips.map((t) => {
    const pt = prizeTrip(s, t, v.now);
    return {
      trip: {
        id: t.id,
        name: t.name,
        year: yearOf(t),
        startDate: t.start_date,
        endDate: t.end_date,
        timeZone: tz(t),
      },
      revealedAt: pt.ceremony?.finished_at ?? pt.ceremony?.started_at ?? 0,
      results: loadResults(s, t.id, v, { can: prizeCan(s, v, pt) }),
    };
  });
  const r = reignTrips(db);
  const users = peopleById(db);
  const wins = winsOf(db, trips).flatMap((w) =>
    w.people.map((id) => ({ person: liteOf(users, id), trophy: trophyOf(w, r?.reign.id ?? null) })),
  );
  const crowned = new Set(reigning(s, v).map((x) => x.userId));
  return {
    years,
    leaderboard: leaderboard(wins).map((row) => ({
      ...row,
      reigning: crowned.has(row.person.id),
    })),
    since: trips.length ? Math.min(...trips.map(yearOf)) : null,
  };
}

// ---- One trip's views ----

/**
 * Going people who've voted or skipped in at least one category ("6 of 14 have voted"). Counted
 * from prize_turnout, which a nominee's removal leaves alone: clearing its voters' ballots must
 * not lower the count while ballots are secret (§9).
 */
export function turnout(db: DB, tripId: string): { voted: number; going: number } {
  const voted = db
    .prepare(
      `SELECT count(*) AS n FROM prize_turnout t
       JOIN rsvps r ON r.trip_id = t.trip_id AND r.user_id = t.user_id AND r.status = 'going'
       WHERE t.trip_id = ?`,
    )
    .get(tripId) as { n: number };
  return { voted: voted.n, going: goingCount(db, tripId) };
}

/** Counts this person in the trip's turnout (they voted or skipped). */
export function markTurnout(db: DB, tripId: string, userId: string): void {
  db.prepare('INSERT OR IGNORE INTO prize_turnout (trip_id, user_id) VALUES (?, ?)').run(
    tripId,
    userId,
  );
}

/**
 * Stops counting these people in the trip's turnout once they've no ballot left on it: for
 * their own clearing and for deleting a category, never for removing a nominee.
 */
export function unmarkTurnout(db: DB, tripId: string, userIds: string[]): void {
  const drop = db.prepare(
    `DELETE FROM prize_turnout WHERE trip_id = ? AND user_id = ? AND NOT EXISTS (
       SELECT 1 FROM prize_votes v JOIN prize_categories c ON c.id = v.category_id
       WHERE c.trip_id = ? AND v.user_id = ?)`,
  );
  for (const id of userIds) drop.run(tripId, id, tripId, id);
}

function nomineeCounts(db: DB, categoryIds: string[]): Map<string, number> {
  const rows = byIds<{ category_id: string; n: number }>(
    db,
    `SELECT category_id, count(*) AS n FROM prize_nominees WHERE category_id ${IN_IDS}
     GROUP BY category_id`,
    categoryIds,
  );
  return new Map(rows.map((r) => [r.category_id, r.n]));
}

/** The viewer's own ballot in these categories (theirs alone: never anyone else's). */
function myBallots(db: DB, userId: string, categoryIds: string[]): Map<string, string | null> {
  const rows = byIds<{ category_id: string; nominee_id: string | null }>(
    db,
    `SELECT category_id, nominee_id FROM prize_votes WHERE user_id = ? AND category_id ${IN_IDS}`,
    categoryIds,
    userId,
  );
  return new Map(rows.map((r) => [r.category_id, r.nominee_id]));
}

/**
 * Who reigns in each crown category of this trip: the earlier trip's same category (copied_from,
 * else the same name) at the latest revealed ceremony.
 */
function reignsFor(s: Pick<Services, 'db'>, v: PrizeViewer, cats: CategoryRow[]) {
  const out = new Map<string, PersonLite[]>();
  const crowned = cats.filter((c) => c.crown === 1);
  if (!crowned.length) return out;
  const r = reignTrips(s.db);
  if (!r || !canSeeTrip(s.db, v.user, r.reign, v.now)) return out;
  const wins = winsOf(s.db, [r.reign]).filter((w) => w.cat.crown === 1);
  const users = peopleById(s.db);
  for (const c of crowned) {
    const w =
      wins.find((x) => x.cat.id === c.copied_from) ??
      wins.find((x) => x.cat.name.toLocaleLowerCase('en') === c.name.toLocaleLowerCase('en'));
    if (w)
      out.set(
        c.id,
        w.people.map((id) => liteOf(users, id)),
      );
  }
  return out;
}

function summaries(
  s: Pick<Services, 'db'>,
  v: PrizeViewer,
  cats: CategoryRow[],
): PrizeCategorySummary[] {
  const ids = cats.map((c) => c.id);
  const counts = nomineeCounts(s.db, ids);
  const mine = myBallots(s.db, v.user.id, ids);
  const titles = titlesOf(
    s.db,
    [...mine.values()].filter((x): x is string => !!x),
  );
  const reigns = reignsFor(s, v, cats);
  return cats.map((c) => {
    const pick = mine.get(c.id);
    return {
      id: c.id,
      position: c.position,
      name: c.name,
      description: c.description,
      emoji: c.emoji,
      loser: c.loser === 1,
      kinds: c.kinds,
      crown: c.crown === 1,
      nomineeCount: counts.get(c.id) ?? 0,
      myVote:
        pick === undefined
          ? null
          : pick === null
            ? 'skipped'
            : { nomineeId: pick, title: titles.get(pick) ?? '' },
      reigning: reigns.get(c.id) ?? [],
    };
  });
}

/** The viewer's ballot progress (people going, while voting is open). */
function progressOf(
  list: PrizeCategorySummary[],
  can: PrizeCan,
  pt: PrizeTrip,
): PrizesView['progress'] {
  if (!can.going || !votingOpen(pt)) return null;
  let voted = 0;
  let skipped = 0;
  let waiting = 0;
  for (const c of list) {
    if (c.myVote === 'skipped') skipped++;
    else if (c.myVote) voted++;
    // A category with no nominees has nothing to vote for yet: it doesn't wait.
    else if (c.nomineeCount > 0) waiting++;
  }
  return { voted, skipped, waiting };
}

function suggestionsOf(
  s: Pick<Services, 'db'>,
  v: PrizeViewer,
  pt: PrizeTrip,
  can: PrizeCan,
): PrizeSuggestion[] {
  if (pt.status !== 'none' || pt.now >= pt.opensAt) return [];
  const rows = s.db
    .prepare(
      `SELECT g.*, (SELECT count(*) FROM prize_suggestion_plus p WHERE p.suggestion_id = g.id) AS plus,
         EXISTS (SELECT 1 FROM prize_suggestion_plus p WHERE p.suggestion_id = g.id AND p.user_id = ?) AS plussed
       FROM prize_suggestions g WHERE g.trip_id = ? AND g.status = 'open'
       ORDER BY plus DESC, g.created_at, g.id`,
    )
    .all(v.user.id, pt.row.id) as (SuggestionRow & { plus: number; plussed: 0 | 1 })[];
  const users = peopleById(s.db);
  return rows.map((r) => {
    const mine = r.created_by === v.user.id;
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      emoji: r.emoji,
      by: liteOf(users, r.created_by),
      plusOnes: r.plus,
      mine,
      plussed: r.plussed === 1,
      createdAt: r.created_at,
      canRemove: (mine && can.suggest) || can.editList,
    };
  });
}

function ceremonyOf(pt: PrizeTrip, users: Map<string, UserRow>): PrizesView['ceremony'] {
  const c = pt.ceremony;
  return {
    status: pt.status,
    host: c?.host_id ? liteOf(users, c.host_id) : null,
    startedAt: c?.started_at ?? null,
    finishedAt: c?.finished_at ?? null,
  };
}

/** GET /api/prizes?trip=: one trip's Desert Olympics for the viewer. */
export function prizesView(s: Services, v: PrizeViewer, trip: TripRow): PrizesView {
  const pt = prizeTrip(s, trip, v.now);
  const can = prizeCan(s, v, pt);
  const cats = categoriesOf(s.db, trip.id);
  const list = summaries(s, v, cats);
  const users = peopleById(s.db);
  return {
    trip: {
      id: trip.id,
      name: trip.name,
      startDate: trip.start_date,
      endDate: trip.end_date,
      timeZone: tz(trip),
      year: yearOf(trip),
      cover: coverOf(s.db, trip)?.url ?? null,
    },
    phase: pt.phase,
    opensAt: pt.opensAt,
    closesAt: pt.closesAt,
    closeMoved: pt.moved,
    finalized: pt.finalized,
    categories: list,
    suggestions: suggestionsOf(s, v, pt, can),
    progress: progressOf(list, can, pt),
    turnout: turnout(s.db, trip.id),
    ceremony: ceremonyOf(pt, users),
    results: pt.status === 'done' ? loadResults(s, trip.id, v, { can }) : null,
    can: {
      vote: can.vote,
      nominate: can.nominate,
      suggest: can.suggest,
      editList: can.editList,
      copyCategories: can.editList && !cats.length && !!copySourceTrip(s.db, trip),
      finalize: can.finalize,
      moveClose: can.moveClose,
      runCeremony: can.runCeremony,
    },
  };
}

/** The category if the viewer can see its trip (else 404), with the trip. */
export function requireCategory(
  s: Services,
  v: PrizeViewer,
  id: string,
): { cat: CategoryRow; trip: TripRow } {
  const cat = getCategory(s.db, id);
  const trip = cat ? getTrip(s.db, cat.trip_id) : undefined;
  if (!cat || !trip || !canSeeTrip(s.db, v.user, trip, v.now)) {
    throw notFound('We couldn’t find that category.');
  }
  return { cat, trip: requireTrip(s, v, trip.id) };
}

/** GET /api/prizes/categories/:id: one category to vote in. */
export function categoryView(s: Services, v: PrizeViewer, categoryId: string): PrizeCategoryView {
  const { cat, trip } = requireCategory(s, v, categoryId);
  const pt = prizeTrip(s, trip, v.now);
  const can = prizeCan(s, v, pt);
  const cats = categoriesOf(s.db, trip.id);
  const i = cats.findIndex((c) => c.id === cat.id);
  const summary = summaries(s, v, [cat])[0]!;
  const nominees = loadNominees(s, v, pt, [cat.id], can).get(cat.id) ?? [];
  return {
    trip: { id: trip.id, name: trip.name, timeZone: tz(trip) },
    category: summary,
    index: i + 1,
    count: cats.length,
    phase: pt.phase,
    closesAt: pt.closesAt,
    nominees,
    prevId: cats[i - 1]?.id ?? null,
    nextId: cats[i + 1]?.id ?? null,
    can: { vote: can.vote, nominate: can.nominate },
    result:
      pt.status === 'done'
        ? (loadResults(s, trip.id, v, { categoryIds: [cat.id], can })[0] ?? null)
        : null,
  };
}

/** The Prizes badge: categories waiting for the viewer's vote or skip, and a live ceremony. */
export function prizesBadge(s: Services, v: PrizeViewer, trip: TripRow | undefined): PrizesBadge {
  if (!trip) return { waiting: 0, live: false, tripId: null, opensAt: null, closesAt: null };
  const pt = prizeTrip(s, trip, v.now);
  const can = prizeCan(s, v, pt);
  const progress = progressOf(summaries(s, v, categoriesOf(s.db, trip.id)), can, pt);
  return {
    waiting: progress?.waiting ?? 0,
    live: pt.status === 'live',
    tripId: trip.id,
    opensAt: pt.opensAt,
    closesAt: pt.closesAt,
  };
}

/** Home's Prizes part for the current trip. */
export function homePrizes(s: Services, v: PrizeViewer, trip: TripRow): HomePrizes {
  const pt = prizeTrip(s, trip, v.now);
  const can = prizeCan(s, v, pt);
  const list = summaries(s, v, categoriesOf(s.db, trip.id));
  const done = pt.status === 'done';
  return {
    tripId: trip.id,
    phase: pt.phase,
    closesAt: pt.closesAt,
    progress: progressOf(list, can, pt),
    results: done ? loadResults(s, trip.id, v, { can }) : null,
    ceremonyAt: pt.ceremony ? pt.ceremony.started_at : null,
    nothingToReveal: pt.phase === 'closed' && !hasNominees(s.db, trip.id),
  };
}

/** Trip setup's voting part. */
export function setupVoting(s: Pick<Services, 'db'>, v: PrizeViewer, trip: TripRow) {
  const pt = prizeTrip(s, trip, v.now);
  const can = prizeCan(s, v, pt);
  return {
    opensAt: pt.opensAt,
    closesAt: pt.closesAt,
    moved: pt.moved,
    latest: pt.latest,
    canMove: can.moveClose,
  };
}

// ---- Copying, deleting ----

/** The latest earlier trip with a category list: the one copyCategories copies from. */
export function copySourceTrip(db: DB, trip: TripRow): { id: string } | undefined {
  return db
    .prepare(
      `SELECT t.id FROM trips t WHERE t.id != ? AND t.start_date < ?
         AND EXISTS (SELECT 1 FROM prize_categories c WHERE c.trip_id = t.id)
       ORDER BY t.start_date DESC, t.created_at DESC LIMIT 1`,
    )
    .get(trip.id, trip.start_date) as { id: string } | undefined;
}
/**
 * Copies the latest earlier trip's categories (name, description, emoji, loser, kinds, crown,
 * order; copied_from) onto a trip with none. Returns how many.
 */
export function copyCategories(db: DB, trip: TripRow, byId: string, now: number): number {
  if (db.prepare('SELECT 1 FROM prize_categories WHERE trip_id = ? LIMIT 1').get(trip.id)) return 0;
  const from = copySourceTrip(db, trip);
  if (!from) return 0;
  const cats = categoriesOf(db, from.id);
  const add = db.prepare(
    `INSERT INTO prize_categories (id, trip_id, position, name, description, emoji, loser, kinds,
       crown, copied_from, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  cats.forEach((c, i) =>
    add.run(
      newId(),
      trip.id,
      i,
      c.name,
      c.description,
      c.emoji,
      c.loser,
      c.kinds,
      c.crown,
      c.id,
      byId,
      now,
    ),
  );
  return cats.length;
}

/**
 * Deletes everything Prizes keeps for a trip (before the trip row itself, which they point
 * at). Only trips that haven't started are deleted, so there are no ballots or nominees in
 * practice, but nothing is left behind either way.
 */
export function deleteTripPrizes(db: DB, tripId: string): void {
  const cats = `(SELECT id FROM prize_categories WHERE trip_id = ?)`;
  db.prepare(`DELETE FROM prize_votes WHERE category_id IN ${cats}`).run(tripId);
  db.prepare('DELETE FROM prize_turnout WHERE trip_id = ?').run(tripId);
  db.prepare(
    'DELETE FROM prize_evidence WHERE nominee_id IN (SELECT id FROM prize_nominees WHERE trip_id = ?)',
  ).run(tripId);
  db.prepare(
    'DELETE FROM prize_nominee_people WHERE nominee_id IN (SELECT id FROM prize_nominees WHERE trip_id = ?)',
  ).run(tripId);
  db.prepare('DELETE FROM prize_nominees WHERE trip_id = ?').run(tripId);
  db.prepare(
    'DELETE FROM prize_suggestion_plus WHERE suggestion_id IN (SELECT id FROM prize_suggestions WHERE trip_id = ?)',
  ).run(tripId);
  db.prepare('DELETE FROM prize_suggestions WHERE trip_id = ?').run(tripId);
  // Later trips' categories copied from these now point at what these were copied from, so the
  // next ceremony still finds the crown and "two years running" across the deleted trip.
  db.prepare(
    `UPDATE prize_categories SET copied_from = (SELECT d.copied_from FROM prize_categories d
       WHERE d.id = prize_categories.copied_from)
     WHERE trip_id != ? AND copied_from IN ${cats}`,
  ).run(tripId, tripId);
  db.prepare('DELETE FROM prize_categories WHERE trip_id = ?').run(tripId);
  db.prepare('DELETE FROM prize_ceremonies WHERE trip_id = ?').run(tripId);
  db.prepare('DELETE FROM prize_tv_codes WHERE trip_id = ?').run(tripId);
  db.prepare('DELETE FROM prize_tv_sessions WHERE trip_id = ?').run(tripId);
  db.prepare("DELETE FROM prize_sent WHERE key LIKE '%' || ? || '%'").run(tripId);
}

/** The trip the badge and Prizes are about for this viewer (undefined: none they see). */
export function currentFor(s: Services, v: PrizeViewer): TripRow | undefined {
  return prizesTrip(s, v);
}

/**
 * Message data for a quote: its text, or a voice note's transcript ('' if neither), on one line
 * and without formatting marks. A ||spoiler|| stays hidden as ▒▒▒ (§8): Prizes, the presenter's
 * screen and the TV show quotes to the whole room, with nobody to tap it open.
 */
export function quoteOf(m: MessageRow): string {
  if (m.kind === 'voice') {
    const t = parseData(m.data).voice?.transcript;
    return t?.status === 'done' && t.text ? t.text.trim() : '';
  }
  if (m.kind === 'system') return '';
  return plainText(parseMessage(m.body)).replace(/\s+/g, ' ').trim();
}
