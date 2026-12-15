// Money: pools, shares, payments and the change history (requirements §6). Amounts are whole
// cents everywhere (USD only); nothing here moves money.
import { PAY_APP_LABELS, type PayApp } from './constants';
import { FORBIDDEN_CHARS, charCount, cleanLine } from './text';
import type { Checked } from './validate';
import type { PayHandles } from './types';
import type { PersonLite, TripSummary } from './trips';

// ---- Limits ----

export const POOL_NAME_MAX = 60;
export const POOL_NOTES_MAX = 1000;
export const POOL_COMMENT_MAX = 1000;
export const POOL_ITEM_NAME_MAX = 60;
export const POOL_ITEMS_MAX = 30;
export const POOL_ITEM_QTY_MAX = 999;
export const POOL_PHOTOS_MAX = 6;
export const POOL_LINK_MAX = 500;
/** $100,000: the most any pool, item, pledge or payment can be. */
export const MONEY_MAX_CENTS = 10_000_000;
/** Receipts and pool photos are resized on the phone to this many pixels on the long side. */
export const POOL_PHOTO_MAX_PX = 2000;
export const POOL_PHOTO_MAX_BYTES = 4 * 1024 * 1024;
/** Deleted pools can be restored for this many days, then they're erased. */
export const TRASH_DAYS = 30;

// ---- Reminder timing (the money-reminders job) ----

/** Pay-by reminders: this many days before the date, and on the day. */
export const DUE_REMINDER_DAYS = [2, 0] as const;
/** "Last call" before a pool's buy date, to people going who haven't joined it. */
export const LAST_CALL_DAYS = 2;
/** Unpaid debts (past the pay-by date, or after the trip) are re-sent this often. */
export const DEBT_REMINDER_DAYS = 7;
/** Collectors hear about payments still waiting for them to confirm after this many days. */
export const CONFIRM_NUDGE_DAYS = 3;
/**
 * Money reminders and nudges go out only in the daytime at camp: from this hour (9 AM) until
 * this one (9 PM). One that falls due at night waits for the morning.
 */
export const REMINDER_HOURS = { from: 9, until: 21 } as const;

// ---- Kinds and states ----

/**
 * How people chip in: pledge any amount, an even split among everyone going, or an opt-in split
 * (each person who opts in can set their own amount; the rest is split evenly among the others).
 */
export type PoolMode = 'pledge' | 'even' | 'optin';
/** Open until the collector marks it bought. */
export type PoolStatus = 'open' | 'bought';

export const POOL_MODE_LABELS: Record<PoolMode, string> = {
  pledge: 'Pledge any amount',
  even: 'Even split',
  optin: 'Opt-in split',
};

export type PaymentKind = 'pay' | 'refund';
/** Waiting to be confirmed, confirmed, "Not received" (only the two people see that), or cancelled. */
export type PaymentStatus = 'waiting' | 'confirmed' | 'disputed' | 'cancelled';

/**
 * Where someone stands in a pool:
 * collector (their own share counts as paid), owes, waiting (all of what they owe is waiting for
 * Received), paid, refund (they paid more than their share now is), forgiven, or none (pledged
 * nothing and owes nothing).
 */
export type ShareState = 'collector' | 'owes' | 'waiting' | 'paid' | 'refund' | 'forgiven' | 'none';

export interface PoolItem {
  name: string;
  qty: number;
  unitCents: number;
}

export interface PoolFile {
  id: string;
  url: string;
}

/** One person in a pool: what they pledged, their share, and what's paid. */
export interface PoolPerson {
  person: PersonLite;
  /**
   * Pledge pools: what they pledged (null if they haven't, or withdrew). Opt-in splits: the
   * amount they set for themselves (null for an even part of the rest).
   */
  pledgeCents: number | null;
  /** What they're expected to pay, after any recalculation. */
  shareCents: number;
  /**
   * Confirmed payments for them, less refunds they've confirmed. For an earlier collector, money
   * they passed on to the current collector from what they took in doesn't count.
   */
  paidCents: number;
  /**
   * Money they took in for this pool as an earlier collector and haven't passed on to the
   * current collector yet (0 for nearly everyone). It's part of what they owe (their balance).
   */
  heldCents: number;
  /** Payments for them waiting to be confirmed (refunds to them: negative). */
  waitingCents: number;
  /**
   * The part of waitingCents the person paid said didn't arrive ("Not received"). Only the
   * people involved in those payments (the payer, the person paid and the person it was for)
   * see it; for everyone else it's 0, since a disputed payment shows to them as waiting.
   */
  disputedCents: number;
  /** Forgiven by the collector (only what applies: forgiving never turns into a refund). */
  forgivenCents: number;
  /** Refund they let the collector keep (only what applies: it never turns into a debt). */
  waivedCents: number;
  /**
   * Above 0 they owe the collector: their share and any pool money they hold, less what they
   * paid and what was forgiven. Below 0 they're owed a refund, less what they let the collector
   * keep.
   */
  balanceCents: number;
  isCollector: boolean;
  state: ShareState;
  /**
   * Owed a refund, and can't open the trip anymore (they left the group, or a guest whose trip is
   * over without them): nobody can confirm it, so a refund to them counts once it's sent.
   */
  countsWhenSent?: boolean;
}

export interface PoolTotals {
  /** Pledge pools: everything pledged. Splits: the final cost once bought, otherwise the goal. */
  targetCents: number;
  /** Pledge pools: everything pledged. Splits: the sum of the shares. */
  pledgedCents: number;
  /**
   * Confirmed payments (net of refunds) that have reached the current collector, plus their own
   * share. Money an earlier collector still holds counts once they pass it on.
   */
  paidCents: number;
  waitingCents: number;
  /** People with a share (or a pledge), the collector included. */
  peopleCount: number;
  /** Of those who aren't the collector: how many have paid (or been forgiven) in full. */
  paidCount: number;
  /** People other than the collector with a share. */
  payerCount: number;
}

/** What the viewer has to do with one pool. */
export interface MyPoolState {
  /** Pledged (pledge pools), opted in (opt-in), going (even split), or has a balance. */
  inPool: boolean;
  /** Their pledge, or the amount they set on an opt-in split (null: an even part of the rest). */
  pledgeCents: number | null;
  shareCents: number;
  balanceCents: number;
  waitingCents: number;
  /** Left to pay: the balance less what's waiting. 0 if nothing (or a refund is owed). */
  toPayCents: number;
  state: ShareState;
  /**
   * Of waitingCents, payments nobody can confirm (the person paid can't open the trip
   * anymore, see PaymentInfo.recipientAway): their payer cancels them. Only when there are some.
   */
  stuckCents?: number;
}

export interface PoolSummary {
  id: string;
  tripId: string;
  name: string;
  mode: PoolMode;
  status: PoolStatus;
  collector: PersonLite;
  goalCents: number;
  finalCents: number | null;
  payBy: string | null;
  buyOn: string | null;
  totals: PoolTotals;
  mine: MyPoolState;
  /** Payments for this pool waiting for the viewer to confirm (when they collect). */
  toConfirmCount: number;
  hasReceipt: boolean;
  createdAt: number;
}

export interface PoolComment {
  id: string;
  author: PersonLite;
  body: string;
  createdAt: number;
  canDelete: boolean;
}

export interface PoolPermissions {
  /** Creator, collector and admins: edit, mark bought, hand off, delete. */
  manage: boolean;
  /** People going can pledge (pledge pools) or opt in (opt-in pools) until it's bought. */
  join: boolean;
  /** Only the collector forgives. */
  forgive: boolean;
  /**
   * Admins: set anyone's pledge or opt-in amount (even once it's bought), and record that someone
   * paid the collector.
   */
  admin: boolean;
  comment: boolean;
}

export interface PoolDetail extends PoolSummary {
  notes: string;
  link: string | null;
  items: PoolItem[];
  receipt: PoolFile | null;
  photos: PoolFile[];
  createdBy: PersonLite;
  boughtAt: number | null;
  people: PoolPerson[];
  comments: PoolComment[];
  /** The latest changes to this pool (all of them are on the history screen). */
  history: MoneyEvent[];
  /** Payments still waiting (and, for the two people involved, disputed) on this pool. */
  payments: PaymentInfo[];
  /** The collector's pay handles (for the pay buttons). */
  collectorHandles: PayHandles;
  can: PoolPermissions;
  trip: TripSummary;
  /**
   * The collector can't open the trip anymore (they left the group, or a guest whose trip is
   * over without them): nobody can pay them until whoever manages the pool hands off collecting.
   * Only while money is still owed on the pool either way.
   */
  collectorAway?: boolean;
}

export interface PaymentPart {
  poolId: string;
  poolName: string;
  cents: number;
}

export interface PaymentInfo {
  id: string;
  kind: PaymentKind;
  /** Who sent the money. */
  payer: PersonLite;
  /** Who taps Received. */
  recipient: PersonLite;
  /** Whose share (or refund) it counts toward. */
  forPerson: PersonLite;
  cents: number;
  /** "Not received" shows only to the payer and the recipient; others see it as waiting. */
  status: PaymentStatus;
  app: PayApp | null;
  parts: PaymentPart[];
  createdAt: number;
  confirmedAt: number | null;
  /** An admin recorded it for the payer (cash at camp, say): it counted at once. */
  recordedBy?: PersonLite;
  /**
   * Waiting (or marked "Not received"), and the person paid can't open the trip anymore (they
   * left the group, or a guest whose trip is over without them), so nobody can confirm it.
   * A payment like that is the payer's to cancel (then they pay whoever collects now); a refund
   * like that counts once the collector says it was sent.
   */
  recipientAway?: boolean;
}

/** One pool's part of a debt between two people. */
export interface DebtLine {
  poolId: string;
  poolName: string;
  cents: number;
  payBy: string | null;
  /** A share or pledge owed to the collector, or a refund the collector owes back. */
  kind: 'share' | 'refund';
  /**
   * Share lines only: the part of cents that's money the person owing took in for the pool as an
   * earlier collector (PoolPerson.heldCents) and still has to pass on. The rest is their share.
   */
  heldCents?: number;
}

/** What the viewer owes one person (or one person owes them), net of payments waiting. */
export interface Debt {
  person: PersonLite;
  cents: number;
  lines: DebtLine[];
  /** When the viewer owes them: their pay handles. */
  payHandles: PayHandles;
  /**
   * A refund to someone who can't open the trip anymore (they left the group, or a guest whose
   * trip is over without them): nobody can confirm it, so it counts once it's sent.
   */
  countsWhenSent?: boolean;
  /**
   * A share owed to a collector who can't open the trip anymore: they can't be paid (nobody could
   * tap Received), so it waits until whoever manages the pool hands off collecting. It isn't on the
   * viewer's to-do count meanwhile.
   */
  collectorAway?: boolean;
}

export interface Deadline {
  poolId: string;
  poolName: string;
  /** pay: the viewer still has to pay by then. buy: the pool buys (pledges lock) then. */
  kind: 'pay' | 'buy';
  date: string;
  /** pay: what's left to pay; buy: the viewer's pledge (or 0 if they haven't joined). */
  cents: number;
  collector: PersonLite;
  joined: boolean;
}

export interface MyMoney {
  /** People the viewer owes (refunds they owe as a collector included), most first. */
  owe: Debt[];
  oweCents: number;
  /** People who owe the viewer. */
  owed: Debt[];
  owedCents: number;
  /** Payments waiting for the viewer to confirm. */
  toConfirm: PaymentInfo[];
  /** The viewer's own payments that are waiting or that the recipient didn't get. */
  sent: PaymentInfo[];
  /**
   * Payments someone else made toward the viewer's share that haven't counted yet (waiting, or
   * marked "Not received"), with recipientAway set on those nobody can confirm.
   */
  forMe: PaymentInfo[];
  comingUp: Deadline[];
}

export interface TripMoneyTotals {
  poolCount: number;
  totalCents: number;
  paidCents: number;
  waitingCents: number;
  /** Nobody owes anybody anything on this trip. */
  settled: boolean;
}

/** Money on another trip the viewer can see (debts stay on their trip). */
export interface ElsewhereMoney {
  trip: TripSummary;
  oweCents: number;
  owedCents: number;
  /** Payments on that trip waiting for the viewer to confirm. */
  toConfirm: number;
  /** The viewer's own payments on that trip that the person paid said didn't arrive. */
  toCheck: number;
  /**
   * The viewer's own payments on that trip waiting for someone who can't open it anymore, so
   * nobody can confirm them (see PaymentInfo.recipientAway): theirs to cancel.
   */
  stuck: number;
}

/** The Money tab for one trip (the current one unless another is asked for). */
export interface TripMoney {
  trip: TripSummary;
  pools: PoolSummary[];
  totals: TripMoneyTotals;
  me: MyMoney;
  /** Members can start pools on the current trip (and on any trip that isn't over). */
  canCreate: boolean;
  /** Admins export every pool, payment and change to CSV. */
  canExport: boolean;
  /** Other trips where the viewer owes, is owed, or has a payment to confirm, check or cancel. */
  elsewhere: ElsewhereMoney[];
}

/** The money card on Home and the Money tab's badge. */
export interface HomeMoney {
  tripId: string;
  poolCount: number;
  totalCents: number;
  oweCents: number;
  /** People the viewer owes, most first (up to 3, for the card's rows). */
  owe: Debt[];
  owePeople: number;
  owedCents: number;
  toConfirm: number;
  /**
   * The viewer's payments on the current trip that the person paid marked "Not received",
   * waiting for the viewer's answer (I did send it, or cancel it).
   */
  asked: number;
  /**
   * The viewer's payments on the current trip waiting for someone who can't open it anymore, so
   * nobody can confirm them (see PaymentInfo.recipientAway): theirs to cancel, then they
   * pay whoever collects now.
   */
  stuck: number;
  /** Nobody owes anybody anything on the current trip. */
  settled: boolean;
  /** The next pay-by or buy date that concerns the viewer. */
  next: Deadline | null;
  /**
   * The tab badge, on every trip: the people the viewer owes (except collectors who can't open
   * the trip anymore, who can't be paid until someone else collects), the payments waiting for
   * their confirmation, and their own payments marked "Not received" or waiting for someone who can't
   * open the trip anymore.
   */
  badge: number;
}

// ---- The change history ----

export type MoneyEventType =
  | 'pool_created'
  | 'pool_edited'
  | 'pool_bought'
  | 'final_changed'
  | 'collector_changed'
  | 'pool_deleted'
  | 'pool_restored'
  | 'pledged'
  | 'pledge_changed'
  | 'pledge_withdrawn'
  | 'opted_in'
  | 'opted_out'
  | 'amount_set'
  | 'paid'
  | 'confirmed'
  | 'disputed'
  | 'resent'
  | 'unconfirmed'
  | 'cancelled'
  | 'forgiven'
  | 'waived';

export type MoneyFilter = 'all' | 'pledges' | 'payments' | 'edits';

export const MONEY_FILTERS: Record<Exclude<MoneyFilter, 'all'>, readonly MoneyEventType[]> = {
  pledges: ['pledged', 'pledge_changed', 'pledge_withdrawn', 'opted_in', 'opted_out', 'amount_set'],
  payments: [
    'paid',
    'confirmed',
    'disputed',
    'resent',
    'unconfirmed',
    'cancelled',
    'forgiven',
    'waived',
  ],
  edits: [
    'pool_created',
    'pool_edited',
    'pool_bought',
    'final_changed',
    'collector_changed',
    'pool_deleted',
    'pool_restored',
  ],
};

/**
 * Event details, by type (all optional; cents are whole cents):
 * - pool_created: mode, goalCents (older entries may also have bought and receipt, from when a
 *   pool could start out bought)
 * - pool_edited: changes ({ field, from, to }[])
 * - pool_bought: cents (the final cost)
 * - final_changed, pledge_changed: from, to
 * - collector_changed: from, to (nicknames)
 * - pledged, pledge_withdrawn: cents
 * - opted_in: cents (the amount they set, if they set one)
 * - amount_set: from, to (an opt-in split's own amount; null for an even part of the rest)
 * - pledged, pledge_changed, pledge_withdrawn, opted_in, opted_out, amount_set: who (the person's
 *   nickname, when an admin did it for them)
 * - paid, confirmed, disputed, resent, unconfirmed, cancelled: cents (this pool's part), total
 *   (the whole payment, over every pool it covers), kind, payer, recipient, forName (nicknames;
 *   forName only when paying for someone else)
 *   - confirmed: reason ('no_access' when it counted without being confirmed: a refund to someone who
 *     can't see the trip anymore, logged by the collector who sent it)
 *   - resent: undo (true when the person paid took back their "Not received")
 *   - cancelled: reason ('pool_deleted' when deleting the pool cancelled it; 'no_access' when
 *     it was marked "Not received" and its payer can't open the trip anymore, so nobody could
 *     answer it: logged by the person paid)
 *   - unconfirmed: reason ('no_access' when what was undone had counted without being confirmed)
 *   - confirmed, cancelled: recorded (true when an admin recorded the payment, or undid one
 *     that was recorded: undoing one takes it away)
 *   - recipientId: the person paid's id (whose Received it is)
 * - forgiven, waived: cents, who (nickname)
 */
export interface MoneyEvent {
  id: string;
  at: number;
  actor: PersonLite | null;
  type: MoneyEventType;
  pool: { id: string; name: string } | null;
  paymentId: string | null;
  data: Record<string, unknown>;
  /** Seen only by the people involved (a "Not received" and its answer). */
  private: boolean;
  /** Deleted pools can be restored from their "deleted" entry, within 30 days. */
  canRestore: boolean;
}

export interface MoneyHistoryPage {
  trip: TripSummary;
  events: MoneyEvent[];
  /** Pass as `before` for older entries; null at the start. */
  nextBefore: number | null;
}

// ---- Amounts ----

const whole = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});
const exact = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
});

/** "$13.31", "$25.00"; with `short`, whole dollars drop the cents ("$25", "$1,076"). */
export function formatMoney(cents: number, opts: { short?: boolean } = {}): string {
  const c = Math.round(cents);
  if (opts.short && c % 100 === 0) return whole.format(c / 100);
  return exact.format(c / 100);
}

/** Reads what people type ("12", "12.5", "$1,076.00") as cents, or null if it isn't an amount. */
export function parseMoney(input: string): number | null {
  const s = input
    .trim()
    .replace(/^\$\s*/, '')
    .replace(/,/g, '');
  if (!/^\d{1,9}(\.\d{0,2})?$/.test(s) && !/^\.\d{1,2}$/.test(s)) return null;
  const [d = '0', c = ''] = s.split('.');
  return Number(d || '0') * 100 + Number(c.padEnd(2, '0') || '0');
}

/** "12.50" for an input box (no dollar sign or separators). */
export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2);
}

/**
 * Splits a total evenly, exact to the cent. The leftover cents go one each to the first people
 * in the list (callers list people in the order they RSVP'd).
 */
export function splitEven(totalCents: number, count: number): number[] {
  if (count <= 0) return [];
  const base = Math.floor(totalCents / count);
  const extra = totalCents - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

/**
 * An opt-in split: people who set their own amount pay it, and the rest of the total is split
 * evenly among the others (null amounts), the extra cents to the first of them. When nobody is
 * left to take the rest, or the amounts set come to more than the total, the amounts set are
 * scaled to fit the total instead (and anyone without one pays nothing).
 */
export function splitOptIn(totalCents: number, amounts: (number | null)[]): number[] {
  const fixed = amounts.reduce<number>((a, c) => a + (c ?? 0), 0);
  const blanks = amounts.filter((c) => c === null).length;
  if (blanks > 0 && fixed <= totalCents) {
    const rest = splitEven(totalCents - fixed, blanks);
    let k = 0;
    return amounts.map((c) => c ?? rest[k++]!);
  }
  return splitProportional(
    totalCents,
    amounts.map((c) => c ?? 0),
  );
}

/**
 * Splits a total in proportion to weights (pledges), exact to the cent: each gets the floor of
 * their exact part, and the leftover cents go to the largest remainders (earlier people first on
 * ties).
 */
export function splitProportional(totalCents: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const exactParts = weights.map((w) => (totalCents * w) / sum);
  const out = exactParts.map(Math.floor);
  let left = totalCents - out.reduce((a, b) => a + b, 0);
  const order = exactParts
    .map((e, i) => ({ i, r: e - Math.floor(e) }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i]! += 1;
    left--;
  }
  return out;
}

// ---- One pool's numbers ----

export interface PoolMathInput {
  mode: PoolMode;
  status: PoolStatus;
  goalCents: number;
  finalCents: number | null;
  collectorId: string;
  /**
   * Who shares the cost, in RSVP order (first answered first): everyone going (even split), the
   * people who opted in with any amount they set (opt-in: null for an even part of the rest), or
   * the people who pledged, with their pledges (pledge pools).
   */
  participants: { userId: string; pledgeCents?: number | null }[];
  /** Per person: confirmed payments for them less confirmed refunds to them. */
  paid: Record<string, number>;
  /** Per person: waiting payments for them, less waiting refunds to them. */
  waiting: Record<string, number>;
  /** Per person: what the collector forgave (all of it, even if it's more than applies now). */
  forgiven: Record<string, number>;
  /** Per person: refunds they let the collector keep (likewise). */
  waived: Record<string, number>;
  /**
   * Per person other than the current collector: the confirmed payments they received for this
   * pool as an earlier collector, less the confirmed refunds they sent from it. It's pool money
   * they still hold, so it's owed on to the current collector.
   */
  held?: Record<string, number>;
}

export interface PoolMathPerson {
  userId: string;
  pledgeCents: number | null;
  shareCents: number;
  /** What they've put in toward their own share (see PoolPerson.paidCents). */
  paidCents: number;
  /** Pool money they took in as an earlier collector and haven't passed on yet. */
  heldCents: number;
  waitingCents: number;
  /** What was forgiven, as far as it applies (it only ever lowers a debt). */
  forgivenCents: number;
  /** The refund they let the collector keep, as far as it applies (it only ever lowers a refund). */
  waivedCents: number;
  balanceCents: number;
  isCollector: boolean;
  isParticipant: boolean;
  state: ShareState;
}

export interface PoolMath {
  people: PoolMathPerson[];
  totals: PoolTotals;
}

/**
 * The shares and balances for one pool (requirements §6):
 * - Even splits share the final cost (or the goal until it's bought) exactly to the cent; the
 *   first to RSVP pay the extra cents. Opt-in splits do the same, except that anyone who set
 *   their own amount pays that (see splitOptIn).
 * - Pledge pools have no goal: each owes their pledge, and the pool's total is what everyone
 *   pledged (pledges lock once it's bought).
 * - The collector's own share counts as paid: they hold the money.
 * - Anyone who paid but has no share any more (stopped going, opted out, withdrew) is owed it back.
 * - Forgiving only lowers what someone owes, and "Keep it" only lowers a refund: if a share changes
 *   later, neither turns into money owed the other way (only the part that applies counts).
 * - After a hand-off, an earlier collector owes the current one the money they took in for the
 *   pool (less refunds they sent from it), on top of their own share. What they pay goes to their
 *   own share first, then to passing that money on. The pool's paid total counts only what has
 *   reached the current collector.
 */
export function poolMath(input: PoolMathInput): PoolMath {
  const parts = input.participants;
  let target: number;
  let shares: number[];
  let pledged: number;
  if (input.mode === 'pledge') {
    shares = parts.map((p) => Math.max(0, p.pledgeCents ?? 0));
    pledged = shares.reduce((a, b) => a + b, 0);
    target = pledged;
  } else {
    target =
      input.status === 'bought' && input.finalCents !== null ? input.finalCents : input.goalCents;
    shares =
      input.mode === 'optin'
        ? splitOptIn(
            target,
            parts.map((p) => p.pledgeCents ?? null),
          )
        : splitEven(target, parts.length);
    pledged = shares.reduce((a, b) => a + b, 0);
  }

  const held = input.held ?? {};
  const ids: string[] = parts.map((p) => p.userId);
  const seen = new Set(ids);
  for (const map of [input.paid, input.waiting, input.forgiven, input.waived, held]) {
    for (const [id, cents] of Object.entries(map)) {
      if (cents !== 0 && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }

  // What reached the current collector from each person (payments for them, less what they
  // hold as an earlier collector): the pool's paid total.
  let reached = 0;
  const people: PoolMathPerson[] = ids.map((userId, i) => {
    const isParticipant = i < parts.length;
    const share = isParticipant ? (shares[i] ?? 0) : 0;
    const isCollector = userId === input.collectorId;
    const pledgeCents =
      input.mode !== 'even' && isParticipant ? (parts[i]!.pledgeCents ?? null) : null;
    if (isCollector) {
      return {
        userId,
        pledgeCents,
        shareCents: share,
        paidCents: share,
        heldCents: 0,
        waitingCents: 0,
        forgivenCents: 0,
        waivedCents: 0,
        balanceCents: 0,
        isCollector,
        isParticipant,
        state: 'collector' as const,
      };
    }
    const holds = held[userId] ?? 0;
    const put = (input.paid[userId] ?? 0) - holds;
    reached += put;
    const waiting = input.waiting[userId] ?? 0;
    const raw = share - put;
    // Only the part that applies: a forgiveness lowers a debt, a kept refund lowers a refund.
    const forgiven = Math.min(input.forgiven[userId] ?? 0, Math.max(0, raw));
    const waived = Math.min(input.waived[userId] ?? 0, Math.max(0, -raw));
    const balance = raw - forgiven + waived;
    // Payments go to their own share first, then to passing on what they hold; a forgiveness
    // covers what's left.
    const unpassed = Math.min(Math.max(0, holds), Math.max(0, raw));
    const paid = put + unpassed;
    let state: ShareState;
    if (balance < 0) state = 'refund';
    else if (balance > 0) state = waiting >= balance ? 'waiting' : 'owes';
    else if (forgiven > 0) state = 'forgiven';
    else if (share === 0 && paid === 0) state = 'none';
    else state = 'paid';
    return {
      userId,
      pledgeCents,
      shareCents: share,
      paidCents: paid,
      heldCents: Math.max(0, Math.min(holds, balance)),
      waitingCents: waiting,
      forgivenCents: forgiven,
      waivedCents: waived,
      balanceCents: balance,
      isCollector,
      isParticipant,
      state,
    };
  });

  const payers = people.filter((p) => !p.isCollector && p.shareCents > 0);
  const collectorShare = people.find((p) => p.isCollector)?.shareCents ?? 0;
  return {
    people,
    totals: {
      targetCents: target,
      pledgedCents: pledged,
      paidCents: Math.max(0, collectorShare + reached),
      waitingCents: people.reduce((a, p) => a + Math.max(0, p.waitingCents), 0),
      peopleCount: people.filter((p) => p.shareCents > 0 || (p.pledgeCents ?? 0) > 0).length,
      paidCount: payers.filter((p) => p.balanceCents <= 0).length,
      payerCount: payers.length,
    },
  };
}

/** Left to pay on a balance once what's waiting to be confirmed is counted. */
export function toPay(balanceCents: number, waitingCents: number): number {
  return Math.max(0, balanceCents - Math.max(0, waitingCents));
}

/** Left to refund (a negative balance) once refunds waiting to be confirmed are counted. */
export function toRefund(balanceCents: number, waitingCents: number): number {
  return Math.max(0, -balanceCents - Math.max(0, -waitingCents));
}

/**
 * Spreads a payment over the pools it covers: the earliest pay-by date first (pools without one
 * last), then the oldest pool. Returns null when the amount is more than is owed.
 */
export function allocatePayment(
  cents: number,
  lines: { poolId: string; cents: number; payBy: string | null; createdAt: number }[],
): { poolId: string; cents: number }[] | null {
  const sorted = [...lines]
    .filter((l) => l.cents > 0)
    .sort(
      (a, b) =>
        (a.payBy ?? '9999-99-99').localeCompare(b.payBy ?? '9999-99-99') ||
        a.createdAt - b.createdAt ||
        a.poolId.localeCompare(b.poolId),
    );
  const out: { poolId: string; cents: number }[] = [];
  let left = cents;
  for (const l of sorted) {
    if (left <= 0) break;
    const take = Math.min(left, l.cents);
    out.push({ poolId: l.poolId, cents: take });
    left -= take;
  }
  return left > 0 ? null : out;
}

// ---- Pay buttons ----

export interface PayLink {
  app: PayApp;
  label: string;
  /** What people see: "@bigmike", "$BigMikeA", or a partly hidden phone number or email. */
  shown: string;
  /** What Copy puts on the clipboard. */
  copy: string;
  /** Opens the app with the amount filled in, where it can; null for Zelle and Apple Cash. */
  url: string | null;
  /** Whether the link fills in the amount. */
  prefilled: boolean;
}

/** True for an email address (text on both sides of '@' and a dot in the domain). */
function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/**
 * Strips leading symbols and pasted profile URLs from a payment handle so links and display stay
 * accurate even when someone pastes a full Venmo, Cash App or PayPal.Me link (or a PayPal @handle).
 */
export function normalizePayHandle(app: PayApp, raw: string): string {
  let v = raw.trim();
  if (!v) return '';
  if (app === 'venmo') {
    v = v.replace(/^https?:\/\/(?:www\.|account\.)?venmo\.com\/(?:u\/)?/i, '');
    v = v.replace(/^(?:www\.|account\.)?venmo\.com\/(?:u\/)?/i, '');
    v = v.split(/[/?#]/)[0] ?? '';
    return v.replace(/^@+/, '').trim();
  }
  if (app === 'cashapp') {
    v = v.replace(/^https?:\/\/(?:www\.)?cash\.app\//i, '');
    v = v.replace(/^(?:www\.)?cash\.app\//i, '');
    v = v.split(/[/?#]/)[0] ?? '';
    return v.replace(/^\$+/, '').trim();
  }
  if (app === 'paypal') {
    if (isEmail(v)) return v;
    v = v.replace(/^https?:\/\/(?:www\.)?(?:paypal\.me|paypal\.com\/paypalme)\//i, '');
    v = v.replace(/^(?:www\.)?(?:paypal\.me|paypal\.com\/paypalme)\//i, '');
    v = v.split(/[/?#]/)[0] ?? '';
    return v.replace(/^@+/, '').trim();
  }
  return v;
}

/** Zelle and Apple Cash handles are phone numbers or emails: shown partly hidden. */
export function maskHandle(app: PayApp, value: string): string {
  const h = normalizePayHandle(app, value);
  if (app === 'venmo') return `@${h}`;
  if (app === 'cashapp') return `$${h}`;
  if (app === 'paypal') return isEmail(h) ? maskEmail(h) : `paypal.me/${h}`;
  if (isEmail(h) || h.includes('@')) return maskEmail(h);
  const digits = h.replace(/\D/g, '');
  if (digits.length === 10) return `(${digits.slice(0, 3)}) •••-${digits.slice(-4)}`;
  if (digits.length === 11 && digits.startsWith('1')) {
    return `(${digits.slice(1, 4)}) •••-${digits.slice(-4)}`;
  }
  return digits.length >= 4 ? `•••-${digits.slice(-4)}` : '•••';
}

function maskEmail(value: string): string {
  const at = value.indexOf('@');
  return at > 0 ? `${value[0]}•••${value.slice(at)}` : '•••';
}

const PAY_LINK_ORDER: readonly PayApp[] = ['venmo', 'cashapp', 'paypal', 'zelle', 'applecash'];

/**
 * Pay buttons for the apps the collector has set up (requirements §6): Venmo, Cash App and
 * PayPal.Me open with the amount filled in; PayPal emails, Zelle and Apple Cash are copy-only.
 */
export function payLinks(handles: PayHandles, cents: number, note: string): PayLink[] {
  const amount = (cents / 100).toFixed(2);
  const out: PayLink[] = [];
  for (const app of PAY_LINK_ORDER) {
    const raw = handles[app];
    if (!raw) continue;
    const h = normalizePayHandle(app, raw);
    if (!h) continue;
    let url: string | null = null;
    if (app === 'venmo') {
      url = `https://venmo.com/${encodeURIComponent(h)}?txn=pay&amount=${amount}&note=${encodeURIComponent(note)}`;
    } else if (app === 'cashapp') {
      url = `https://cash.app/$${encodeURIComponent(h)}/${amount}`;
    } else if (app === 'paypal' && !isEmail(h)) {
      url = `https://paypal.me/${encodeURIComponent(h)}/${amount}USD`;
    }
    out.push({
      app,
      label: PAY_APP_LABELS[app],
      shown: maskHandle(app, h),
      copy: app === 'venmo' ? `@${h}` : app === 'cashapp' ? `$${h}` : h,
      url,
      prefilled: url !== null,
    });
  }
  return out;
}

// ---- Words ----

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const possessive = (name: string) => (name.endsWith('s') ? `${name}’` : `${name}’s`);

/**
 * A history entry in words, without the actor's name first when `withActor` is false. Never uses
 * he/she: the app stores no pronouns ("Chef says they paid Big Mike $13.31").
 */
export function moneyEventText(e: Pick<MoneyEvent, 'type' | 'data' | 'actor'>): string {
  const who = e.actor?.nickname ?? 'Someone';
  const d = e.data;
  const cents = num(d.cents);
  const m = (c: number) => formatMoney(c, { short: true });
  const refund = d.kind === 'refund' ? ' refund' : '';
  // An admin pledging or opting in for someone else.
  const forWhom = typeof d.who === 'string' && d.who ? ` for ${d.who}` : '';
  switch (e.type) {
    case 'pool_created':
      return `${
        d.bought
          ? `${who} added a ${m(num(d.goalCents))} expense`
          : `${who} started the pool · ${POOL_MODE_LABELS[(d.mode as PoolMode) ?? 'pledge'] ?? ''}${d.mode === 'pledge' ? '' : `, ${m(num(d.goalCents))} goal`}`
      }${d.receipt === true ? ' · receipt attached' : ''}`;
    case 'pool_edited': {
      const changes = Array.isArray(d.changes)
        ? (d.changes as { field: string; from: string; to: string }[])
        : [];
      const goal = changes.find((c) => c.field === 'Goal');
      if (changes.length === 1 && goal) {
        const up = (parseMoney(goal.to) ?? 0) >= (parseMoney(goal.from) ?? 0);
        return `${who} ${up ? 'raised' : 'lowered'} the goal ${goal.from} → ${goal.to}`;
      }
      const fields = changes.map((c) => c.field.toLowerCase());
      return `${who} edited the ${fields.length ? fields.join(', ') : 'pool'}`;
    }
    case 'pool_bought':
      return `${who} marked it bought for ${m(cents)}`;
    case 'final_changed':
      return `${who} changed the final cost ${m(num(d.from))} → ${m(num(d.to))}`;
    case 'collector_changed':
      return `${who} handed collecting to ${str(d.to, 'someone else')}`;
    case 'pool_deleted':
      return `${who} deleted the pool`;
    case 'pool_restored':
      return `${who} restored the pool`;
    case 'pledged':
      return `${who} pledged ${m(cents)}${forWhom}`;
    case 'pledge_changed':
      return `${who} changed ${forWhom ? `${possessive(str(d.who))} pledge` : 'a pledge'} ${m(num(d.from))} → ${m(num(d.to))}`;
    case 'pledge_withdrawn':
      return forWhom
        ? `${who} withdrew ${possessive(str(d.who))} ${m(cents)} pledge`
        : `${who} withdrew a ${m(cents)} pledge`;
    case 'opted_in':
      return `${who} opted ${forWhom ? `${str(d.who)} ` : ''}in${cents ? ` · ${m(cents)}` : ''}`;
    case 'opted_out':
      return `${who} opted ${forWhom ? `${str(d.who)} ` : ''}out`;
    case 'amount_set': {
      const part = (v: unknown) => (typeof v === 'number' ? m(v) : 'an even part');
      return `${who} changed ${forWhom ? possessive(str(d.who)) : 'their'} amount ${part(d.from)} → ${part(d.to)}`;
    }
    case 'paid': {
      const forName = str(d.forName);
      if (d.kind === 'refund')
        return `${who} says they sent ${str(d.recipient, 'someone')} a ${m(cents)} refund`;
      return forName
        ? `${who} says they paid ${str(d.recipient, 'the collector')} ${m(cents)} for ${forName}`
        : `${who} says they paid ${str(d.recipient, 'the collector')} ${m(cents)}`;
    }
    case 'confirmed': {
      if (d.recorded === true) {
        return `${who} recorded ${possessive(str(d.payer, 'someone'))} ${m(cents)} payment to ${str(d.recipient, 'the collector')}`;
      }
      if (d.reason === 'no_access') {
        // Nobody tapped Received: the person paid can't open the trip anymore.
        const to = str(d.recipient, 'They');
        return `${possessive(str(d.payer, who))} ${m(cents)}${refund || ' payment'} to ${to} counts without being confirmed · ${to} can’t see this trip anymore`;
      }
      return d.kind === 'refund'
        ? `${who} confirmed a ${m(cents)} refund from ${str(d.payer, 'the collector')}`
        : `${who} confirmed ${possessive(str(d.payer, 'a'))} ${m(cents)}`;
    }
    case 'disputed':
      return `${who} didn’t get ${possessive(str(d.payer, 'a'))} ${m(cents)} · asked them to check`;
    case 'resent':
      // The person paid taking back their "Not received" isn't them saying it was sent.
      return d.undo === true
        ? `${who} took back “Not received” on ${possessive(str(d.payer, 'someone'))} ${m(cents)}${refund}`
        : `${who} says the ${m(cents)} was sent`;
    case 'unconfirmed':
      return d.reason === 'no_access'
        ? `${who} undid ${possessive(str(d.payer, 'someone'))} ${m(cents)}${refund || ' payment'} that counted without being confirmed`
        : `${who} undid Received on ${possessive(str(d.payer, 'a'))} ${m(cents)}`;
    case 'cancelled':
      if (d.reason === 'no_access') {
        // Marked "Not received", and the payer can't open the trip to answer it.
        const from = str(d.payer, 'Someone');
        return `${possessive(from)} ${m(cents)}${refund || ' payment'} was cancelled · ${str(d.payer, 'They')} can’t see this trip anymore`;
      }
      if (d.recorded === true) {
        return `${who} undid the ${m(cents)} payment recorded for ${str(d.payer, 'someone')}`;
      }
      return d.reason === 'pool_deleted'
        ? `${possessive(str(d.payer, 'Someone'))} ${m(cents)}${refund || ' payment'} was cancelled when ${who} deleted the pool`
        : `${who} cancelled a ${m(cents)} payment`;
    case 'forgiven':
      return `${who} forgave ${m(cents)} of ${possessive(str(d.who, 'someone'))} share`;
    case 'waived':
      return `${who} let ${str(d.who, 'the collector')} keep a ${m(cents)} refund`;
    default:
      return `${who} made a change`;
  }
}

// ---- Checks (the server's schemas are built from these) ----

function oneLine(label: string, max: number) {
  return (input: string): Checked => {
    const s = cleanLine(input);
    if (!s) return { ok: false, error: `Enter a ${label}.` };
    if (charCount(s) > max)
      return { ok: false, error: `Keep the ${label} under ${max + 1} characters.` };
    if (FORBIDDEN_CHARS.test(s))
      return { ok: false, error: `The ${label} has characters we can't use.` };
    return { ok: true, value: s };
  };
}

function paragraph(label: string, max: number, required: boolean) {
  return (input: string): Checked => {
    const s = input
      .normalize('NFC')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((l) => l.replace(/[^\S\n]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (required && !s) return { ok: false, error: `Write a ${label} first.` };
    if (charCount(s) > max)
      return { ok: false, error: `Keep the ${label} under ${max + 1} characters.` };
    if (FORBIDDEN_CHARS.test(s.replace(/\n/g, ' ')))
      return { ok: false, error: `The ${label} has characters we can't use.` };
    return { ok: true, value: s };
  };
}

export const checkPoolName = oneLine('pool name', POOL_NAME_MAX);
export const checkItemName = oneLine('item name', POOL_ITEM_NAME_MAX);
export const checkPoolNotes = paragraph('note', POOL_NOTES_MAX, false);
export const checkComment = paragraph('comment', POOL_COMMENT_MAX, true);

// Node and every browser have URL; shared code is built without either's type definitions.
declare const URL: new (input: string) => {
  protocol: string;
  hostname: string;
  toString(): string;
};

/**
 * Store and product links: http or https only, at most 500 characters as stored. The link is
 * stored written out in full (https:// added, accents and spaces encoded, which can make it
 * several times longer than what was typed), so that's what the limit applies to.
 */
export function checkLink(input: string): Checked {
  const s = input.trim();
  if (!s) return { ok: true, value: '' };
  if (s.length > POOL_LINK_MAX) return { ok: false, error: 'That link is too long.' };
  let url: InstanceType<typeof URL>;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
  } catch {
    return { ok: false, error: 'That doesn’t look like a link.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    return { ok: false, error: 'Links must start with https://.' };
  if (!url.hostname.includes('.')) return { ok: false, error: 'That doesn’t look like a link.' };
  const value = url.toString();
  if (value.length > POOL_LINK_MAX) return { ok: false, error: 'That link is too long.' };
  return { ok: true, value };
}

/** Amounts people type: more than nothing, at most $100,000. */
export function checkAmount(
  input: string,
  label = 'amount',
): { ok: true; cents: number } | { ok: false; error: string } {
  const cents = parseMoney(input);
  if (cents === null)
    return { ok: false, error: `Enter the ${label} in dollars, like 25 or 13.50.` };
  if (cents < 1) return { ok: false, error: `The ${label} has to be more than $0.` };
  if (cents > MONEY_MAX_CENTS) return { ok: false, error: `The ${label} can be up to $100,000.` };
  return { ok: true, cents };
}

/** CSV cells: quoted, and a leading = + - @ (or tab/return) defused so spreadsheets don't run it. */
export function csvCell(value: string | number | null | undefined): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}
