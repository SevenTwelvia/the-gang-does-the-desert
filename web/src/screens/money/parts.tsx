import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  MONEY_MAX_CENTS,
  POOL_MODE_LABELS,
  dayLabel,
  daysBetween,
  formatMoney,
  monthDay,
  parseMoney,
  toPay,
  toRefund,
  todayIn,
  type Debt,
  type DebtLine,
  type Deadline,
  type ElsewhereMoney,
  type PayHandles,
  type PaymentInfo,
  type PersonLite,
  type PoolComment,
  type PoolDetail,
  type PoolPerson,
  type PoolSummary,
  type TripSummary,
} from '@dg/shared/client';
import {
  CalendarClock,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Hourglass,
  Minus,
  PiggyBank,
  Plus,
  ShoppingCart,
  TriangleExclamationPoint,
} from 'lucide-react';
import { api, errorMessage, isApiError } from '../../api/client';
import { keys, moneyChanged } from '../../api/queries';
import { Avatar } from '../../components/art';
import { Banner, Button, FormError, Spinner, cx } from '../../components/ui';
import { plural, tripLabel } from '../../lib/format';
import { useMe, useNow, useToast } from '../../session';
import type { UndoableConfirm } from './history';
import { cantConfirm, didntArrive, heldWords } from './words';

// ---- Amounts, trips and links ----

/** "$13.31", "$25.00". */
export const money = (cents: number) => formatMoney(cents);
/** "$25", "$13.31": whole dollars drop the cents. */
export const shortMoney = (cents: number) => formatMoney(cents, { short: true });

const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

/** A moment's date at camp, "Jan 17" (with the year when it isn't this year), to sit beside campTime. */
export function campDay(ms: number, timeZone: string, now: number): string {
  const date = todayIn(timeZone, ms);
  return date.slice(0, 4) === todayIn(timeZone, now).slice(0, 4)
    ? monthDay(date)
    : `${monthDay(date)}, ${date.slice(0, 4)}`;
}

/** "2028 · Golden Hour" */
export { tripLabel };

/** The trip asked for in the address (?trip=), when a screen shows another trip's money. */
export function useTripParam(): string | undefined {
  const [params] = useSearchParams();
  return params.get('trip') || undefined;
}

/** Adds ?trip= to a Money link when the screen is about a trip other than the current one. */
export function withTrip(path: string, tripId: string | null | undefined): string {
  if (!tripId) return path;
  return `${path}${path.includes('?') ? '&' : '?'}trip=${encodeURIComponent(tripId)}`;
}

/** What people type in an amount box: "25" for whole dollars, "13.31" otherwise. */
export function amountText(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

/** "today", "tomorrow", "in 3 days", "2 days ago", for a camp-time date. */
export function daysAway(date: string, today: string): { text: string; late: boolean } {
  const n = daysBetween(today, date);
  if (n === 0) return { text: 'today', late: false };
  if (n === 1) return { text: 'tomorrow', late: false };
  if (n > 1) return { text: `in ${n} days`, late: false };
  return { text: n === -1 ? 'yesterday' : `${-n} days ago`, late: true };
}

/** "Firewood $25 + Camp kitchen run $13.31" ("$25.00" when exact). */
export function linesText(
  lines: Pick<DebtLine, 'poolName' | 'cents'>[],
  opts: { exact?: boolean } = {},
): string {
  const m = opts.exact ? money : shortMoney;
  return lines.map((l) => `${l.poolName} ${m(l.cents)}`).join(' + ');
}

/**
 * What one pool's line of a debt is: "your pledge", "your share", "opt-in, you’re in", "refund",
 * or, after a hand-off, "your share + $30.00 you collected" when part of it is money the viewer
 * took in for the pool as its earlier collector.
 */
export function lineKind(
  line: Pick<DebtLine, 'poolId' | 'kind' | 'cents' | 'heldCents'>,
  pools?: Map<string, PoolSummary>,
) {
  if (line.kind === 'refund') return 'refund';
  const mode = pools?.get(line.poolId)?.mode;
  const held = heldWords(line, mode === 'pledge' ? 'your pledge' : 'your share');
  if (held) return held;
  if (mode === 'pledge') return 'your pledge';
  if (mode === 'optin') return 'opt-in, you’re in';
  return 'your share';
}

/** Pool names a payment covers: "Firewood + Camp kitchen run". */
export const partsText = (p: PaymentInfo) => p.parts.map((x) => x.poolName).join(' + ');

// ---- Debts, split by what kind of money it is ----

/** What the viewer owes one person (or is owed), all shares or all refunds. */
export interface DebtGroup {
  person: PersonLite;
  /** share: a share or pledge for the collector; refund: a collector paying back extra. */
  kind: DebtLine['kind'];
  cents: number;
  lines: DebtLine[];
  payHandles: PayHandles;
  /** A refund to someone who can't open the trip anymore: it counts once it's sent. */
  countsWhenSent?: boolean;
  /** A share owed to a collector who can't open the trip anymore: it waits for a new one. */
  collectorAway?: boolean;
}

/**
 * Debts come grouped by person; a share and a refund between the same two people are separate
 * payments, so they're separate rows (there's no netting, requirements §6).
 */
export function splitDebts(debts: Debt[]): DebtGroup[] {
  const out: DebtGroup[] = [];
  for (const d of debts) {
    for (const kind of ['share', 'refund'] as const) {
      const lines = d.lines.filter((l) => l.kind === kind && l.cents > 0);
      if (!lines.length) continue;
      out.push({
        person: d.person,
        kind,
        lines,
        cents: sum(lines.map((l) => l.cents)),
        payHandles: d.payHandles,
        ...(kind === 'refund' && d.countsWhenSent ? { countsWhenSent: true } : {}),
        ...(kind === 'share' && d.collectorAway ? { collectorAway: true } : {}),
      });
    }
  }
  return out;
}

/**
 * Another trip's row at the bottom of My to-do: "You owe $21.00 · 2 payments to confirm", "A
 * payment didn’t arrive" when one of the viewer's own payments there is waiting for their answer,
 * or "A payment can’t be confirmed" when nobody can confirm one (theirs to cancel).
 */
export function elsewhereText(
  e: Pick<ElsewhereMoney, 'oweCents' | 'owedCents' | 'toConfirm' | 'toCheck' | 'stuck'>,
): string {
  return [
    e.oweCents ? `you owe ${money(e.oweCents)}` : null,
    e.owedCents ? `you’re owed ${money(e.owedCents)}` : null,
    e.toConfirm ? `${plural(e.toConfirm, 'payment')} to confirm` : null,
    e.toCheck ? didntArrive(e.toCheck).toLowerCase() : null,
    e.stuck ? cantConfirm(e.stuck).toLowerCase() : null,
  ]
    .filter(Boolean)
    .join(' · ')
    .replace(/^./, (c) => c.toUpperCase());
}

// ---- One pool's page ----

/**
 * How a split shares out: "$13.31 each, split 14 ways · 6 pay $13.32 so it adds up", or
 * "$60.00 · 1 person so far" while only one person has a share.
 */
export function splitText(pool: {
  people: { shareCents: number; pledgeCents: number | null }[];
}): string | null {
  const shares = pool.people.filter((p) => p.shareCents > 0).map((p) => p.shareCents);
  if (!shares.length) return null;
  const n = shares.length;
  // An opt-in split where some set their own amount: the shares differ on purpose.
  const own = pool.people.filter((p) => p.pledgeCents !== null).length;
  if (own > 0) {
    return `Split ${plural(n, 'way')} · ${own} ${own === 1 ? 'person set their' : 'people set their'} own amount`;
  }
  if (n === 1) return `${money(shares[0]!)} · 1 person so far`;
  const low = Math.min(...shares);
  const high = Math.max(...shares);
  const extra = shares.filter((c) => c === high).length;
  const each = `${money(low)} each, split ${plural(n, 'way')}`;
  return low === high
    ? each
    : `${each} · ${extra} ${extra === 1 ? 'pays' : 'pay'} ${money(high)} so it adds up`;
}

/**
 * Who sees a pool's collector tools: whoever started it, whoever collects, organizers and admins.
 * "Only you, Dusty, organizers and admins see this".
 */
export function toolsNote(
  pool: {
    createdBy: Pick<PersonLite, 'id' | 'nickname'>;
    collector: Pick<PersonLite, 'id' | 'nickname'>;
  },
  meId: string,
): string {
  const managers = [pool.createdBy, pool.collector];
  const names = managers.some((p) => p.id === meId) ? ['you'] : [];
  const named = new Set([meId]);
  for (const p of managers) {
    if (named.has(p.id)) continue;
    named.add(p.id);
    names.push(p.nickname);
  }
  return `Only ${names.length ? `${names.join(', ')} and admins` : 'admins'} see this`;
}

/**
 * What the viewer can do on a pool's page. The collector pledges or opts in like anyone going
 * (their own share counts as paid), but never pays, pays for others or waives a refund: they'd be
 * paying themselves.
 */
export function myControls(
  pool: Pick<
    PoolDetail,
    'collector' | 'collectorAway' | 'mode' | 'status' | 'can' | 'mine' | 'people'
  >,
  meId: string,
) {
  const isCollector = pool.collector.id === meId;
  // A collector who can't open the trip anymore can't be paid until someone else collects.
  const payable = !isCollector && !pool.collectorAway;
  const mine = pool.mine;
  const refund = toRefund(mine.balanceCents, mine.waitingCents);
  const othersOwe = pool.people.some(
    (p) => !p.isCollector && p.person.id !== meId && toPay(p.balanceCents, p.waitingCents) > 0,
  );
  return {
    isCollector,
    /** Pledge, change or withdraw (pledge pools, until it's bought). */
    pledge: pool.mode === 'pledge' && pool.can.join && pool.status !== 'bought',
    /** I'm in or Opt out. */
    optIn: pool.mode === 'optin' && pool.can.join,
    pay: payable && mine.toPayCents > 0,
    payInParts: payable && mine.toPayCents > 100,
    payForSomeone: payable && othersOwe,
    /** Let the collector keep a refund they owe the viewer. */
    keepRefund: !isCollector && mine.state === 'refund' && refund > 0,
    refund,
  };
}

/**
 * Pool money someone took in as an earlier collector and hasn't passed on yet (it's part of what
 * they owe): "Holds $30.00 collected for this pool · passes it to Theo", or to "you".
 */
export function heldText(
  heldCents: number,
  collector: Pick<PersonLite, 'id' | 'nickname'>,
  meId: string,
): string {
  const to = collector.id === meId ? 'you' : collector.nickname;
  return `Holds ${money(heldCents)} collected for this pool · passes it to ${to}`;
}

/**
 * What the collector can forgive: what someone has left to pay, counting a payment the collector
 * said didn't arrive as not sent (one still waiting to be confirmed might yet arrive).
 */
export function forgivable(
  p: Pick<PoolPerson, 'balanceCents' | 'waitingCents' | 'disputedCents'>,
): number {
  return toPay(p.balanceCents, p.waitingCents - p.disputedCents);
}

/**
 * Where someone stands on a pool's People tab, beside their pledge or share: "Pledged", "Paid
 * $10 · $20 to go", "Waiting to be confirmed", "Confirmed", "Owed a $10.00 refund", "Collects".
 */
export function personState(
  pool: Pick<PoolDetail, 'mode' | 'status' | 'boughtAt' | 'createdAt'>,
  p: Pick<
    PoolPerson,
    | 'pledgeCents'
    | 'shareCents'
    | 'paidCents'
    | 'heldCents'
    | 'waitingCents'
    | 'disputedCents'
    | 'balanceCents'
    | 'isCollector'
    | 'state'
  >,
): { text: string; amount: number } {
  const amount = pool.mode === 'pledge' ? (p.pledgeCents ?? p.shareCents) : p.shareCents;
  if (p.isCollector) return { text: 'Collects', amount };
  switch (p.state) {
    case 'owes': {
      const unpaid =
        pool.mode === 'pledge' && pool.status === 'open' && (p.pledgeCents ?? 0) > 0
          ? 'Pledged'
          : 'Not paid';
      // Someone holding pool money as an earlier collector owes more than their share.
      if (p.paidCents > 0 || p.heldCents > 0) {
        const paid = p.paidCents > 0 ? `Paid ${shortMoney(p.paidCents)}` : unpaid;
        return { text: `${paid} · ${shortMoney(p.balanceCents)} to go`, amount };
      }
      return { text: unpaid, amount };
    }
    case 'waiting':
      // Only the people involved see a "Not received"; for them it isn't on its way.
      return {
        text:
          p.disputedCents > 0 && forgivable(p) > 0
            ? 'Payment didn’t arrive · asked to check'
            : 'Waiting to be confirmed',
        amount,
      };
    case 'paid':
      return { text: 'Confirmed', amount };
    case 'forgiven':
      return { text: 'Forgiven', amount };
    case 'refund': {
      // What's left to send, once refunds waiting for them to confirm are counted.
      const back = toRefund(p.balanceCents, p.waitingCents);
      if (back) return { text: `Owed a ${money(back)} refund`, amount };
      // Only the people involved see a "Not received" (refunds to them count below zero); for
      // them the refund isn't on its way.
      if (p.disputedCents < 0 && toRefund(p.balanceCents, p.waitingCents - p.disputedCents) > 0) {
        return { text: 'Refund didn’t arrive · asked to check', amount };
      }
      return { text: 'Refund sent · waiting to be confirmed', amount };
    }
    default:
      return { text: 'Not in', amount };
  }
}

/** The one name in a list, or null when there are none or several. */
function onlyName(names: string[]): string | null {
  const set = new Set(names);
  return set.size === 1 ? [...set][0]! : null;
}

/**
 * A payment (not a refund) to someone who can't open the trip anymore, still waiting to be confirmed
 * or marked "Not received": nobody can confirm it, so its payer cancels it and pays
 * whoever collects now. (A refund to them counts once it's said to be sent.)
 */
export const stuckPay = (p: Pick<PaymentInfo, 'kind' | 'recipientAway'>): boolean =>
  p.kind === 'pay' && p.recipientAway === true;

/**
 * Where the viewer's own share stands, after the amount on their card: "not paid yet", "$36.59
 * left to pay", "$36.59 waiting for Dusty to confirm", "paid · confirmed", "Dusty owes you a $20.00
 * refund". A payment the person paid said didn't arrive isn't on its way, as the People tab says
 * too: "Dusty didn’t get your payment" (the viewer answers it on the card), or "Dusty didn’t get
 * Theo’s payment for you"; and likewise a refund the viewer said didn't arrive. One to someone
 * who can't open the trip anymore says so: "Jess can’t confirm your payment".
 */
export function myShareState(
  pool: Pick<PoolDetail, 'id' | 'collector' | 'mine' | 'people' | 'payments'>,
  meId: string,
): string | null {
  const mine = pool.mine;
  const row = pool.people.find((p) => p.person.id === meId);
  const collector = pool.collector.nickname;
  // Payments for the viewer on this pool that the person paid said didn't arrive.
  const asked = pool.payments.filter(
    (p) =>
      p.status === 'disputed' &&
      p.forPerson.id === meId &&
      p.parts.some((x) => x.poolId === pool.id),
  );
  switch (mine.state) {
    case 'owes':
      return (row?.paidCents ?? 0) > 0 || (row?.heldCents ?? 0) > 0
        ? `${money(mine.toPayCents)} left to pay`
        : 'not paid yet';
    case 'waiting': {
      // A payment for the viewer to someone who can't open the trip anymore: nobody can tap Got
      // it on it, whatever else is said about it.
      const stuck = pool.payments.filter(
        (p) => stuckPay(p) && p.forPerson.id === meId && p.parts.some((x) => x.poolId === pool.id),
      );
      if (stuck.length) {
        const to = onlyName(stuck.map((p) => p.recipient.nickname));
        const what = stuck.some((p) => p.payer.id === meId) ? 'your payment' : 'a payment for you';
        return to ? `${to} can’t confirm ${what}` : `nobody can confirm ${what}`;
      }
      if (!row || row.disputedCents <= 0 || forgivable(row) <= 0) {
        return `${money(mine.waitingCents)} waiting for ${collector} to confirm`;
      }
      const pays = asked.filter((p) => p.kind === 'pay');
      const to = onlyName(pays.map((p) => p.recipient.nickname)) ?? collector;
      const own = pays.filter((p) => p.payer.id === meId).length;
      if (own || !pays.length) {
        return own > 1
          ? `${to} didn’t get ${own} of your payments`
          : `${to} didn’t get your payment`;
      }
      const by = onlyName(pays.map((p) => p.payer.nickname));
      return by ? `${to} didn’t get ${by}’s payment for you` : `${to} didn’t get a payment for you`;
    }
    case 'paid':
      return 'paid · confirmed';
    case 'forgiven':
      return `${collector} forgave it`;
    case 'refund': {
      const back = toRefund(mine.balanceCents, mine.waitingCents);
      if (back) return `${collector} owes you a ${money(back)} refund`;
      // Sent, but the viewer said it didn't arrive (refunds to them count below zero).
      if (row && row.disputedCents < 0) {
        const from =
          onlyName(asked.filter((p) => p.kind === 'refund').map((p) => p.payer.nickname)) ??
          collector;
        return `you told ${from} the refund didn’t arrive`;
      }
      return 'your refund is waiting for you to confirm';
    }
    default:
      return null;
  }
}

/**
 * "Withdraw your $25 pledge? You can pledge again until Big Mike buys on Fri, Jan 21.", or
 * "until you buy" for the collector's own pledge.
 */
export function withdrawQuestion(
  pool: Pick<PoolDetail, 'buyOn' | 'collector' | 'mine'>,
  meId: string,
): string {
  const until = pool.buyOn
    ? ` until ${pool.collector.id === meId ? 'you buy' : `${pool.collector.nickname} buys`} on ${dayLabel(pool.buyOn)}`
    : ' until it’s bought';
  return `Withdraw your ${shortMoney(pool.mine.pledgeCents ?? 0)} pledge? You can pledge again${until}.`;
}

/** A pool's comment as the viewer sees it: there, or deleted by them a moment ago (with Undo). */
export interface CommentRow {
  c: PoolComment;
  deleted: boolean;
}

/**
 * The comments, oldest first, with the ones the viewer deleted on this screen back in their place
 * as "Comment deleted · Undo". One that's listed again (restored elsewhere) shows as itself.
 */
export function commentRows(
  comments: PoolComment[],
  deleted: Record<string, PoolComment>,
): CommentRow[] {
  const listed = new Set(comments.map((c) => c.id));
  return [
    ...comments.map((c) => ({ c, deleted: false })),
    ...Object.values(deleted)
      .filter((c) => !listed.has(c.id))
      .map((c) => ({ c, deleted: true })),
  ].sort((a, b) => a.c.createdAt - b.c.createdAt);
}

// ---- Little pieces ----

/**
 * Focus for a part of the screen that changes after a tap: the focused button goes away (a form
 * closes, Received turns into Undo), so focus would drop to the top of the page and nothing would be
 * read out. `focusLater(find)` asks for focus on whatever `find` returns, as soon as it's on screen
 * and enabled. It lets go if focus has moved somewhere else outside `within` meanwhile, or after a
 * few seconds.
 */
export function useFocusLater(within: RefObject<HTMLElement | null>) {
  const wanted = useRef<{ find: () => HTMLElement | null | undefined; until: number } | null>(null);
  // Asking renders again, so a request made after the screen caught up (from a part that went
  // away, say) is still seen.
  const [, ask] = useState(0);
  // After every render: the thing to focus shows up once the answer and the fresh lists are in.
  useEffect(() => {
    const w = wanted.current;
    if (!w) return;
    if (Date.now() > w.until) {
      wanted.current = null;
      return;
    }
    const el = w.find();
    if (!el || el.matches(':disabled')) return;
    wanted.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && !within.current?.contains(active)) return;
    el.focus();
  });
  return useCallback((find: () => HTMLElement | null | undefined) => {
    wanted.current = { find, until: Date.now() + 5000 };
    ask((n) => n + 1);
  }, []);
}

/** The element marked `data-focus="<name>"` inside a part of the screen. */
export const marked = (within: RefObject<HTMLElement | null>, name: string) => () =>
  within.current?.querySelector<HTMLElement>(`[data-focus="${name}"]`);

type ChipTone = 'plain' | 'warning' | 'success' | 'danger' | 'dark' | 'accent' | 'pledged';

export function Chip({
  tone = 'plain',
  icon,
  children,
}: {
  tone?: ChipTone;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className={cx('chip', tone !== 'plain' && `chip-${tone}`)}>
      {icon}
      {children}
    </span>
  );
}

/** One coloured part of a bar. The CSP allows no style attributes, so the width is set in code. */
function BarPart({ pct, className }: { pct: number; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }, [pct]);
  return <span ref={ref} className={className} />;
}

/**
 * Paid (once confirmed) in the accent colour, then what's pledged or owed but not paid yet, out
 * of the goal (or whatever's bigger).
 */
export function MoneyBar({
  paid,
  pledged,
  of,
  label,
  thin,
}: {
  paid: number;
  pledged: number;
  of: number;
  /** Read out instead of the bar; without one the bar is decoration. */
  label?: string;
  thin?: boolean;
}) {
  const total = Math.max(of, paid, pledged, 1);
  const paidPct = (Math.max(0, paid) / total) * 100;
  const restPct = (Math.max(0, pledged - Math.max(0, paid)) / total) * 100;
  return (
    <span
      className={cx('bar', thin && 'bar-thin')}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <BarPart pct={paidPct} className="bar-paid" />
      <BarPart pct={restPct} className="bar-rest" />
    </span>
  );
}

export function Legend({ items }: { items: Array<{ tone: 'paid' | 'rest'; label: ReactNode }> }) {
  return (
    <span className="legend" aria-hidden="true">
      {items.map((i, n) => (
        <span key={n} className="legend-item">
          <span className={`legend-swatch legend-${i.tone}`} />
          {i.label}
        </span>
      ))}
    </span>
  );
}

/** A white card with a small heading inside it, for lists of rows. */
export function Panel({
  title,
  aside,
  label,
  className,
  children,
}: {
  title?: string;
  aside?: ReactNode;
  /** The panel's name when it has no title. */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      className={cx('panel', className)}
      aria-labelledby={title ? id : undefined}
      aria-label={title ? undefined : label}
    >
      {title ? (
        <div className="panel-head">
          <h2 className="panel-title" id={id}>
            {title}
          </h2>
          {aside ? <span className="footnote">{aside}</span> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** "Money" with the trip's name, and the + for a new pool. */
export function MoneyHeader({
  trip,
  canCreate,
  tripParam,
}: {
  trip: TripSummary | null;
  canCreate: boolean;
  tripParam?: string;
}) {
  return (
    <header className="money-head">
      <div className="money-head-text">
        <h1 className="h1">Money</h1>
        {trip ? <span className="footnote">{tripLabel(trip)}</span> : null}
      </div>
      {canCreate ? (
        <Link
          to={withTrip('/money/new', tripParam)}
          className="icon-button icon-button-filled"
          aria-label="New pool"
        >
          <Plus size={22} aria-hidden="true" />
        </Link>
      ) : null}
    </header>
  );
}

/**
 * While a trip's money loads, or when there's none to show. The heading stays put. A trip asked
 * for in the address that isn't there (deleted, or not one the viewer can see) says so, with the
 * way back; "No trip yet" is only for when there's no trip at all.
 */
export function MoneyFallback({
  error,
  label,
  tripParam,
}: {
  error: unknown;
  label?: string;
  tripParam?: string;
}) {
  if (!error) {
    return (
      <div className="page page-top">
        <MoneyHeader trip={null} canCreate={false} />
        <Spinner label={label ?? 'Loading money'} />
      </div>
    );
  }
  if (isApiError(error, 'not_found') && tripParam) {
    return (
      <div className="page page-top">
        <MoneyHeader trip={null} canCreate={false} />
        <Banner tone="info" title="That trip isn’t here">
          <p>It may have been deleted, or it’s not a trip you can see.</p>
          <p>
            <Link to="/money" className="link-button">
              Back to the current trip
            </Link>
          </p>
        </Banner>
      </div>
    );
  }
  if (isApiError(error, 'not_found')) {
    return (
      <div className="page page-top">
        <MoneyHeader trip={null} canCreate={false} />
        <div className="card empty">
          <span className="empty-icon">
            <PiggyBank size={30} aria-hidden="true" />
          </span>
          <p className="section-title">No trip yet</p>
          <p className="lede">
            Pools and expenses belong to a trip. Once the next trip is created, its money shows
            here.
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="page page-top">
      <MoneyHeader trip={null} canCreate={false} />
      <Banner tone="info" title="Money isn’t loading">
        {errorMessage(error)}
      </Banner>
    </div>
  );
}

/** Another trip's money: say which, with the way back to this year's. */
export function OtherTrip({ trip }: { trip: TripSummary }) {
  return (
    <p className="footnote other-trip">
      Showing {tripLabel(trip)}.{' '}
      <Link to="/money" className="link-button">
        Back to the current trip
      </Link>
    </p>
  );
}

/** My to-do and All pools, as two halves of one control. */
export function MoneyViews({
  current,
  tripParam,
}: {
  current: 'todo' | 'pools';
  tripParam?: string;
}) {
  const views = [
    { key: 'todo', to: withTrip('/money', tripParam), label: 'My to-do' },
    { key: 'pools', to: withTrip('/money/pools', tripParam), label: 'All pools' },
  ] as const;
  return (
    <nav className="views" aria-label="Money views">
      {views.map((v) => (
        <Link
          key={v.key}
          to={v.to}
          className="views-link"
          aria-current={current === v.key ? 'page' : undefined}
        >
          {v.label}
        </Link>
      ))}
    </nav>
  );
}

/** An amount box with a dollar sign in front. */
export function MoneyField({
  label,
  value,
  onChange,
  error,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string | null;
  hint?: ReactNode;
}) {
  const id = useId();
  const describedBy =
    [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') ||
    undefined;
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className={cx('input', 'money-input', error && 'is-invalid')}>
        <span aria-hidden="true" className="money-sign">
          $
        </span>
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        />
        <span aria-hidden="true" className="money-unit">
          USD
        </span>
      </div>
      {error ? (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
      {hint ? (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** −$5, the amount (typed or stepped), +$5. */
export function Stepper({
  value,
  onChange,
  label,
  less,
  more,
  max = MONEY_MAX_CENTS,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  /** The amount box's name, e.g. "Pledge amount". */
  label: string;
  less: string;
  more: string;
  max?: number;
  /** Put the cursor in the amount box (when it opens after a tap). */
  autoFocus?: boolean;
}) {
  const cents = parseMoney(value) ?? 0;
  const bump = (d: number) => {
    const next = cents <= 0 && d > 0 ? Math.min(500, max) : Math.min(max, Math.max(100, cents + d));
    onChange(amountText(next));
  };
  return (
    <div className="stepper">
      <button
        type="button"
        className="stepper-button"
        aria-label={less}
        onClick={() => bump(-500)}
        disabled={cents <= 100}
      >
        <Minus size={22} aria-hidden="true" />
      </button>
      <span className="stepper-amount">
        <span aria-hidden="true">$</span>
        <input
          aria-label={label}
          inputMode="decimal"
          autoComplete="off"
          autoFocus={autoFocus}
          value={value}
          size={Math.max(2, value.length)}
          onChange={(e) => onChange(e.target.value)}
        />
      </span>
      <button
        type="button"
        className="stepper-button"
        aria-label={more}
        onClick={() => bump(500)}
        disabled={cents >= max}
      >
        <Plus size={22} aria-hidden="true" />
      </button>
    </div>
  );
}

// ---- You owe ----

/** One person the viewer owes: tap the name for each pool, or Pay. */
export function DebtRow({
  group,
  pools,
  onPay,
}: {
  group: DebtGroup;
  /** The trip's pools, to say what each line is ("your pledge", "your share"). */
  pools?: Map<string, PoolSummary>;
  onPay: (group: DebtGroup) => void;
}) {
  const tripParam = useTripParam();
  const [open, setOpen] = useState(false);
  const name = group.person.nickname;
  const refund = group.kind === 'refund';
  const amount = money(group.cents);
  const only = group.lines.length === 1 ? group.lines[0]! : null;
  const sub = only ? `${only.poolName} · ${lineKind(only, pools)}` : linesText(group.lines);
  return (
    <li className="debt">
      <div className="debt-head">
        <button
          type="button"
          className="debt-toggle"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <Avatar person={group.person} size={28} />
          <span className="row-main">
            <span className="debt-top">
              <span className="debt-name">
                {name}
                {refund ? ' · refund' : ''}
                <ChevronDown size={14} aria-hidden="true" className="disclosure-icon" />
              </span>
              <span className="amount">{amount}</span>
            </span>
            <span className="row-sub">
              {refund
                ? `Paid more than their share · ${linesText(group.lines)}`
                : group.collectorAway
                  ? 'Can’t take payments anymore · waiting for a new collector'
                  : sub}
            </span>
          </span>
        </button>
        {/* Nobody can pay a collector who can't open the trip: it waits for a hand-off. */}
        {group.collectorAway ? null : (
          <Button
            className="btn-pill"
            aria-label={refund ? `Send ${name} a ${amount} refund` : `Pay ${name} ${amount}`}
            onClick={() => onPay(group)}
          >
            {refund ? 'Send refund' : 'Pay'}
          </Button>
        )}
      </div>
      {open ? (
        <ul className="debt-lines">
          {group.lines.map((l) => (
            <li key={l.poolId}>
              <Link to={withTrip(`/money/pools/${l.poolId}`, tripParam)} className="debt-line">
                <span className="row-main">
                  <span>
                    <strong>{l.poolName}</strong>
                    <span className="muted"> · {lineKind(l, pools)}</span>
                  </span>
                </span>
                <span className="amount-sm">{money(l.cents)}</span>
                <ChevronRight size={16} aria-hidden="true" className="row-chevron" />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * "Let Big Mike keep your $12.40 refund on Ice? You can't undo this.": letting the collector keep
 * a refund can't be taken back, so it asks first.
 */
export function KeepRefundBox({
  name,
  cents,
  poolName,
  busy,
  onCancel,
  onKeep,
}: {
  /** The collector's nickname. */
  name: string;
  cents: number;
  poolName: string;
  busy: boolean;
  onCancel: () => void;
  onKeep: () => void;
}) {
  return (
    <div className="stack-sm confirm-box" role="group" aria-label={`Let ${name} keep your refund?`}>
      <p className="callout">
        Let {name} keep your {money(cents)} refund on {poolName}? You can’t undo this.
      </p>
      <div className="cluster">
        {/* The way out comes first, and has focus: the box replaced the button that had it. */}
        <Button small variant="quiet" autoFocus onClick={onCancel}>
          Cancel
        </Button>
        <Button small variant="danger" busy={busy} onClick={onKeep}>
          Let {name} keep it
        </Button>
      </div>
    </div>
  );
}

/** Someone who owes the viewer (as a collector), or a collector who owes them a refund. */
export function OwedRow({ group }: { group: DebtGroup }) {
  const client = useQueryClient();
  const tripParam = useTripParam();
  const [open, setOpen] = useState(false);
  // The pool whose refund the viewer is about to let go of: it asks first.
  const [asking, setAsking] = useState<string | null>(null);
  const row = useRef<HTMLLIElement>(null);
  const focusLater = useFocusLater(row);
  const name = group.person.nickname;
  const refund = group.kind === 'refund';
  const keep = useMutation({
    mutationFn: (poolId: string) => api.post(`/api/pools/${encodeURIComponent(poolId)}/waive`),
    onSuccess: () => {
      setAsking(null);
      moneyChanged(client);
    },
  });
  return (
    <li className="debt" ref={row}>
      <div className="debt-head">
        <button
          type="button"
          className="debt-toggle"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <Avatar person={group.person} size={28} />
          <span className="row-main">
            <span className="debt-top">
              <span className="debt-name">
                {refund ? `${name} owes you a refund` : `${name} owes you`}
                <ChevronDown size={14} aria-hidden="true" className="disclosure-icon" />
              </span>
              <span className="amount">{money(group.cents)}</span>
            </span>
            <span className="row-sub">{linesText(group.lines)}</span>
          </span>
        </button>
      </div>
      {open ? (
        <ul className="debt-lines">
          {group.lines.map((l) => (
            <li key={l.poolId} className="debt-line-wrap">
              <Link to={withTrip(`/money/pools/${l.poolId}`, tripParam)} className="debt-line">
                <span className="row-main">
                  <span>
                    <strong>{l.poolName}</strong>
                    <span className="muted"> · {refund ? 'refund to you' : `${name}’s share`}</span>
                  </span>
                </span>
                <span className="amount-sm">{money(l.cents)}</span>
                <ChevronRight size={16} aria-hidden="true" className="row-chevron" />
              </Link>
              {refund && asking === l.poolId ? (
                <KeepRefundBox
                  name={name}
                  cents={l.cents}
                  poolName={l.poolName}
                  busy={keep.isPending && keep.variables === l.poolId}
                  onCancel={() => {
                    setAsking(null);
                    focusLater(marked(row, `keep:${l.poolId}`));
                  }}
                  onKeep={() => keep.mutate(l.poolId)}
                />
              ) : refund ? (
                <Button
                  small
                  variant="quiet"
                  data-focus={`keep:${l.poolId}`}
                  aria-label={`Let ${name} keep the ${money(l.cents)} refund on ${l.poolName}`}
                  onClick={() => {
                    keep.reset();
                    setAsking(l.poolId);
                  }}
                >
                  Keep it
                </Button>
              ) : null}
            </li>
          ))}
          {refund ? (
            <li className="footnote muted debt-note">
              {name} sends it back, then you tap Received. Or let them keep it.
            </li>
          ) : null}
        </ul>
      ) : null}
      <FormError message={keep.error ? errorMessage(keep.error) : null} />
    </li>
  );
}

// ---- To confirm ----

type Answer = 'confirm' | 'dispute' | 'undo';

/** "Trophy fund · says paid, Jan 16", "Refund · Firewood · says sent, Jan 18". */
function saysPaid(p: PaymentInfo, timeZone: string, now: number): string {
  const when = campDay(p.createdAt, timeZone, now);
  const pools = partsText(p);
  if (p.kind === 'refund') return `Refund · ${pools} · says sent, ${when}`;
  const forWhom = p.forPerson.id !== p.payer.id ? ` · for ${p.forPerson.nickname}` : '';
  return `${pools}${forWhom} · says paid, ${when}`;
}

/** Who sees a "Not received": the viewer, the payer and whoever it was for. */
function askedWho(p: PaymentInfo): string {
  return p.forPerson.id === p.payer.id
    ? 'only the two of you see this'
    : `only you, ${p.payer.nickname} and ${p.forPerson.nickname} see this`;
}

/** A row of To confirm: a payment and where it stands. */
export interface ConfirmRow {
  p: PaymentInfo;
  status: PaymentInfo['status'];
}

/**
 * The rows of To confirm. Payments the server lists show as the server has them, so a payment the
 * payer sent again, or a Received undone on another device, shows as it is now. Payments confirmed on
 * this screen leave the server's list, so they're added back as confirmed, with their Undo, until
 * the screen is left; one that's listed again isn't doubled. Oldest first, so answering a payment
 * never moves its row.
 */
export function confirmRows(
  payments: PaymentInfo[],
  confirmed: Record<string, PaymentInfo>,
): ConfirmRow[] {
  const listed = new Set(payments.map((p) => p.id));
  return [
    ...payments.map((p) => ({ p, status: p.status })),
    ...Object.values(confirmed)
      .filter((p) => !listed.has(p.id))
      .map((p) => ({ p, status: 'confirmed' as const })),
  ].sort((a, b) => a.p.createdAt - b.p.createdAt);
}

/**
 * The "To confirm" panel: payments waiting for the viewer to confirm. Each counts once confirmed;
 * "Not received" privately asks the payer to check. Right after either, Undo stays at hand, even
 * when that was the last one (the panel stays until the screen is left), and has focus.
 */
export function ConfirmList({
  payments,
  timeZone,
  onDone,
  asAdmin,
}: {
  payments: PaymentInfo[];
  /**
   * An admin confirming for whoever was paid: each row says who it was paid to, and there's no
   * "Not received" (that's for the person paid to say).
   */
  asAdmin?: boolean;
  /** The trip's, for the dates. */
  timeZone: string;
  /**
   * After an answer that took the row away (a "Not received" cancelled at once), once the lists
   * are fresh: the button that had focus is gone, so the screen puts focus somewhere that stays.
   */
  onDone?: () => void;
}) {
  const client = useQueryClient();
  const now = useNow();
  const toast = useToast();
  const list = useRef<HTMLUListElement>(null);
  const focusLater = useFocusLater(list);
  // Confirmed here: the server's list no longer has them, and they keep their Undo.
  const [confirmed, setConfirmed] = useState<Record<string, PaymentInfo>>({});
  const answer = useMutation({
    mutationFn: ({ p, action }: { p: PaymentInfo; action: Answer }) =>
      api.post<{ payment: PaymentInfo }>(`/api/payments/${encodeURIComponent(p.id)}/${action}`),
    // The button stays busy until the lists are fresh, so the row never flicks back.
    onSuccess: async (r, { p, action }) => {
      if (action === 'confirm') setConfirmed((c) => ({ ...c, [p.id]: p }));
      void client.invalidateQueries({ queryKey: keys.moneyAlerts });
      await Promise.all([
        client.invalidateQueries({ queryKey: keys.moneyAll }),
        client.invalidateQueries({ queryKey: keys.home }),
      ]);
      // Whoever sent it can't open the trip to answer a "Not received", so it was cancelled.
      if (r.payment.status === 'cancelled') {
        toast(`Cancelled · ${p.payer.nickname} can’t see this trip anymore`);
        onDone?.();
        return;
      }
      if (action === 'undo') {
        setConfirmed((c) => {
          const next = { ...c };
          delete next[p.id];
          return next;
        });
      }
      // Undo after an answer, Received after an Undo: where the next tap would be.
      focusLater(() => {
        const row = [...(list.current?.children ?? [])].find(
          (li) => li instanceof HTMLElement && li.dataset.payment === p.id,
        );
        return row?.querySelector<HTMLElement>(
          `[data-focus="${action === 'undo' ? 'confirm' : 'undo'}"]`,
        );
      });
    },
  });
  const rows = confirmRows(payments, confirmed);
  if (!rows.length) return null;
  const busy = (p: PaymentInfo, action: Answer) =>
    answer.isPending && answer.variables?.p.id === p.id && answer.variables.action === action;
  return (
    <Panel
      title={asAdmin ? 'Waiting for others to confirm' : 'To confirm'}
      aside={
        asAdmin
          ? 'As an admin you can confirm for them'
          : 'Each payment or part counts once confirmed'
      }
    >
      <ul className="confirm-list" ref={list}>
        {rows.map(({ p, status }) => {
          const name = p.payer.nickname;
          const amount = money(p.cents);
          return (
            <li key={p.id} className="confirm" data-payment={p.id}>
              <Avatar person={p.payer} size={28} />
              <div className="confirm-main">
                <div className="confirm-top">
                  <span className="row-title">
                    {asAdmin ? `${name} → ${p.recipient.nickname}` : name}
                  </span>
                  <span className="amount">{amount}</span>
                </div>
                <span className="row-sub">{saysPaid(p, timeZone, now)}</span>
                {status === 'confirmed' ? (
                  <div className="confirm-state" role="status">
                    <Chip tone="success" icon={<CircleCheck size={14} aria-hidden="true" />}>
                      Confirmed
                    </Chip>
                    <Button
                      small
                      variant="plain"
                      data-focus="undo"
                      busy={busy(p, 'undo')}
                      aria-label={`Undo Received on ${name}’s ${amount}`}
                      onClick={() => answer.mutate({ p, action: 'undo' })}
                    >
                      Undo
                    </Button>
                  </div>
                ) : status === 'disputed' ? (
                  <div className="confirm-state confirm-asked" role="status">
                    <span>
                      Asked {name} to check · {askedWho(p)}
                    </span>
                    <Button
                      small
                      variant="plain"
                      data-focus="undo"
                      busy={busy(p, 'undo')}
                      aria-label={`Undo Not received on ${name}’s ${amount}`}
                      onClick={() => answer.mutate({ p, action: 'undo' })}
                    >
                      Undo
                    </Button>
                  </div>
                ) : (
                  <div className="confirm-actions">
                    {asAdmin ? null : (
                      <Button
                        variant="quiet"
                        className="btn-pill"
                        busy={busy(p, 'dispute')}
                        aria-label={`Not received: ask ${name} to check the ${amount} payment`}
                        onClick={() => answer.mutate({ p, action: 'dispute' })}
                      >
                        Not received
                      </Button>
                    )}
                    <Button
                      className="btn-pill"
                      data-focus="confirm"
                      busy={busy(p, 'confirm')}
                      aria-label={
                        asAdmin
                          ? `Received for ${p.recipient.nickname}: ${name} paid ${amount}`
                          : p.kind === 'refund'
                            ? `Received: ${name} sent you a ${amount} refund`
                            : `Received: ${name} paid you ${amount}`
                      }
                      onClick={() => answer.mutate({ p, action: 'confirm' })}
                    >
                      Received
                    </Button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <FormError message={answer.error ? errorMessage(answer.error) : null} />
    </Panel>
  );
}

/**
 * Undo for a confirmation, from the change history: the person who tapped it can take it back for as
 * long as it stands (To confirm only keeps its Undo until the screen is left). It takes back the
 * whole payment, so it says so wherever only one pool's part is listed. A refund that counted
 * without being confirmed (they couldn't open the trip then) can be taken back the same way,
 * if it didn't arrive.
 */
export function UndoGotIt({ undo }: { undo: UndoableConfirm }) {
  const client = useQueryClient();
  const toast = useToast();
  const run = useMutation({
    mutationFn: () => api.post(`/api/payments/${encodeURIComponent(undo.paymentId)}/undo`),
    onSuccess: () => {
      moneyChanged(client);
      toast(
        undo.recorded
          ? 'Taken away'
          : undo.counted
            ? 'Back to waiting for you to confirm'
            : 'Received undone',
      );
    },
  });
  const amount = money(undo.cents);
  const what = undo.refund ? 'refund' : 'payment';
  const whose = `${undo.payer}’s ${amount}${undo.refund ? ' refund' : ''}`;
  return (
    <div className="stack-sm">
      <div className="cluster">
        <Button
          small
          variant="secondary"
          busy={run.isPending}
          aria-label={
            undo.recorded
              ? `Undo the ${amount} payment recorded for ${undo.payer}`
              : undo.counted
                ? `Undo: ${whose} didn’t arrive`
                : `Undo Received on ${whose}`
          }
          onClick={() => run.mutate()}
        >
          {undo.recorded ? 'Undo' : undo.counted ? 'Undo: it didn’t arrive' : 'Undo Received'}
        </Button>
        <span className="footnote">
          {undo.recorded
            ? 'An admin recorded it: undoing takes it away.'
            : `${undo.severalPools ? `The whole ${amount} ${what}` : `The ${what}`} goes back to waiting for ${undo.otherRecipient ?? 'you'} to confirm${undo.severalPools ? ', on every pool it covers' : ''}.`}
        </span>
      </div>
      <FormError message={run.error ? errorMessage(run.error) : null} />
    </div>
  );
}

// ---- The viewer's own payments ----

/** "You paid Big Mike $38.31", "You paid Big Mike $25.00 for Sandy", "You sent Sandy a refund". */
function sentText(p: PaymentInfo): string {
  const to = p.recipient.nickname;
  if (p.kind === 'refund') return `You sent ${to} a ${money(p.cents)} refund`;
  const forWhom = p.forPerson.id !== p.payer.id ? ` for ${p.forPerson.nickname}` : '';
  return `You paid ${to} ${money(p.cents)}${forWhom}`;
}

/**
 * The viewer's payments still waiting to be confirmed. One the recipient didn't get asks the payer to
 * check their payment app, then say it's sent or cancel it. One to someone who can't open the
 * trip anymore can't count, as nobody can confirm it: the payer cancels it and pays whoever
 * collects now. A refund to them counts once it's said to be sent.
 */
export function SentList({
  payments,
  timeZone,
  onDone,
}: {
  payments: PaymentInfo[];
  /** The trip's, for the dates. */
  timeZone: string;
  /**
   * After an answer, once the lists are fresh: the row (and the button that had focus) may be
   * gone, so the screen puts focus somewhere that stays.
   */
  onDone?: () => void;
}) {
  const client = useQueryClient();
  const now = useNow();
  const toast = useToast();
  const [cancelling, setCancelling] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: ({ p, action }: { p: PaymentInfo; action: 'resend' | 'cancel' }) =>
      action === 'cancel'
        ? api.del(`/api/payments/${encodeURIComponent(p.id)}`)
        : api.post(`/api/payments/${encodeURIComponent(p.id)}/resend`),
    // The button stays busy until the lists are fresh, so the row never flicks back (a waiting
    // payment's "Keep it / Cancel payment" stays until its row goes; after an error it stays
    // for another try).
    onSuccess: async (_r, { p, action }) => {
      void client.invalidateQueries({ queryKey: keys.moneyAlerts });
      await Promise.all([
        client.invalidateQueries({ queryKey: keys.moneyAll }),
        client.invalidateQueries({ queryKey: keys.home }),
      ]);
      setCancelling(null);
      toast(
        action === 'cancel'
          ? 'Payment cancelled'
          : p.recipientAway
            ? 'Refund sent · it counts now'
            : `Sent · waiting for ${p.recipient.nickname} to confirm`,
      );
      onDone?.();
    },
  });
  if (!payments.length) return null;
  const busy = (p: PaymentInfo, action: 'resend' | 'cancel') =>
    act.isPending && act.variables?.p.id === p.id && act.variables.action === action;
  const cancel = (p: PaymentInfo) => (
    <Button
      small
      variant="quiet"
      busy={busy(p, 'cancel')}
      aria-label={`Cancel your ${money(p.cents)} payment to ${p.recipient.nickname}`}
      onClick={() => act.mutate({ p, action: 'cancel' })}
    >
      Cancel payment
    </Button>
  );
  const waiting = payments.filter((p) => p.status === 'waiting' && !stuckPay(p));
  return (
    <div className="stack-sm">
      {payments.filter(stuckPay).map((p) => {
        const to = p.recipient.nickname;
        const forWhom = p.forPerson.id !== p.payer.id ? ` for ${p.forPerson.nickname}` : '';
        return (
          <Banner
            key={p.id}
            tone="warning"
            title={`${to} can’t confirm your ${money(p.cents)}${forWhom}`}
          >
            <p>
              {partsText(p)} · {campDay(p.createdAt, timeZone, now)}. {to} can’t see this trip
              anymore, so nobody can confirm it. Cancel it, then pay whoever collects now. If you
              sent it, ask {to} to send it back.
            </p>
            <div className="cluster banner-actions">{cancel(p)}</div>
          </Banner>
        );
      })}
      {payments
        .filter((p) => p.status === 'disputed' && !stuckPay(p))
        .map((p) => (
          <Banner
            key={p.id}
            tone="warning"
            title={`${p.recipient.nickname} didn’t get your ${money(p.cents)}`}
          >
            <p>
              {partsText(p)} · {campDay(p.createdAt, timeZone, now)}.{' '}
              {p.recipientAway
                ? `Check your payment app, then say it’s sent or cancel it. ${p.recipient.nickname} can’t see this trip anymore, so once you say it’s sent, it counts.`
                : `Check your payment app, then tell ${p.recipient.nickname} it’s sent or cancel it. Only the two of you see this.`}
            </p>
            <div className="cluster banner-actions">
              <Button
                small
                variant="secondary"
                busy={busy(p, 'resend')}
                onClick={() => act.mutate({ p, action: 'resend' })}
              >
                I did send it
              </Button>
              {cancel(p)}
            </div>
          </Banner>
        ))}
      {waiting.length ? (
        <ul className="sent-list">
          {waiting.map((p) => (
            <li key={p.id} className="sent">
              <span className="row-icon row-icon-warning">
                <Hourglass size={16} aria-hidden="true" />
              </span>
              <span className="row-main">
                <span className="row-title">{sentText(p)}</span>
                <span className="row-sub">
                  {partsText(p)} ·{' '}
                  {p.recipientAway
                    ? `${p.recipient.nickname} can’t see this trip anymore, so it counts soon, without being confirmed`
                    : `waiting for ${p.recipient.nickname} to confirm`}{' '}
                  · {campDay(p.createdAt, timeZone, now)}
                </span>
              </span>
              {cancelling === p.id ? (
                <span className="row-end">
                  <Button small variant="plain" onClick={() => setCancelling(null)}>
                    Keep it
                  </Button>
                  {cancel(p)}
                </span>
              ) : (
                <span className="row-end">
                  <Button
                    small
                    variant="plain"
                    aria-label={`Cancel your ${money(p.cents)} payment to ${p.recipient.nickname}?`}
                    onClick={() => setCancelling(p.id)}
                  >
                    Cancel
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <FormError message={act.error ? errorMessage(act.error) : null} />
    </div>
  );
}

/** Shares someone else paid for the viewer, on one pool, still waiting to be confirmed. */
export interface PaidForMe {
  pool: PoolSummary;
  cents: number;
  /** Who it waits for: the person paid (the collector, unless it was sent before a hand-off). */
  to: string;
}

/**
 * Shares someone else paid for the viewer, still waiting to be confirmed: what's left waiting on
 * each pool once the viewer's own payments, and payments nobody can confirm (those are
 * listed on their own, `stuckForMe`), are taken out.
 */
export function paidForMe(
  pools: PoolSummary[],
  sent: PaymentInfo[],
  forMe: PaymentInfo[],
  meId: string,
): PaidForMe[] {
  const notHere = new Map<string, number>();
  const add = (p: PaymentInfo) => {
    for (const part of p.parts) {
      notHere.set(part.poolId, (notHere.get(part.poolId) ?? 0) + part.cents);
    }
  };
  for (const p of sent) if (p.kind === 'pay' && p.forPerson.id === meId) add(p);
  for (const p of forMe) if (stuckPay(p)) add(p);
  // Who each pool's payments for the viewer are waiting for.
  const to = new Map<string, string>();
  for (const p of forMe) {
    if (stuckPay(p)) continue;
    for (const part of p.parts) to.set(part.poolId, p.recipient.nickname);
  }
  return pools
    .filter((p) => p.collector.id !== meId)
    .map((pool) => ({
      pool,
      cents: pool.mine.waitingCents - (notHere.get(pool.id) ?? 0),
      to: to.get(pool.id) ?? pool.collector.nickname,
    }))
    .filter((x) => x.cents > 0);
}

/**
 * Payments someone else made for the viewer that nobody can confirm (the person paid can't
 * open the trip anymore): they don't count, and whoever sent them cancels them and pays whoever
 * collects now.
 */
export const stuckForMe = (forMe: PaymentInfo[]) => forMe.filter(stuckPay);

/**
 * "$20.00 paid for you · Ice · waiting for Dusty to confirm" rows, and "Jess can't confirm
 * it" for one nobody can confirm.
 */
export function PaidForYou({ items, stuck = [] }: { items: PaidForMe[]; stuck?: PaymentInfo[] }) {
  if (!items.length && !stuck.length) return null;
  return (
    <ul className="sent-list">
      {stuck.map((p) => (
        <li key={p.id} className="sent">
          <span className="row-icon row-icon-warning">
            <TriangleExclamationPoint size={16} aria-hidden="true" />
          </span>
          <span className="row-main">
            <span className="row-title">{money(p.cents)} paid for you</span>
            <span className="row-sub">
              {partsText(p)} · {p.recipient.nickname} can’t confirm it · {p.payer.nickname} cancels
              it and pays whoever collects now
            </span>
          </span>
        </li>
      ))}
      {items.map(({ pool, cents, to }) => (
        <li key={pool.id} className="sent">
          <span className="row-icon row-icon-warning">
            <Hourglass size={16} aria-hidden="true" />
          </span>
          <span className="row-main">
            <span className="row-title">{money(cents)} paid for you</span>
            <span className="row-sub">
              {pool.name} · waiting for {to} to confirm
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

// ---- Coming up ----

const joinWord = (p: PoolSummary | undefined) =>
  p?.mode === 'optin' ? 'Tap I’m in by then to share it' : 'Pledge by then if you want in';

/** Pay-by dates and buy dates that concern the viewer, soonest first. */
export function ComingUp({
  deadlines,
  pools,
  timeZone,
}: {
  deadlines: Deadline[];
  pools: PoolSummary[];
  timeZone: string;
}) {
  const me = useMe();
  const now = useNow();
  const tripParam = useTripParam();
  const today = todayIn(timeZone, now);
  const byId = new Map(pools.map((p) => [p.id, p]));
  return (
    <ul>
      {deadlines.map((d) => {
        const pool = byId.get(d.poolId);
        const away = daysAway(d.date, today);
        let title: string;
        let sub: string;
        let value: string | null = null;
        if (d.kind === 'pay') {
          title = `${d.poolName} due ${dayLabel(d.date)}`;
          sub = `Pay your ${shortMoney(d.cents)} to ${d.collector.nickname} by then`;
        } else if (d.joined && pool?.mode === 'optin') {
          title = `${d.poolName} · you’re in`;
          sub = `It buys ${dayLabel(d.date)} · you can opt out until then`;
        } else if (d.joined) {
          const state = pool?.mine.state;
          const paid =
            state === 'collector'
              ? 'You collect · counts as paid'
              : state === 'paid'
                ? 'Paid'
                : state === 'waiting'
                  ? 'Waiting to be confirmed'
                  : 'Not paid';
          title = `Your ${d.poolName} pledge`;
          value = shortMoney(d.cents);
          sub = `${paid} · change or withdraw until ${monthDay(d.date)}`;
        } else if (pool?.collector.id === me.id) {
          title = `${d.poolName} buys ${dayLabel(d.date)}`;
          sub =
            pool.mode === 'optin'
              ? 'You collect · people can opt in or out until then'
              : 'You collect · pledges can change until then';
        } else {
          title = `${d.poolName} buys ${dayLabel(d.date)}`;
          sub = joinWord(pool);
        }
        return (
          <li key={`${d.kind}:${d.poolId}`}>
            <Link to={withTrip(`/money/pools/${d.poolId}`, tripParam)} className="panel-row">
              <span className={cx('row-icon', d.kind === 'pay' && 'row-icon-warning')}>
                {d.kind === 'pay' ? (
                  <CalendarClock size={16} aria-hidden="true" />
                ) : (
                  <ShoppingCart size={16} aria-hidden="true" />
                )}
              </span>
              <span className="row-main">
                <span className="debt-top">
                  <span className="row-title">{title}</span>
                  {value ? <span className="amount">{value}</span> : null}
                </span>
                <span className="row-sub">{sub}</span>
              </span>
              {d.kind === 'pay' ? (
                <Chip tone={away.late ? 'danger' : 'warning'}>
                  {away.late ? 'Overdue' : away.text[0]!.toUpperCase() + away.text.slice(1)}
                </Chip>
              ) : null}
              <ChevronRight size={16} aria-hidden="true" className="row-chevron" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

// ---- Who's who ----

/** "Dusty (you)" */
export function useName() {
  const me = useMe();
  return (p: Pick<PersonLite, 'id' | 'nickname' | 'kind'>) =>
    `${p.nickname}${p.id === me.id ? ' (you)' : ''}${p.kind === 'guest' ? ' · guest' : ''}`;
}

/** What kind of pool, in a few words: "Pledge any amount", "Even split", "Opt-in split". */
export const modeLabel = (p: Pick<PoolSummary, 'mode'>) => POOL_MODE_LABELS[p.mode];

/** "4 people" or "1 person". */
export const people = (n: number) => plural(n, 'person', 'people');

// ---- One pool in a list ----

/** "You pledged $25 · due Jan 20", "You owe Big Mike $13.31", "You collect · 2 to confirm". */
export function myLine(p: PoolSummary, meId: string): string {
  const mine = p.mine;
  if (p.collector.id === meId) {
    const left = p.totals.payerCount - p.totals.paidCount;
    if (p.toConfirmCount) return `You collect · ${p.toConfirmCount} to confirm`;
    return left > 0 ? `You collect · ${left} still to pay` : 'You collect · all paid';
  }
  const due = p.payBy ? ` · due ${monthDay(p.payBy)}` : '';
  switch (mine.state) {
    case 'owes':
      if (p.mode === 'pledge' && mine.pledgeCents !== null && p.status === 'open')
        return `You pledged ${shortMoney(mine.pledgeCents)}${due}`;
      if (p.mode === 'optin') return `You’re in · you owe ${shortMoney(mine.toPayCents)}`;
      return `You owe ${p.collector.nickname} ${money(mine.toPayCents)}`;
    case 'waiting':
      // Nobody can confirm any of it: whoever sent it cancels it.
      if (mine.stuckCents && mine.stuckCents >= mine.waitingCents)
        return `You paid ${shortMoney(mine.waitingCents)} · nobody can confirm it`;
      return `You paid ${shortMoney(mine.waitingCents)} · waiting to be confirmed`;
    case 'paid':
      return `You paid ${shortMoney(mine.shareCents)} · confirmed`;
    case 'refund': {
      const back = Math.max(0, -mine.balanceCents);
      return `You’re owed a ${shortMoney(back)} refund`;
    }
    case 'forgiven':
      return 'Your share was forgiven';
    default:
      if (p.mode === 'pledge') return p.status === 'open' ? 'You haven’t pledged' : 'No pledge';
      if (p.mode === 'optin') return 'You’re not in';
      return 'Not part of this split';
  }
}

/** "$130 of $240" (pledge pools: of what's pledged so far) */
export const progressText = (p: PoolSummary) =>
  `${shortMoney(p.totals.paidCents)} of ${shortMoney(p.totals.targetCents)}`;

/** The whole row in one sentence, for screen readers. */
export function poolAria(p: PoolSummary, meId: string): string {
  const collects = p.collector.id === meId ? 'you collect' : `${p.collector.nickname} collects`;
  const t = p.totals;
  const amounts =
    p.mode === 'pledge'
      ? `${shortMoney(t.paidCents)} paid of ${shortMoney(t.pledgedCents)} pledged`
      : `${shortMoney(t.paidCents)} paid of ${shortMoney(t.targetCents)}, ${t.paidCount} of ${t.payerCount} paid`;
  return `${p.name}, ${modeLabel(p).toLowerCase()}${p.status === 'bought' ? ', bought' : ''}, ${collects}. ${amounts}. ${myLine(p, meId)}.`;
}

/** A pool in a list: who collects, what kind, where the viewer stands and how far it's got. */
export function PoolRow({ pool, to }: { pool: PoolSummary; to: string }) {
  const me = useMe();
  const t = pool.totals;
  return (
    <li>
      <Link to={to} className="pool-row" aria-label={poolAria(pool, me.id)}>
        <Avatar person={pool.collector} size={36} />
        <span className="row-main">
          <span className="pool-row-top">
            <span className="row-title">{pool.name}</span>
            <span className="amount-sm">{progressText(pool)}</span>
          </span>
          <span className="pool-row-kind">
            {modeLabel(pool)}
            {pool.status === 'bought' ? <Chip tone="dark">Bought</Chip> : null}
          </span>
          <span className="row-sub">{myLine(pool, me.id)}</span>
          <MoneyBar
            paid={t.paidCents}
            pledged={Math.max(t.pledgedCents, t.paidCents + t.waitingCents)}
            of={t.targetCents}
            thin
          />
        </span>
        <ChevronRight size={18} aria-hidden="true" className="row-chevron" />
      </Link>
    </li>
  );
}
