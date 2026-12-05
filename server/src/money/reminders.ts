import {
  CONFIRM_NUDGE_DAYS,
  DEBT_REMINDER_DAYS,
  DUE_REMINDER_DAYS,
  LAST_CALL_DAYS,
  dayLabel,
  daysBetween,
  toPay,
  weekdayShort,
} from '@dg/shared';
import type { Services } from '../services';
import { canSeeTrip, getTrip, type TripRow } from '../trips/repo';
import { amount, moneyUrl, notifyMoney, poolUrl } from './alerts';
import { lite, loadMoney, usersById, type MoneyState, type PaymentRow } from './repo';

const DAY = 24 * 60 * 60 * 1000;

/** Records a once-only reminder; false if this person already had it. */
function once(s: Services, key: string, userId: string): boolean {
  return (
    s.db
      .prepare('INSERT OR IGNORE INTO money_reminders (key, user_id, sent_at) VALUES (?, ?, ?)')
      .run(key, userId, s.now()).changes === 1
  );
}

/** Only people still in the group who can see the trip hear about its money. */
function reachable(s: Services, state: MoneyState, userId: string, now: number): boolean {
  const u = state.users.get(userId);
  return !!u && u.status === 'active' && canSeeTrip(s.db, u, state.trip, now);
}

/**
 * The hourly money-reminders job (requirements §6 and §12), in camp's time zone:
 * - pay-by reminders 2 days before and on the day, to people who still owe on the pool;
 * - a last call before an open pledge or opt-in pool's buy date, to people going who haven't
 *   joined it;
 * - once a pool is past its pay-by date or the trip is over, a weekly reminder of what's still
 *   owed on that trip, until it's paid or forgiven;
 * - a nudge to the person paid when a payment has waited 3 days for their Got it.
 * Each once-only reminder goes to each person once. All of them can be muted under Money.
 */
export function sendMoneyReminders(s: Services): void {
  const now = s.now();
  const trips = s.db
    .prepare('SELECT * FROM trips WHERE id IN (SELECT trip_id FROM pools WHERE deleted_at IS NULL)')
    .all() as TripRow[];
  for (const trip of trips) {
    const state = loadMoney(s.db, trip, now);
    remindDue(s, state, now);
    lastCall(s, state, now);
    remindDebts(s, state, now);
  }
  nudgeConfirms(s, now);
}

function remindDue(s: Services, state: MoneyState, now: number): void {
  for (const ps of state.pools) {
    const r = ps.row;
    if (!r.pay_by) continue;
    const days = daysBetween(state.today, r.pay_by);
    // 2 days before covers the day after too, in case the server was off on the day itself.
    const due = DUE_REMINDER_DAYS.find(
      (d, i) => days <= d && days > (DUE_REMINDER_DAYS[i + 1] ?? -1),
    );
    if (due === undefined) continue;
    // A pool started in the last day was just announced, with its date; the day itself still counts.
    if (due > 0 && now - r.created_at < DAY) continue;
    const collector = lite(state.users, r.collector_id).nickname;
    for (const p of ps.math.people) {
      if (p.isCollector) continue;
      const left = toPay(p.balanceCents, p.waitingCents);
      if (left <= 0 || !reachable(s, state, p.userId, now)) continue;
      if (!once(s, `due-${due}:${r.id}`, p.userId)) continue;
      notifyMoney(
        s,
        p.userId,
        'money_due',
        {
          tripId: r.trip_id,
          poolId: r.id,
          name: r.name,
          payBy: r.pay_by,
          cents: left,
          collector,
        },
        {
          title: days === 0 ? `${r.name} is due today` : `${r.name} is due ${dayLabel(r.pay_by)}`,
          body: `Pay your ${amount(left)} to ${collector}.`,
          url: poolUrl(r.id),
          tag: `due-${r.id}`,
        },
      );
    }
  }
}

function lastCall(s: Services, state: MoneyState, now: number): void {
  for (const ps of state.pools) {
    const r = ps.row;
    if (r.status !== 'open' || r.mode === 'even' || !r.buy_on) continue;
    const days = daysBetween(state.today, r.buy_on);
    if (days < 0 || days > LAST_CALL_DAYS || now - r.created_at < DAY) continue;
    for (const id of state.going) {
      if (id === r.collector_id || ps.byUser.get(id)?.isParticipant) continue;
      if (!reachable(s, state, id, now) || !once(s, `last-call:${r.id}`, id)) continue;
      const when = days === 0 ? 'today' : weekdayShort(r.buy_on);
      const then = days === 0 ? 'now' : 'by then';
      notifyMoney(
        s,
        id,
        'money_last_call',
        { tripId: r.trip_id, poolId: r.id, name: r.name, mode: r.mode, buyOn: r.buy_on },
        {
          title: `${r.name} buys ${when}`,
          body:
            r.mode === 'pledge'
              ? `Pledge ${then} if you want in.`
              : `Tap I’m in ${then} to share it.`,
          url: poolUrl(r.id),
          tag: `last-call-${r.id}`,
        },
      );
    }
  }
}

/** What people still owe on pools past their pay-by date (every pool, once the trip is over). */
function remindDebts(s: Services, state: MoneyState, now: number): void {
  const owes = new Map<string, Map<string, number>>();
  for (const ps of state.pools) {
    const r = ps.row;
    if (state.status !== 'past' && !(r.pay_by && r.pay_by < state.today)) continue;
    for (const p of ps.math.people) {
      if (p.isCollector) continue;
      const left = toPay(p.balanceCents, p.waitingCents);
      if (left <= 0) continue;
      let byCollector = owes.get(p.userId);
      if (!byCollector) owes.set(p.userId, (byCollector = new Map()));
      byCollector.set(r.collector_id, (byCollector.get(r.collector_id) ?? 0) + left);
    }
  }
  const key = `debt:${state.trip.id}`;
  for (const [userId, byCollector] of owes) {
    if (!reachable(s, state, userId, now)) continue;
    const last = s.db
      .prepare('SELECT sent_at FROM money_reminders WHERE key = ? AND user_id = ?')
      .get(key, userId) as { sent_at: number } | undefined;
    if (last && now - last.sent_at < DEBT_REMINDER_DAYS * DAY) continue;
    s.db
      .prepare(
        `INSERT INTO money_reminders (key, user_id, sent_at) VALUES (?, ?, ?)
         ON CONFLICT (key, user_id) DO UPDATE SET sent_at = excluded.sent_at`,
      )
      .run(key, userId, now);
    const list = [...byCollector]
      .sort((a, b) => b[1] - a[1])
      .map(([id, cents]) => ({ person: lite(state.users, id).nickname, cents }));
    const total = list.reduce((a, d) => a + d.cents, 0);
    notifyMoney(
      s,
      userId,
      'money_debt',
      { tripId: state.trip.id, name: state.trip.name, cents: total, owe: list },
      {
        title: `You still owe ${amount(total)} for ${state.trip.name}`,
        body: `${list.map((d) => `${d.person} ${amount(d.cents)}`).join(' · ')}.`,
        url: moneyUrl(state.trip.id),
        tag: `debt-${state.trip.id}`,
      },
    );
  }
}

/** One nudge per payment, grouped per person and trip, after 3 days without Got it. */
function nudgeConfirms(s: Services, now: number): void {
  const rows = s.db
    .prepare(
      `SELECT * FROM payments WHERE status = 'waiting' AND nudged_at IS NULL AND created_at <= ?
       ORDER BY created_at, rowid`,
    )
    .all(now - CONFIRM_NUDGE_DAYS * DAY) as PaymentRow[];
  if (!rows.length) return;
  const users = usersById(s.db);
  const groups = new Map<string, PaymentRow[]>();
  for (const p of rows) {
    const key = `${p.recipient_id}:${p.trip_id}`;
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }
  const mark = s.db.prepare('UPDATE payments SET nudged_at = ? WHERE id = ?');
  for (const list of groups.values()) {
    const first = list[0]!;
    for (const p of list) mark.run(now, p.id);
    const recipient = users.get(first.recipient_id);
    const trip = getTrip(s.db, first.trip_id);
    if (!recipient || recipient.status !== 'active' || !trip) continue;
    if (!canSeeTrip(s.db, recipient, trip, now)) continue;
    const payers = [...new Set(list.map((p) => lite(users, p.payer_id).nickname))];
    notifyMoney(
      s,
      recipient.id,
      'money_confirm_nudge',
      {
        tripId: trip.id,
        paymentIds: list.map((p) => p.id),
        count: list.length,
        cents: list.reduce((a, p) => a + p.cents, 0),
        payers,
      },
      {
        title:
          list.length === 1
            ? `${payers[0]}’s ${amount(first.cents)} is waiting for your Got it`
            : `${list.length} payments are waiting for your Got it`,
        body:
          list.length === 1
            ? 'Tap Got it once it arrives, or Didn’t get it so they can check.'
            : `From ${payers.join(', ')}. Tap Got it once each arrives.`,
        url: moneyUrl(trip.id),
        tag: `confirm-${trip.id}`,
      },
    );
  }
}
