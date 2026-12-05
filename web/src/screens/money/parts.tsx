import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
  todayIn,
  type Debt,
  type DebtLine,
  type Deadline,
  type PayHandles,
  type PaymentInfo,
  type PersonLite,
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
} from 'lucide-react';
import { api, errorMessage, isApiError } from '../../api/client';
import { moneyChanged } from '../../api/queries';
import { Avatar } from '../../components/art';
import { Banner, Button, FormError, Spinner, cx } from '../../components/ui';
import { plural } from '../../lib/format';
import { useMe, useNow } from '../../session';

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
export const tripLabel = (t: Pick<TripSummary, 'startDate' | 'name'>) =>
  `${t.startDate.slice(0, 4)} · ${t.name}`;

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

/** What one pool's line of a debt is: "your pledge", "your share", "opt-in, you’re in", "refund". */
export function lineKind(
  line: Pick<DebtLine, 'poolId' | 'kind'>,
  pools?: Map<string, PoolSummary>,
) {
  if (line.kind === 'refund') return 'refund';
  const mode = pools?.get(line.poolId)?.mode;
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
      });
    }
  }
  return out;
}

/** "Already bought" pools were made bought: their bought time is their creation time. */
export const startedBought = (p: { boughtAt: number | null; createdAt: number }) =>
  p.boughtAt !== null && p.boughtAt === p.createdAt;

// ---- Little pieces ----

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
 * Paid (after Got it) in the accent colour, then what's pledged or owed but not paid yet, out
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

/** While a trip's money loads, or when there's none to show. The heading stays put. */
export function MoneyFallback({ error, label }: { error: unknown; label?: string }) {
  if (!error) {
    return (
      <div className="page page-top">
        <MoneyHeader trip={null} canCreate={false} />
        <Spinner label={label ?? 'Loading money'} />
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
}: {
  value: string;
  onChange: (v: string) => void;
  /** The amount box's name, e.g. "Pledge amount". */
  label: string;
  less: string;
  more: string;
  max?: number;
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
              {refund ? `Paid more than their share · ${linesText(group.lines)}` : sub}
            </span>
          </span>
        </button>
        <Button
          className="btn-pill"
          aria-label={refund ? `Send ${name} a ${amount} refund` : `Pay ${name} ${amount}`}
          onClick={() => onPay(group)}
        >
          {refund ? 'Send refund' : 'Pay'}
        </Button>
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

/** Someone who owes the viewer (as a collector), or a collector who owes them a refund. */
export function OwedRow({ group }: { group: DebtGroup }) {
  const client = useQueryClient();
  const tripParam = useTripParam();
  const [open, setOpen] = useState(false);
  const name = group.person.nickname;
  const refund = group.kind === 'refund';
  const keep = useMutation({
    mutationFn: (poolId: string) => api.post(`/api/pools/${encodeURIComponent(poolId)}/waive`),
    onSuccess: () => moneyChanged(client),
  });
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
              {refund ? (
                <Button
                  small
                  variant="quiet"
                  busy={keep.isPending && keep.variables === l.poolId}
                  aria-label={`Let ${name} keep the ${money(l.cents)} refund on ${l.poolName}`}
                  onClick={() => keep.mutate(l.poolId)}
                >
                  Keep it
                </Button>
              ) : null}
            </li>
          ))}
          {refund ? (
            <li className="footnote muted debt-note">
              {name} sends it back, then you tap Got it. Or let them keep it.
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

/** Who sees a "Didn't get it": the viewer, the payer and whoever it was for. */
function askedWho(p: PaymentInfo): string {
  return p.forPerson.id === p.payer.id
    ? 'only the two of you see this'
    : `only you, ${p.payer.nickname} and ${p.forPerson.nickname} see this`;
}

/**
 * The "To confirm" panel: payments waiting for the viewer's Got it. Each counts once confirmed;
 * "Didn't get it" privately asks the payer to check. Right after either, Undo stays at hand, even
 * when that was the last one (the panel stays until the screen is left).
 */
export function ConfirmList({
  payments,
  timeZone,
}: {
  payments: PaymentInfo[];
  /** The trip's, for the dates. */
  timeZone: string;
}) {
  const client = useQueryClient();
  const now = useNow();
  const [recent, setRecent] = useState<
    Record<string, { payment: PaymentInfo; status: 'confirmed' | 'disputed' }>
  >({});
  const answer = useMutation({
    mutationFn: ({ p, action }: { p: PaymentInfo; action: Answer }) =>
      api.post(`/api/payments/${encodeURIComponent(p.id)}/${action}`),
    onSuccess: (_r, { p, action }) => {
      setRecent((r) => {
        const next = { ...r };
        if (action === 'undo') delete next[p.id];
        else next[p.id] = { payment: p, status: action === 'confirm' ? 'confirmed' : 'disputed' };
        return next;
      });
      moneyChanged(client);
    },
  });
  // The server's list, plus the ones just answered (a confirmed payment leaves the list).
  const listed = new Set(payments.map((p) => p.id));
  const rows = [
    ...payments.map((p) => ({ p, status: recent[p.id]?.status ?? p.status })),
    ...Object.values(recent)
      .filter((r) => !listed.has(r.payment.id))
      .map((r) => ({ p: r.payment, status: r.status })),
  ];
  if (!rows.length) return null;
  const busy = (p: PaymentInfo, action: Answer) =>
    answer.isPending && answer.variables?.p.id === p.id && answer.variables.action === action;
  return (
    <Panel title="To confirm" aside="Each payment or part counts after Got it">
      <ul className="confirm-list">
        {rows.map(({ p, status }) => {
          const name = p.payer.nickname;
          const amount = money(p.cents);
          return (
            <li key={p.id} className="confirm">
              <Avatar person={p.payer} size={28} />
              <div className="confirm-main">
                <div className="confirm-top">
                  <span className="row-title">{name}</span>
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
                      busy={busy(p, 'undo')}
                      aria-label={`Undo Got it on ${name}’s ${amount}`}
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
                      busy={busy(p, 'undo')}
                      aria-label={`Undo Didn’t get it on ${name}’s ${amount}`}
                      onClick={() => answer.mutate({ p, action: 'undo' })}
                    >
                      Undo
                    </Button>
                  </div>
                ) : (
                  <div className="confirm-actions">
                    <Button
                      variant="quiet"
                      className="btn-pill"
                      busy={busy(p, 'dispute')}
                      aria-label={`Didn’t get it: ask ${name} to check the ${amount} payment`}
                      onClick={() => answer.mutate({ p, action: 'dispute' })}
                    >
                      Didn’t get it
                    </Button>
                    <Button
                      className="btn-pill"
                      busy={busy(p, 'confirm')}
                      aria-label={
                        p.kind === 'refund'
                          ? `Got it: ${name} sent you a ${amount} refund`
                          : `Got it: ${name} paid you ${amount}`
                      }
                      onClick={() => answer.mutate({ p, action: 'confirm' })}
                    >
                      Got it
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

// ---- The viewer's own payments ----

/** "You paid Big Mike $38.31", "You paid Big Mike $25.00 for Sandy", "You sent Sandy a refund". */
function sentText(p: PaymentInfo): string {
  const to = p.recipient.nickname;
  if (p.kind === 'refund') return `You sent ${to} a ${money(p.cents)} refund`;
  const forWhom = p.forPerson.id !== p.payer.id ? ` for ${p.forPerson.nickname}` : '';
  return `You paid ${to} ${money(p.cents)}${forWhom}`;
}

/**
 * The viewer's payments still waiting for Got it. One the recipient didn't get asks the payer to
 * check their payment app, then say it's sent or cancel it.
 */
export function SentList({
  payments,
  timeZone,
}: {
  payments: PaymentInfo[];
  /** The trip's, for the dates. */
  timeZone: string;
}) {
  const client = useQueryClient();
  const now = useNow();
  const [cancelling, setCancelling] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: ({ p, action }: { p: PaymentInfo; action: 'resend' | 'cancel' }) =>
      action === 'cancel'
        ? api.del(`/api/payments/${encodeURIComponent(p.id)}`)
        : api.post(`/api/payments/${encodeURIComponent(p.id)}/resend`),
    onSuccess: () => {
      setCancelling(null);
      moneyChanged(client);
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
  return (
    <div className="stack-sm">
      {payments
        .filter((p) => p.status === 'disputed')
        .map((p) => (
          <Banner
            key={p.id}
            tone="warning"
            title={`${p.recipient.nickname} didn’t get your ${money(p.cents)}`}
          >
            <p>
              {partsText(p)} · {campDay(p.createdAt, timeZone, now)}. Check your payment app, then
              tell {p.recipient.nickname} it’s sent or cancel it. Only the two of you see this.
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
      {payments.some((p) => p.status === 'waiting') ? (
        <ul className="sent-list">
          {payments
            .filter((p) => p.status === 'waiting')
            .map((p) => (
              <li key={p.id} className="sent">
                <span className="row-icon row-icon-warning">
                  <Hourglass size={16} aria-hidden="true" />
                </span>
                <span className="row-main">
                  <span className="row-title">{sentText(p)}</span>
                  <span className="row-sub">
                    {partsText(p)} · waiting for {p.recipient.nickname}’s Got it ·{' '}
                    {campDay(p.createdAt, timeZone, now)}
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

/**
 * Shares someone else paid for the viewer, still waiting for the collector's Got it: what's left
 * waiting on each pool once the viewer's own payments are taken out.
 */
export function paidForMe(pools: PoolSummary[], sent: PaymentInfo[], meId: string) {
  const mine = new Map<string, number>();
  for (const p of sent) {
    if (p.kind !== 'pay' || p.forPerson.id !== meId) continue;
    for (const part of p.parts) mine.set(part.poolId, (mine.get(part.poolId) ?? 0) + part.cents);
  }
  return pools
    .filter((p) => p.collector.id !== meId)
    .map((pool) => ({ pool, cents: pool.mine.waitingCents - (mine.get(pool.id) ?? 0) }))
    .filter((x) => x.cents > 0);
}

/** "$20.00 paid for you · Ice · waiting for Dusty's Got it" rows. */
export function PaidForYou({ items }: { items: { pool: PoolSummary; cents: number }[] }) {
  if (!items.length) return null;
  return (
    <ul className="sent-list">
      {items.map(({ pool, cents }) => (
        <li key={pool.id} className="sent">
          <span className="row-icon row-icon-warning">
            <Hourglass size={16} aria-hidden="true" />
          </span>
          <span className="row-main">
            <span className="row-title">{money(cents)} paid for you</span>
            <span className="row-sub">
              {pool.name} · waiting for {pool.collector.nickname}’s Got it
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
            state === 'paid' ? 'Paid' : state === 'waiting' ? 'Waiting for Got it' : 'Not paid';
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
      return `You paid ${shortMoney(mine.waitingCents)} · waiting for Got it`;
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

/** "$130 of $240" */
export const progressText = (p: PoolSummary) =>
  `${shortMoney(p.totals.paidCents)} of ${shortMoney(p.totals.targetCents)}`;

/** The whole row in one sentence, for screen readers. */
export function poolAria(p: PoolSummary, meId: string): string {
  const collects = p.collector.id === meId ? 'you collect' : `${p.collector.nickname} collects`;
  const t = p.totals;
  const of = p.mode === 'pledge' && p.status === 'open' ? 'goal' : 'total';
  const amounts =
    p.mode === 'pledge'
      ? `${shortMoney(t.paidCents)} paid and ${shortMoney(t.pledgedCents)} pledged of the ${shortMoney(t.targetCents)} ${of}`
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
