import {
  defaultVotingClose,
  latestVotingClose,
  prizePhase,
  votingOpensAt,
  type PrizePhase,
} from '@dg/shared';
import { chatViewer, type Viewer } from '../chat/access';
import type { DB } from '../db';
import { forbidden, notFound } from '../http/errors';
import type { Services } from '../services';
import {
  canEditTrip,
  canSeeTrip,
  dates,
  getTrip,
  pickCurrentTrip,
  visibleTrips,
  type TripRow,
} from '../trips/repo';
import type { UserRow } from '../users/repo';

/**
 * Who sees and does what in Prizes (requirements §9; design/briefs/PRIZES-BUILD.md).
 * - See: everyone who can see the trip (members every trip, guests their trips). Anything else
 *   answers 404, so guests don't learn about other trips.
 * - Vote, nominate, add evidence: people going (RSVP going, still in the group), guests too,
 *   while voting is open.
 * - Suggest and +1: members and people going, before voting opens, until the list is finalized.
 * - Organizer tools (the list, finalizing, the close time, the ceremony): the trip's organizers
 *   and admins (canEditTrip).
 * The viewer is the chat's (it has guests' windows, which decide which messages they can pick,
 * and their trips, which Media's checks read).
 */

export type PrizeViewer = Viewer;

export function prizeViewer(s: Services, user: UserRow): PrizeViewer {
  if (user.status !== 'active') throw forbidden('You’re no longer in the group.');
  return chatViewer(s, user);
}

export interface CeremonyRow {
  trip_id: string;
  status: 'live' | 'done';
  host_id: string | null;
  position: number;
  stage: 'drum' | 'winner' | 'ballots';
  /** JSON: the category ids revealed so far, in order. */
  revealed: string;
  started_at: number;
  finished_at: number | null;
  revealed_all: 0 | 1;
}

export function getCeremony(db: DB, tripId: string): CeremonyRow | undefined {
  return db.prepare('SELECT * FROM prize_ceremonies WHERE trip_id = ?').get(tripId) as
    CeremonyRow | undefined;
}

/**
 * The categories whose results may be built for anyone: every one once the ceremony is done,
 * else those the live ceremony has revealed (none before it starts). Nothing else is ever
 * tallied for a client.
 */
export function revealedCategoryIds(db: DB, tripId: string): Set<string> {
  const c = getCeremony(db, tripId);
  if (!c) return new Set();
  if (c.status === 'done') {
    const rows = db.prepare('SELECT id FROM prize_categories WHERE trip_id = ?').all(tripId) as {
      id: string;
    }[];
    return new Set(rows.map((r) => r.id));
  }
  try {
    const ids = JSON.parse(c.revealed) as unknown;
    return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** A trip's Desert Olympics: its window, phase and ceremony. */
export interface PrizeTrip {
  row: TripRow;
  opensAt: number;
  closesAt: number;
  /** 10 PM camp time the night before the trip ends. */
  defaultClose: number;
  /** The latest close organizers may pick (the end of the 7th day after the trip). */
  latest: number;
  moved: boolean;
  finalized: boolean;
  ceremony: CeremonyRow | null;
  status: 'none' | 'live' | 'done';
  categoryCount: number;
  phase: PrizePhase;
  now: number;
}

export type PrizeTripRow = TripRow & {
  voting_closes_at: number | null;
  prizes_finalized_at: number | null;
};

export function prizeTrip(s: Pick<Services, 'db'>, trip: TripRow, now: number): PrizeTrip {
  const row = trip as PrizeTripRow;
  const d = dates(trip);
  const opensAt = votingOpensAt(d);
  const defaultClose = defaultVotingClose(d);
  const closesAt = row.voting_closes_at ?? defaultClose;
  const ceremony = getCeremony(s.db, trip.id) ?? null;
  const status = ceremony?.status ?? 'none';
  const categoryCount = (
    s.db.prepare('SELECT count(*) AS n FROM prize_categories WHERE trip_id = ?').get(trip.id) as {
      n: number;
    }
  ).n;
  return {
    row: trip,
    opensAt,
    closesAt,
    defaultClose,
    latest: latestVotingClose(d),
    moved: row.voting_closes_at !== null && row.voting_closes_at !== undefined,
    finalized: row.prizes_finalized_at !== null && row.prizes_finalized_at !== undefined,
    ceremony,
    status,
    categoryCount,
    phase: prizePhase({ categoryCount, opensAt, closesAt, ceremony: status, now }),
    now,
  };
}

/** Voting is open now (from the first day until the close, no ceremony yet). */
export function votingOpen(pt: PrizeTrip): boolean {
  return pt.status === 'none' && pt.now >= pt.opensAt && pt.now < pt.closesAt;
}

/** Before voting opens: the list can still change. */
export function beforeVoting(pt: PrizeTrip): boolean {
  return pt.status === 'none' && pt.now < pt.opensAt;
}

/** RSVP'd going (the viewer is active by construction). */
export function isGoing(db: DB, tripId: string, userId: string): boolean {
  return !!db
    .prepare("SELECT 1 FROM rsvps WHERE trip_id = ? AND user_id = ? AND status = 'going'")
    .get(tripId, userId);
}

/** What the viewer may do on this trip's Desert Olympics now. */
export interface PrizeCan {
  going: boolean;
  organizer: boolean;
  vote: boolean;
  nominate: boolean;
  suggest: boolean;
  editList: boolean;
  finalize: boolean;
  moveClose: boolean;
  runCeremony: boolean;
}

export function prizeCan(s: Pick<Services, 'db'>, v: PrizeViewer, pt: PrizeTrip): PrizeCan {
  const active = v.user.status === 'active';
  const going = active && isGoing(s.db, pt.row.id, v.user.id);
  const organizer = active && canEditTrip(s.db, v.user, pt.row);
  const open = votingOpen(pt);
  const before = beforeVoting(pt);
  return {
    going,
    organizer,
    vote: going && open,
    nominate: going && open,
    suggest: before && !pt.finalized && ((active && v.member) || going),
    editList: organizer && before,
    finalize: organizer && before,
    moveClose: organizer && pt.status === 'none',
    // A trip that closed with nobody nominated has nothing to reveal: no ceremony to run.
    runCeremony:
      organizer && (pt.phase === 'live' || (pt.phase === 'closed' && hasNominees(s.db, pt.row.id))),
  };
}

const TRIP_GONE = 'We couldn’t find that trip.';

/** The trip, if the viewer can see it (else 404). */
export function requireTrip(s: Services, v: PrizeViewer, tripId: string): TripRow {
  const trip = getTrip(s.db, tripId);
  if (!trip || !canSeeTrip(s.db, v.user, trip, v.now)) throw notFound(TRIP_GONE);
  return trip;
}

/**
 * The trip Prizes is about when none is named (the badge, Prizes, the ceremony, nominating a
 * message): the newest trip the viewer can see, unless the one before it still has voting open,
 * voting closed with nominees and no ceremony yet, or a live ceremony (the next trip can be
 * created before the last one's prizes are done). A trip that closed with no nominees has no
 * ceremony coming, so it doesn't hold the next one back. Undefined: no trip they can see.
 */
export function prizesTrip(s: Pick<Services, 'db'>, v: PrizeViewer): TripRow | undefined {
  const list = visibleTrips(s.db, v.user, v.now);
  const pending = list.find((t) => {
    const phase = prizeTrip(s, t, v.now).phase;
    if (phase === 'voting' || phase === 'live') return true;
    // Closed with no nominee anywhere: nothing to reveal, so no ceremony is coming.
    return phase === 'closed' && hasNominees(s.db, t.id);
  });
  return pending ?? pickCurrentTrip(list, v.now);
}

/** Some category of the trip has a nominee (its ceremony has something to reveal). */
export function hasNominees(db: DB, tripId: string): boolean {
  return !!db.prepare('SELECT 1 FROM prize_nominees WHERE trip_id = ? LIMIT 1').get(tripId);
}

/** The trip asked for, else the one Prizes is about now (prizesTrip). */
export function tripFor(s: Services, v: PrizeViewer, tripId: string | undefined): TripRow {
  if (tripId) return requireTrip(s, v, tripId);
  const trip = prizesTrip(s, v);
  if (!trip) throw notFound('There’s no trip yet.');
  return trip;
}

export function requireOrganizer(can: PrizeCan): void {
  if (!can.organizer) {
    throw forbidden('Only this trip’s organizers and admins can do that.');
  }
}

// ---- In use (requirements §4): Media items and chat messages used in Prizes ----

/** "Prize nominee" / "Prize evidence" for a Media item used in Prizes (it can't be deleted). */
export function mediaPrizeUses(db: DB, mediaId: string): string[] {
  const out: string[] = [];
  if (db.prepare('SELECT 1 FROM prize_nominees WHERE media_id = ? LIMIT 1').get(mediaId))
    out.push('Prize nominee');
  if (db.prepare('SELECT 1 FROM prize_evidence WHERE media_id = ? LIMIT 1').get(mediaId))
    out.push('Prize evidence');
  return out;
}

/**
 * Chat messages used in Prizes, among these ids: 'message' when the message itself is a nominee
 * or evidence (its writer can't edit or unsend it: the quote must stay what was voted on),
 * 'media' when one of its photos or videos is (unsending would take that out of Media).
 */
export function messagesInPrizes(db: DB, ids: string[]): Map<string, 'message' | 'media'> {
  const out = new Map<string, 'message' | 'media'>();
  if (!ids.length) return out;
  const json = JSON.stringify([...new Set(ids)]);
  const IN = 'IN (SELECT value FROM json_each(?))';
  const media = db
    .prepare(
      `SELECT DISTINCT m.message_id AS id FROM media_items m WHERE m.message_id ${IN}
       AND (EXISTS (SELECT 1 FROM prize_nominees n WHERE n.media_id = m.id)
         OR EXISTS (SELECT 1 FROM prize_evidence e WHERE e.media_id = m.id))`,
    )
    .all(json) as { id: string }[];
  for (const r of media) out.set(r.id, 'media');
  const used = db
    .prepare(
      `SELECT message_id AS id FROM prize_nominees WHERE message_id ${IN}
       UNION SELECT message_id AS id FROM prize_evidence WHERE message_id ${IN}`,
    )
    .all(json, json) as { id: string }[];
  for (const r of used) out.set(r.id, 'message');
  return out;
}

export const MESSAGE_IN_USE = 'Nominated for a prize: it can’t be edited or unsent';
export const TRANSCRIPT_IN_USE = 'Nominated for a prize: its transcript can’t be deleted';
