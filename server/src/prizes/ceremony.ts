import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ceremonyQuerySchema,
  ceremonyStepSchema,
  type CeremonyView,
  type PrizeResult,
  type PrizesView,
} from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { postSystemSafely } from '../chat/posts';
import { tx } from '../db';
import { conflict, forbidden, parse, tooMany } from '../http/errors';
import type { Services } from '../services';
import { tripAudience } from '../trips/alerts';
import { getTrip, toLite, type TripRow } from '../trips/repo';
import { getUser, type UserRow } from '../users/repo';
import {
  getCeremony,
  prizeCan,
  prizeTrip,
  prizeViewer,
  requireOrganizer,
  tripFor,
  type PrizeTrip,
  type PrizeViewer,
} from './access';
import { prizesChanged } from './events';
import { postClosed } from './jobs';
import { markSent, notifyPrize } from './notify';
import { ballotCount, categoriesOf, loadNominees, loadResults, prizesView } from './repo';

// The ceremony (requirements §9; design/briefs/PRIZES-BUILD.md "The ceremony"). An organizer or
// admin starts it once voting has closed and hosts it; another may take over. Awards are the
// categories with at least one nominee, in list order, each in three steps: the drumroll (the
// nominees and how many ballots), the winner, and the ballots. What's revealed lives in
// prize_ceremonies.revealed, written before anything about a category is built (loadResults
// builds nothing else), and it never shrinks: stepping back only changes what's on screen.
// Everyone (phones, presenter mode, the TV) asks for the same view; the live event only says
// "refetch".

const MINUTE = 60_000;
/** Steps and take-overs: a host leaning on the button shouldn't flood every phone. */
const STEPS_PER_MINUTE = 120;
/** A trip that closed with no nominee anywhere: no ceremony, no results, no crowns. */
const NOTHING_TO_REVEAL = 'Nobody was nominated, so there’s nothing to reveal.';

const yearOf = (t: Pick<TripRow, 'start_date'>) => Number(t.start_date.slice(0, 4));

/** The awards: categories with at least one nominee, in list order. */
export function awardIds(s: Pick<Services, 'db'>, tripId: string): string[] {
  const withNominees = new Set(
    (
      s.db
        .prepare('SELECT DISTINCT category_id AS id FROM prize_nominees WHERE trip_id = ?')
        .all(tripId) as { id: string }[]
    ).map((r) => r.id),
  );
  return categoriesOf(s.db, tripId)
    .filter((c) => withNominees.has(c.id))
    .map((c) => c.id);
}

function revealedList(json: string): string[] {
  try {
    const ids = JSON.parse(json) as unknown;
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * One step of the ceremony as this viewer sees it (null: the TV, which has no account). Only
 * what the ceremony has reached: the drumroll sends the nominees and the ballot count, the
 * winner adds the winners and their votes, the ballots add the whole result. Before it starts
 * and once it's done there's no award on screen (the results are in Prizes and the Hall of Fame).
 */
export function ceremonyView(
  s: Pick<Services, 'db' | 'now'>,
  v: PrizeViewer | null,
  trip: TripRow,
): CeremonyView {
  const pt = prizeTrip(s, trip, v?.now ?? s.now());
  const c = pt.ceremony;
  const can = v ? prizeCan(s, v, pt) : null;
  const awards = awardIds(s, trip.id);
  const host = c?.host_id ? getUser(s.db, c.host_id) : undefined;
  const live = pt.status === 'live';
  const view: CeremonyView = {
    trip: { id: trip.id, name: trip.name, year: yearOf(trip) },
    status: pt.status,
    closesAt: pt.closesAt,
    host: host ? toLite(host) : null,
    isHost: live && !!v && !!can?.organizer && c?.host_id === v.user.id,
    canHost: !!can?.runCeremony,
    award: pt.status === 'done' ? awards.length : 0,
    awards: awards.length,
    stage: 'drum',
    category: null,
    nominees: [],
    ballots: 0,
    winners: null,
    winnerVotes: null,
    result: null,
    // A live ceremony with no award to present only has the finish left.
    last: live && !awards.length,
  };
  if (!c || !live || !awards.length) return view;

  const position = Math.min(Math.max(c.position, 0), awards.length - 1);
  const categoryId = awards[position]!;
  const cat = categoriesOf(s.db, trip.id).find((x) => x.id === categoryId)!;
  view.award = position + 1;
  view.stage = c.stage;
  view.category = {
    id: cat.id,
    name: cat.name,
    description: cat.description,
    emoji: cat.emoji,
    loser: cat.loser === 1,
  };
  // can is left out: nothing can be done to a nominee once voting has closed. Photos are shown
  // as the whole group sees them, whoever asks: presenter mode puts the host's screen in front
  // of the room, so a hidden photo stays "Photo unavailable" even when an admin or its uploader
  // hosts.
  view.nominees = loadNominees(s, v, pt, [cat.id], null, { group: true }).get(cat.id) ?? [];
  view.ballots = ballotCount(s.db, cat.id);
  view.last = position === awards.length - 1 && c.stage === 'ballots';
  if (c.stage === 'drum') return view;
  const result = loadResults(s, trip.id, v, { categoryIds: [cat.id], group: true })[0];
  if (!result) return view;
  view.winners = result.winners;
  view.winnerVotes = result.winners.length ? (result.rows[0]?.votes ?? 0) : 0;
  if (c.stage === 'ballots') view.result = result;
  return view;
}

// ---- Changes ----

type Action = 'next' | 'back' | 'finish';

/** Ends the ceremony: everything is revealed, now and for good. Inside a transaction. */
function finishRow(s: Pick<Services, 'db'>, tripId: string, now: number, all: boolean): void {
  const ids = categoriesOf(s.db, tripId).map((c) => c.id);
  s.db
    .prepare(
      `UPDATE prize_ceremonies SET status = 'done', finished_at = ?, revealed = ?,
         revealed_all = ? WHERE trip_id = ?`,
    )
    .run(now, JSON.stringify(ids), all ? 1 : 0, tripId);
}

/**
 * Moves the ceremony one step. A category is added to `revealed` as its winner comes up,
 * before anyone can ask for it. Returns whether the ceremony finished.
 */
function step(s: Services, tripId: string, action: Action): boolean {
  return tx(s.db, () => {
    const c = getCeremony(s.db, tripId);
    if (!c || c.status !== 'live') throw conflict('The ceremony isn’t running.');
    const awards = awardIds(s, tripId);
    // Start refuses a trip with no nominees, and none can be added once voting has closed.
    if (!awards.length) throw conflict(NOTHING_TO_REVEAL);
    if (action === 'finish') {
      finishRow(s, tripId, s.now(), false);
      return true;
    }
    let position = Math.min(Math.max(c.position, 0), awards.length - 1);
    let stage = c.stage;
    if (action === 'next') {
      if (stage === 'drum') stage = 'winner';
      else if (stage === 'winner') stage = 'ballots';
      else if (position < awards.length - 1) {
        position++;
        stage = 'drum';
      } else {
        finishRow(s, tripId, s.now(), false);
        return true;
      }
    } else if (stage === 'ballots') stage = 'winner';
    else if (stage === 'winner') stage = 'drum';
    else if (position > 0) {
      position--;
      stage = 'ballots';
    }
    const revealed = revealedList(c.revealed);
    const current = awards[position]!;
    if (stage !== 'drum' && !revealed.includes(current)) revealed.push(current);
    s.db
      .prepare(
        'UPDATE prize_ceremonies SET position = ?, stage = ?, revealed = ? WHERE trip_id = ?',
      )
      .run(position, stage, JSON.stringify(revealed), tripId);
    return false;
  });
}

// ---- Alerts and posts ----

/** Everyone going and every member who can see the trip (still in the group). */
function audience(s: Services, trip: TripRow): UserRow[] {
  const out = new Map<string, UserRow>();
  for (const u of [...tripAudience(s, trip, 'going'), ...tripAudience(s, trip, 'members')]) {
    out.set(u.id, u);
  }
  return [...out.values()];
}

/** "Chef", "Chef and Sandy", "Chef, Sandy and Tumbleweed". */
function names(list: string[]): string {
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}

/** "The 2028 ceremony is starting · follow along": the post, and an alert to each (once). */
function announceStart(s: Services, trip: TripRow, host: UserRow): void {
  const year = yearOf(trip);
  postSystemSafely(
    s,
    { type: 'prizes_ceremony', tripId: trip.id, year, hostId: host.id },
    trip.id,
    `prizes:ceremony:${trip.id}`,
  );
  for (const u of audience(s, trip)) {
    if (u.id === host.id) continue;
    if (!markSent(s, `ceremony:${trip.id}:${u.id}`)) continue;
    notifyPrize(
      s,
      u.id,
      trip,
      'prize_ceremony',
      { year },
      {
        title: `The ${year} ceremony is starting`,
        body: `${host.nickname} is hosting. Follow along in Prizes.`,
        tag: `prize-ceremony-${trip.id}`,
      },
    );
  }
}

/**
 * The results are out: the chat post, "You won Funniest 2028!" to each winner (one per award,
 * naming whoever shares it) and "The 2028 winners are in" to everyone else. Once each.
 */
function announceDone(s: Services, trip: TripRow): void {
  const year = yearOf(trip);
  const results: PrizeResult[] = loadResults(s, trip.id, null);
  // Only categories with a winner, as on the past-trip card: "No votes" isn't an award.
  const awards = results.filter((r) => r.winners.length > 0).length;
  postSystemSafely(
    s,
    { type: 'prizes_done', tripId: trip.id, year, awards },
    trip.id,
    `prizes:done:${trip.id}`,
  );
  const won = new Map<string, Array<{ result: PrizeResult; others: string[] }>>();
  for (const r of results) {
    const people = new Map<string, string>();
    const writeins: string[] = [];
    for (const w of r.winners) {
      if (w.kind === 'writein') writeins.push(w.name);
      else for (const p of w.people) people.set(p.id, p.nickname);
    }
    for (const id of people.keys()) {
      const others = [...people].filter(([pid]) => pid !== id).map(([, nick]) => nick);
      won.set(id, [...(won.get(id) ?? []), { result: r, others: [...others, ...writeins] }]);
    }
  }
  for (const u of audience(s, trip)) {
    const mine = won.get(u.id);
    if (!mine) {
      if (!markSent(s, `results:${trip.id}:${u.id}`)) continue;
      notifyPrize(
        s,
        u.id,
        trip,
        'prize_results',
        { year },
        {
          title: `The ${year} winners are in`,
          body: 'See who won in Prizes.',
          tag: `prize-results-${trip.id}`,
        },
      );
      continue;
    }
    for (const { result, others } of mine) {
      if (!markSent(s, `won:${result.categoryId}:${u.id}`)) continue;
      const who = others.length ? `You and ${names(others)}` : 'You';
      notifyPrize(
        s,
        u.id,
        trip,
        'prize_won',
        { year, categoryId: result.categoryId },
        {
          title: `${who} won ${result.name} ${year}!`,
          body: `${result.emoji} ${trip.name} · Desert Olympics`,
          tag: `prize-won-${result.categoryId}`,
          url: '/prizes/hall',
        },
      );
    }
  }
}

/** Winners never travel in an alert before they're revealed: only done ceremonies call this. */
function afterDone(s: Services, tripId: string): void {
  const trip = getTrip(s.db, tripId);
  if (!trip) return;
  prizesChanged(s, tripId);
  try {
    announceDone(s, trip);
  } catch (err) {
    s.log.error({ err, tripId }, 'Couldn’t announce the prize results');
  }
}

// ---- Routes ----

const idParam = (req: FastifyRequest) => (req.params as { id: string }).id;

/** Why the ceremony can't start now (null: it can). */
function startRefusal(s: Pick<Services, 'db'>, pt: PrizeTrip): string | null {
  if (pt.status === 'live') return 'The ceremony has already started.';
  if (pt.status === 'done') return 'The ceremony is over. The winners are in.';
  if (pt.phase === 'none') return 'There are no categories to award.';
  if (pt.phase !== 'closed') return 'Voting hasn’t closed yet.';
  if (!awardIds(s, pt.row.id).length) return NOTHING_TO_REVEAL;
  return null;
}

export function registerCeremonyRoutes(app: FastifyInstance, s: Services): void {
  const viewer = (req: FastifyRequest) => prizeViewer(s, requireAuth(req).user);

  const limit = (v: PrizeViewer) => {
    if (s.limits.hit(`prizes-ceremony:${v.user.id}`, MINUTE) > STEPS_PER_MINUTE) {
      throw tooMany('That’s a lot of steps. Take a breather and try again.');
    }
  };

  /** The trip, its state, and the viewer as an organizer (organizers and admins only). */
  const organizer = (v: PrizeViewer, req: FastifyRequest) => {
    const trip = tripFor(s, v, idParam(req));
    const pt = prizeTrip(s, trip, v.now);
    requireOrganizer(prizeCan(s, v, pt));
    return { trip, pt };
  };

  const fresh = (v: PrizeViewer, tripId: string) =>
    ceremonyView(s, { ...v, now: s.now() }, getTrip(s.db, tripId)!);

  app.get('/api/prizes/ceremony', async (req): Promise<CeremonyView> => {
    const v = viewer(req);
    const { trip } = parse(ceremonyQuerySchema, req.query);
    return ceremonyView(s, v, tripFor(s, v, trip));
  });

  app.post('/api/prizes/trips/:id/ceremony/start', async (req): Promise<CeremonyView> => {
    const v = viewer(req);
    const { trip, pt } = organizer(v, req);
    const refusal = startRefusal(s, pt);
    if (refusal) throw conflict(refusal);
    limit(v);
    tx(s.db, () => {
      if (getCeremony(s.db, trip.id)) throw conflict('The ceremony has already started.');
      s.db
        .prepare(
          `INSERT INTO prize_ceremonies (trip_id, status, host_id, position, stage, revealed,
             started_at) VALUES (?, 'live', ?, 0, 'drum', '[]', ?)`,
        )
        .run(trip.id, v.user.id, s.now());
    });
    prizesChanged(s, trip.id);
    try {
      // "Voting closed" first, if the hourly job hasn't sent it yet, so the chat keeps its order.
      postClosed(s, trip, pt);
      announceStart(s, trip, v.user);
    } catch (err) {
      s.log.error({ err, tripId: trip.id }, 'Couldn’t announce the ceremony');
    }
    return fresh(v, trip.id);
  });

  app.post('/api/prizes/trips/:id/ceremony/step', async (req): Promise<CeremonyView> => {
    const v = viewer(req);
    // Organizers and admins only: a host who stops being one can't keep revealing.
    const { trip } = organizer(v, req);
    const { action } = parse(ceremonyStepSchema, req.body);
    const c = getCeremony(s.db, trip.id);
    if (!c || c.status !== 'live') throw conflict('The ceremony isn’t running.');
    if (c.host_id !== v.user.id) {
      throw forbidden('Only the host can do that. Take over hosting first.');
    }
    limit(v);
    const done = step(s, trip.id, action);
    if (done) afterDone(s, trip.id);
    else prizesChanged(s, trip.id);
    return fresh(v, trip.id);
  });

  app.post('/api/prizes/trips/:id/ceremony/host', async (req): Promise<CeremonyView> => {
    const v = viewer(req);
    const { trip } = organizer(v, req);
    limit(v);
    const changed = tx(s.db, () => {
      const c = getCeremony(s.db, trip.id);
      if (!c || c.status !== 'live') throw conflict('The ceremony isn’t running.');
      if (c.host_id === v.user.id) return false;
      s.db
        .prepare('UPDATE prize_ceremonies SET host_id = ? WHERE trip_id = ?')
        .run(v.user.id, trip.id);
      return true;
    });
    if (changed) prizesChanged(s, trip.id);
    return fresh(v, trip.id);
  });

  // "Skip the ceremony and show every winner now?": once voting has closed, before or during a
  // ceremony.
  app.post('/api/prizes/trips/:id/reveal', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const { trip, pt } = organizer(v, req);
    if (pt.phase !== 'closed' && pt.phase !== 'live') {
      throw conflict(
        pt.status === 'done' ? 'Everything is already revealed.' : 'Voting hasn’t closed yet.',
      );
    }
    // Nothing to reveal: no winners, no "the winners are in", and last year's crown stays.
    if (pt.phase === 'closed' && !awardIds(s, trip.id).length) throw conflict(NOTHING_TO_REVEAL);
    limit(v);
    const now = s.now();
    const before = tx(s.db, () => {
      const c = getCeremony(s.db, trip.id);
      if (c?.status === 'done') throw conflict('Everything is already revealed.');
      if (!c) {
        s.db
          .prepare(
            `INSERT INTO prize_ceremonies (trip_id, status, host_id, started_at)
             VALUES (?, 'live', ?, ?)`,
          )
          .run(trip.id, v.user.id, now);
      }
      finishRow(s, trip.id, now, true);
      return c;
    });
    // Revealed before any ceremony: "voting closed" first, if the hourly job hasn't sent it yet.
    if (!before) postClosed(s, trip, pt);
    afterDone(s, trip.id);
    return prizesView(s, { ...v, now: s.now() }, getTrip(s.db, trip.id)!);
  });
}
