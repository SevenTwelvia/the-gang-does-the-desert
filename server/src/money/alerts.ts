import { dayLabel, formatMoney, toRefund, type PoolMathPerson } from '@dg/shared';
import type { NotificationType } from '../notifications/notifier';
import type { PushMessage } from '../notifications/push';
import type { Services } from '../services';
import type { UserRow } from '../users/repo';
import { startedBought, type MoneyState, type PaymentRow, type PoolRow } from './repo';

/** Amounts in alerts: "$25", "$13.31". */
export const amount = (cents: number) => formatMoney(cents, { short: true });

export const poolUrl = (poolId: string) => `/money/pools/${poolId}`;
export const moneyUrl = (tripId: string) => `/money?trip=${tripId}`;

/**
 * Money alerts are stored, sent live and pushed under the Money mute. The data carries the same
 * title and text as the push, so the app shows them as they were sent.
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
    push,
    { category: 'money' },
  );
}

/**
 * A new pool goes to everyone going, and to its collector even if they aren't (yet): the money
 * comes to them. Not to the person who started it.
 */
export function announcePool(s: Services, state: MoneyState, pool: PoolRow, by: UserRow): void {
  const collector = state.users.get(pool.collector_id);
  for (const id of new Set([...state.going, pool.collector_id])) {
    const u = state.users.get(id);
    if (!u || u.status !== 'active' || u.id === by.id) continue;
    const isCollector = id === pool.collector_id;
    const name = isCollector ? 'You' : (collector?.nickname ?? 'Someone');
    const collects = `${isCollector ? 'You collect' : `${name} collects`}.`;
    const payBy = pool.pay_by ? ` Pay by ${dayLabel(pool.pay_by)}.` : '';
    let body: string;
    if (startedBought(pool)) {
      body =
        pool.mode === 'even'
          ? `${name} bought it for ${amount(pool.goal_cents)}, split evenly among everyone going.${payBy}`
          : `${name} bought it for ${amount(pool.goal_cents)}. Tap I’m in to share it.${payBy}`;
    } else if (pool.mode === 'pledge') {
      body = `Pledge any amount toward the ${amount(pool.goal_cents)} goal. ${collects}${payBy}`;
    } else if (pool.mode === 'even') {
      body = `${amount(pool.goal_cents)}, split evenly among everyone going. ${collects}${payBy}`;
    } else {
      body = `${amount(pool.goal_cents)}, split among everyone who taps I’m in. ${collects}${payBy}`;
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
        bought: startedBought(pool),
        goalCents: pool.goal_cents,
        collector: collector?.nickname ?? null,
        by: by.nickname,
      },
      { title: `New pool: ${pool.name}`, body, url: poolUrl(pool.id), tag: `pool-${pool.id}` },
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

/** "I paid": the recipient is asked to tap Got it; someone paid for is told. */
export function tellPaid(s: Services, p: PaymentStory, opts: { resent?: boolean } = {}): void {
  const amt = amount(p.payment.cents);
  const url = moneyUrl(p.payment.trip_id);
  const forOther = p.payment.kind === 'pay' && p.forUser.id !== p.payer.id;
  let title: string;
  let body = `${poolList(p)}. Tap Got it once it arrives.`;
  if (opts.resent) {
    title = `${p.payer.nickname} says the ${amt} was sent`;
    body = `${poolList(p)}. Check again, then tap Got it.`;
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
    { title, body, url, tag: `payment-${p.payment.id}` },
  );
  if (forOther && !opts.resent) {
    notifyMoney(s, p.forUser.id, 'money_paid_for_you', paymentData(p), {
      title: `${p.payer.nickname} paid ${p.recipient.nickname} ${amt} for you`,
      body: `${poolList(p)}. It counts once ${p.recipient.nickname} taps Got it.`,
      url,
      tag: `payment-${p.payment.id}`,
    });
  }
}

/** Got it: the payer hears, and so does the person it was for. */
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
  });
  if (forOther && p.forUser.id !== p.recipient.id) {
    notifyMoney(s, p.forUser.id, 'money_confirmed', paymentData(p), {
      title: `${p.recipient.nickname} got ${p.payer.nickname}’s ${amt} for you`,
      body: `${poolList(p)}. It counts as paid now.`,
      url,
      tag: `payment-${p.payment.id}`,
    });
  }
}

/** "Didn't get it": only the payer is asked to check. */
export function tellDisputed(s: Services, p: PaymentStory): void {
  const amt = amount(p.payment.cents);
  notifyMoney(s, p.payer.id, 'money_disputed', paymentData(p), {
    title: `${p.recipient.nickname} didn’t get your ${amt}${p.payment.kind === 'refund' ? ' refund' : ''}`,
    body: 'Check your payment app, then tell them it’s sent or cancel it.',
    url: moneyUrl(p.payment.trip_id),
    tag: `payment-${p.payment.id}`,
  });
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
    },
  );
}

/**
 * Marked bought, or a new final cost: people whose share changed hear their new share, or the
 * refund they're owed now.
 */
export function tellShares(
  s: Services,
  pool: PoolRow,
  finalCents: number,
  firstTime: boolean,
  before: Map<string, PoolMathPerson>,
  after: PoolMathPerson[],
): void {
  for (const p of after) {
    if (p.isCollector) continue;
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
    },
  );
}
