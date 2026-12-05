import { Suspense, lazy, useState } from 'react';
import { Link } from 'react-router';
import { dayLabel, formatMoney, type Deadline, type Debt, type HomeData } from '@dg/shared/client';
import { ChevronRight, CircleCheck, HandCoins } from 'lucide-react';
import { Avatar } from '../../components/art';
import { Button } from '../../components/ui';
import { plural } from '../../lib/format';
import { useMe } from '../../session';
import type { PayTarget } from './PaySheet';

// Home stays small: the pay sheet loads the first time someone taps Pay.
const PaySheet = lazy(() => import('./PaySheet').then((m) => ({ default: m.PaySheet })));

const money = (cents: number) => formatMoney(cents);
const short = (cents: number) => formatMoney(cents, { short: true });

function nextText(d: Deadline, meId: string): string {
  if (d.kind === 'pay') return `${d.poolName} is due ${dayLabel(d.date)}`;
  return d.joined || d.collector.id === meId
    ? `${d.poolName} buys ${dayLabel(d.date)}`
    : `${d.poolName} buys ${dayLabel(d.date)}: chip in by then if you want in`;
}

function OweRow({ d, onPay }: { d: Debt; onPay: (d: Debt) => void }) {
  const refund = d.lines.some((l) => l.kind === 'refund');
  const name = d.person.nickname;
  return (
    <li className="money-card-row">
      <Avatar person={d.person} size={32} />
      <span className="row-main">
        <span className="row-title">{refund ? `You owe ${name} a refund` : `You owe ${name}`}</span>
        <span className="row-sub">
          {d.lines.map((l) => `${l.poolName} ${money(l.cents)}`).join(' + ')}
        </span>
      </span>
      <Button
        small
        aria-label={
          refund ? `Send ${name} a ${money(d.cents)} refund` : `Pay ${name} ${money(d.cents)}`
        }
        onClick={() => onPay(d)}
      >
        {refund ? 'Send' : 'Pay'} {money(d.cents)}
      </Button>
    </li>
  );
}

/**
 * Home's money card: what the viewer owes and has to confirm on the current trip, or "You're
 * all square" once nobody owes anybody. Hidden while the trip has no pools.
 */
export function MoneyCard({ home }: { home: HomeData }) {
  const me = useMe();
  const [pay, setPay] = useState<PayTarget | null>(null);
  const m = home.money;
  const trip = home.current;
  if (!m || !trip || !m.poolCount) return null;

  if (m.settled) {
    return (
      <Link to="/money" className="card money-square">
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
  const nothing = !m.oweCents && !m.owedCents && !m.toConfirm;

  return (
    <section className="card stack-sm money-card" aria-label="Money to-do">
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
          : lines.join(' · ')}
      </p>
      {m.owe.length || m.toConfirm ? (
        <ul className="money-card-rows">
          {m.owe.map((d) => (
            <OweRow
              key={`${d.person.id}:${d.lines[0]?.kind ?? 'share'}`}
              d={d}
              onPay={(debt) =>
                setPay({
                  kind: debt.lines.some((l) => l.kind === 'refund') ? 'refund' : 'pay',
                  tripId: m.tripId,
                  to: debt.person,
                  handles: debt.payHandles,
                  lines: debt.lines,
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
        </ul>
      ) : null}
      {m.next ? <p className="footnote money-next">{nextText(m.next, me.id)}</p> : null}
      {pay ? (
        <Suspense fallback={null}>
          <PaySheet target={pay} onClose={() => setPay(null)} />
        </Suspense>
      ) : null}
    </section>
  );
}
