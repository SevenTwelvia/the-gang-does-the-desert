import {
  CONFIRM_NUDGE_DAYS,
  DEBT_REMINDER_DAYS,
  DUE_REMINDER_DAYS,
  LAST_CALL_DAYS,
  REMINDER_HOURS,
  dayLabel,
  daysBetween,
  toPay,
  weekdayShort,
  zonedParts,
} from '@dg/shared';
import type { Services } from '../services';
import { canSeeTrip, getTrip, tz, type TripRow } from '../trips/repo';
import {
  amount,
  moneyUrl,
  notifyMoney,
  paymentStory,
  poolUrl,
  tellCollectorAway,
  tellStillDisputed,
  tellStuck,
} from './alerts';
import { cancelAwayDisputes, settleAwayRefunds } from './payments';
import {
  canTapGotIt,
  lite,
  loadMoney,
  moneyOwed,
  recipientAway,
  usersById,
  type MoneyState,
  type PaymentRow,
  type PoolRow,
} from './repo';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Whether it's daytime at camp (9 AM to 9 PM, requirements §12): money reminders and nudges
 * wait for it. A reminder skipped at night isn't marked sent, so it goes out in the morning.
 */
export function daytimeAt(trip: Pick<TripRow, 'time_zone'>, now: number): boolean {
  const { hour } = zonedParts(now, tz(trip));
  return hour >= REMINDER_HOURS.from && hour < REMINDER_HOURS.until;
}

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
  return !!u && canTapGotIt(s.db, u, state.trip, now);
}

/**
 * Whether a pool's collector can still take payments: they can open the trip, so can tap Got it.
 * Nobody is reminded to pay one who can't (the payment would be refused); whoever can hand off
 * collecting is told instead, and the reminders come back once someone else collects.
 */
const collecting = (s: Services, state: MoneyState, r: PoolRow, now: number) =>
  reachable(s, state, r.collector_id, now);

/**
 * The hourly money-reminders job (requirements §6 and §12), in camp's time zone, only in the
 * daytime at camp (9 AM to 9 PM, decision D5; what falls due at night waits for the morning):
 * - pay-by reminders 2 days before and on the day, to people who still owe on the pool;
 * - a last call before an open pledge or opt-in pool's buy date, to people going who haven't
 *   joined it;
 * - a weekly reminder of what's still owed on a trip: on pools past their pay-by date, and on
 *   pools without one once the trip is over, until it's paid or forgiven;
 * - a nudge to the person paid when a payment has waited 3 days for their Got it;
 * - a weekly reminder to the payer while a payment they sent is marked "Didn't get it" and they
 *   haven't answered (I did send it, or cancel it);
 * - a weekly reminder to the payer while a payment they sent waits for someone who can't open the
 *   trip anymore, so nobody can tap Got it on it (they cancel it and pay whoever collects now).
 * Pools whose collector can't open the trip anymore get no reminders to pay them: whoever can
 * hand off collecting hears once instead. Refunds waiting for someone who can't open the trip
 * anymore count from the first run that sees them, as one sent to them now would. A "Didn't get
 * it" whose payer can't open the trip anymore is cancelled, since nobody can answer it.
 * A pool started less than a day ago skips the 2-day reminder, the last call and debt reminders
 * for good: its announcement had the dates (decision D11). Pay-by reminders and last calls are
 * once per date, so a date moved later gets its own (decision D13). Each once-only reminder goes
 * to each person once. All of them can be muted under Money.
 */
export function sendMoneyReminders(s: Services): void {
  const now = s.now();
  const trips = s.db
    .prepare('SELECT * FROM trips WHERE id IN (SELECT trip_id FROM pools WHERE deleted_at IS NULL)')
    .all() as TripRow[];
  for (const trip of trips) {
    // At night nothing is sent or marked sent: it goes out in the morning.
    if (!daytimeAt(trip, now)) continue;
    settleAwayRefunds(s, trip, now);
    cancelAwayDisputes(s, trip, now);
    const state = loadMoney(s.db, trip, now);
    collectorsAway(s, state, now);
    remindDue(s, state, now);
    lastCall(s, state, now);
    remindDebts(s, state, now);
  }
  nudgeConfirms(s, now);
  remindDisputes(s, now);
  remindStuck(s, now);
}

/** Started less than a day ago: its announcement just went out, with its dates and amounts. */
const justStarted = (r: PoolRow, now: number) => now - r.created_at < DAY;

function remindDue(s: Services, state: MoneyState, now: number): void {
  for (const ps of state.pools) {
    const r = ps.row;
    if (!r.pay_by || !collecting(s, state, r, now)) continue;
    const days = daysBetween(state.today, r.pay_by);
    // 2 days before covers the day after too, in case the server was off on the day itself.
    const due = DUE_REMINDER_DAYS.find(
      (d, i) => days <= d && days > (DUE_REMINDER_DAYS[i + 1] ?? -1),
    );
    if (due === undefined) continue;
    // A pool started in the last day skips the 2-day reminder for good: its key is used up
    // without a word. The day itself still counts.
    const skip = due > 0 && justStarted(r, now);
    const collector = lite(state.users, r.collector_id).nickname;
    for (const p of ps.math.people) {
      if (p.isCollector) continue;
      const left = toPay(p.balanceCents, p.waitingCents);
      if (left <= 0 || !reachable(s, state, p.userId, now)) continue;
      if (!once(s, `due-${due}:${r.id}:${r.pay_by}`, p.userId) || skip) continue;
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
    if (!collecting(s, state, r, now)) continue;
    const days = daysBetween(state.today, r.buy_on);
    if (days < 0 || days > LAST_CALL_DAYS) continue;
    // A pool started in the last day skips it for good (its announcement had the buy date).
    const skip = justStarted(r, now);
    for (const id of state.going) {
      if (id === r.collector_id || ps.byUser.get(id)?.isParticipant) continue;
      if (!reachable(s, state, id, now)) continue;
      if (!once(s, `last-call:${r.id}:${r.buy_on}`, id) || skip) continue;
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

/**
 * What people still owe on a trip, weekly: on pools past their pay-by date, and on pools without
 * one once the trip is over. A pool started less than a day ago doesn't count yet. When it's all
 * someone owes that's due, its announcement stands in for this week's reminder: the next one
 * comes a week later, not the next day.
 */
function remindDebts(s: Services, state: MoneyState, now: number): void {
  const owes = new Map<string, Map<string, number>>();
  const announced = new Set<string>();
  for (const ps of state.pools) {
    const r = ps.row;
    const due = r.pay_by ? r.pay_by < state.today : state.status === 'past';
    if (!due || !collecting(s, state, r, now)) continue;
    const skip = justStarted(r, now);
    for (const p of ps.math.people) {
      if (p.isCollector) continue;
      const left = toPay(p.balanceCents, p.waitingCents);
      if (left <= 0) continue;
      if (skip) {
        announced.add(p.userId);
        continue;
      }
      let byCollector = owes.get(p.userId);
      if (!byCollector) owes.set(p.userId, (byCollector = new Map()));
      byCollector.set(r.collector_id, (byCollector.get(r.collector_id) ?? 0) + left);
    }
  }
  const key = `debt:${state.trip.id}`;
  for (const userId of new Set([...owes.keys(), ...announced])) {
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
    const byCollector = owes.get(userId);
    if (!byCollector) continue;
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

/**
 * One nudge per payment, grouped per person and trip, once it has waited 3 days for Got it:
 * counted from when it last went back to waiting (sent, "I did send it", or an Undo), so a
 * payment back from "Didn't get it" isn't nudged straight away. In the daytime at camp only; a
 * nudge that falls due at night isn't marked sent, so it goes out in the morning.
 */
function nudgeConfirms(s: Services, now: number): void {
  const rows = s.db
    .prepare(
      `SELECT * FROM payments WHERE status = 'waiting' AND nudged_at IS NULL AND updated_at <= ?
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
    const trip = getTrip(s.db, first.trip_id);
    if (trip && !daytimeAt(trip, now)) continue;
    for (const p of list) mark.run(now, p.id);
    const recipient = users.get(first.recipient_id);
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

/**
 * A weekly reminder to the payer while a payment they sent stays marked "Didn't get it" without
 * an answer (I did send it, or cancel it), starting a week after it was marked (requirements §6,
 * decision D4). Only in the daytime at camp: one that falls due at night isn't marked sent, so it
 * goes out in the morning.
 */
function remindDisputes(s: Services, now: number): void {
  const rows = s.db
    .prepare(
      `SELECT * FROM payments WHERE status = 'disputed' AND updated_at <= ?
       ORDER BY updated_at, rowid`,
    )
    .all(now - DEBT_REMINDER_DAYS * DAY) as PaymentRow[];
  if (!rows.length) return;
  const users = usersById(s.db);
  const trips = new Map<string, TripRow | undefined>();
  const last = s.db.prepare('SELECT sent_at FROM money_reminders WHERE key = ? AND user_id = ?');
  const mark = s.db.prepare(
    `INSERT INTO money_reminders (key, user_id, sent_at) VALUES (?, ?, ?)
     ON CONFLICT (key, user_id) DO UPDATE SET sent_at = excluded.sent_at`,
  );
  for (const p of rows) {
    if (!trips.has(p.trip_id)) trips.set(p.trip_id, getTrip(s.db, p.trip_id));
    const trip = trips.get(p.trip_id);
    const payer = users.get(p.payer_id);
    if (!trip || !payer || payer.status !== 'active') continue;
    if (!canSeeTrip(s.db, payer, trip, now) || !daytimeAt(trip, now)) continue;
    // Nobody can tap Got it on a payment to someone who can't open the trip anymore: "I did send
    // it" wouldn't help, so it gets the reminder to cancel it instead (remindStuck).
    if (p.kind === 'pay' && recipientAway(s.db, users, p, trip, now)) continue;
    const key = `disputed:${p.id}`;
    const sent = last.get(key, payer.id) as { sent_at: number } | undefined;
    if (sent && now - sent.sent_at < DEBT_REMINDER_DAYS * DAY) continue;
    mark.run(key, payer.id, now);
    tellStillDisputed(s, paymentStory(s.db, p, users));
  }
}

/**
 * A payment (not a refund) waiting for someone who can't open the trip anymore, or marked
 * "Didn't get it" by them before that: nobody can tap Got it on it, so its payer is asked to
 * cancel it and pay whoever collects now. Once the first run sees it (nothing else told them),
 * then weekly until it's cancelled; in the daytime at camp only, like every money reminder.
 */
function remindStuck(s: Services, now: number): void {
  const rows = s.db
    .prepare(
      `SELECT * FROM payments WHERE kind = 'pay' AND status IN ('waiting', 'disputed')
       ORDER BY created_at, rowid`,
    )
    .all() as PaymentRow[];
  if (!rows.length) return;
  const users = usersById(s.db);
  const trips = new Map<string, TripRow | undefined>();
  const last = s.db.prepare('SELECT sent_at FROM money_reminders WHERE key = ? AND user_id = ?');
  const mark = s.db.prepare(
    `INSERT INTO money_reminders (key, user_id, sent_at) VALUES (?, ?, ?)
     ON CONFLICT (key, user_id) DO UPDATE SET sent_at = excluded.sent_at`,
  );
  for (const p of rows) {
    if (!trips.has(p.trip_id)) trips.set(p.trip_id, getTrip(s.db, p.trip_id));
    const trip = trips.get(p.trip_id);
    const payer = users.get(p.payer_id);
    if (!trip || !payer || !canTapGotIt(s.db, payer, trip, now) || !daytimeAt(trip, now)) continue;
    if (!recipientAway(s.db, users, p, trip, now)) continue;
    const key = `stuck:${p.id}`;
    const sent = last.get(key, payer.id) as { sent_at: number } | undefined;
    if (sent && now - sent.sent_at < DEBT_REMINDER_DAYS * DAY) continue;
    mark.run(key, payer.id, now);
    tellStuck(s, paymentStory(s.db, p, users));
  }
}

/**
 * Pools whose collector can't open the trip anymore (they left the group, or a guest whose trip
 * is over without them) while money is still owed on them either way: nobody can pay them or be
 * refunded by them. The pool's creator and the trip's organizers (or, with none of them left,
 * the admins) are told once per pool and collector each time they lose access, so they hand off
 * collecting.
 */
function collectorsAway(s: Services, state: MoneyState, now: number): void {
  for (const ps of state.pools) {
    const r = ps.row;
    if (collecting(s, state, r, now)) continue;
    if (!moneyOwed(ps)) continue;
    const collector = state.users.get(r.collector_id);
    if (!collector) continue;
    // Each time they lose access: removed (or leaving) has its moment; a guest whose trip ended
    // without them can't get it back.
    const lost = collector.status === 'active' ? 'trip' : String(collector.status_changed_at ?? '');
    const organizers = (
      s.db.prepare('SELECT user_id FROM trip_organizers WHERE trip_id = ?').all(r.trip_id) as {
        user_id: string;
      }[]
    ).map((o) => o.user_id);
    let who = [...new Set([r.created_by, ...organizers])].filter(
      (id) => id !== r.collector_id && reachable(s, state, id, now),
    );
    if (!who.length) {
      who = [...state.users.values()]
        .filter((u) => u.is_admin === 1 && reachable(s, state, u.id, now))
        .map((u) => u.id);
    }
    for (const id of who) {
      if (once(s, `collector-away:${r.id}:${r.collector_id}:${lost}`, id)) {
        tellCollectorAway(s, r, collector, id);
      }
    }
  }
}
