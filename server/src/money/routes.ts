import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  POOL_PHOTOS_MAX,
  POOL_PHOTO_MAX_BYTES,
  TRASH_DAYS,
  boughtSchema,
  collectorSchema,
  commentSchema,
  createPoolSchema,
  dayLabel,
  forgiveSchema,
  historyQuerySchema,
  moneyQuerySchema,
  memberSchema,
  optInSchema,
  owingQuerySchema,
  pledgeSchema,
  toPay,
  toRefund,
  updatePoolSchema,
  type Debt,
  type MoneyEventType,
  type MoneyHistoryPage,
  type PoolDetail,
  type PoolItem,
  type TripChange,
  type TripMoney,
} from '@dg/shared';
import { requireAdmin, requireAuth } from '../auth/guards';
import { postSystemSafely } from '../chat/posts';
import { tx } from '../db';
import { sniffImage } from '../files/store';
import { badRequest, conflict, forbidden, notFound, parse } from '../http/errors';
import type { Services } from '../services';
import {
  canSeeTrip,
  getTrip,
  pickCurrentTrip,
  toSummary,
  visibleTrips,
  type TripRow,
} from '../trips/repo';
import { getUser, type UserRow } from '../users/repo';
import { newId } from '../util/crypto';
import {
  amount,
  announcePool,
  moneyChanged,
  paymentStory,
  tellCancelledByDelete,
  tellCollector,
  tellForgiven,
  tellMemberSet,
  tellShares,
  type CancelledPart,
} from './alerts';
import { moneyCsv } from './csv';
import { registerPaymentRoutes } from './payments';
import {
  canCreatePool,
  canManagePool,
  disputedOn,
  getPool,
  loadMoney,
  logEvent,
  moneyEvents,
  owingTo,
  parseItems,
  poolDetail,
  tripMoney,
  usersById,
  type MoneyState,
  type PaymentRow,
  type PoolRow,
  type PoolState,
} from './repo';

const DAY = 24 * 60 * 60 * 1000;
const NO_TRIP = 'We couldn’t find that trip.';
const NO_POOL = 'We couldn’t find that pool.';
const NOT_MANAGER =
  'Only the pool’s creator, its collector, the trip’s organizers and admins can do that.';
const BAD_COLLECTOR = 'The collector has to be someone in the group who can see this trip.';

/** The trip Money shows: the one asked for, or the viewer's current trip (the one on Home). */
export function moneyTrip(s: Services, user: UserRow, tripId?: string): TripRow {
  const now = s.now();
  const trip = tripId ? getTrip(s.db, tripId) : pickCurrentTrip(visibleTrips(s.db, user, now), now);
  if (!trip || !canSeeTrip(s.db, user, trip, now)) throw notFound(NO_TRIP);
  return trip;
}

/** A pool on a trip the viewer can see, or a 404. Deleted pools only to restore them. */
function seePool(
  s: Services,
  user: UserRow,
  id: string,
  opts: { deleted?: boolean } = {},
): { pool: PoolRow; trip: TripRow } {
  const pool = getPool(s.db, id);
  if (!pool || (pool.deleted_at !== null && !opts.deleted)) throw notFound(NO_POOL);
  const trip = getTrip(s.db, pool.trip_id);
  if (!trip || !canSeeTrip(s.db, user, trip, s.now())) throw notFound(NO_POOL);
  return { pool, trip };
}

function managePool(s: Services, user: UserRow, id: string, opts: { deleted?: boolean } = {}) {
  const found = seePool(s, user, id, opts);
  if (!canManagePool(s.db, user, found.pool)) throw forbidden(NOT_MANAGER);
  return found;
}

/** The collector: anyone still in the group who can see the trip (members, or its guests). */
function checkCollector(s: Services, trip: TripRow, id: string, field: string): UserRow {
  const u = getUser(s.db, id);
  if (!u || u.status !== 'active' || !canSeeTrip(s.db, u, trip, s.now())) {
    throw badRequest(BAD_COLLECTOR, field);
  }
  return u;
}

function poolState(state: MoneyState, poolId: string): PoolState {
  const ps = state.pool.get(poolId);
  if (!ps) throw notFound(NO_POOL);
  return ps;
}

/** The pool as the viewer sees it now. */
function detail(s: Services, user: UserRow, poolId: string): { pool: PoolDetail } {
  const pool = getPool(s.db, poolId);
  const trip = pool && getTrip(s.db, pool.trip_id);
  if (!trip) throw notFound(NO_POOL);
  const now = s.now();
  const state = loadMoney(s.db, trip, now);
  return { pool: poolDetail(s.db, state, poolState(state, poolId), user, now) };
}

const params = (req: FastifyRequest) => req.params as Record<string, string>;

/**
 * An even split's share for the chat post ("$25 each"), from the pool math: what most people
 * going pay (the first to RSVP may pay a cent more). Null while nobody's going yet.
 */
function evenShare(ps: PoolState): number | null {
  const counts = new Map<number, number>();
  for (const p of ps.math.people) {
    if (p.isParticipant) counts.set(p.shareCents, (counts.get(p.shareCents) ?? 0) + 1);
  }
  let best: number | null = null;
  for (const [cents, n] of counts) {
    if (best === null || n > counts.get(best)! || (n === counts.get(best)! && cents < best)) {
      best = cents;
    }
  }
  return best || null;
}
const dateText = (d: string | null) => (d ? dayLabel(d) : 'none');

function itemsText(items: PoolItem[]): string {
  if (!items.length) return 'none';
  const sum = items.reduce((a, i) => a + i.qty * i.unitCents, 0);
  return `${items.length} item${items.length === 1 ? '' : 's'} · ${amount(sum)}`;
}

/**
 * An opt-in amount has to fit in what isn't spoken for yet: the cost (the final cost once it's
 * bought, the goal until then) less the amounts the others going have set.
 */
function checkOptInRoom(ps: PoolState, userId: string, cents: number): void {
  const r = ps.row;
  const target = r.status === 'bought' && r.final_cents !== null ? r.final_cents : r.goal_cents;
  const taken = ps.math.people
    .filter((p) => p.isParticipant && p.userId !== userId && p.pledgeCents !== null)
    .reduce((a, p) => a + p.pledgeCents!, 0);
  const left = Math.max(0, target - taken);
  if (cents > left) {
    throw badRequest(
      left > 0
        ? `That’s more than is left: ${amount(left)} of the ${amount(target)} isn’t spoken for.`
        : `All ${amount(target)} is spoken for by the amounts others set.`,
      'cents',
    );
  }
}

/**
 * Puts someone in or out of a pledge pool or an opt-in split, or changes their amount, and logs
 * it. `by` is the person themselves, or an admin (then the entry names who it was for). On an
 * opt-in split, cents null means an even part of the rest, and left out keeps what they had.
 * False when nothing changed.
 */
function setMember(
  s: Services,
  trip: TripRow,
  ps: PoolState,
  by: UserRow,
  person: UserRow,
  want: { in: boolean; cents?: number | null },
  now: number,
): boolean {
  const r = ps.row;
  const pledge = r.mode === 'pledge';
  const member = ps.members.get(person.id);
  const had = member ? member.pledge_cents : null;
  const log = (type: MoneyEventType, data: Record<string, unknown> = {}) =>
    logEvent(
      s.db,
      {
        tripId: trip.id,
        pool: { id: r.id, name: r.name },
        actorId: by.id,
        type,
        data: { ...data, ...(by.id === person.id ? {} : { who: person.nickname }) },
      },
      now,
    );
  if (!want.in) {
    if (!member) return false;
    s.db.prepare('DELETE FROM pool_members WHERE pool_id = ? AND user_id = ?').run(r.id, person.id);
    if (pledge) log('pledge_withdrawn', { cents: had ?? 0 });
    else log('opted_out');
    return true;
  }
  let cents: number | null;
  if (pledge) {
    if (want.cents === undefined || want.cents === null) {
      throw badRequest('Enter the pledge.', 'cents');
    }
    cents = want.cents;
  } else {
    cents = want.cents === undefined ? had : want.cents;
  }
  if (member && had === cents) return false;
  if (!pledge && cents !== null) checkOptInRoom(ps, person.id, cents);
  if (member) {
    s.db
      .prepare(
        'UPDATE pool_members SET pledge_cents = ?, updated_at = ? WHERE pool_id = ? AND user_id = ?',
      )
      .run(cents, now, r.id, person.id);
    log(pledge ? 'pledge_changed' : 'amount_set', { from: had, to: cents });
  } else {
    s.db
      .prepare(
        `INSERT INTO pool_members (pool_id, user_id, pledge_cents, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(r.id, person.id, cents, now, now);
    if (pledge) log('pledged', { cents });
    else log('opted_in', cents === null ? {} : { cents });
  }
  return true;
}

/** Pledging and opting in: people going, while the pool is open. Bought comes first (409), then going (403). */
function checkJoin(state: MoneyState, ps: PoolState, user: UserRow, kind: 'pledge' | 'optin') {
  const r = ps.row;
  if (r.mode !== kind) {
    throw conflict(
      kind === 'pledge' ? 'This pool doesn’t take pledges.' : 'This pool isn’t an opt-in split.',
    );
  }
  if (r.status !== 'open') {
    throw conflict(
      kind === 'pledge'
        ? 'Pledges are locked: this pool was bought.'
        : 'This pool was bought, so it’s too late to opt in or out.',
    );
  }
  if (!state.going.includes(user.id)) {
    throw forbidden(
      kind === 'pledge'
        ? 'Only people going on the trip can pledge.'
        : 'Only people going on the trip can opt in.',
    );
  }
}

/**
 * Deleting a pool cancels the parts of payments on it that are still waiting (or that the
 * recipient didn't get). A payment with nothing else left is cancelled; one that also covers
 * other pools keeps going for the rest. Each one is logged for everyone, before the pool_deleted
 * entry, and returned so the people involved can be told (decision D8).
 */
function cancelWaitingParts(
  s: Services,
  pool: { id: string; name: string },
  actorId: string,
  now: number,
): CancelledPart[] {
  const rows = s.db
    .prepare(
      `SELECT p.*, pp.cents AS part_cents FROM payments p
       JOIN payment_parts pp ON pp.payment_id = p.id
       WHERE pp.pool_id = ? AND p.status IN ('waiting', 'disputed')
       ORDER BY p.created_at, p.rowid`,
    )
    .all(pool.id) as (PaymentRow & { part_cents: number })[];
  const users = usersById(s.db);
  const cancelled: CancelledPart[] = [];
  for (const { part_cents: cents, ...payment } of rows) {
    const story = paymentStory(s.db, payment, users);
    logEvent(
      s.db,
      {
        tripId: payment.trip_id,
        pool,
        paymentId: payment.id,
        actorId,
        type: 'cancelled',
        data: {
          cents,
          total: payment.cents,
          kind: payment.kind,
          payer: story.payer.nickname,
          recipient: story.recipient.nickname,
          ...(payment.for_user_id !== payment.payer_id ? { forName: story.forUser.nickname } : {}),
          reason: 'pool_deleted',
        },
      },
      now,
    );
    const others = s.db
      .prepare('SELECT count(*) AS n FROM payment_parts WHERE payment_id = ? AND pool_id != ?')
      .get(payment.id, pool.id) as { n: number };
    if (others.n === 0) {
      s.db
        .prepare("UPDATE payments SET status = 'cancelled', updated_at = ? WHERE id = ?")
        .run(now, payment.id);
    } else {
      s.db
        .prepare('DELETE FROM payment_parts WHERE payment_id = ? AND pool_id = ?')
        .run(payment.id, pool.id);
      // Its status stays, and so does updated_at: the Received nudge and the "Not received"
      // reminder count from the last change of status.
      s.db.prepare('UPDATE payments SET cents = cents - ? WHERE id = ?').run(cents, payment.id);
    }
    cancelled.push({ story, pool, cents });
  }
  return cancelled;
}

export function registerMoneyRoutes(app: FastifyInstance, s: Services): void {
  /** Open apps of people who can see the trip refetch its money. */
  const changed = (trip: TripRow) => moneyChanged(s, trip);

  // ---- Reads ----

  app.get('/api/money', async (req): Promise<TripMoney> => {
    const { user } = requireAuth(req);
    const q = parse(moneyQuerySchema, req.query);
    return tripMoney(s.db, moneyTrip(s, user, q.trip), user, s.now());
  });

  /** Everyone who owes one collector on a trip, for "Paying for someone else?". */
  app.get('/api/money/owing', async (req): Promise<{ debts: Debt[] }> => {
    const { user } = requireAuth(req);
    const q = parse(owingQuerySchema, req.query);
    const trip = moneyTrip(s, user, q.trip);
    return { debts: owingTo(loadMoney(s.db, trip, s.now()), q.to) };
  });

  app.get('/api/money/history', async (req): Promise<MoneyHistoryPage> => {
    const { user } = requireAuth(req);
    const q = parse(moneyQuerySchema, req.query);
    const h = parse(historyQuerySchema, req.query);
    let trip: TripRow;
    if (h.pool) {
      trip = seePool(s, user, h.pool, { deleted: true }).trip;
      if (q.trip && q.trip !== trip.id) throw notFound(NO_POOL);
    } else {
      trip = moneyTrip(s, user, q.trip);
    }
    const now = s.now();
    const page = moneyEvents(
      s.db,
      trip,
      user,
      { filter: h.filter, poolId: h.pool, before: h.before, limit: 50 },
      now,
    );
    return { trip: toSummary(s.db, trip, now), ...page };
  });

  app.get('/api/money/export.csv', async (req, reply) => {
    const { user } = requireAdmin(req);
    const q = parse(moneyQuerySchema, req.query);
    const { filename, csv } = moneyCsv(s.db, moneyTrip(s, user, q.trip), user, s.now());
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${filename}"`);
    return reply.send(csv);
  });

  app.get('/api/pools/:id', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    seePool(s, user, params(req).id!);
    return detail(s, user, params(req).id!);
  });

  // ---- Starting and editing pools ----

  app.post('/api/pools', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const input = parse(createPoolSchema, req.body);
    const q = parse(moneyQuerySchema, req.query);
    const trip = moneyTrip(s, user, input.tripId ?? q.trip);
    const now = s.now();
    if (user.kind !== 'member') throw forbidden('Only members can start pools.');
    if (!canCreatePool(s.db, user, trip, now)) {
      throw conflict('This trip is over, so it can’t get new pools.');
    }
    const collector = checkCollector(s, trip, input.collectorId ?? user.id, 'collectorId');
    const id = newId();
    // Pledge pools have no goal: their total is whatever gets pledged.
    const goalCents = input.mode === 'pledge' ? 0 : input.goalCents!;
    const row: PoolRow = {
      id,
      trip_id: trip.id,
      name: input.name,
      mode: input.mode,
      status: 'open',
      goal_cents: goalCents,
      final_cents: null,
      bought_at: null,
      bought_by: null,
      pay_by: input.payBy ?? null,
      // A buy date only means something for pools still collecting pledges or opt-ins.
      buy_on: input.mode !== 'even' ? (input.buyOn ?? null) : null,
      notes: input.notes ?? '',
      link: input.link ?? null,
      items: JSON.stringify(input.items ?? []),
      collector_id: collector.id,
      receipt_file_id: null,
      created_by: user.id,
      created_at: now,
      updated_at: now,
      deleted_at: null,
      deleted_by: null,
    };
    tx(s.db, () => {
      s.db
        .prepare(
          `INSERT INTO pools (id, trip_id, name, mode, status, goal_cents, final_cents, bought_at,
             bought_by, pay_by, buy_on, notes, link, items, collector_id, created_by, created_at,
             updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.id,
          row.trip_id,
          row.name,
          row.mode,
          row.status,
          row.goal_cents,
          row.final_cents,
          row.bought_at,
          row.bought_by,
          row.pay_by,
          row.buy_on,
          row.notes,
          row.link,
          row.items,
          row.collector_id,
          row.created_by,
          row.created_at,
          row.updated_at,
        );
      logEvent(
        s.db,
        {
          tripId: trip.id,
          pool: { id, name: row.name },
          actorId: user.id,
          type: 'pool_created',
          data: { mode: row.mode, goalCents: row.goal_cents },
        },
        now,
      );
    });
    const state = loadMoney(s.db, trip, now);
    announcePool(s, state, row, user);
    changed(trip);
    if (input.postInChat) {
      postSystemSafely(
        s,
        {
          type: 'pool_created',
          tripId: trip.id,
          poolId: id,
          poolName: row.name,
          byId: user.id,
          collectorId: collector.id,
          mode: row.mode,
          goalCents: row.goal_cents,
          eachCents: row.mode === 'even' ? evenShare(poolState(state, id)) : null,
          payBy: row.pay_by,
        },
        trip.id,
      );
    }
    return { pool: poolDetail(s.db, state, poolState(state, id), user, now) };
  });

  app.patch('/api/pools/:id', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool: before, trip } = managePool(s, user, params(req).id!);
    const input = parse(updatePoolSchema, req.body);
    const now = s.now();
    const p = { ...before };
    const changes: TripChange[] = [];
    let oldReceipt: string | null = null;

    if (input.name !== undefined && input.name !== p.name) {
      changes.push({ field: 'Name', from: p.name, to: input.name });
      p.name = input.name;
    }
    if (input.goalCents !== undefined && p.mode === 'pledge') {
      throw badRequest(
        'Pledge pools don’t have a goal: the total is what people pledge.',
        'goalCents',
      );
    }
    if (input.goalCents !== undefined && input.goalCents !== p.goal_cents) {
      changes.push({ field: 'Goal', from: amount(p.goal_cents), to: amount(input.goalCents) });
      p.goal_cents = input.goalCents;
    }
    if (input.payBy !== undefined && input.payBy !== p.pay_by) {
      changes.push({ field: 'Pay by', from: dateText(p.pay_by), to: dateText(input.payBy) });
      p.pay_by = input.payBy;
    }
    const buyOn = p.mode === 'even' ? null : input.buyOn;
    if (buyOn !== undefined && buyOn !== p.buy_on) {
      changes.push({ field: 'Buys on', from: dateText(p.buy_on), to: dateText(buyOn) });
      p.buy_on = buyOn;
    }
    if (input.notes !== undefined && input.notes !== p.notes) {
      changes.push({ field: 'Notes', from: p.notes || 'none', to: input.notes || 'none' });
      p.notes = input.notes;
    }
    if (input.link !== undefined && input.link !== p.link) {
      changes.push({ field: 'Link', from: p.link ?? 'none', to: input.link ?? 'none' });
      p.link = input.link;
    }
    if (input.items !== undefined && JSON.stringify(input.items) !== p.items) {
      changes.push({
        field: 'Items',
        from: itemsText(parseItems(p.items)),
        to: itemsText(input.items),
      });
      p.items = JSON.stringify(input.items);
    }
    if (input.removeReceipt && p.receipt_file_id) {
      changes.push({ field: 'Receipt', from: 'photo', to: 'none' });
      oldReceipt = p.receipt_file_id;
      p.receipt_file_id = null;
    }
    if (!changes.length) return detail(s, user, p.id);

    tx(s.db, () => {
      s.db
        .prepare(
          `UPDATE pools SET name = ?, goal_cents = ?, pay_by = ?, buy_on = ?,
             notes = ?, link = ?, items = ?, receipt_file_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          p.name,
          p.goal_cents,
          p.pay_by,
          p.buy_on,
          p.notes,
          p.link,
          p.items,
          p.receipt_file_id,
          now,
          p.id,
        );
      logEvent(
        s.db,
        {
          tripId: trip.id,
          pool: { id: p.id, name: p.name },
          actorId: user.id,
          type: 'pool_edited',
          data: { changes },
        },
        now,
      );
      if (oldReceipt) s.files.remove(oldReceipt);
    });
    changed(trip);
    return detail(s, user, p.id);
  });

  /** Into the 30-day trash, while no payment on it is confirmed. */
  app.delete('/api/pools/:id', async (req) => {
    const { user } = requireAuth(req);
    const { pool, trip } = managePool(s, user, params(req).id!);
    const now = s.now();
    const cancelled = tx(s.db, () => {
      const confirmed = s.db
        .prepare(
          `SELECT 1 FROM payment_parts pp JOIN payments p ON p.id = pp.payment_id
           WHERE pp.pool_id = ? AND p.status = 'confirmed' LIMIT 1`,
        )
        .get(pool.id);
      if (confirmed)
        throw conflict('Payments are confirmed on this pool. Forgive or refund instead.');
      const parts = cancelWaitingParts(s, { id: pool.id, name: pool.name }, user.id, now);
      s.db
        .prepare('UPDATE pools SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ?')
        .run(now, user.id, now, pool.id);
      logEvent(
        s.db,
        {
          tripId: trip.id,
          pool: { id: pool.id, name: pool.name },
          actorId: user.id,
          type: 'pool_deleted',
        },
        now,
      );
      return parts;
    });
    for (const c of cancelled) {
      // A payment with nothing left is done with: what asked anyone to act on it goes (before
      // the new alerts saying it was cancelled). One that goes on for other pools keeps them.
      if (c.cents !== c.story.payment.cents) continue;
      const { payment } = c.story;
      s.notifier.markReadAbout(payment.payer_id, ['money_disputed'], payment.id);
      s.notifier.markReadAbout(payment.recipient_id, ['money_paid'], payment.id);
      s.notifier.markReadAbout(payment.for_user_id, ['money_paid_for_you'], payment.id);
    }
    for (const c of cancelled) tellCancelledByDelete(s, c, user);
    changed(trip);
    return { ok: true };
  });

  app.post('/api/pools/:id/restore', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool, trip } = managePool(s, user, params(req).id!, { deleted: true });
    const now = s.now();
    if (pool.deleted_at === null) return detail(s, user, pool.id);
    if (now - pool.deleted_at >= TRASH_DAYS * DAY) throw notFound(NO_POOL);
    tx(s.db, () => {
      s.db
        .prepare(
          'UPDATE pools SET deleted_at = NULL, deleted_by = NULL, updated_at = ? WHERE id = ?',
        )
        .run(now, pool.id);
      logEvent(
        s.db,
        {
          tripId: trip.id,
          pool: { id: pool.id, name: pool.name },
          actorId: user.id,
          type: 'pool_restored',
        },
        now,
      );
    });
    changed(trip);
    return detail(s, user, pool.id);
  });

  // ---- Pledges and opt-ins ----

  app.put('/api/pools/:id/pledge', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool, trip } = seePool(s, user, params(req).id!);
    const { cents } = parse(pledgeSchema, req.body);
    const now = s.now();
    const done = tx(s.db, () => {
      const state = loadMoney(s.db, trip, now);
      const ps = poolState(state, pool.id);
      checkJoin(state, ps, user, 'pledge');
      const ref = { id: pool.id, name: pool.name };
      const had = ps.members.get(user.id)?.pledge_cents ?? null;
      if (had === cents) return false;
      if (had !== null) {
        s.db
          .prepare(
            'UPDATE pool_members SET pledge_cents = ?, updated_at = ? WHERE pool_id = ? AND user_id = ?',
          )
          .run(cents, now, pool.id, user.id);
        logEvent(
          s.db,
          {
            tripId: trip.id,
            pool: ref,
            actorId: user.id,
            type: 'pledge_changed',
            data: { from: had, to: cents },
          },
          now,
        );
      } else {
        s.db
          .prepare(
            `INSERT INTO pool_members (pool_id, user_id, pledge_cents, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (pool_id, user_id) DO UPDATE SET pledge_cents = excluded.pledge_cents,
               updated_at = excluded.updated_at`,
          )
          .run(pool.id, user.id, cents, now, now);
        logEvent(
          s.db,
          { tripId: trip.id, pool: ref, actorId: user.id, type: 'pledged', data: { cents } },
          now,
        );
      }
      return true;
    });
    if (done) changed(trip);
    return detail(s, user, pool.id);
  });

  app.delete('/api/pools/:id/pledge', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool, trip } = seePool(s, user, params(req).id!);
    const now = s.now();
    const done = tx(s.db, () => {
      const state = loadMoney(s.db, trip, now);
      const ps = poolState(state, pool.id);
      checkJoin(state, ps, user, 'pledge');
      const had = ps.members.get(user.id)?.pledge_cents ?? null;
      if (had === null) return false;
      s.db
        .prepare('DELETE FROM pool_members WHERE pool_id = ? AND user_id = ?')
        .run(pool.id, user.id);
      logEvent(
        s.db,
        {
          tripId: trip.id,
          pool: { id: pool.id, name: pool.name },
          actorId: user.id,
          type: 'pledge_withdrawn',
          data: { cents: had },
        },
        now,
      );
      return true;
    });
    if (done) changed(trip);
    return detail(s, user, pool.id);
  });

  app.put('/api/pools/:id/optin', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool, trip } = seePool(s, user, params(req).id!);
    const input = parse(optInSchema, req.body);
    const now = s.now();
    const done = tx(s.db, () => {
      const state = loadMoney(s.db, trip, now);
      const ps = poolState(state, pool.id);
      checkJoin(state, ps, user, 'optin');
      return setMember(s, trip, ps, user, user, input, now);
    });
    if (done) changed(trip);
    return detail(s, user, pool.id);
  });

  // ---- Admin tools ----

  /**
   * Admins set anyone's pledge or opt-in amount (or take them out), even once the pool is bought:
   * someone who uses more or less pays more or less. The person is told, unless it was their own.
   */
  app.put('/api/pools/:id/members/:userId', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAdmin(req);
    const { pool, trip } = seePool(s, user, params(req).id!);
    const input = parse(memberSchema, req.body);
    const now = s.now();
    const done = tx(s.db, () => {
      const state = loadMoney(s.db, trip, now);
      const ps = poolState(state, pool.id);
      if (ps.row.mode === 'even') {
        throw conflict('Even splits are shared by everyone going: there’s no amount to set.');
      }
      const person = state.users.get(params(req).userId!);
      if (!person) throw notFound('We couldn’t find that person.');
      if (input.in && !state.going.includes(person.id)) {
        throw conflict(`${person.nickname} isn’t going on this trip.`);
      }
      const before = ps.byUser.get(person.id)?.shareCents ?? 0;
      if (!setMember(s, trip, ps, user, person, input, now)) return null;
      return { person, before };
    });
    if (done) {
      if (done.person.id !== user.id) {
        const after = poolState(loadMoney(s.db, trip, now), pool.id).byUser.get(done.person.id);
        tellMemberSet(s, pool, user, done.person, input.in, after?.shareCents ?? 0);
      }
      changed(trip);
    }
    return detail(s, user, pool.id);
  });

  // ---- Collector tools ----

  /** Marks it bought for the final cost (pledges lock), or changes the final cost later. */
  app.post('/api/pools/:id/bought', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool, trip } = managePool(s, user, params(req).id!);
    const input = parse(boughtSchema, req.body);
    const now = s.now();
    const firstTime = pool.status === 'open';
    const before = poolState(loadMoney(s.db, trip, now), pool.id);
    let finalCents: number;
    if (pool.mode === 'pledge') {
      // A pledge pool's total is what was pledged; pledges lock once it's bought.
      if (!firstTime) return detail(s, user, pool.id);
      finalCents = before.math.totals.pledgedCents;
      if (finalCents <= 0) throw conflict('Nobody has pledged yet.');
    } else {
      if (input.finalCents === undefined) throw badRequest('Enter the final cost.', 'finalCents');
      finalCents = input.finalCents;
    }
    if (!firstTime && pool.final_cents === finalCents) return detail(s, user, pool.id);
    tx(s.db, () => {
      const ref = { id: pool.id, name: pool.name };
      if (firstTime) {
        s.db
          .prepare(
            `UPDATE pools SET status = 'bought', final_cents = ?, bought_at = ?, bought_by = ?,
               updated_at = ? WHERE id = ?`,
          )
          .run(finalCents, now, user.id, now, pool.id);
        logEvent(
          s.db,
          {
            tripId: trip.id,
            pool: ref,
            actorId: user.id,
            type: 'pool_bought',
            data: { cents: finalCents },
          },
          now,
        );
      } else {
        s.db
          .prepare('UPDATE pools SET final_cents = ?, updated_at = ? WHERE id = ?')
          .run(finalCents, now, pool.id);
        logEvent(
          s.db,
          {
            tripId: trip.id,
            pool: ref,
            actorId: user.id,
            type: 'final_changed',
            data: { from: pool.final_cents, to: finalCents },
          },
          now,
        );
      }
    });
    const after = poolState(loadMoney(s.db, trip, now), pool.id);
    tellShares(s, after.row, user, finalCents, firstTime, before.byUser, after.math.people);
    changed(trip);
    if (firstTime) {
      postSystemSafely(
        s,
        {
          type: 'pool_bought',
          tripId: trip.id,
          poolId: pool.id,
          poolName: pool.name,
          byId: user.id,
          finalCents,
        },
        trip.id,
      );
    }
    return detail(s, user, pool.id);
  });

  /** Hands collecting to someone else. Payments already sent to the old collector stay theirs. */
  app.post('/api/pools/:id/collector', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool, trip } = managePool(s, user, params(req).id!);
    const { userId } = parse(collectorSchema, req.body);
    const to = checkCollector(s, trip, userId, 'userId');
    if (to.id === pool.collector_id) return detail(s, user, pool.id);
    const from = getUser(s.db, pool.collector_id);
    const now = s.now();
    tx(s.db, () => {
      s.db
        .prepare('UPDATE pools SET collector_id = ?, updated_at = ? WHERE id = ?')
        .run(to.id, now, pool.id);
      logEvent(
        s.db,
        {
          tripId: trip.id,
          pool: { id: pool.id, name: pool.name },
          actorId: user.id,
          type: 'collector_changed',
          data: { from: from?.nickname ?? null, to: to.nickname },
        },
        now,
      );
    });
    tellCollector(s, pool, user, to);
    changed(trip);
    postSystemSafely(
      s,
      {
        type: 'collector_changed',
        tripId: trip.id,
        poolId: pool.id,
        poolName: pool.name,
        byId: user.id,
        collectorId: to.id,
      },
      trip.id,
    );
    return detail(s, user, pool.id);
  });

  /**
   * Only the collector forgives: all of what someone has left to pay, or part of it. A payment
   * the collector said didn't arrive counts as not sent here (decision D4), so it can be forgiven;
   * one still waiting to be confirmed can't.
   */
  app.post('/api/pools/:id/forgive', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool, trip } = seePool(s, user, params(req).id!);
    if (pool.collector_id !== user.id) {
      const collector = getUser(s.db, pool.collector_id);
      throw forbidden(
        `Only the collector, ${collector?.nickname ?? 'not you'}, can forgive a debt.`,
      );
    }
    const input = parse(forgiveSchema, req.body);
    const now = s.now();
    const done = tx(s.db, () => {
      const state = loadMoney(s.db, trip, now);
      const ps = poolState(state, pool.id);
      const person = state.users.get(input.userId);
      const p = ps.byUser.get(input.userId);
      if (!person || !p || p.isCollector) throw notFound('That person isn’t in this pool.');
      const disputed = disputedOn(state, pool.id).get(person.id) ?? 0;
      const left = toPay(p.balanceCents, p.waitingCents - disputed);
      const cents = input.cents ?? left;
      if (left <= 0) throw conflict(`${person.nickname} has nothing left to pay on this pool.`);
      if (cents > left) {
        throw badRequest(
          `That’s more than ${person.nickname} has left to pay on this pool.`,
          'cents',
        );
      }
      s.db
        .prepare(
          `INSERT INTO pool_adjustments (id, pool_id, user_id, kind, cents, by_id, created_at)
           VALUES (?, ?, ?, 'forgive', ?, ?, ?)`,
        )
        .run(newId(), pool.id, person.id, cents, user.id, now);
      logEvent(
        s.db,
        {
          tripId: trip.id,
          pool: { id: pool.id, name: pool.name },
          actorId: user.id,
          type: 'forgiven',
          data: { cents, who: person.nickname },
        },
        now,
      );
      return { person, cents, left: left - cents };
    });
    tellForgiven(s, pool, user, done.person, done.cents, done.left);
    changed(trip);
    return detail(s, user, pool.id);
  });

  /** "Keep it": lets the collector keep the refund the viewer is owed on this pool. */
  app.post('/api/pools/:id/waive', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool, trip } = seePool(s, user, params(req).id!);
    const now = s.now();
    tx(s.db, () => {
      const state = loadMoney(s.db, trip, now);
      const ps = poolState(state, pool.id);
      const p = ps.byUser.get(user.id);
      const cents = p ? toRefund(p.balanceCents, p.waitingCents) : 0;
      if (cents <= 0) throw conflict('There’s no refund owed to you on this pool.');
      s.db
        .prepare(
          `INSERT INTO pool_adjustments (id, pool_id, user_id, kind, cents, by_id, created_at)
           VALUES (?, ?, ?, 'waive', ?, ?, ?)`,
        )
        .run(newId(), pool.id, user.id, cents, user.id, now);
      logEvent(
        s.db,
        {
          tripId: trip.id,
          pool: { id: pool.id, name: pool.name },
          actorId: user.id,
          type: 'waived',
          data: { cents, who: state.users.get(pool.collector_id)?.nickname ?? null },
        },
        now,
      );
    });
    changed(trip);
    return detail(s, user, pool.id);
  });

  // ---- Receipt and photos: resized on the phone, encrypted here ----

  void app.register(async (uploads) => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      uploads.addContentTypeParser(
        type,
        { parseAs: 'buffer', bodyLimit: POOL_PHOTO_MAX_BYTES },
        (_req, body, done) => done(null, body),
      );
    }
    const photo = (req: FastifyRequest) => {
      const bytes = req.body;
      if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw badRequest('Choose a photo.');
      const mime = sniffImage(bytes);
      if (!mime) throw badRequest('Photos must be JPEG, PNG or WebP.');
      return { bytes, mime };
    };

    uploads.put(
      '/api/pools/:id/receipt',
      { bodyLimit: POOL_PHOTO_MAX_BYTES },
      async (req): Promise<{ pool: PoolDetail }> => {
        const { user } = requireAuth(req);
        const { pool, trip } = managePool(s, user, params(req).id!);
        const { bytes, mime } = photo(req);
        const now = s.now();
        const fileId = s.files.put({ kind: 'receipt', mime, bytes, createdBy: user.id }, now);
        try {
          tx(s.db, () => {
            s.db
              .prepare('UPDATE pools SET receipt_file_id = ?, updated_at = ? WHERE id = ?')
              .run(fileId, now, pool.id);
            logEvent(
              s.db,
              {
                tripId: trip.id,
                pool: { id: pool.id, name: pool.name },
                actorId: user.id,
                type: 'pool_edited',
                data: {
                  changes: [
                    {
                      field: 'Receipt',
                      from: pool.receipt_file_id ? 'photo' : 'none',
                      to: 'new photo',
                    },
                  ],
                },
              },
              now,
            );
            if (pool.receipt_file_id) s.files.remove(pool.receipt_file_id);
          });
        } catch (err) {
          s.files.remove(fileId);
          throw err;
        }
        changed(trip);
        return detail(s, user, pool.id);
      },
    );

    uploads.put(
      '/api/pools/:id/photos',
      { bodyLimit: POOL_PHOTO_MAX_BYTES },
      async (req): Promise<{ pool: PoolDetail }> => {
        const { user } = requireAuth(req);
        const { pool, trip } = managePool(s, user, params(req).id!);
        const { bytes, mime } = photo(req);
        const count = () =>
          (
            s.db
              .prepare('SELECT count(*) AS n FROM pool_photos WHERE pool_id = ?')
              .get(pool.id) as {
              n: number;
            }
          ).n;
        if (count() >= POOL_PHOTOS_MAX) {
          throw conflict(`A pool can have up to ${POOL_PHOTOS_MAX} photos.`);
        }
        const now = s.now();
        const fileId = s.files.put({ kind: 'pool-photo', mime, bytes, createdBy: user.id }, now);
        try {
          tx(s.db, () => {
            const n = count();
            if (n >= POOL_PHOTOS_MAX) {
              throw conflict(`A pool can have up to ${POOL_PHOTOS_MAX} photos.`);
            }
            s.db
              .prepare(
                'INSERT INTO pool_photos (pool_id, file_id, added_by, added_at) VALUES (?, ?, ?, ?)',
              )
              .run(pool.id, fileId, user.id, now);
            s.db.prepare('UPDATE pools SET updated_at = ? WHERE id = ?').run(now, pool.id);
            logEvent(
              s.db,
              {
                tripId: trip.id,
                pool: { id: pool.id, name: pool.name },
                actorId: user.id,
                type: 'pool_edited',
                data: {
                  changes: [{ field: 'Photos', from: photosText(n), to: photosText(n + 1) }],
                },
              },
              now,
            );
          });
        } catch (err) {
          s.files.remove(fileId);
          throw err;
        }
        changed(trip);
        return detail(s, user, pool.id);
      },
    );
  });

  app.delete('/api/pools/:id/photos/:fileId', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool, trip } = managePool(s, user, params(req).id!);
    const fileId = params(req).fileId!;
    const now = s.now();
    tx(s.db, () => {
      const n = (
        s.db.prepare('SELECT count(*) AS n FROM pool_photos WHERE pool_id = ?').get(pool.id) as {
          n: number;
        }
      ).n;
      const gone = s.db
        .prepare('DELETE FROM pool_photos WHERE pool_id = ? AND file_id = ?')
        .run(pool.id, fileId);
      if (gone.changes === 0) throw notFound('That photo isn’t on this pool.');
      s.db.prepare('UPDATE pools SET updated_at = ? WHERE id = ?').run(now, pool.id);
      logEvent(
        s.db,
        {
          tripId: trip.id,
          pool: { id: pool.id, name: pool.name },
          actorId: user.id,
          type: 'pool_edited',
          data: { changes: [{ field: 'Photos', from: photosText(n), to: photosText(n - 1) }] },
        },
        now,
      );
      s.files.remove(fileId);
    });
    changed(trip);
    return detail(s, user, pool.id);
  });

  // ---- Comments ----

  app.post('/api/pools/:id/comments', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool, trip } = seePool(s, user, params(req).id!);
    const { body } = parse(commentSchema, req.body);
    s.db
      .prepare(
        'INSERT INTO pool_comments (id, pool_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(newId(), pool.id, user.id, body, s.now());
    changed(trip);
    return detail(s, user, pool.id);
  });

  app.delete('/api/pools/:id/comments/:commentId', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAuth(req);
    const { pool, trip } = seePool(s, user, params(req).id!);
    const comment = s.db
      .prepare(
        'SELECT author_id FROM pool_comments WHERE id = ? AND pool_id = ? AND deleted_at IS NULL',
      )
      .get(params(req).commentId!, pool.id) as { author_id: string } | undefined;
    if (!comment) throw notFound('That comment is gone.');
    if (comment.author_id !== user.id && !canManagePool(s.db, user, pool)) {
      throw forbidden('Only the person who wrote it and the pool’s managers can delete it.');
    }
    s.db
      .prepare('UPDATE pool_comments SET deleted_at = ?, deleted_by = ? WHERE id = ?')
      .run(s.now(), user.id, params(req).commentId!);
    changed(trip);
    return detail(s, user, pool.id);
  });

  /**
   * Brings a deleted comment back (Undo, or from the trash): its author, whoever deleted it and
   * admins can, for 30 days. After that it's erased. Restoring one that's back already is fine.
   */
  app.post(
    '/api/pools/:id/comments/:commentId/restore',
    async (req): Promise<{ pool: PoolDetail }> => {
      const { user } = requireAuth(req);
      const { pool, trip } = seePool(s, user, params(req).id!);
      const id = params(req).commentId!;
      const comment = s.db
        .prepare(
          'SELECT author_id, deleted_at, deleted_by FROM pool_comments WHERE id = ? AND pool_id = ?',
        )
        .get(id, pool.id) as
        { author_id: string; deleted_at: number | null; deleted_by: string | null } | undefined;
      const now = s.now();
      if (!comment || (comment.deleted_at !== null && now - comment.deleted_at >= TRASH_DAYS * DAY))
        throw notFound('That comment is gone.');
      if (comment.deleted_at === null) return detail(s, user, pool.id);
      const allowed =
        user.status === 'active' &&
        (comment.author_id === user.id || comment.deleted_by === user.id || user.is_admin === 1);
      if (!allowed) {
        throw forbidden(
          'Only the person who wrote it, whoever deleted it and admins can restore it.',
        );
      }
      s.db
        .prepare('UPDATE pool_comments SET deleted_at = NULL, deleted_by = NULL WHERE id = ?')
        .run(id);
      changed(trip);
      return detail(s, user, pool.id);
    },
  );

  registerPaymentRoutes(app, s);
}

const photosText = (n: number) => `${n} photo${n === 1 ? '' : 's'}`;
