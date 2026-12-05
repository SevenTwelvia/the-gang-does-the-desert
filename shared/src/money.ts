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
/** Collectors hear about payments still waiting for their Got it after this many days. */
export const CONFIRM_NUDGE_DAYS = 3;

// ---- Kinds and states ----

/** How people chip in: pledge any amount, an even split among everyone going, or an opt-in split. */
export type PoolMode = 'pledge' | 'even' | 'optin';
/** Open until the collector marks it bought (an "already bought" pool starts bought). */
export type PoolStatus = 'open' | 'bought';

export const POOL_MODE_LABELS: Record<PoolMode, string> = {
  pledge: 'Pledge any amount',
  even: 'Even split',
  optin: 'Opt-in split',
};

export type PaymentKind = 'pay' | 'refund';
/** Waiting for Got it, confirmed, "Didn't get it" (only the two people see that), or cancelled. */
export type PaymentStatus = 'waiting' | 'confirmed' | 'disputed' | 'cancelled';

/**
 * Where someone stands in a pool:
 * collector (their own share counts as paid), owes, waiting (all of what they owe is waiting for
 * Got it), paid, refund (they paid more than their share now is), forgiven, or none (pledged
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
  /** Pledge pools: what they pledged (null if they haven't, or withdrew). */
  pledgeCents: number | null;
  /** What they're expected to pay, after any recalculation. */
  shareCents: number;
  /** Confirmed payments for them, less refunds they've confirmed. */
  paidCents: number;
  /** Payments for them waiting for Got it (refunds to them: negative). */
  waitingCents: number;
  /** Forgiven by the collector. */
  forgivenCents: number;
  /** Refund they let the collector keep. */
  waivedCents: number;
  /** share − paid − forgiven + waived: above 0 they owe the collector, below 0 they're owed a refund. */
  balanceCents: number;
  isCollector: boolean;
  state: ShareState;
}

export interface PoolTotals {
  /** The final cost once bought, otherwise the goal. */
  targetCents: number;
  /** Pledge pools: everything pledged. Splits: the sum of the shares. */
  pledgedCents: number;
  /** Confirmed payments (net of refunds), plus the collector's own share. */
  paidCents: number;
  waitingCents: number;
  /** People with a share (or a pledge), the collector included. */
  peopleCount: number;
  /** Of those who aren't the collector: how many have paid (or been forgiven) in full. */
  paidCount: number;
  /** People other than the collector with a share. */
  payerCount: number;
  /** Bought pledge pools whose pledges fall short of the final cost: the collector covers this. */
  shortCents: number;
}

/** What the viewer has to do with one pool. */
export interface MyPoolState {
  /** Pledged (pledge pools), opted in (opt-in), going (even split), or has a balance. */
  inPool: boolean;
  pledgeCents: number | null;
  shareCents: number;
  balanceCents: number;
  waitingCents: number;
  /** Left to pay: the balance less what's waiting. 0 if nothing (or a refund is owed). */
  toPayCents: number;
  state: ShareState;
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
  /** Payments for this pool waiting for the viewer's Got it (when they collect). */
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
  /** Creator, collector, the trip's organizers and admins: edit, mark bought, hand off, delete. */
  manage: boolean;
  /** People going can pledge (pledge pools) or opt in (opt-in pools) until it's bought. */
  join: boolean;
  /** Only the collector forgives. */
  forgive: boolean;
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
  /** Who taps Got it. */
  recipient: PersonLite;
  /** Whose share (or refund) it counts toward. */
  forPerson: PersonLite;
  cents: number;
  /** "Didn't get it" shows only to the payer and the recipient; others see it as waiting. */
  status: PaymentStatus;
  app: PayApp | null;
  parts: PaymentPart[];
  createdAt: number;
  confirmedAt: number | null;
}

/** One pool's part of a debt between two people. */
export interface DebtLine {
  poolId: string;
  poolName: string;
  cents: number;
  payBy: string | null;
  /** A share or pledge owed to the collector, or a refund the collector owes back. */
  kind: 'share' | 'refund';
}

/** What the viewer owes one person (or one person owes them), net of payments waiting. */
export interface Debt {
  person: PersonLite;
  cents: number;
  lines: DebtLine[];
  /** When the viewer owes them: their pay handles. */
  payHandles: PayHandles;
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
  /** Payments waiting for the viewer's Got it. */
  toConfirm: PaymentInfo[];
  /** The viewer's own payments that are waiting or that the recipient didn't get. */
  sent: PaymentInfo[];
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
  /** Other trips where the viewer owes or is owed. */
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
  /** Nobody owes anybody anything on the current trip. */
  settled: boolean;
  /** The next pay-by or buy date that concerns the viewer. */
  next: Deadline | null;
  /** The tab badge: people the viewer owes plus payments to confirm, on every trip. */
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
  pledges: ['pledged', 'pledge_changed', 'pledge_withdrawn', 'opted_in', 'opted_out'],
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
 * - pool_created: mode, bought (boolean), goalCents
 * - pool_edited: changes ({ field, from, to }[])
 * - pool_bought: cents (the final cost)
 * - final_changed, pledge_changed: from, to
 * - collector_changed: from, to (nicknames)
 * - pledged, pledge_withdrawn: cents
 * - paid, confirmed, disputed, resent, unconfirmed, cancelled: cents, kind, payer, recipient,
 *   forName (nicknames; forName only when paying for someone else)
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
  /** Seen only by the people involved (a "Didn't get it" and its answer). */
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
   * people who opted in (opt-in), or the people who pledged, with their pledges (pledge pools).
   */
  participants: { userId: string; pledgeCents?: number }[];
  /** Per person: confirmed payments for them less confirmed refunds to them. */
  paid: Record<string, number>;
  /** Per person: waiting payments for them, less waiting refunds to them. */
  waiting: Record<string, number>;
  forgiven: Record<string, number>;
  waived: Record<string, number>;
}

export interface PoolMathPerson {
  userId: string;
  pledgeCents: number | null;
  shareCents: number;
  paidCents: number;
  waitingCents: number;
  forgivenCents: number;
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
 * - Even and opt-in splits share the final cost (or the goal until it's bought) exactly to the
 *   cent; the first to RSVP pay the extra cents.
 * - Pledge pools: each owes their pledge. Once bought, if pledges add up to more than the final
 *   cost, each share shrinks in proportion to the pledge (overpayers are owed a refund); if they
 *   fall short, each pays their pledge and the collector covers the rest.
 * - The collector's own share counts as paid: they hold the money.
 * - Anyone who paid but has no share any more (stopped going, opted out, withdrew) is owed it back.
 */
export function poolMath(input: PoolMathInput): PoolMath {
  const target =
    input.status === 'bought' && input.finalCents !== null ? input.finalCents : input.goalCents;
  const parts = input.participants;
  let shares: number[];
  let pledged: number;
  let short = 0;
  if (input.mode === 'pledge') {
    const pledges = parts.map((p) => Math.max(0, p.pledgeCents ?? 0));
    pledged = pledges.reduce((a, b) => a + b, 0);
    if (input.status === 'bought' && pledged > target) shares = splitProportional(target, pledges);
    else shares = pledges;
    if (input.status === 'bought' && pledged < target) short = target - pledged;
  } else {
    shares = splitEven(target, parts.length);
    pledged = shares.reduce((a, b) => a + b, 0);
  }

  const ids: string[] = parts.map((p) => p.userId);
  const seen = new Set(ids);
  for (const map of [input.paid, input.waiting, input.forgiven, input.waived]) {
    for (const [id, cents] of Object.entries(map)) {
      if (cents !== 0 && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }

  const people: PoolMathPerson[] = ids.map((userId, i) => {
    const isParticipant = i < parts.length;
    const share = isParticipant ? (shares[i] ?? 0) : 0;
    const isCollector = userId === input.collectorId;
    const pledgeCents =
      input.mode === 'pledge' && isParticipant ? (parts[i]!.pledgeCents ?? null) : null;
    if (isCollector) {
      return {
        userId,
        pledgeCents,
        shareCents: share,
        paidCents: share,
        waitingCents: 0,
        forgivenCents: 0,
        waivedCents: 0,
        balanceCents: 0,
        isCollector,
        isParticipant,
        state: 'collector' as const,
      };
    }
    const paid = input.paid[userId] ?? 0;
    const waiting = input.waiting[userId] ?? 0;
    const forgiven = input.forgiven[userId] ?? 0;
    const waived = input.waived[userId] ?? 0;
    const balance = share - paid - forgiven + waived;
    let state: ShareState;
    if (balance < 0) state = 'refund';
    else if (balance > 0) state = waiting >= balance ? 'waiting' : 'owes';
    else if (share === 0 && paid === 0) state = 'none';
    else if (forgiven > 0 && paid < share) state = 'forgiven';
    else state = 'paid';
    return {
      userId,
      pledgeCents,
      shareCents: share,
      paidCents: paid,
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
      paidCents:
        collectorShare + people.filter((p) => !p.isCollector).reduce((a, p) => a + p.paidCents, 0),
      waitingCents: people.reduce((a, p) => a + Math.max(0, p.waitingCents), 0),
      peopleCount: people.filter((p) => p.shareCents > 0 || (p.pledgeCents ?? 0) > 0).length,
      paidCount: payers.filter((p) => p.balanceCents <= 0).length,
      payerCount: payers.length,
      shortCents: short,
    },
  };
}

/** Left to pay on a balance once what's waiting for Got it is counted. */
export function toPay(balanceCents: number, waitingCents: number): number {
  return Math.max(0, balanceCents - Math.max(0, waitingCents));
}

/** Left to refund (a negative balance) once refunds waiting for Got it are counted. */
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

/** Zelle and Apple Cash handles are phone numbers or emails: shown partly hidden. */
export function maskHandle(app: PayApp, value: string): string {
  if (app === 'venmo') return `@${value}`;
  if (app === 'cashapp') return `$${value}`;
  if (app === 'paypal') return value.includes('@') ? maskEmail(value) : `paypal.me/${value}`;
  if (value.includes('@')) return maskEmail(value);
  const digits = value.replace(/\D/g, '');
  if (digits.length === 10) return `(${digits.slice(0, 3)}) •••-${digits.slice(-4)}`;
  return digits.length >= 4 ? `•••-${digits.slice(-4)}` : '•••';
}

function maskEmail(value: string): string {
  const at = value.indexOf('@');
  return at > 0 ? `${value[0]}•••${value.slice(at)}` : '•••';
}

const PAY_LINK_ORDER: readonly PayApp[] = ['venmo', 'cashapp', 'paypal', 'zelle', 'applecash'];

/**
 * Pay buttons for the apps the collector has set up (requirements §6): Venmo, Cash App and
 * PayPal open with the amount filled in; Zelle and Apple Cash are copy-only.
 */
export function payLinks(handles: PayHandles, cents: number, note: string): PayLink[] {
  const amount = (cents / 100).toFixed(2);
  const out: PayLink[] = [];
  for (const app of PAY_LINK_ORDER) {
    const h = handles[app]?.trim();
    if (!h) continue;
    let url: string | null = null;
    if (app === 'venmo') {
      url = `https://venmo.com/${encodeURIComponent(h)}?txn=pay&amount=${amount}&note=${encodeURIComponent(note)}`;
    } else if (app === 'cashapp') {
      url = `https://cash.app/$${encodeURIComponent(h)}/${amount}`;
    } else if (app === 'paypal' && !h.includes('@')) {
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
  switch (e.type) {
    case 'pool_created':
      return d.bought
        ? `${who} added a ${m(num(d.goalCents))} expense`
        : `${who} started the pool · ${POOL_MODE_LABELS[(d.mode as PoolMode) ?? 'pledge'] ?? ''}, ${m(num(d.goalCents))} goal`;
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
      return `${who} pledged ${m(cents)}`;
    case 'pledge_changed':
      return `${who} changed a pledge ${m(num(d.from))} → ${m(num(d.to))}`;
    case 'pledge_withdrawn':
      return `${who} withdrew a ${m(cents)} pledge`;
    case 'opted_in':
      return `${who} opted in`;
    case 'opted_out':
      return `${who} opted out`;
    case 'paid': {
      const forName = str(d.forName);
      if (d.kind === 'refund')
        return `${who} says they sent ${str(d.recipient, 'someone')} a ${m(cents)} refund`;
      return forName
        ? `${who} says they paid ${str(d.recipient, 'the collector')} ${m(cents)} for ${forName}`
        : `${who} says they paid ${str(d.recipient, 'the collector')} ${m(cents)}`;
    }
    case 'confirmed':
      return d.kind === 'refund'
        ? `${who} confirmed a ${m(cents)} refund from ${str(d.payer, 'the collector')}`
        : `${who} confirmed ${possessive(str(d.payer, 'a'))} ${m(cents)}`;
    case 'disputed':
      return `${who} didn’t get ${possessive(str(d.payer, 'a'))} ${m(cents)} · asked them to check`;
    case 'resent':
      return `${who} says the ${m(cents)} was sent`;
    case 'unconfirmed':
      return `${who} undid Got it on ${possessive(str(d.payer, 'a'))} ${m(cents)}`;
    case 'cancelled':
      return `${who} cancelled a ${m(cents)} payment`;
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

/** Store and product links: http or https only. */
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
  return { ok: true, value: url.toString() };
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
