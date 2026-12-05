import {
  MONEY_FILTERS,
  TRASH_DAYS,
  poolMath,
  toPay,
  toRefund,
  todayIn,
  tripStatus,
  type Debt,
  type DebtLine,
  type Deadline,
  type ElsewhereMoney,
  type HomeMoney,
  type MoneyEvent,
  type MoneyEventType,
  type MoneyFilter,
  type MyMoney,
  type MyPoolState,
  type PayApp,
  type PaymentInfo,
  type PaymentKind,
  type PaymentStatus,
  type PersonLite,
  type PoolComment,
  type PoolDetail,
  type PoolFile,
  type PoolItem,
  type PoolMath,
  type PoolMathPerson,
  type PoolMode,
  type PoolStatus,
  type PoolSummary,
  type TripMoney,
  type TripMoneyTotals,
  type TripStatus,
} from '@dg/shared';
import type { DB } from '../db';
import {
  canSeeTrip,
  currentTrip,
  dates,
  isOrganizer,
  toLite,
  toSummary,
  tz,
  visibleTrips,
  type TripRow,
} from '../trips/repo';
import { payHandles, type UserRow } from '../users/repo';
import { newId } from '../util/crypto';

const DAY = 24 * 60 * 60 * 1000;

// ---- Rows ----

export interface PoolRow {
  id: string;
  trip_id: string;
  name: string;
  mode: PoolMode;
  status: PoolStatus;
  goal_cents: number;
  final_cents: number | null;
  bought_at: number | null;
  bought_by: string | null;
  pay_by: string | null;
  buy_on: string | null;
  notes: string;
  link: string | null;
  items: string;
  collector_id: string;
  receipt_file_id: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  deleted_by: string | null;
}

export interface MemberRow {
  pool_id: string;
  user_id: string;
  pledge_cents: number | null;
  created_at: number;
  updated_at: number;
}

export interface PaymentRow {
  id: string;
  trip_id: string;
  kind: PaymentKind;
  payer_id: string;
  recipient_id: string;
  for_user_id: string;
  cents: number;
  app: PayApp | null;
  status: PaymentStatus;
  created_at: number;
  updated_at: number;
  confirmed_at: number | null;
  nudged_at: number | null;
}

export interface PartRow {
  payment_id: string;
  pool_id: string;
  cents: number;
}

interface AdjustmentRow {
  pool_id: string;
  user_id: string;
  kind: 'forgive' | 'waive';
  cents: number;
}

interface EventRow {
  id: string;
  trip_id: string;
  pool_id: string | null;
  pool_name: string | null;
  payment_id: string | null;
  actor_id: string | null;
  type: MoneyEventType;
  data: string;
  visible_to: string | null;
  created_at: number;
}

interface CommentRow {
  id: string;
  pool_id: string;
  author_id: string;
  body: string;
  created_at: number;
}

export function getPool(db: DB, id: string): PoolRow | undefined {
  return db.prepare('SELECT * FROM pools WHERE id = ?').get(id) as PoolRow | undefined;
}

export function getPayment(db: DB, id: string): PaymentRow | undefined {
  return db.prepare('SELECT * FROM payments WHERE id = ?').get(id) as PaymentRow | undefined;
}

export function usersById(db: DB): Map<string, UserRow> {
  return new Map((db.prepare('SELECT * FROM users').all() as UserRow[]).map((u) => [u.id, u]));
}

/** Someone a pool or payment refers to (rows are never deleted, so the fallback is theoretical). */
export function lite(users: Map<string, UserRow>, id: string): PersonLite {
  const u = users.get(id);
  if (u) return toLite(u);
  return {
    id,
    nickname: 'Someone',
    firstName: '',
    lastName: '',
    color: '#3F3F46',
    avatarUrl: null,
    kind: 'member',
  };
}

export function parseItems(json: string): PoolItem[] {
  try {
    const items = JSON.parse(json) as unknown;
    return Array.isArray(items) ? (items as PoolItem[]) : [];
  } catch {
    return [];
  }
}

export const fileOf = (id: string): PoolFile => ({ id, url: `/api/files/${id}` });

/**
 * "Already bought" pools are created bought: their bought time is their creation time (marking
 * a pool bought later always records a later moment). Their goal is what was paid, so the goal
 * and the final cost move together, and people can still opt in to an opt-in one.
 */
export function startedBought(row: Pick<PoolRow, 'bought_at' | 'created_at'>): boolean {
  return row.bought_at !== null && row.bought_at === row.created_at;
}

// ---- Who may do what ----

/**
 * The pool's creator, its collector (who may be a guest), the trip's organizers and admins edit
 * it, mark it bought, hand off collecting, add a receipt or photos, delete and restore it.
 */
export function canManagePool(
  db: DB,
  user: UserRow,
  pool: Pick<PoolRow, 'collector_id' | 'created_by' | 'trip_id'>,
): boolean {
  if (user.status !== 'active') return false;
  if (pool.collector_id === user.id) return true;
  if (user.kind !== 'member') return false;
  return (
    pool.created_by === user.id || user.is_admin === 1 || isOrganizer(db, pool.trip_id, user.id)
  );
}

/** Members start pools on the current trip (the one on Home) and on any trip that isn't over. */
export function canCreatePool(db: DB, user: UserRow, trip: TripRow, now: number): boolean {
  if (user.kind !== 'member' || user.status !== 'active') return false;
  return currentTrip(db)?.id === trip.id || tripStatus(dates(trip), now) !== 'past';
}

// ---- A trip's money, loaded once ----

export interface PoolState {
  row: PoolRow;
  math: PoolMath;
  /** Each person's numbers in this pool, by user id. */
  byUser: Map<string, PoolMathPerson>;
  /** Pledges and opt-ins, including those of people no longer going (which don't count). */
  members: Map<string, MemberRow>;
}

export interface MoneyState {
  trip: TripRow;
  status: TripStatus;
  /** Today's date at camp. */
  today: string;
  /** Pools that aren't deleted, newest first. */
  pools: PoolState[];
  pool: Map<string, PoolState>;
  /** Payments that aren't cancelled, oldest first. */
  payments: PaymentRow[];
  parts: Map<string, PartRow[]>;
  users: Map<string, UserRow>;
  /**
   * Who shares costs, in RSVP order (first answered first): everyone going. Someone who left the
   * group (or was removed) before the trip's first day doesn't count, then or later; someone who
   * left on or after it went, so keeps their share.
   */
  going: string[];
}

/**
 * Loads a trip's pools, pledges, payments and adjustments, and works out every pool with
 * poolMath() (the one source of truth for shares and balances):
 * - Even splits are shared by everyone going; opt-in splits by the people going who opted in;
 *   pledge pools by the people going who pledged. A pledge or opt-in of someone who stops going
 *   stops counting (and counts again if they go again), like an even split. People who left the
 *   group before the trip's first day stay out; people who left on or after it stay in.
 * - Confirmed payment parts count as paid (refunds take away); waiting ones, and the ones the
 *   recipient didn't get (which look like waiting to everyone else), count as waiting.
 * - Confirmed payment parts received by someone who no longer collects the pool (less refunds
 *   they sent from it) are money they hold: owed on to the current collector.
 */
export function loadMoney(db: DB, trip: TripRow, now: number): MoneyState {
  const status = tripStatus(dates(trip), now);
  const zone = tz(trip);
  const going = (
    db
      .prepare(
        `SELECT r.user_id, u.status, u.status_changed_at FROM rsvps r JOIN users u ON u.id = r.user_id
         WHERE r.trip_id = ? AND r.status = 'going'
         ORDER BY r.first_at, r.rowid`,
      )
      .all(trip.id) as { user_id: string; status: string; status_changed_at: number | null }[]
  )
    .filter(
      (r) =>
        r.status === 'active' ||
        // They left (or were removed) on or after the first day, so they went.
        (status !== 'upcoming' &&
          r.status_changed_at !== null &&
          todayIn(zone, r.status_changed_at) >= trip.start_date),
    )
    .map((r) => r.user_id);
  const state: MoneyState = {
    trip,
    status,
    today: todayIn(zone, now),
    pools: [],
    pool: new Map(),
    payments: [],
    parts: new Map(),
    users: usersById(db),
    going,
  };
  const rows = db
    .prepare(
      'SELECT * FROM pools WHERE trip_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, rowid DESC',
    )
    .all(trip.id) as PoolRow[];
  if (!rows.length) return state;

  state.payments = db
    .prepare(
      "SELECT * FROM payments WHERE trip_id = ? AND status != 'cancelled' ORDER BY created_at, rowid",
    )
    .all(trip.id) as PaymentRow[];
  const parts = db
    .prepare(
      `SELECT pp.* FROM payment_parts pp JOIN payments p ON p.id = pp.payment_id
       WHERE p.trip_id = ? AND p.status != 'cancelled' ORDER BY pp.rowid`,
    )
    .all(trip.id) as PartRow[];
  for (const part of parts) {
    const list = state.parts.get(part.payment_id);
    if (list) list.push(part);
    else state.parts.set(part.payment_id, [part]);
  }
  const members = db
    .prepare(
      `SELECT m.* FROM pool_members m JOIN pools p ON p.id = m.pool_id
       WHERE p.trip_id = ? AND p.deleted_at IS NULL ORDER BY m.created_at, m.rowid`,
    )
    .all(trip.id) as MemberRow[];
  const adjustments = db
    .prepare(
      `SELECT a.pool_id, a.user_id, a.kind, a.cents FROM pool_adjustments a
       JOIN pools p ON p.id = a.pool_id WHERE p.trip_id = ? AND p.deleted_at IS NULL`,
    )
    .all(trip.id) as AdjustmentRow[];

  type Sums = Record<'paid' | 'waiting' | 'forgiven' | 'waived' | 'held', Record<string, number>>;
  const sums = new Map<string, Sums>(
    rows.map((r) => [r.id, { paid: {}, waiting: {}, forgiven: {}, waived: {}, held: {} }]),
  );
  const collectorOf = new Map(rows.map((r) => [r.id, r.collector_id]));
  const add = (map: Record<string, number>, id: string, cents: number) => {
    map[id] = (map[id] ?? 0) + cents;
  };
  for (const p of state.payments) {
    for (const part of state.parts.get(p.id) ?? []) {
      const sum = sums.get(part.pool_id);
      if (!sum) continue;
      // A part counts toward the person it's for: payments add, refunds take away.
      const cents = p.kind === 'pay' ? part.cents : -part.cents;
      add(p.status === 'confirmed' ? sum.paid : sum.waiting, p.for_user_id, cents);
      // Whoever has the money: the person paid, or the collector who sent a refund. If that's
      // not the current collector (a hand-off since), they hold it for the pool.
      if (p.status === 'confirmed') {
        const holder = p.kind === 'pay' ? p.recipient_id : p.payer_id;
        if (holder !== collectorOf.get(part.pool_id)) add(sum.held, holder, cents);
      }
    }
  }
  for (const a of adjustments) {
    const sum = sums.get(a.pool_id);
    if (sum) add(a.kind === 'forgive' ? sum.forgiven : sum.waived, a.user_id, a.cents);
  }

  const membersByPool = new Map<string, Map<string, MemberRow>>();
  for (const m of members) {
    let map = membersByPool.get(m.pool_id);
    if (!map) membersByPool.set(m.pool_id, (map = new Map()));
    map.set(m.user_id, m);
  }

  for (const row of rows) {
    const poolMembers = membersByPool.get(row.id) ?? new Map<string, MemberRow>();
    const participants =
      row.mode === 'even'
        ? going.map((userId) => ({ userId }))
        : going
            .filter((id) => poolMembers.has(id))
            .map((userId) =>
              row.mode === 'pledge'
                ? { userId, pledgeCents: poolMembers.get(userId)!.pledge_cents ?? 0 }
                : { userId },
            );
    const math = poolMath({
      mode: row.mode,
      status: row.status,
      goalCents: row.goal_cents,
      finalCents: row.final_cents,
      collectorId: row.collector_id,
      participants,
      ...sums.get(row.id)!,
    });
    const ps: PoolState = {
      row,
      math,
      byUser: new Map(math.people.map((p) => [p.userId, p])),
      members: poolMembers,
    };
    state.pools.push(ps);
    state.pool.set(row.id, ps);
  }
  return state;
}

/** Whether a payment has a part on a pool. */
export function touchesPool(state: MoneyState, paymentId: string, poolId: string): boolean {
  return (state.parts.get(paymentId) ?? []).some((p) => p.pool_id === poolId);
}

/**
 * Per person, the part of what's waiting on a pool that the person paid said didn't arrive
 * (refunds to them: negative). It still counts as waiting in the math. With a viewer, only the
 * payments they're involved in count: everyone else sees those as waiting.
 */
export function disputedOn(
  state: MoneyState,
  poolId: string,
  viewerId?: string,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of state.payments) {
    if (p.status !== 'disputed') continue;
    if (viewerId && ![p.payer_id, p.recipient_id, p.for_user_id].includes(viewerId)) continue;
    for (const part of state.parts.get(p.id) ?? []) {
      if (part.pool_id !== poolId) continue;
      const cents = p.kind === 'pay' ? part.cents : -part.cents;
      out.set(p.for_user_id, (out.get(p.for_user_id) ?? 0) + cents);
    }
  }
  return out;
}

/** Pledge and opt-in pools take new pledges and opt-ins from people going until they're bought. */
export function canJoin(state: MoneyState, ps: PoolState, userId: string): boolean {
  const r = ps.row;
  if (r.mode === 'even') return false;
  const open = r.status === 'open' || (r.mode === 'optin' && startedBought(r));
  return open && state.going.includes(userId);
}

// ---- Debts ----

export interface Line {
  poolId: string;
  cents: number;
  payBy: string | null;
  createdAt: number;
  /** Of cents, money an earlier collector took in for the pool (see DebtLine.heldCents). */
  heldCents?: number;
}

/**
 * What one person owes a collector, pool by pool (kind pay), or what a collector owes them back
 * (kind refund), net of what's waiting for Got it. Only pools that collector collects now.
 */
export function debtLines(
  state: MoneyState,
  kind: PaymentKind,
  collectorId: string,
  personId: string,
): Line[] {
  const out: Line[] = [];
  for (const ps of state.pools) {
    if (ps.row.collector_id !== collectorId) continue;
    const p = ps.byUser.get(personId);
    if (!p || p.isCollector) continue;
    const cents =
      kind === 'pay'
        ? toPay(p.balanceCents, p.waitingCents)
        : toRefund(p.balanceCents, p.waitingCents);
    if (cents > 0)
      out.push({ poolId: ps.row.id, cents, payBy: ps.row.pay_by, createdAt: ps.row.created_at });
  }
  return out.sort(byPayBy);
}

/** The order payments are spread in: the earliest pay-by date first (none last), then oldest. */
export function byPayBy(
  a: { payBy: string | null; createdAt: number; poolId: string },
  b: { payBy: string | null; createdAt: number; poolId: string },
): number {
  return (
    (a.payBy ?? '9999-99-99').localeCompare(b.payBy ?? '9999-99-99') ||
    a.createdAt - b.createdAt ||
    a.poolId.localeCompare(b.poolId)
  );
}

/**
 * Whether someone can still open the trip, and so tap Got it on a payment to them. Someone who
 * left the group (or was removed) can't, nor can a guest once the trip is over without them.
 */
export function canTapGotIt(db: DB, u: UserRow, trip: TripRow, now: number): boolean {
  return u.status === 'active' && canSeeTrip(db, u, trip, now);
}

/**
 * Marks what the viewer owes people who can't tap Got it (they can't open the trip anymore): a
 * refund to them counts once it's sent; a share owed to them as collector can't be paid until
 * someone else collects.
 */
function markAway(db: DB, state: MoneyState, debts: Debt[], now: number): Debt[] {
  for (const d of debts) {
    const u = state.users.get(d.person.id);
    if (!u || canTapGotIt(db, u, state.trip, now)) continue;
    if (d.lines.some((l) => l.kind === 'refund')) d.countsWhenSent = true;
    if (d.lines.some((l) => l.kind === 'share')) d.collectorAway = true;
  }
  return debts;
}

/**
 * The viewer's debts on one trip, one entry per person and kind (a share owed to a collector, or
 * a refund a collector owes back), so each can be paid in one go. No netting across people.
 */
export function myDebts(state: MoneyState, me: string): { owe: Debt[]; owed: Debt[] } {
  const owe = new Map<string, Debt & { order: Line[] }>();
  const owed = new Map<string, Debt & { order: Line[] }>();
  const addLine = (
    map: typeof owe,
    personId: string,
    kind: DebtLine['kind'],
    ps: PoolState,
    cents: number,
    withHandles: boolean,
    heldCents = 0,
  ) => {
    const key = `${personId}:${kind}`;
    let d = map.get(key);
    if (!d) {
      const u = state.users.get(personId);
      d = {
        person: lite(state.users, personId),
        cents: 0,
        lines: [],
        payHandles: withHandles && u ? payHandles(u) : {},
        order: [],
      };
      map.set(key, d);
    }
    d.cents += cents;
    d.order.push({
      poolId: ps.row.id,
      cents,
      payBy: ps.row.pay_by,
      createdAt: ps.row.created_at,
      ...(heldCents > 0 ? { heldCents } : {}),
    });
  };
  // Of what an earlier collector still owes on a pool, the money they took in for it: payments go
  // to their own share first, so it's the last part left.
  const held = (p: PoolMathPerson, left: number) => Math.min(p.heldCents, left);
  for (const ps of state.pools) {
    const collector = ps.row.collector_id;
    if (collector !== me) {
      const p = ps.byUser.get(me);
      if (!p) continue;
      const pay = toPay(p.balanceCents, p.waitingCents);
      if (pay > 0) addLine(owe, collector, 'share', ps, pay, true, held(p, pay));
      const back = toRefund(p.balanceCents, p.waitingCents);
      if (back > 0) addLine(owed, collector, 'refund', ps, back, false);
    } else {
      for (const p of ps.math.people) {
        if (p.isCollector) continue;
        const pay = toPay(p.balanceCents, p.waitingCents);
        if (pay > 0) addLine(owed, p.userId, 'share', ps, pay, false, held(p, pay));
        const back = toRefund(p.balanceCents, p.waitingCents);
        if (back > 0) addLine(owe, p.userId, 'refund', ps, back, true);
      }
    }
  }
  const finish = (map: typeof owe): Debt[] =>
    [...map.entries()]
      .map(([key, { order, ...d }]) => {
        const kind: DebtLine['kind'] = key.endsWith(':refund') ? 'refund' : 'share';
        d.lines = order.sort(byPayBy).map((l) => ({
          poolId: l.poolId,
          poolName: state.pool.get(l.poolId)!.row.name,
          cents: l.cents,
          payBy: l.payBy,
          kind,
          ...(l.heldCents ? { heldCents: l.heldCents } : {}),
        }));
        return d;
      })
      .sort(
        (a, b) =>
          b.cents - a.cents ||
          a.person.nickname.localeCompare(b.person.nickname, 'en', { sensitivity: 'base' }),
      );
  return { owe: finish(owe), owed: finish(owed) };
}

/** Everyone who owes one collector on this trip (for "Paying for someone else?"). */
export function owingTo(state: MoneyState, collectorId: string): Debt[] {
  const people = new Set<string>();
  for (const ps of state.pools) {
    if (ps.row.collector_id !== collectorId) continue;
    for (const p of ps.math.people) if (!p.isCollector) people.add(p.userId);
  }
  const out: Debt[] = [];
  for (const id of people) {
    const lines = debtLines(state, 'pay', collectorId, id);
    if (!lines.length) continue;
    out.push({
      person: lite(state.users, id),
      cents: lines.reduce((a, l) => a + l.cents, 0),
      lines: lines.map((l) => ({
        poolId: l.poolId,
        poolName: state.pool.get(l.poolId)!.row.name,
        cents: l.cents,
        payBy: l.payBy,
        kind: 'share',
      })),
      payHandles: {},
    });
  }
  return out.sort((a, b) =>
    a.person.nickname.localeCompare(b.person.nickname, 'en', { sensitivity: 'base' }),
  );
}

/**
 * What's coming up for the viewer: pay-by dates where they still owe (to a collector who can take
 * payments), and buy dates of open
 * pledge and opt-in pools they're in or could join. Soonest first, at most 5.
 */
export function comingUp(db: DB, state: MoneyState, me: string, now: number): Deadline[] {
  const out: Deadline[] = [];
  const going = state.going.includes(me);
  for (const ps of state.pools) {
    const r = ps.row;
    const p = ps.byUser.get(me);
    const collector = lite(state.users, r.collector_id);
    const left = p ? toPay(p.balanceCents, p.waitingCents) : 0;
    // A collector who can't open the trip can't be paid: nothing's due to them until someone
    // else collects.
    const cu = state.users.get(r.collector_id);
    const canCollect = !!cu && canTapGotIt(db, cu, state.trip, now);
    if (r.pay_by && r.pay_by >= state.today && left > 0 && canCollect) {
      out.push({
        poolId: r.id,
        poolName: r.name,
        kind: 'pay',
        date: r.pay_by,
        cents: left,
        collector,
        joined: true,
      });
    }
    if (r.status === 'open' && r.mode !== 'even' && r.buy_on && r.buy_on >= state.today) {
      const joined = !!p?.isParticipant;
      if (!joined && !going) continue;
      out.push({
        poolId: r.id,
        poolName: r.name,
        kind: 'buy',
        date: r.buy_on,
        cents: joined ? (r.mode === 'pledge' ? (p!.pledgeCents ?? 0) : p!.shareCents) : 0,
        collector,
        joined,
      });
    }
  }
  return out
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (a.kind === b.kind ? 0 : a.kind === 'pay' ? -1 : 1) ||
        a.poolName.localeCompare(b.poolName, 'en'),
    )
    .slice(0, 5);
}

/** Money is still owed on a pool, either way (someone other than the collector has a balance). */
export const moneyOwed = (ps: PoolState): boolean =>
  ps.math.people.some((p) => !p.isCollector && p.balanceCents !== 0);

/** Nobody owes anybody anything, and no payment is waiting for Got it. */
export function isSettled(state: MoneyState): boolean {
  return (
    state.payments.every((p) => p.status === 'confirmed') &&
    state.pools.every((ps) => ps.math.people.every((p) => p.balanceCents === 0))
  );
}

export function tripTotals(state: MoneyState): TripMoneyTotals {
  let totalCents = 0;
  let paidCents = 0;
  let waitingCents = 0;
  for (const ps of state.pools) {
    totalCents += ps.math.totals.targetCents;
    paidCents += ps.math.totals.paidCents;
    waitingCents += ps.math.totals.waitingCents;
  }
  return {
    poolCount: state.pools.length,
    totalCents,
    paidCents,
    waitingCents,
    settled: isSettled(state),
  };
}

// ---- Views ----

export function myPoolState(ps: PoolState, me: string): MyPoolState {
  const p = ps.byUser.get(me);
  if (!p) {
    return {
      inPool: false,
      pledgeCents: null,
      shareCents: 0,
      balanceCents: 0,
      waitingCents: 0,
      toPayCents: 0,
      state: ps.row.collector_id === me ? 'collector' : 'none',
    };
  }
  return {
    inPool: p.isParticipant || p.balanceCents !== 0,
    pledgeCents: p.pledgeCents,
    shareCents: p.shareCents,
    balanceCents: p.balanceCents,
    waitingCents: p.waitingCents,
    toPayCents: toPay(p.balanceCents, p.waitingCents),
    state: p.state,
  };
}

/**
 * The part of what's waiting on a pool for this person that nobody can tap Got it on: payments
 * toward their share whose person paid can't open the trip anymore.
 */
function stuckOn(db: DB, state: MoneyState, poolId: string, me: string, now: number): number {
  let cents = 0;
  for (const p of state.payments) {
    if (p.kind !== 'pay' || p.for_user_id !== me) continue;
    if (!recipientAway(db, state.users, p, state.trip, now)) continue;
    for (const part of state.parts.get(p.id) ?? [])
      if (part.pool_id === poolId) cents += part.cents;
  }
  return cents;
}

export function poolSummary(
  db: DB,
  state: MoneyState,
  ps: PoolState,
  me: string,
  now: number,
): PoolSummary {
  const r = ps.row;
  const stuck = stuckOn(db, state, r.id, me, now);
  return {
    id: r.id,
    tripId: r.trip_id,
    name: r.name,
    mode: r.mode,
    status: r.status,
    collector: lite(state.users, r.collector_id),
    goalCents: r.goal_cents,
    finalCents: r.final_cents,
    payBy: r.pay_by,
    buyOn: r.buy_on,
    totals: ps.math.totals,
    mine: { ...myPoolState(ps, me), ...(stuck ? { stuckCents: stuck } : {}) },
    toConfirmCount: state.payments.filter(
      (p) => p.recipient_id === me && p.status === 'waiting' && touchesPool(state, p.id, r.id),
    ).length,
    hasReceipt: r.receipt_file_id !== null,
    createdAt: r.created_at,
  };
}

/**
 * A payment as the viewer sees it. "Didn't get it" is between the payer, the recipient and the
 * person it's for: everyone else sees it as still waiting. Given the trip and the moment, one
 * nobody can tap Got it on anymore (the person paid can't open the trip) says so.
 */
export function paymentInfo(
  db: DB,
  users: Map<string, UserRow>,
  p: PaymentRow,
  viewerId: string,
  at?: { trip: TripRow; now: number },
): PaymentInfo {
  const parts = db
    .prepare(
      `SELECT pp.pool_id, pp.cents, COALESCE(pl.name, '') AS name FROM payment_parts pp
       LEFT JOIN pools pl ON pl.id = pp.pool_id WHERE pp.payment_id = ? ORDER BY pp.rowid`,
    )
    .all(p.id) as { pool_id: string; cents: number; name: string }[];
  const involved = [p.payer_id, p.recipient_id, p.for_user_id].includes(viewerId);
  return {
    id: p.id,
    kind: p.kind,
    payer: lite(users, p.payer_id),
    recipient: lite(users, p.recipient_id),
    forPerson: lite(users, p.for_user_id),
    cents: p.cents,
    status: p.status === 'disputed' && !involved ? 'waiting' : p.status,
    app: p.app,
    parts: parts.map((x) => ({ poolId: x.pool_id, poolName: x.name, cents: x.cents })),
    createdAt: p.created_at,
    confirmedAt: p.confirmed_at,
    ...(at && recipientAway(db, users, p, at.trip, at.now) ? { recipientAway: true } : {}),
  };
}

/**
 * A payment waiting for Got it (or marked "Didn't get it") whose person paid can't open the trip
 * anymore: nobody can tap Got it on it.
 */
export function recipientAway(
  db: DB,
  users: Map<string, UserRow>,
  p: PaymentRow,
  trip: TripRow,
  now: number,
): boolean {
  if (p.status !== 'waiting' && p.status !== 'disputed') return false;
  const u = users.get(p.recipient_id);
  return !u || !canTapGotIt(db, u, trip, now);
}

export function myMoney(db: DB, state: MoneyState, viewer: UserRow, now: number): MyMoney {
  const { owe, owed } = myDebts(state, viewer.id);
  const info = (p: PaymentRow) =>
    paymentInfo(db, state.users, p, viewer.id, { trip: state.trip, now });
  return {
    owe: markAway(db, state, owe, now),
    oweCents: owe.reduce((a, d) => a + d.cents, 0),
    owed,
    owedCents: owed.reduce((a, d) => a + d.cents, 0),
    // Waiting for the viewer's Got it, and the ones they didn't get (so they can undo that).
    toConfirm: state.payments
      .filter(
        (p) => p.recipient_id === viewer.id && (p.status === 'waiting' || p.status === 'disputed'),
      )
      .map(info),
    sent: state.payments
      .filter(
        (p) => p.payer_id === viewer.id && (p.status === 'waiting' || p.status === 'disputed'),
      )
      .map(info),
    // Someone else's payments toward the viewer's share, not counted yet (not in their badge: a
    // stuck one is its payer's to cancel).
    forMe: state.payments
      .filter(
        (p) =>
          p.kind === 'pay' &&
          p.for_user_id === viewer.id &&
          p.payer_id !== viewer.id &&
          (p.status === 'waiting' || p.status === 'disputed'),
      )
      .map(info),
    comingUp: comingUp(db, state, viewer.id, now),
  };
}

export function poolDetail(
  db: DB,
  state: MoneyState,
  ps: PoolState,
  viewer: UserRow,
  now: number,
): PoolDetail {
  const r = ps.row;
  const manage = canManagePool(db, viewer, r);
  const photos = db
    .prepare('SELECT file_id FROM pool_photos WHERE pool_id = ? ORDER BY added_at, rowid')
    .all(r.id) as { file_id: string }[];
  const comments = db
    .prepare(
      `SELECT id, pool_id, author_id, body, created_at FROM pool_comments
       WHERE pool_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid`,
    )
    .all(r.id) as CommentRow[];
  const collector = state.users.get(r.collector_id);
  const disputed = disputedOn(state, r.id, viewer.id);
  return {
    ...poolSummary(db, state, ps, viewer.id, now),
    notes: r.notes,
    link: r.link,
    items: parseItems(r.items),
    receipt: r.receipt_file_id ? fileOf(r.receipt_file_id) : null,
    photos: photos.map((p) => fileOf(p.file_id)),
    createdBy: lite(state.users, r.created_by),
    boughtAt: r.bought_at,
    people: ps.math.people.map((p) => {
      const u = state.users.get(p.userId);
      return {
        person: lite(state.users, p.userId),
        pledgeCents: p.pledgeCents,
        shareCents: p.shareCents,
        paidCents: p.paidCents,
        heldCents: p.heldCents,
        waitingCents: p.waitingCents,
        disputedCents: disputed.get(p.userId) ?? 0,
        forgivenCents: p.forgivenCents,
        waivedCents: p.waivedCents,
        balanceCents: p.balanceCents,
        isCollector: p.isCollector,
        state: p.state,
        ...(p.state === 'refund' && u && !canTapGotIt(db, u, state.trip, now)
          ? { countsWhenSent: true }
          : {}),
      };
    }),
    comments: comments.map((c): PoolComment => ({
      id: c.id,
      author: lite(state.users, c.author_id),
      body: c.body,
      createdAt: c.created_at,
      canDelete: manage || c.author_id === viewer.id,
    })),
    history: moneyEvents(db, state.trip, viewer, { filter: 'all', poolId: r.id, limit: 5 }, now, {
      users: state.users,
    }).events,
    payments: state.payments
      .filter(
        (p) =>
          (p.status === 'waiting' || p.status === 'disputed') && touchesPool(state, p.id, r.id),
      )
      .map((p) => paymentInfo(db, state.users, p, viewer.id, { trip: state.trip, now })),
    collectorHandles: collector ? payHandles(collector) : {},
    can: {
      manage,
      join: canJoin(state, ps, viewer.id),
      forgive: r.collector_id === viewer.id,
      comment: viewer.status === 'active',
    },
    trip: toSummary(db, state.trip, now),
    // Said while there's still money to settle on it either way, as the alert to hand off is.
    ...((!collector || !canTapGotIt(db, collector, state.trip, now)) && moneyOwed(ps)
      ? { collectorAway: true }
      : {}),
  };
}

// ---- The change history ----

export interface NewEvent {
  tripId: string;
  pool?: { id: string; name: string } | null;
  paymentId?: string | null;
  actorId: string | null;
  type: MoneyEventType;
  data?: Record<string, unknown>;
  /** Only these people see it (a "Didn't get it" and what follows it). */
  visibleTo?: string[];
}

export function logEvent(db: DB, e: NewEvent, now: number): void {
  db.prepare(
    `INSERT INTO money_events (id, trip_id, pool_id, pool_name, payment_id, actor_id, type, data,
       visible_to, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    newId(),
    e.tripId,
    e.pool?.id ?? null,
    e.pool?.name ?? null,
    e.paymentId ?? null,
    e.actorId,
    e.type,
    JSON.stringify(e.data ?? {}),
    e.visibleTo ? JSON.stringify([...new Set(e.visibleTo)]) : null,
    now,
  );
}

type EventWithPool = EventRow & {
  live_name: string | null;
  p_deleted_at: number | null;
  p_created_by: string | null;
  p_collector_id: string | null;
};

/**
 * History entries the viewer may see, newest first: everything on the trip except private ones
 * they're not part of. Pages end between moments, never inside one (a payment over three pools
 * logs three entries at once), so `before` can be a time.
 */
export function moneyEvents(
  db: DB,
  trip: TripRow,
  viewer: UserRow,
  opts: { filter: MoneyFilter; poolId?: string; before?: number; limit: number },
  now: number,
  ctx: { users?: Map<string, UserRow> } = {},
): { events: MoneyEvent[]; nextBefore: number | null } {
  const where = [
    'e.trip_id = ?',
    '(e.visible_to IS NULL OR EXISTS (SELECT 1 FROM json_each(e.visible_to) j WHERE j.value = ?))',
  ];
  const args: (string | number)[] = [trip.id, viewer.id];
  if (opts.filter !== 'all') {
    const types = MONEY_FILTERS[opts.filter];
    where.push(`e.type IN (${types.map(() => '?').join(', ')})`);
    args.push(...types);
  }
  if (opts.poolId) {
    where.push('e.pool_id = ?');
    args.push(opts.poolId);
  }
  const cond = where.join(' AND ');
  const select = `SELECT e.*, p.name AS live_name, p.deleted_at AS p_deleted_at,
      p.created_by AS p_created_by, p.collector_id AS p_collector_id
    FROM money_events e LEFT JOIN pools p ON p.id = e.pool_id WHERE ${cond}`;
  let rows = db
    .prepare(
      `${select}${opts.before ? ' AND e.created_at < ?' : ''}
       ORDER BY e.created_at DESC, e.rowid DESC LIMIT ?`,
    )
    .all(...args, ...(opts.before ? [opts.before] : []), opts.limit + 1) as EventWithPool[];
  let nextBefore: number | null = null;
  if (rows.length > opts.limit) {
    const last = rows[opts.limit - 1]!.created_at;
    rows = [
      ...rows.slice(0, opts.limit).filter((r) => r.created_at > last),
      ...(db
        .prepare(`${select} AND e.created_at = ? ORDER BY e.rowid DESC`)
        .all(...args, last) as EventWithPool[]),
    ];
    const older = db
      .prepare(`SELECT 1 FROM money_events e WHERE ${cond} AND e.created_at < ? LIMIT 1`)
      .get(...args, last);
    nextBefore = older ? last : null;
  }
  const users = ctx.users ?? usersById(db);
  const manages = new Map<string, boolean>();
  return {
    events: rows.map((r): MoneyEvent => {
      let canRestore = false;
      if (
        r.type === 'pool_deleted' &&
        r.pool_id &&
        r.p_deleted_at !== null &&
        r.created_at >= r.p_deleted_at &&
        now - r.p_deleted_at < TRASH_DAYS * DAY
      ) {
        if (!manages.has(r.pool_id)) {
          manages.set(
            r.pool_id,
            canManagePool(db, viewer, {
              collector_id: r.p_collector_id!,
              created_by: r.p_created_by!,
              trip_id: r.trip_id,
            }),
          );
        }
        canRestore = manages.get(r.pool_id)!;
      }
      return {
        id: r.id,
        at: r.created_at,
        actor: r.actor_id ? lite(users, r.actor_id) : null,
        type: r.type,
        // A pool erased from the trash leaves its entries behind, without a pool to open.
        pool: r.pool_id ? { id: r.pool_id, name: r.live_name ?? r.pool_name ?? '' } : null,
        paymentId: r.payment_id,
        data: JSON.parse(r.data) as Record<string, unknown>,
        private: r.visible_to !== null,
        canRestore,
      };
    }),
    nextBefore,
  };
}

// ---- Files ----

/** The trip a pool's receipt or photo belongs to (deleted pools' files aren't shown). */
export function poolFileTrip(db: DB, fileId: string): TripRow | undefined {
  return db
    .prepare(
      `SELECT t.* FROM pools p JOIN trips t ON t.id = p.trip_id
       WHERE p.deleted_at IS NULL AND (p.receipt_file_id = ? OR p.id IN
         (SELECT pool_id FROM pool_photos WHERE file_id = ?))
       LIMIT 1`,
    )
    .get(fileId, fileId) as TripRow | undefined;
}

/** Every receipt and photo stored for one pool, or for all of a trip's pools. */
export function poolFileIds(db: DB, where: { poolId: string } | { tripId: string }): string[] {
  const [col, id] = 'poolId' in where ? ['p.id', where.poolId] : ['p.trip_id', where.tripId];
  const rows = db
    .prepare(
      `SELECT p.receipt_file_id AS file_id FROM pools p
       WHERE ${col} = ? AND p.receipt_file_id IS NOT NULL
       UNION ALL
       SELECT ph.file_id FROM pool_photos ph JOIN pools p ON p.id = ph.pool_id WHERE ${col} = ?`,
    )
    .all(id, id) as { file_id: string }[];
  return rows.map((r) => r.file_id);
}

// ---- The Money tab and Home's card ----

const total = (debts: Debt[]) => debts.reduce((a, d) => a + d.cents, 0);

/**
 * The viewer's payment to-dos on a trip: payments waiting for their Got it; their own payments
 * the person paid said didn't arrive (waiting for "I did send it" or a cancel); and their own
 * payments (not refunds) waiting for someone who can't open the trip anymore, which nobody can
 * tap Got it on (theirs to cancel, then they pay whoever collects now). A refund like that counts
 * once it's said to be sent, so one marked "Didn't get it" is answered like any other.
 */
export function paymentTodos(
  db: DB,
  state: MoneyState,
  viewerId: string,
  now: number,
): { toConfirm: number; asked: number; stuck: number } {
  let toConfirm = 0;
  let asked = 0;
  let stuck = 0;
  for (const p of state.payments) {
    if (p.recipient_id === viewerId && p.status === 'waiting') toConfirm++;
    if (p.payer_id !== viewerId) continue;
    if (p.kind === 'pay' && recipientAway(db, state.users, p, state.trip, now)) stuck++;
    else if (p.status === 'disputed') asked++;
  }
  return { toConfirm, asked, stuck };
}

/**
 * The Money tab for one trip, with what's left for the viewer on their other trips: what they
 * owe or are owed, payments to confirm, and their payments that didn't arrive or that nobody can
 * tap Got it on anymore.
 */
export function tripMoney(db: DB, trip: TripRow, viewer: UserRow, now: number): TripMoney {
  const state = loadMoney(db, trip, now);
  const elsewhere: ElsewhereMoney[] = [];
  for (const other of visibleTrips(db, viewer, now)) {
    if (other.id === trip.id) continue;
    const st = loadMoney(db, other, now);
    if (!st.pools.length) continue;
    const { owe, owed } = myDebts(st, viewer.id);
    const { toConfirm, asked, stuck } = paymentTodos(db, st, viewer.id, now);
    if (owe.length || owed.length || toConfirm || asked || stuck) {
      elsewhere.push({
        trip: toSummary(db, other, now),
        oweCents: total(owe),
        owedCents: total(owed),
        toConfirm,
        toCheck: asked,
        stuck,
      });
    }
  }
  return {
    trip: toSummary(db, trip, now),
    pools: state.pools.map((ps) => poolSummary(db, state, ps, viewer.id, now)),
    totals: tripTotals(state),
    me: myMoney(db, state, viewer, now),
    canCreate: canCreatePool(db, viewer, trip, now),
    canExport: viewer.is_admin === 1 && viewer.status === 'active',
    elsewhere,
  };
}

/**
 * Home's money card (the current trip) and the Money tab's badge: the people the viewer owes,
 * the payments waiting for their Got it, and their own payments marked "Didn't get it" (waiting
 * for their answer) or waiting for someone who can't open the trip anymore, on every trip they
 * can see.
 */
export function homeMoney(
  db: DB,
  viewer: UserRow,
  trips: TripRow[],
  now: number,
): HomeMoney | null {
  const current = trips[0];
  if (!current) return null;
  let badge = 0;
  let card: Omit<HomeMoney, 'badge'> | null = null;
  for (const trip of trips) {
    const state = loadMoney(db, trip, now);
    if (!state.pools.length && trip !== current) continue;
    const { owe: debts, owed } = myDebts(state, viewer.id);
    const owe = markAway(db, state, debts, now);
    const owePeople = new Set(owe.map((d) => d.person.id)).size;
    const { toConfirm, asked, stuck } = paymentTodos(db, state, viewer.id, now);
    // A collector who can't open the trip can't be paid: that waits for a hand-off, not for them.
    const payable = new Set(owe.filter((d) => !d.collectorAway).map((d) => d.person.id)).size;
    badge += payable + toConfirm + asked + stuck;
    if (trip !== current) continue;
    const totals = tripTotals(state);
    card = {
      tripId: trip.id,
      poolCount: totals.poolCount,
      totalCents: totals.totalCents,
      oweCents: total(owe),
      owe: owe.slice(0, 3),
      owePeople,
      owedCents: total(owed),
      toConfirm,
      asked,
      stuck,
      settled: totals.settled,
      next: comingUp(db, state, viewer.id, now)[0] ?? null,
    };
  }
  return { ...card!, badge };
}

// ---- The trash ----

/**
 * Erases pools deleted 30 days ago or more, with their receipts and photos (their pledges,
 * comments and payment parts go with them). History entries stay, without a pool to open.
 * Payments that deleting the pool cancelled go too when they covered only that pool; a cancelled
 * payment that also covered other pools keeps the rest, so its amount still matches its parts.
 */
export function purgeDeletedPools(db: DB, files: { remove(id: string): void }, now: number) {
  const pools = db
    .prepare('SELECT id FROM pools WHERE deleted_at IS NOT NULL AND deleted_at <= ?')
    .all(now - TRASH_DAYS * DAY) as { id: string }[];
  for (const { id } of pools) {
    db.transaction(() => {
      const fileIds = poolFileIds(db, { poolId: id });
      db.prepare(
        `DELETE FROM payments WHERE status = 'cancelled'
           AND id IN (SELECT payment_id FROM payment_parts WHERE pool_id = ?)
           AND NOT EXISTS (SELECT 1 FROM payment_parts pp
             WHERE pp.payment_id = payments.id AND pp.pool_id != ?)`,
      ).run(id, id);
      db.prepare(
        `UPDATE payments SET cents = cents - (SELECT pp.cents FROM payment_parts pp
           WHERE pp.payment_id = payments.id AND pp.pool_id = ?)
         WHERE status = 'cancelled' AND id IN (SELECT payment_id FROM payment_parts WHERE pool_id = ?)`,
      ).run(id, id);
      db.prepare('DELETE FROM pools WHERE id = ?').run(id);
      for (const f of fileIds) files.remove(f);
    }).immediate();
  }
  return pools.length;
}

/** Erases comments deleted 30 days ago or more (until then they can be restored). */
export function purgeDeletedComments(db: DB, now: number): number {
  return db
    .prepare('DELETE FROM pool_comments WHERE deleted_at IS NOT NULL AND deleted_at <= ?')
    .run(now - TRASH_DAYS * DAY).changes;
}
