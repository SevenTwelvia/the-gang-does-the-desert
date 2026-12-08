import { dayLabel, formatMoney, toRefund, type PoolMathPerson } from '@dg/shared';
import type { DB } from '../db';
import type { NotificationType } from '../notifications/notifier';
import type { PushMessage } from '../notifications/push';
import type { Services } from '../services';
import { canSeeTrip, type TripRow } from '../trips/repo';
import { getUser, type UserRow } from '../users/repo';
import { type MoneyState, type PaymentRow, type PoolRow } from './repo';

/** Amounts in alerts: "$25", "$13.31". */
export const amount = (cents: number) => formatMoney(cents, { short: true });

export const poolUrl = (poolId: string) => `/money/pools/${poolId}`;
export const moneyUrl = (tripId: string) => `/money?trip=${tripId}`;

/**
 * Tells open apps that a trip's money changed, so they refetch: only the apps of people still in
 * the group who can see the trip (a guest's app never hears of other trips).
 */
export function moneyChanged(s: Services, trip: TripRow): void {
  const now = s.now();
  s.hub.sendWhere(
    (id) => {
      const u = getUser(s.db, id);
      return !!u && u.status === 'active' && canSeeTrip(s.db, u, trip, now);
    },
    { type: 'money-changed', tripId: trip.id },
  );
}

/**
 * Money alerts are stored, sent live and pushed under the Money mute. The data carries the same
 * title and text as the push, so the app shows them as they were sent. On a lock screen that
 * shows names only, a push shows its `name` (who or what it's from, "Money" unless given) and no
 * amounts.
 */
export function notifyMoney(
  s: Services,
  userId: string,
  type: NotificationType,
  data: Record<string, unknown>,
  push: PushMessage,
): void {
  s.notifier.notify(
    userId,
    type,
    { ...data, title: push.title, body: push.body, url: push.url ?? null },
    { name: 'Money', ...push },
    { category: 'money' },
  );
}

/**
 * A new pool goes to everyone going, and to its collector even if they aren't (yet): the money
 * comes to them. Not to the person who started it. It has the pool's dates (its buy date and
 * pay-by date), so a pool started close to them skips the reminders for them.
 */
export function announcePool(s: Services, state: MoneyState, pool: PoolRow, by: UserRow): void {
  const collector = state.users.get(pool.collector_id);
  for (const id of new Set([...state.going, pool.collector_id])) {
    const u = state.users.get(id);
    if (!u || u.status !== 'active' || u.id === by.id) continue;
    const isCollector = id === pool.collector_id;
    const name = isCollector ? 'You' : (collector?.nickname ?? 'Someone');
    const collects = `${isCollector ? 'You collect' : `${name} collects`}.`;
    const dates =
      (pool.buy_on ? ` Buys ${dayLabel(pool.buy_on)}.` : '') +
      (pool.pay_by ? ` Pay by ${dayLabel(pool.pay_by)}.` : '');
    let body: string;
    if (pool.mode === 'pledge') {
      body = `Pledge any amount you like. ${collects}${dates}`;
    } else if (pool.mode === 'even') {
      body = `${amount(pool.goal_cents)}, split evenly among everyone going. ${collects}${dates}`;
    } else {
      body = `${amount(pool.goal_cents)}, split among everyone who taps I’m in. ${collects}${dates}`;
    }
    notifyMoney(
      s,
      id,
      'pool_created',
      {
        tripId: pool.trip_id,
        poolId: pool.id,
        name: pool.name,
        mode: pool.mode,
        goalCents: pool.goal_cents,
        collector: collector?.nickname ?? null,
        by: by.nickname,
      },
      {
        title: `New pool: ${pool.name}`,
        body,
        url: poolUrl(pool.id),
        tag: `pool-${pool.id}`,
        name: by.nickname,
      },
    );
  }
}

/** Who a payment is between, and what it covers. */
export interface PaymentStory {
  payment: PaymentRow;
  payer: UserRow;
  recipient: UserRow;
  forUser: UserRow;
  /** The pools it covers, by name. */
  pools: string[];
}

/** A payment's story, read fresh: its people and the pools it covers. */
export function paymentStory(
  db: DB,
  payment: PaymentRow,
  users: Map<string, UserRow>,
): PaymentStory {
  const pools = db
    .prepare(
      `SELECT pl.name FROM payment_parts pp JOIN pools pl ON pl.id = pp.pool_id
       WHERE pp.payment_id = ? ORDER BY pp.rowid`,
    )
    .all(payment.id) as { name: string }[];
  return {
    payment,
    payer: users.get(payment.payer_id)!,
    recipient: users.get(payment.recipient_id)!,
    forUser: users.get(payment.for_user_id)!,
    pools: pools.map((p) => p.name),
  };
}

function paymentData(p: PaymentStory): Record<string, unknown> {
  return {
    tripId: p.payment.trip_id,
    paymentId: p.payment.id,
    kind: p.payment.kind,
    cents: p.payment.cents,
    payer: p.payer.nickname,
    recipient: p.recipient.nickname,
    forName: p.forUser.id !== p.payer.id ? p.forUser.nickname : null,
    pools: p.pools,
  };
}

const poolList = (p: PaymentStory) => p.pools.join(' + ') || 'Money';

/** "I paid": the recipient is asked to tap Received; someone paid for is told. */
export function tellPaid(s: Services, p: PaymentStory, opts: { resent?: boolean } = {}): void {
  const amt = amount(p.payment.cents);
  const url = moneyUrl(p.payment.trip_id);
  const forOther = p.payment.kind === 'pay' && p.forUser.id !== p.payer.id;
  let title: string;
  let body = `${poolList(p)}. Tap Received once it arrives.`;
  if (opts.resent) {
    title = `${p.payer.nickname} says the ${amt} was sent`;
    body = `${poolList(p)}. Check again, then tap Received.`;
  } else if (p.payment.kind === 'refund') {
    title = `${p.payer.nickname} says they sent you a ${amt} refund`;
  } else {
    title = `${p.payer.nickname} says they paid you ${amt}${forOther ? ` for ${p.forUser.nickname}` : ''}`;
  }
  notifyMoney(
    s,
    p.recipient.id,
    'money_paid',
    { ...paymentData(p), resent: !!opts.resent },
    { title, body, url, tag: `payment-${p.payment.id}`, name: p.payer.nickname },
  );
  if (forOther && !opts.resent) {
    notifyMoney(s, p.forUser.id, 'money_paid_for_you', paymentData(p), {
      title: `${p.payer.nickname} paid ${p.recipient.nickname} ${amt} for you`,
      body: `${poolList(p)}. It counts once ${p.recipient.nickname} taps Received.`,
      url,
      tag: `payment-${p.payment.id}`,
      name: p.payer.nickname,
    });
  }
}

/** Received: the payer hears, and so does the person it was for. */
export function tellConfirmed(s: Services, p: PaymentStory): void {
  const amt = amount(p.payment.cents);
  const url = moneyUrl(p.payment.trip_id);
  const refund = p.payment.kind === 'refund';
  const forOther = !refund && p.forUser.id !== p.payer.id;
  notifyMoney(s, p.payer.id, 'money_confirmed', paymentData(p), {
    title: refund
      ? `${p.recipient.nickname} got your ${amt} refund`
      : `${p.recipient.nickname} got your ${amt}${forOther ? ` for ${p.forUser.nickname}` : ''}`,
    body: refund ? `${poolList(p)}.` : `${poolList(p)}. It counts as paid now.`,
    url,
    tag: `payment-${p.payment.id}`,
    name: p.recipient.nickname,
  });
  if (forOther && p.forUser.id !== p.recipient.id) {
    notifyMoney(s, p.forUser.id, 'money_confirmed', paymentData(p), {
      title: `${p.recipient.nickname} got ${p.payer.nickname}’s ${amt} for you`,
      body: `${poolList(p)}. It counts as paid now.`,
      url,
      tag: `payment-${p.payment.id}`,
      name: p.recipient.nickname,
    });
  }
}

/** "Not received": only the payer is asked to check. */
export function tellDisputed(s: Services, p: PaymentStory): void {
  const amt = amount(p.payment.cents);
  notifyMoney(s, p.payer.id, 'money_disputed', paymentData(p), {
    title: `${p.recipient.nickname} didn’t get your ${amt}${p.payment.kind === 'refund' ? ' refund' : ''}`,
    body: 'Check your payment app, then tell them it’s sent or cancel it.',
    url: moneyUrl(p.payment.trip_id),
    tag: `payment-${p.payment.id}`,
    name: p.recipient.nickname,
  });
}

/** A "Not received" the payer hasn't answered yet: the weekly follow-up. */
export function tellStillDisputed(s: Services, p: PaymentStory): void {
  const amt = amount(p.payment.cents);
  notifyMoney(
    s,
    p.payer.id,
    'money_disputed',
    { ...paymentData(p), again: true },
    {
      title: `${p.recipient.nickname} still hasn’t got your ${amt}${p.payment.kind === 'refund' ? ' refund' : ''}`,
      body: 'Check your payment app, then tell them it’s sent or cancel it.',
      url: moneyUrl(p.payment.trip_id),
      tag: `payment-${p.payment.id}`,
      name: p.recipient.nickname,
    },
  );
}

/**
 * A refund that counts without being confirmed: the person refunded can't open the trip anymore. The
 * collector who sent it hears (if they can still open the trip).
 */
export function tellCounted(s: Services, p: PaymentStory, trip: TripRow, now: number): void {
  if (p.payer.status !== 'active' || !canSeeTrip(s.db, p.payer, trip, now)) return;
  const to = p.recipient.nickname;
  notifyMoney(
    s,
    p.payer.id,
    'money_confirmed',
    { ...paymentData(p), reason: 'no_access' },
    {
      title: `Your ${amount(p.payment.cents)} refund to ${to} counts now`,
      body: `${to} can’t see this trip anymore, so there’s nothing to confirm.`,
      url: moneyUrl(p.payment.trip_id),
      tag: `payment-${p.payment.id}`,
      name: to,
    },
  );
}

/**
 * A "Not received" cancelled because its payer can't open the trip anymore, so nobody could
 * answer it: the person paid hears, and so does the person it was for (whatever is left on their
 * share is owed again). Not `except` (whoever cancelled it just saw it), nor anyone who can't
 * open the trip.
 */
export function tellCancelledAway(
  s: Services,
  p: PaymentStory,
  trip: TripRow,
  now: number,
  opts: { except?: string } = {},
): void {
  const tell = (u: UserRow) =>
    u.id !== opts.except && u.status === 'active' && canSeeTrip(s.db, u, trip, now);
  const from = p.payer.nickname;
  const what = `${from}’s ${amount(p.payment.cents)}${p.payment.kind === 'refund' ? ' refund' : ' payment'}`;
  const data = { ...paymentData(p), cancelled: true, reason: 'no_access' };
  const push = (title: string, body: string) => ({
    title,
    body,
    url: moneyUrl(p.payment.trip_id),
    tag: `payment-${p.payment.id}`,
    name: from,
  });
  if (tell(p.recipient)) {
    notifyMoney(
      s,
      p.recipient.id,
      'money_paid',
      data,
      push(
        `${what} was cancelled`,
        `${from} can’t see this trip anymore, so nobody can say it was sent.`,
      ),
    );
  }
  if (p.forUser.id !== p.payer.id && p.forUser.id !== p.recipient.id && tell(p.forUser)) {
    notifyMoney(
      s,
      p.forUser.id,
      'money_paid',
      data,
      push(
        `${what} for you was cancelled`,
        `${p.recipient.nickname} didn’t get it, and ${from} can’t see this trip anymore.`,
      ),
    );
  }
}

/**
 * A payment waiting for someone who can't open the trip anymore, so nobody can confirm it:
 * the payer is asked to cancel it and pay whoever collects now (weekly, until they do).
 */
export function tellStuck(s: Services, p: PaymentStory): void {
  const to = p.recipient.nickname;
  const forOther = p.forUser.id !== p.payer.id ? ` for ${p.forUser.nickname}` : '';
  notifyMoney(
    s,
    p.payer.id,
    'money_disputed',
    { ...paymentData(p), reason: 'no_access' },
    {
      title: `${to} can’t confirm your ${amount(p.payment.cents)}${forOther}`,
      body: `${to} can’t see this trip anymore. Cancel it in Money, then pay whoever collects now.`,
      url: moneyUrl(p.payment.trip_id),
      tag: `payment-${p.payment.id}`,
      name: to,
    },
  );
}

/**
 * A pool whose collector can't open the trip anymore, with money still owed either way: whoever
 * can hand off collecting hears, once, so people can settle up.
 */
export function tellCollectorAway(s: Services, pool: PoolRow, collector: UserRow, to: string) {
  notifyMoney(
    s,
    to,
    'money_collector',
    {
      tripId: pool.trip_id,
      poolId: pool.id,
      name: pool.name,
      collector: collector.nickname,
      reason: 'collector_away',
    },
    {
      title: `${collector.nickname} can’t take payments for ${pool.name} anymore`,
      body: `${collector.nickname} can’t see this trip anymore. Hand off collecting so people can settle up.`,
      url: poolUrl(pool.id),
      tag: `pool-${pool.id}`,
    },
  );
}

/** A payment (or its part on a pool) cancelled because the pool was deleted. */
export interface CancelledPart {
  story: PaymentStory;
  pool: { id: string; name: string };
  /** The part on that pool: all of the payment, or some of it when it covers other pools too. */
  cents: number;
}

/**
 * Deleting a pool cancels what was waiting on it: the payer, the person it was for and the
 * person paid hear about it, except whoever deleted it (and anyone no longer in the group).
 */
export function tellCancelledByDelete(s: Services, c: CancelledPart, by: UserRow): void {
  const { payment, payer, recipient, forUser } = c.story;
  const tell = (u: UserRow) => u.id !== by.id && u.status === 'active';
  const whole = c.cents === payment.cents;
  const amt = amount(c.cents);
  const refund = payment.kind === 'refund' ? ' refund' : '';
  const forOther = payment.kind === 'pay' && forUser.id !== payer.id;
  const deleted = `${c.pool.name} was deleted, so`;
  const data = {
    tripId: payment.trip_id,
    paymentId: payment.id,
    poolId: c.pool.id,
    name: c.pool.name,
    kind: payment.kind,
    cents: c.cents,
    totalCents: payment.cents,
    payer: payer.nickname,
    recipient: recipient.nickname,
    forName: forOther ? forUser.nickname : null,
    cancelled: true,
    reason: 'pool_deleted',
  };
  const push = (title: string, body: string) => ({
    title,
    body,
    url: moneyUrl(payment.trip_id),
    tag: `payment-${payment.id}`,
    name: by.nickname,
  });
  // "your $25", or "$30 of your $40" when the payment covers other pools too.
  const sent = (whose: string) =>
    whole ? `${whose} ${amt}${refund}` : `${amt} of ${whose} ${amount(payment.cents)}${refund}`;
  if (tell(payer)) {
    notifyMoney(
      s,
      payer.id,
      'money_paid',
      data,
      push(
        `${deleted} ${sent('your')} to ${recipient.nickname}${forOther ? ` for ${forUser.nickname}` : ''} was cancelled`,
        `If you sent it, ask ${recipient.nickname} to send ${whole ? 'it' : `the ${amt}`} back.`,
      ),
    );
  }
  if (forOther && tell(forUser)) {
    notifyMoney(
      s,
      forUser.id,
      'money_paid',
      data,
      push(
        `${deleted} ${sent(`${payer.nickname}’s`)} for you was cancelled`,
        `If it was sent, ${recipient.nickname} can send it back to ${payer.nickname}.`,
      ),
    );
  }
  if (tell(recipient)) {
    notifyMoney(
      s,
      recipient.id,
      'money_paid',
      data,
      push(
        `${deleted} ${sent(`${payer.nickname}’s`)} to you was cancelled`,
        `If it arrived, send ${whole ? 'it' : `the ${amt}`} back to ${payer.nickname}.`,
      ),
    );
  }
}

export function tellCollector(s: Services, pool: PoolRow, by: UserRow, to: UserRow): void {
  if (to.id === by.id) return;
  notifyMoney(
    s,
    to.id,
    'money_collector',
    { tripId: pool.trip_id, poolId: pool.id, name: pool.name, by: by.nickname },
    {
      title: `You collect ${pool.name} now`,
      body: `${by.nickname} handed it to you. Payments for it come to you from now on.`,
      url: poolUrl(pool.id),
      tag: `pool-${pool.id}`,
      name: by.nickname,
    },
  );
}

/**
 * Marked bought, or a new final cost: people whose share changed hear their new share, or the
 * refund they're owed now. Not the collector, nor whoever made the change (they just saw it).
 */
export function tellShares(
  s: Services,
  pool: PoolRow,
  by: UserRow,
  finalCents: number,
  firstTime: boolean,
  before: Map<string, PoolMathPerson>,
  after: PoolMathPerson[],
): void {
  for (const p of after) {
    if (p.isCollector || p.userId === by.id) continue;
    const was = before.get(p.userId);
    if ((was?.shareCents ?? 0) === p.shareCents) continue;
    const refund = toRefund(p.balanceCents, p.waitingCents);
    notifyMoney(
      s,
      p.userId,
      'money_bought',
      {
        tripId: pool.trip_id,
        poolId: pool.id,
        name: pool.name,
        cents: finalCents,
        shareCents: p.shareCents,
        refundCents: refund,
      },
      {
        title: firstTime
          ? `${pool.name} was bought for ${amount(finalCents)}`
          : `${pool.name} now costs ${amount(finalCents)}`,
        body:
          refund > 0
            ? `You’re owed a ${amount(refund)} refund.`
            : `Your share is now ${amount(p.shareCents)}.`,
        url: poolUrl(pool.id),
        tag: `pool-${pool.id}`,
        name: by.nickname,
      },
    );
  }
}

export function tellForgiven(
  s: Services,
  pool: PoolRow,
  collector: UserRow,
  person: UserRow,
  cents: number,
  leftCents: number,
): void {
  notifyMoney(
    s,
    person.id,
    'money_forgiven',
    {
      tripId: pool.trip_id,
      poolId: pool.id,
      name: pool.name,
      cents,
      by: collector.nickname,
      leftCents,
    },
    {
      title: `${collector.nickname} forgave ${amount(cents)} of your ${pool.name} share`,
      body:
        leftCents > 0
          ? `You still owe ${amount(leftCents)} on it.`
          : 'Nothing’s left to pay on it.',
      url: poolUrl(pool.id),
      tag: `pool-${pool.id}`,
      name: collector.nickname,
    },
  );
}

/** An admin set someone's pledge or opt-in amount, or took them out: they hear their share now. */
export function tellMemberSet(
  s: Services,
  pool: PoolRow,
  admin: UserRow,
  person: UserRow,
  isIn: boolean,
  shareCents: number,
): void {
  const pledge = pool.mode === 'pledge';
  notifyMoney(
    s,
    person.id,
    'money_bought',
    { tripId: pool.trip_id, poolId: pool.id, name: pool.name, shareCents, by: admin.nickname },
    {
      title: isIn
        ? `${admin.nickname} changed your ${pool.name} ${pledge ? 'pledge' : 'share'}`
        : `${admin.nickname} took you out of ${pool.name}`,
      body: isIn
        ? `Your ${pledge ? 'pledge' : 'share'} is ${amount(shareCents)} now.`
        : 'You don’t owe anything on it now, except what you’d already paid toward it.',
      url: poolUrl(pool.id),
      tag: `pool-${pool.id}`,
      name: admin.nickname,
    },
  );
}

/** An admin recorded that someone paid the collector: both of them hear about it. */
export function tellRecorded(s: Services, p: PaymentStory, admin: UserRow): void {
  const amt = amount(p.payment.cents);
  const url = moneyUrl(p.payment.trip_id);
  const msg = (title: string) => ({
    title,
    body: `${poolList(p)}. It counts as paid now.`,
    url,
    tag: `payment-${p.payment.id}`,
    name: admin.nickname,
  });
  if (p.payer.id !== admin.id) {
    notifyMoney(
      s,
      p.payer.id,
      'money_confirmed',
      paymentData(p),
      msg(`${admin.nickname} recorded your ${amt} to ${p.recipient.nickname}`),
    );
  }
  if (p.recipient.id !== admin.id) {
    notifyMoney(
      s,
      p.recipient.id,
      'money_confirmed',
      paymentData(p),
      msg(`${admin.nickname} recorded ${p.payer.nickname}’s ${amt} to you`),
    );
  }
}
