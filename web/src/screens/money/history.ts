import {
  dayLabel,
  formatMoney,
  moneyEventText,
  todayIn,
  type MoneyEvent,
  type MoneyEventType,
} from '@dg/shared/client';
import { plural } from '../../lib/format';

/** Entries of these kinds, one after another on the same pool, fold into one line. */
const FOLDS: Partial<Record<MoneyEventType, { many: string; mine: (n: number) => string }>> = {
  paid: { many: 'say they paid', mine: (n) => `says they paid ${n} times` },
  confirmed: { many: 'were confirmed', mine: (n) => `confirmed ${n} payments` },
  pledged: { many: 'pledged', mine: (n) => `pledged ${n} times` },
  pledge_changed: { many: 'changed their pledges', mine: (n) => `changed a pledge ${n} times` },
  pledge_withdrawn: { many: 'withdrew pledges', mine: (n) => `withdrew ${n} pledges` },
  opted_in: { many: 'opted in', mine: (n) => `opted in ${n} times` },
  opted_out: { many: 'opted out', mine: (n) => `opted out ${n} times` },
  amount_set: { many: 'changed their amounts', mine: (n) => `changed an amount ${n} times` },
  cancelled: { many: 'cancelled payments', mine: (n) => `cancelled ${n} payments` },
  forgiven: { many: 'were forgiven', mine: (n) => `forgave ${n} shares` },
};

/** How many alike entries in a row it takes to fold them. */
export const FOLD_AT = 3;

/** One line of the history: an entry, or several alike entries folded together. */
export type HistoryItem =
  | { kind: 'one'; event: MoneyEvent }
  | { kind: 'many'; key: string; events: MoneyEvent[]; text: string };

export interface HistoryDay {
  date: string;
  /** "Today · Mon, Jan 17", "Sun, Jan 16" */
  label: string;
  items: HistoryItem[];
}

/** "Sandy and 5 others say they paid", "Big Mike confirmed 6 payments". */
export function foldText(events: MoneyEvent[]): string {
  const fold = FOLDS[events[0]!.type];
  const actors = [...new Set(events.map((e) => e.actor?.nickname ?? 'Someone'))];
  // Deleting a pool cancels what was waiting on it: the payers didn't cancel them.
  if (actors.length === 1 && events.every((e) => e.data.reason === 'pool_deleted')) {
    return `${plural(events.length, 'payment')} were cancelled when ${actors[0]} deleted the pool`;
  }
  if (actors.length === 1) {
    return `${actors[0]} ${fold?.mine(events.length) ?? `made ${events.length} changes`}`;
  }
  const others = actors.length - 1;
  // Confirmations are all by the collector; "were confirmed" reads oddly after names.
  if (events[0]!.type === 'confirmed')
    return `${actors[0]} and ${others} others confirmed payments`;
  if (events[0]!.type === 'forgiven') return `${actors[0]} and ${others} others forgave shares`;
  return `${actors[0]} and ${others} ${others === 1 ? 'other' : 'others'} ${fold?.many ?? 'made changes'}`;
}

/**
 * Splits entries (newest first) into days at camp, folding runs of alike entries (the same kind
 * on the same pool) so a busy evening of paybacks stays one line until it's tapped.
 */
export function historyDays(events: MoneyEvent[], timeZone: string, now: number): HistoryDay[] {
  const today = todayIn(timeZone, now);
  const days: HistoryDay[] = [];
  for (const e of events) {
    const date = todayIn(timeZone, e.at);
    let day = days[days.length - 1];
    if (!day || day.date !== date) {
      day = {
        date,
        label: date === today ? `Today · ${dayLabel(date)}` : dayLabel(date),
        items: [],
      };
      days.push(day);
    }
    day.items.push({ kind: 'one', event: e });
  }
  for (const day of days) {
    const out: HistoryItem[] = [];
    let run: MoneyEvent[] = [];
    const flush = () => {
      if (run.length >= FOLD_AT) {
        out.push({ kind: 'many', key: run[0]!.id, events: run, text: foldText(run) });
      } else {
        for (const event of run) out.push({ kind: 'one', event });
      }
      run = [];
    };
    for (const item of day.items) {
      if (item.kind !== 'one') continue;
      const e = item.event;
      const prev = run[run.length - 1];
      const alike =
        prev && FOLDS[e.type] && prev.type === e.type && prev.pool?.id === e.pool?.id && !e.private;
      if (!alike) flush();
      run.push(e);
      if (!FOLDS[e.type] || e.private) flush();
    }
    flush();
    day.items = out;
  }
  return days;
}

/**
 * Where a payment stands, from its newest entry: shown next to its "says they paid" line. A refund
 * to someone who can't see the trip anymore counted without being confirmed: counted.
 */
export type PaymentState = 'waiting' | 'confirmed' | 'counted' | 'disputed' | 'cancelled';

/**
 * A payment's part on one pool. Payments are logged pool by pool, and deleting a pool cancels only
 * its part: the rest of the payment still waits to be confirmed, or gets confirmed.
 */
export const paymentPart = (e: Pick<MoneyEvent, 'paymentId' | 'pool'>) =>
  `${e.paymentId ?? ''}:${e.pool?.id ?? ''}`;

/** A "confirmed" entry: a confirmation, or a refund that counted without one. */
export const confirmedState = (e: Pick<MoneyEvent, 'data'>): PaymentState =>
  e.data.reason === 'no_access' ? 'counted' : 'confirmed';

/** Where each payment's part on each pool stands, by `paymentPart`. */
export function paymentStates(events: MoneyEvent[]): Map<string, PaymentState> {
  const out = new Map<string, PaymentState>();
  // Newest first: the first entry seen for a part says where it stands now.
  for (const e of events) {
    if (!e.paymentId) continue;
    const part = paymentPart(e);
    if (out.has(part)) continue;
    if (e.type === 'confirmed') out.set(part, confirmedState(e));
    else if (e.type === 'cancelled') out.set(part, 'cancelled');
    else if (e.type === 'disputed') out.set(part, 'disputed');
    else if (e.type === 'paid' || e.type === 'resent' || e.type === 'unconfirmed')
      out.set(part, 'waiting');
  }
  return out;
}

/** A Received the viewer can still take back (or a count made without it, once they're back). */
export interface UndoableConfirm {
  paymentId: string;
  /** All of the payment: one Undo takes back every pool it covers. */
  cents: number;
  /** It covers other pools too, so the Undo changes more than this entry shows. */
  severalPools: boolean;
  /** The payer's nickname. */
  payer: string;
  refund: boolean;
  /** It counted without being confirmed, while they couldn't open the trip. */
  counted: boolean;
  /** An admin recorded it: undoing takes it away (there's no "I paid" to go back to). */
  recorded: boolean;
  /** Someone else was paid (the viewer is an admin): the person it goes back to waiting for. */
  otherRecipient: string | null;
}

const centsOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/**
 * The viewer's own confirmations that still stand, by the entry that offers the Undo: the newest
 * "confirmed" entry for each payment. A payment over several pools logs an entry per pool at the
 * same moment, each with its part and the whole payment's amount, so even one pool's history
 * (which has only that part) knows what an Undo takes back. Entries come newest first, as the
 * history loads them (a page never ends inside a moment, so the newest entry for a payment is
 * always loaded). Whose Received it is comes from the person paid (recipientId), or for older
 * entries from whoever tapped it. A refund that counted without being confirmed while the person paid
 * couldn't open the trip is theirs to undo too, once they can again (anyone reading the history
 * can).
 */
export function undoableConfirms(
  events: MoneyEvent[],
  myId: string,
  /** Admins can undo anyone's confirmation, and take back a payment an admin recorded. */
  isAdmin = false,
): Map<string, UndoableConfirm> {
  const states = paymentStates(events);
  const out = new Map<string, UndoableConfirm>();
  // Each payment's newest Received: its entry, and the moment it was tapped.
  const newest = new Map<string, { id: string; at: number }>();
  for (const e of events) {
    if (e.type !== 'confirmed' || !e.paymentId) continue;
    const cents = centsOf(e.data.cents) ?? 0;
    const first = newest.get(e.paymentId);
    if (first) {
      // Another pool's part of the same Received (entries from before the whole amount was logged
      // add up their parts).
      const u = out.get(first.id);
      if (u && e.at === first.at && centsOf(e.data.total) === null) {
        u.cents += cents;
        u.severalPools = true;
      }
      continue;
    }
    newest.set(e.paymentId, { id: e.id, at: e.at });
    const counted = e.data.reason === 'no_access';
    const to =
      typeof e.data.recipientId === 'string' ? e.data.recipientId : counted ? null : e.actor?.id;
    // Admins undo anyone's, except one that counted without being confirmed (only its person can).
    if (to !== myId && (!isAdmin || counted)) continue;
    if (states.get(paymentPart(e)) !== confirmedState(e)) continue;
    const total = centsOf(e.data.total);
    out.set(e.id, {
      paymentId: e.paymentId,
      cents: total ?? cents,
      severalPools: total !== null && total !== cents,
      payer: typeof e.data.payer === 'string' ? e.data.payer : 'someone',
      refund: e.data.kind === 'refund',
      counted,
      recorded: e.data.recorded === true,
      otherRecipient:
        to === myId ? null : typeof e.data.recipient === 'string' ? e.data.recipient : 'them',
    });
  }
  return out;
}

/** An entry in words, with "you" for the viewer where the money came to them. */
export function eventText(e: MoneyEvent, myNickname: string): string {
  if (e.type === 'paid' && e.data.recipient === myNickname) {
    const cents = typeof e.data.cents === 'number' ? e.data.cents : 0;
    const who = e.actor?.nickname ?? 'Someone';
    if (e.data.kind === 'refund')
      return `${who} says they sent you a ${formatMoney(cents, { short: true })} refund`;
    const forName = typeof e.data.forName === 'string' && e.data.forName ? e.data.forName : null;
    return `${who} says they paid you ${formatMoney(cents, { short: true })}${forName ? ` for ${forName}` : ''}`;
  }
  return moneyEventText(e);
}

/** Extra words under an edit: "Name: Firewood → Firewood & kindling". */
export function eventDetail(e: MoneyEvent): string | null {
  if (e.type !== 'pool_edited' || !Array.isArray(e.data.changes)) return null;
  const changes = e.data.changes as { field?: unknown; from?: unknown; to?: unknown }[];
  if (changes.length === 1 && changes[0]!.field === 'Goal') return null;
  return changes
    .map((c) => {
      const from = typeof c.from === 'string' && c.from ? c.from : 'none';
      const to = typeof c.to === 'string' && c.to ? c.to : 'none';
      // Long notes would swamp the list: the field name is enough.
      return from.length + to.length > 60 ? String(c.field) : `${String(c.field)}: ${from} → ${to}`;
    })
    .join(' · ');
}
