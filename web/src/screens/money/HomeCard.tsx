import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  dayLabel,
  formatMoney,
  type Deadline,
  type Debt,
  type DebtLine,
  type HomeData,
} from '@dg/shared/client';
import { ChevronRight, CircleCheck, HandCoins, TriangleExclamationPoint } from 'lucide-react';
import { Avatar } from '../../components/art';
import { Button } from '../../components/ui';
import { plural } from '../../lib/format';
import { useMe } from '../../session';
import type { PayTarget } from './PaySheet';

// Home stays small: the pay sheet loads the first time someone taps Pay.
const PaySheet = lazy(() => import('./PaySheet').then((m) => ({ default: m.PaySheet })));

const money = (cents: number) => formatMoney(cents);
const short = (cents: number) => formatMoney(cents, { short: true });

/** "A payment didn’t arrive", "2 payments didn’t arrive": the viewer's, said the person paid. */
export function didntArrive(n: number): string {
  return n === 1 ? 'A payment didn’t arrive' : `${n} payments didn’t arrive`;
}

/**
 * "A payment can’t be confirmed", "2 payments can’t be confirmed": the viewer's, to someone who
 * can't open the trip anymore, so nobody can tap Got it on them. The viewer cancels them.
 */
export function cantConfirm(n: number): string {
  return n === 1 ? 'A payment can’t be confirmed' : `${n} payments can’t be confirmed`;
}

/**
 * A share the viewer owes that includes money they took in for the pool as its earlier collector
 * (after a hand-off): "your share + $30.00 you collected", or "$30.00 you collected" when that's
 * all of it. Null for an ordinary share or a refund.
 */
export function heldWords(
  line: Pick<DebtLine, 'kind' | 'cents' | 'heldCents'>,
  share = 'your share',
): string | null {
  const held = line.kind === 'share' ? (line.heldCents ?? 0) : 0;
  if (held <= 0) return null;
  return held >= line.cents
    ? `${money(held)} you collected`
    : `${share} + ${money(held)} you collected`;
}

/** "Firewood $60.00", or "Firewood $60.00 (your share + $30.00 you collected)". */
export function oweLineText(line: Pick<DebtLine, 'poolName' | 'kind' | 'cents' | 'heldCents'>) {
  const held = heldWords(line);
  return `${line.poolName} ${money(line.cents)}${held ? ` (${held})` : ''}`;
}

function nextText(d: Deadline, meId: string): string {
  if (d.kind === 'pay') return `${d.poolName} is due ${dayLabel(d.date)}`;
  return d.joined || d.collector.id === meId
    ? `${d.poolName} buys ${dayLabel(d.date)}`
    : `${d.poolName} buys ${dayLabel(d.date)}: chip in by then if you want in`;
}

function OweRow({ d, onPay }: { d: Debt; onPay: (d: Debt) => void }) {
  const refund = d.lines.some((l) => l.kind === 'refund');
  const name = d.person.nickname;
  // A collector who can't open the trip anymore can't be paid: it waits for a hand-off.
  const away = !refund && d.collectorAway;
  return (
    <li className="money-card-row">
      <Avatar person={d.person} size={32} />
      <span className="row-main">
        <span className="row-title">{refund ? `You owe ${name} a refund` : `You owe ${name}`}</span>
        <span className="row-sub">
          {away
            ? `${money(d.cents)} · ${name} can’t take payments anymore · waiting for a new collector`
            : d.lines.map(oweLineText).join(' + ')}
        </span>
      </span>
      {away ? null : (
        <Button
          small
          aria-label={
            refund ? `Send ${name} a ${money(d.cents)} refund` : `Pay ${name} ${money(d.cents)}`
          }
          onClick={() => onPay(d)}
        >
          {refund ? 'Send' : 'Pay'} {money(d.cents)}
        </Button>
      )}
    </li>
  );
}

/**
 * Home's money card: what the viewer owes and has to confirm on the current trip, or "You're
 * all square" once nobody owes anybody. Hidden while the trip has no pools.
 */
export function MoneyCard({ home }: { home: HomeData }) {
  const [pay, setPay] = useState<PayTarget | null>(null);
  // The sheet loads on the first tap, then stays: closing it goes back to the Pay button.
  const [loaded, setLoaded] = useState(false);
  const card = useRef<HTMLElement | null>(null);
  const cardRef = useCallback((el: HTMLElement | null) => {
    card.current = el;
  }, []);
  useEffect(() => {
    // Closed, and the button that opened it is gone (that debt is paid, or the trip settled):
    // back to the card rather than the top of the page.
    if (loaded && !pay && document.activeElement === document.body) card.current?.focus();
  }, [loaded, pay]);
  return (
    <>
      <CardBody
        home={home}
        cardRef={cardRef}
        onPay={(target) => {
          setLoaded(true);
          setPay(target);
        }}
      />
      {/* Beside the card, not in it: it stays open whatever the card turns into meanwhile (a
          refund that counts as soon as it's sent can settle the trip while the sheet says so). */}
      {loaded ? (
        <Suspense fallback={null}>
          <PaySheet target={pay} onClose={() => setPay(null)} />
        </Suspense>
      ) : null}
    </>
  );
}

function CardBody({
  home,
  cardRef,
  onPay,
}: {
  home: HomeData;
  /** The card itself, to put focus on when the button that opened the sheet is gone. */
  cardRef: (el: HTMLElement | null) => void;
  onPay: (target: PayTarget) => void;
}) {
  const me = useMe();
  const m = home.money;
  const trip = home.current;
  if (!m || !trip || !m.poolCount) return null;

  if (m.settled) {
    return (
      <Link ref={cardRef} to="/money" className="card money-square">
        <span className="row-icon row-icon-success">
          <CircleCheck size={20} aria-hidden="true" />
        </span>
        <span className="row-main">
          <strong>You’re all square</strong>
          <span className="row-sub">
            {trip.startDate.slice(0, 4)} · {short(m.totalCents)} across{' '}
            {plural(m.poolCount, 'pool')} · all settled
          </span>
        </span>
        <ChevronRight size={18} aria-hidden="true" className="row-chevron" />
      </Link>
    );
  }

  const lines: string[] = [];
  let big: string | null = null;
  if (m.oweCents) {
    big = money(m.oweCents);
    lines.push(`you owe ${plural(m.owePeople, 'person', 'people')}`);
  } else if (m.owedCents) {
    big = money(m.owedCents);
    lines.push('owed to you');
  }
  if (m.toConfirm) lines.push(`${plural(m.toConfirm, 'payment')} to confirm`);
  if (m.oweCents && m.owedCents) lines.push(`${money(m.owedCents)} owed to you`);
  if (m.asked) lines.push(didntArrive(m.asked).toLowerCase());
  if (m.stuck) lines.push(cantConfirm(m.stuck).toLowerCase());
  // The viewer's own payment that didn't arrive is theirs to answer, and one nobody can tap Got
  // it on is theirs to cancel, so both are something to do.
  const nothing = !m.oweCents && !m.owedCents && !m.toConfirm && !m.asked && !m.stuck;
  const summary = lines.join(' · ');

  return (
    <section
      ref={cardRef}
      tabIndex={-1}
      className="card stack-sm money-card"
      aria-label="Money to-do"
    >
      <div className="card-head">
        <strong>{nothing ? 'Money' : 'Money to-do'}</strong>
        <Link to="/money" className="card-link">
          Open Money <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </div>
      {big ? <p className="money-big">{big}</p> : null}
      <p className="footnote">
        {nothing
          ? `Nothing for you to do · ${short(m.totalCents)} across ${plural(m.poolCount, 'pool')}`
          : big
            ? summary
            : summary.replace(/^./, (c) => c.toUpperCase())}
      </p>
      {m.owe.length || m.toConfirm || m.asked || m.stuck ? (
        <ul className="money-card-rows">
          {m.owe.map((d) => (
            <OweRow
              key={`${d.person.id}:${d.lines[0]?.kind ?? 'share'}`}
              d={d}
              onPay={(debt) =>
                onPay({
                  kind: debt.lines.some((l) => l.kind === 'refund') ? 'refund' : 'pay',
                  tripId: m.tripId,
                  to: debt.person,
                  handles: debt.payHandles,
                  lines: debt.lines,
                  countsWhenSent: debt.countsWhenSent,
                })
              }
            />
          ))}
          {m.toConfirm ? (
            <li>
              <Link to="/money" className="money-card-row">
                <span className="row-icon">
                  <HandCoins size={18} aria-hidden="true" />
                </span>
                <span className="row-main">
                  <span className="row-title">{plural(m.toConfirm, 'payment')} to confirm</span>
                  <span className="row-sub">Tap Got it once the money arrives</span>
                </span>
                <ChevronRight size={18} aria-hidden="true" className="row-chevron" />
              </Link>
            </li>
          ) : null}
          {m.asked ? (
            <li>
              <Link to="/money" className="money-card-row">
                <span className="row-icon row-icon-warning">
                  <TriangleExclamationPoint size={18} aria-hidden="true" />
                </span>
                <span className="row-main">
                  <span className="row-title">{didntArrive(m.asked)}</span>
                  <span className="row-sub">
                    Check your payment app, then say it’s sent or cancel it
                  </span>
                </span>
                <ChevronRight size={18} aria-hidden="true" className="row-chevron" />
              </Link>
            </li>
          ) : null}
          {m.stuck ? (
            <li>
              <Link to="/money" className="money-card-row">
                <span className="row-icon row-icon-warning">
                  <TriangleExclamationPoint size={18} aria-hidden="true" />
                </span>
                <span className="row-main">
                  <span className="row-title">{cantConfirm(m.stuck)}</span>
                  <span className="row-sub">Cancel it, then pay whoever collects now</span>
                </span>
                <ChevronRight size={18} aria-hidden="true" className="row-chevron" />
              </Link>
            </li>
          ) : null}
        </ul>
      ) : null}
      {m.next ? <p className="footnote money-next">{nextText(m.next, me.id)}</p> : null}
    </section>
  );
}
