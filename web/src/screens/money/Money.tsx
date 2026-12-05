import { useRef, useState } from 'react';
import { CircleCheck, History, PiggyBank, Plus } from 'lucide-react';
import { useHome, useMoney } from '../../api/queries';
import { ButtonLink, Row, RowLink } from '../../components/ui';
import { useMe } from '../../session';
import {
  ComingUp,
  ConfirmList,
  DebtRow,
  MoneyFallback,
  MoneyHeader,
  MoneyViews,
  OtherTrip,
  OwedRow,
  PaidForYou,
  Panel,
  SentList,
  elsewhereText,
  money,
  paidForMe,
  people,
  splitDebts,
  stuckForMe,
  stuckPay,
  tripLabel,
  useFocusLater,
  useTripParam,
  withTrip,
} from './parts';
import { cantConfirm } from './HomeCard';
import { PaySheet, type PayTarget } from './PaySheet';

/** Money · My to-do: who the viewer owes, payments to confirm, and what's coming up. */
export function Money() {
  const tripParam = useTripParam();
  // Another trip's to-do (same screen, other address) starts afresh: open rows, answers and
  // questions belong to the trip they were on.
  return <MoneyScreen key={tripParam ?? ''} tripParam={tripParam} />;
}

function MoneyScreen({ tripParam }: { tripParam: string | undefined }) {
  const me = useMe();
  const query = useMoney(tripParam);
  const home = useHome();
  const [pay, setPay] = useState<PayTarget | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const focusLater = useFocusLater(page);
  // After cancelling or answering a payment its banner or row may be gone: focus goes to the
  // summary at the top, which is always there.
  const backToSummary = () =>
    focusLater(() => page.current?.querySelector<HTMLElement>('[data-focus="summary"]'));
  const m = query.data;
  if (!m) return <MoneyFallback error={query.error} tripParam={tripParam} />;

  const current = home.data?.current?.id ?? null;
  const other = tripParam && tripParam !== current ? m.trip : null;
  const pools = new Map(m.pools.map((p) => [p.id, p]));
  const owe = splitDebts(m.me.owe);
  const owed = splitDebts(m.me.owed);
  const waiting = m.me.toConfirm.filter((p) => p.status === 'waiting');
  const owedTotal = m.me.owedCents + m.me.toConfirm.reduce((a, p) => a + p.cents, 0);
  const owePeople = new Set(owe.map((d) => d.person.id)).size;
  // Payments nobody can tap Got it on (the person paid can't open the trip anymore) and ones the
  // person paid said didn't arrive are the viewer's to answer, at the top; the rest wait.
  const stuck = m.me.sent.filter(stuckPay);
  const sentWaiting = m.me.sent.filter((p) => p.status === 'waiting' && !stuckPay(p));
  const sentAsk = m.me.sent.filter((p) => p.status === 'disputed' || stuckPay(p));
  const forMe = paidForMe(m.pools, m.me.sent, m.me.forMe, me.id);
  // Paid for the viewer, but nobody can tap Got it on it: its payer's to cancel.
  const forMeStuck = stuckForMe(m.me.forMe);
  const square =
    !owe.length &&
    !owed.length &&
    !m.me.toConfirm.length &&
    !m.me.sent.length &&
    !forMe.length &&
    !forMeStuck.length;
  const lastPast = !other ? home.data?.past[0] : undefined;

  return (
    <div className="page page-top" ref={page}>
      <MoneyHeader trip={m.trip} canCreate={m.canCreate} tripParam={tripParam} />
      <MoneyViews current="todo" tripParam={tripParam} />
      {other ? <OtherTrip trip={other} /> : null}

      <SentList payments={sentAsk} timeZone={m.trip.timeZone} onDone={backToSummary} />

      {!m.pools.length ? (
        <div className="card empty" tabIndex={-1} data-focus="summary">
          <span className="empty-icon">
            <PiggyBank size={30} aria-hidden="true" />
          </span>
          {m.trip.status === 'past' ? (
            <>
              <p className="section-title">No pools on this trip</p>
              <p className="lede">Nothing was pooled for {m.trip.name}.</p>
            </>
          ) : (
            <>
              <p className="section-title">No pools yet</p>
              <p className="lede">
                Start one for firewood, a kitchen run or anything the group buys together. Everyone
                sees every pool and every change.
              </p>
            </>
          )}
          {m.canCreate ? (
            <ButtonLink
              to={withTrip('/money/new', tripParam)}
              icon={<Plus size={20} aria-hidden="true" />}
            >
              New pool
            </ButtonLink>
          ) : null}
        </div>
      ) : square ? (
        <div className="card money-square" tabIndex={-1} data-focus="summary">
          <span className="row-icon row-icon-success">
            <CircleCheck size={20} aria-hidden="true" />
          </span>
          <span className="row-main">
            <strong>You’re all square</strong>
            <span className="row-sub">Nothing to pay or confirm on {m.trip.name}.</span>
          </span>
        </div>
      ) : (
        <section
          className="card money-summary"
          aria-label="Summary"
          tabIndex={-1}
          data-focus="summary"
        >
          <div className="money-stat">
            <span className="footnote">You owe</span>
            <span className="money-big">{money(m.me.oweCents)}</span>
            <span className="footnote">
              {owePeople
                ? `to ${people(owePeople)}`
                : sentWaiting.length + forMe.length
                  ? `${sentWaiting.length + forMe.length} waiting for Got it`
                  : stuck.length
                    ? cantConfirm(stuck.length)
                    : forMeStuck.length
                      ? forMeStuck.length === 1
                        ? 'A payment for you can’t be confirmed'
                        : `${forMeStuck.length} payments for you can’t be confirmed`
                      : 'All paid up'}
            </span>
          </div>
          <div className="money-stat">
            <span className="footnote">Owed to you</span>
            <span className="money-big">{money(owedTotal)}</span>
            <span className="footnote">
              {waiting.length
                ? `${waiting.length} ${waiting.length === 1 ? 'payment' : 'payments'} to confirm`
                : owed.length
                  ? `from ${people(new Set(owed.map((d) => d.person.id)).size)}`
                  : 'Nothing yet'}
            </span>
          </div>
          <p className="footnote money-summary-note">
            What you’re owed isn’t taken off what you owe.
          </p>
        </section>
      )}

      {owe.length ? (
        <Panel title="You owe" aside="Tap a name for each pool">
          <ul>
            {owe.map((g) => (
              <DebtRow
                key={`${g.person.id}:${g.kind}`}
                group={g}
                pools={pools}
                onPay={(d) =>
                  setPay({
                    kind: d.kind === 'refund' ? 'refund' : 'pay',
                    tripId: m.trip.id,
                    to: d.person,
                    handles: d.payHandles,
                    lines: d.lines,
                    countsWhenSent: d.countsWhenSent,
                  })
                }
              />
            ))}
          </ul>
        </Panel>
      ) : null}

      {/* Keyed by trip: answers on one trip's screen don't carry over to another's. */}
      <ConfirmList
        key={m.trip.id}
        payments={m.me.toConfirm}
        timeZone={m.trip.timeZone}
        onDone={backToSummary}
      />

      {owed.length ? (
        <Panel title="Owed to you" aside="Not paid yet">
          <ul>
            {owed.map((g) => (
              <OwedRow key={`${g.person.id}:${g.kind}`} group={g} />
            ))}
          </ul>
        </Panel>
      ) : null}

      {sentWaiting.length || forMe.length || forMeStuck.length ? (
        <Panel title="Your payments" aside="Waiting for Got it">
          <SentList payments={sentWaiting} timeZone={m.trip.timeZone} onDone={backToSummary} />
          <PaidForYou items={forMe} stuck={forMeStuck} />
        </Panel>
      ) : null}

      {m.me.comingUp.length ? (
        <Panel title="Coming up">
          <ComingUp deadlines={m.me.comingUp} pools={m.pools} timeZone={m.trip.timeZone} />
        </Panel>
      ) : null}

      <div className="list" role="group" aria-label="Past trips and history">
        {m.elsewhere.map((e) => (
          <RowLink
            key={e.trip.id}
            to={e.trip.id === current ? '/money' : withTrip('/money', e.trip.id)}
            title={`From ${tripLabel(e.trip)}`}
            sub={elsewhereText(e)}
          />
        ))}
        {/* Only when no other trip has anything left: no debts, nothing to confirm or check. */}
        {!m.elsewhere.length && lastPast ? (
          <Row
            icon={<CircleCheck size={18} aria-hidden="true" />}
            title={`Nothing left from ${lastPast.startDate.slice(0, 4)}`}
            sub="Unpaid debts get reminders until paid or forgiven"
          />
        ) : null}
        <RowLink
          to={withTrip('/money/history', tripParam)}
          icon={<History size={18} aria-hidden="true" />}
          title="Change history"
          sub="Every pledge, payment and edit · visible to all"
        />
      </div>

      <PaySheet target={pay} onClose={() => setPay(null)} />
    </div>
  );
}
