import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  checkAmount,
  checkComment,
  dayLabel,
  todayIn,
  toPay,
  toRefund,
  type PersonLite,
  type PersonProfile,
  type PoolDetail,
  type PoolPerson,
} from '@dg/shared/client';
import {
  ChevronDown,
  ExternalLink,
  HandCoins,
  Pencil,
  Send,
  ShoppingCart,
  Trash2,
  UserRoundPen,
  Wrench,
  ZoomIn,
} from 'lucide-react';
import { api, errorMessage, isApiError } from '../../api/client';
import { keys, moneyChanged, useHome, usePool } from '../../api/queries';
import { Avatar } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import {
  Banner,
  Button,
  ButtonLink,
  FormError,
  NavBar,
  RowButton,
  RowLink,
  Segmented,
  Spinner,
} from '../../components/ui';
import { campTime, listNames, plural } from '../../lib/format';
import { useMe, useNow, useToast } from '../../session';
import { eventText } from './history';
import {
  Chip,
  ConfirmList,
  Legend,
  MoneyBar,
  MoneyField,
  Panel,
  Stepper,
  amountText,
  campDay,
  daysAway,
  modeLabel,
  money,
  shortMoney,
  startedBought,
  useName,
  useTripParam,
  withTrip,
} from './parts';
import { PaySheet, type PayTarget } from './PaySheet';
import { useCollectors } from './PoolForm';

/** Every pool action answers with the pool as it is now. */
function useAction<T>(pool: PoolDetail, run: (v: T) => Promise<{ pool: PoolDetail }>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (r) => {
      client.setQueryData(keys.pool(pool.id), r.pool);
      moneyChanged(client);
    },
  });
}

const path = (pool: PoolDetail, rest = '') => `/api/pools/${encodeURIComponent(pool.id)}${rest}`;

/** "$13.31 each, split 14 ways · 6 pay $13.32 so it adds up" */
function splitText(pool: PoolDetail): string | null {
  const shares = pool.people.filter((p) => p.shareCents > 0).map((p) => p.shareCents);
  if (!shares.length) return null;
  const low = Math.min(...shares);
  const high = Math.max(...shares);
  const n = shares.length;
  const extra = shares.filter((c) => c === high).length;
  return low === high
    ? `${money(low)} each, split ${n} ways`
    : `${money(low)} each, split ${n} ways · ${extra} ${extra === 1 ? 'pays' : 'pay'} ${money(high)} so it adds up`;
}

// ---- The top: how far it's got ----

function Summary({ pool, timeZone }: { pool: PoolDetail; timeZone: string }) {
  const me = useMe();
  const now = useNow();
  const [zoom, setZoom] = useState(false);
  const t = pool.totals;
  const expense = startedBought(pool);
  const bought = pool.status === 'bought';
  const collector = pool.collector.id === me.id ? 'you' : pool.collector.nickname;
  const Collector = collector === 'you' ? 'You' : collector;
  const waiting = pool.people.filter((p) => !p.isCollector && p.waitingCents > 0);
  const today = todayIn(timeZone, now);
  const split = pool.mode === 'pledge' ? null : splitText(pool);
  const owed = Math.max(0, t.targetCents - t.paidCents);
  const toGo = pool.mode === 'pledge' ? t.targetCents - t.pledgedCents : 0;
  const barLabel =
    pool.mode === 'pledge' && !bought
      ? `Paid ${shortMoney(t.paidCents)}, pledged ${shortMoney(t.pledgedCents)} of the ${shortMoney(t.targetCents)} goal`
      : `Paid ${money(t.paidCents)}, owed ${money(owed)} of ${money(t.targetCents)}`;

  return (
    <section
      className="card stack-sm pool-summary"
      aria-label={expense ? 'Expense summary' : 'Pool summary'}
    >
      {expense ? (
        <div className="pool-expense-head">
          {pool.receipt ? (
            <button
              type="button"
              className="receipt-thumb"
              aria-label="Receipt photo. Tap to zoom"
              onClick={() => setZoom(true)}
            >
              <img src={pool.receipt.url} alt="" />
              <ZoomIn size={16} aria-hidden="true" className="receipt-zoom-icon" />
            </button>
          ) : null}
          <div className="stack-sm">
            <span className="cluster">
              <Chip tone="dark">Already bought</Chip>
              <Chip>{modeLabel(pool)}</Chip>
            </span>
            <span className="money-big">{money(t.targetCents)}</span>
            <span className="footnote">
              {Collector} bought it
              {pool.boughtAt ? ` · ${dayLabel(todayIn(timeZone, pool.boughtAt))}` : ''} · everyone
              repays {collector === 'you' ? 'you' : collector}
            </span>
          </div>
        </div>
      ) : (
        <>
          <div className="pool-collector">
            <Avatar person={pool.collector} size={32} />
            <span className="row-main">
              <strong>{collector === 'you' ? 'You collect' : `${collector} collects`}</strong>
              <span className="footnote">
                {modeLabel(pool)}
                {bought ? ' · bought' : ''}
              </span>
            </span>
          </div>
          {pool.mode === 'pledge' ? (
            <p className="pool-progress">
              <span className="money-big">{shortMoney(t.pledgedCents)}</span> pledged of{' '}
              {shortMoney(t.targetCents)}
            </p>
          ) : (
            <p className="pool-progress">
              <span className="money-big">{money(t.targetCents)}</span>
              {bought ? ' final cost' : ' to split'}
            </p>
          )}
          {pool.mode === 'pledge' && !bought ? (
            <p className="footnote">
              {toGo > 0
                ? `${shortMoney(toGo)} to go`
                : toGo < 0
                  ? `${shortMoney(-toGo)} over the goal`
                  : 'Fully pledged'}
            </p>
          ) : null}
        </>
      )}
      {split ? <p className="footnote">{split}</p> : null}
      {t.payerCount ? (
        <p className="footnote">
          <strong>
            {t.paidCount} of {t.payerCount} paid{expense ? ' back' : ''}
          </strong>
          {waiting.length ? ` · ${waiting.length} waiting` : ''}
          {t.payerCount - t.paidCount - waiting.length > 0
            ? ` · ${t.payerCount - t.paidCount - waiting.length} to go`
            : ''}
        </p>
      ) : null}

      <MoneyBar
        paid={t.paidCents}
        pledged={pool.mode === 'pledge' && !bought ? t.pledgedCents : t.targetCents}
        of={t.targetCents}
        label={barLabel}
      />
      <Legend
        items={[
          {
            tone: 'paid',
            label: `Paid ${shortMoney(t.paidCents)}${t.paidCents && pool.mode !== 'pledge' ? ` incl. ${collector === 'you' ? 'your' : `${collector}’s`} share` : ''}`,
          },
          pool.mode === 'pledge' && !bought
            ? { tone: 'rest', label: `Pledged ${shortMoney(t.pledgedCents)}` }
            : { tone: 'rest', label: `Owed ${shortMoney(owed)}` },
        ]}
      />
      {waiting.length ? (
        <p className="footnote">
          {shortMoney(waiting.reduce((a, p) => a + p.waitingCents, 0))} waiting for{' '}
          {collector === 'you' ? 'your' : `${collector}’s`} Got it ·{' '}
          {listNames(waiting.map((p) => p.person.nickname))}
        </p>
      ) : null}
      {t.shortCents > 0 ? (
        <p className="footnote">
          Pledges came to {shortMoney(t.shortCents)} less than the cost; {collector} covers the
          rest.
        </p>
      ) : null}
      {pool.payBy || (pool.buyOn && !bought) || (bought && !expense) ? (
        <div className="cluster pool-dates">
          {pool.payBy ? (
            <Chip tone={pool.mine.toPayCents && pool.payBy < today ? 'danger' : 'plain'}>
              Pay by {dayLabel(pool.payBy)} · {daysAway(pool.payBy, today).text}
            </Chip>
          ) : null}
          {pool.buyOn && !bought ? <Chip>Buys {dayLabel(pool.buyOn)}</Chip> : null}
          {bought && !expense && pool.boughtAt ? (
            <Chip tone="dark">Bought {campDay(pool.boughtAt, timeZone, now)}</Chip>
          ) : null}
        </div>
      ) : null}

      {pool.receipt ? (
        <Sheet open={zoom} onClose={() => setZoom(false)} title="Receipt" closeLabel="Close">
          <img
            className="receipt-full"
            src={pool.receipt.url}
            alt={`Receipt for ${pool.name}, ${money(t.targetCents)}`}
          />
          <p className="footnote center">Pinch to zoom · tap Close when you’re done</p>
        </Sheet>
      ) : null}
    </section>
  );
}

// ---- The viewer's part: pledge, opt in, pay ----

function PledgeEditor({
  pool,
  onDone,
  initial,
}: {
  pool: PoolDetail;
  onDone: () => void;
  initial: number;
}) {
  const [value, setValue] = useState(amountText(initial));
  const checked = checkAmount(value, 'pledge');
  const save = useAction(pool, (cents: number) =>
    api.put<{ pool: PoolDetail }>(path(pool, '/pledge'), { cents }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (checked.ok) save.mutate(checked.cents, { onSuccess: onDone });
  };
  const changing = pool.mine.pledgeCents !== null;
  return (
    <form className="stack-sm" onSubmit={submit}>
      <p className="label">{changing ? 'Change your pledge' : 'Your pledge'}</p>
      <Stepper
        value={value}
        onChange={setValue}
        label="Pledge amount"
        less="Pledge $5 less"
        more="Pledge $5 more"
      />
      {!checked.ok && value.trim() ? <p className="field-error">{checked.error}</p> : null}
      <p className="hint">Any amount works. The change shows up in the history.</p>
      <div className="cluster">
        {changing ? (
          <Button variant="quiet" small onClick={onDone}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" small busy={save.isPending} disabled={!checked.ok}>
          {changing ? 'Save pledge' : `Pledge ${checked.ok ? shortMoney(checked.cents) : ''}`}
        </Button>
      </div>
      <FormError message={save.error ? errorMessage(save.error) : null} />
    </form>
  );
}

function MyPart({ pool, onPay }: { pool: PoolDetail; onPay: (t: PayTarget) => void }) {
  const me = useMe();
  const now = useNow();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const mine = pool.mine;
  const myPaid = pool.people.find((p) => p.person.id === me.id)?.paidCents ?? 0;
  const collector = pool.collector.nickname;
  const bought = pool.status === 'bought';
  const withdraw = useAction(pool, () => api.del<{ pool: PoolDetail }>(path(pool, '/pledge')));
  const optin = useAction(pool, (on: boolean) =>
    api.put<{ pool: PoolDetail }>(path(pool, '/optin'), { in: on }),
  );
  const waive = useAction(pool, () => api.post<{ pool: PoolDetail }>(path(pool, '/waive')));
  const error = withdraw.error ?? optin.error ?? waive.error;

  if (pool.collector.id === me.id) {
    return (
      <section className="card stack-sm" aria-label="Your part">
        <p className="label">Your part</p>
        <p className="callout">
          People pay you and you tap Got it.
          {mine.shareCents ? ` Your own share (${money(mine.shareCents)}) counts as paid.` : ''}
        </p>
      </section>
    );
  }

  const pay = (start?: PayTarget['start']) =>
    onPay({
      kind: 'pay',
      tripId: pool.tripId,
      to: pool.collector,
      handles: pool.collectorHandles,
      lines: mine.toPayCents
        ? [
            {
              poolId: pool.id,
              poolName: pool.name,
              cents: mine.toPayCents,
              payBy: pool.payBy,
              kind: 'share',
            },
          ]
        : [],
      poolId: pool.id,
      start,
    });

  const pledged = pool.mode === 'pledge' && mine.pledgeCents !== null;
  const canChange = pool.mode === 'pledge' && pool.can.join && !bought;
  const until = pool.buyOn ? ` until ${dayLabel(pool.buyOn)}` : ' until it’s bought';
  const refund = toRefund(mine.balanceCents, mine.waitingCents);
  const othersOwe = pool.people.some(
    (p) => !p.isCollector && p.person.id !== me.id && toPay(p.balanceCents, p.waitingCents) > 0,
  );

  let title: string;
  let line: ReactNode;
  if (pool.mode === 'pledge') {
    title = 'Your pledge';
    if (!pledged && !mine.shareCents && myPaid === 0) {
      line = pool.can.join
        ? `Pledge any amount toward the ${shortMoney(pool.goalCents)} goal. You can change it${until}.`
        : bought
          ? 'Pledges are locked: it’s been bought.'
          : 'Only people going on the trip can pledge.';
    } else {
      line = `${shortMoney(mine.pledgeCents ?? mine.shareCents)}${
        bought && mine.shareCents !== (mine.pledgeCents ?? 0)
          ? ` pledged · your share is ${money(mine.shareCents)}`
          : ''
      }`;
    }
  } else if (pool.mode === 'optin') {
    title = 'Your share';
    line =
      mine.inPool && mine.shareCents
        ? `You’re in · ${money(mine.shareCents)}`
        : pool.can.join
          ? `Tap I’m in to share it${splitText(pool) ? ` (now ${splitText(pool)})` : ''}.`
          : bought && !startedBought(pool)
            ? 'It’s been bought, so it’s too late to opt in.'
            : 'Only people going on the trip can opt in.';
  } else {
    title = 'Your share';
    line = mine.shareCents
      ? money(mine.shareCents)
      : 'Even splits are shared by everyone going. You’re not going, so it isn’t yours.';
  }

  const state =
    mine.state === 'owes'
      ? myPaid > 0
        ? `${money(mine.toPayCents)} left to pay`
        : 'not paid yet'
      : mine.state === 'waiting'
        ? `${money(mine.waitingCents)} waiting for ${collector}’s Got it`
        : mine.state === 'paid'
          ? 'paid · confirmed'
          : mine.state === 'forgiven'
            ? `${collector} forgave it`
            : mine.state === 'refund'
              ? refund
                ? `${collector} owes you a ${money(refund)} refund`
                : 'your refund is waiting for your Got it'
              : null;

  return (
    <section className="card stack-sm my-part" aria-label={title}>
      <div className="my-part-head">
        <Avatar person={me} size={32} />
        <span className="row-main">
          <span className="label">{title}</span>
          <span className="callout">
            {line}
            {state && (mine.shareCents || myPaid || pledged) ? ` · ${state}` : ''}
          </span>
          {canChange && pledged ? (
            <span className="footnote">Change or withdraw{until}</span>
          ) : null}
          {pool.payBy && mine.toPayCents ? (
            <span className="footnote">
              Pay {collector} by {dayLabel(pool.payBy)} ·{' '}
              {daysAway(pool.payBy, todayIn(pool.trip.timeZone, now)).text}
            </span>
          ) : null}
        </span>
      </div>

      {editing || (canChange && !pledged) ? (
        <PledgeEditor
          pool={pool}
          initial={
            mine.pledgeCents ??
            Math.min(2000, Math.max(500, pool.goalCents - pool.totals.pledgedCents))
          }
          onDone={() => setEditing(false)}
        />
      ) : confirming ? (
        <div className="stack-sm confirm-box" role="group" aria-label="Withdraw your pledge?">
          <p className="callout">
            Withdraw your {shortMoney(mine.pledgeCents ?? 0)} pledge? You can pledge again
            {pool.buyOn
              ? ` until ${collector} buys on ${dayLabel(pool.buyOn)}`
              : ' until it’s bought'}
            .
          </p>
          <div className="cluster">
            <Button small variant="quiet" onClick={() => setConfirming(false)}>
              Keep it
            </Button>
            <Button
              small
              variant="danger"
              busy={withdraw.isPending}
              onClick={() => withdraw.mutate(undefined, { onSuccess: () => setConfirming(false) })}
            >
              Withdraw
            </Button>
          </div>
        </div>
      ) : (
        <div className="cluster my-part-actions">
          {mine.toPayCents > 0 ? (
            <Button
              small
              className="btn-pill"
              aria-label={`Pay ${collector} ${money(mine.toPayCents)}`}
              onClick={() => pay()}
            >
              Pay {shortMoney(mine.toPayCents)}
            </Button>
          ) : null}
          {canChange && pledged ? (
            <>
              <Button small variant="secondary" onClick={() => setEditing(true)}>
                Change amount
              </Button>
              <Button small variant="quiet" onClick={() => setConfirming(true)}>
                Withdraw
              </Button>
            </>
          ) : null}
          {pool.mode === 'optin' && pool.can.join ? (
            mine.inPool && mine.shareCents ? (
              <Button
                small
                variant="quiet"
                busy={optin.isPending}
                onClick={() => optin.mutate(false)}
              >
                Opt out
              </Button>
            ) : (
              <Button small busy={optin.isPending} onClick={() => optin.mutate(true)}>
                I’m in
              </Button>
            )
          ) : null}
          {mine.state === 'refund' && refund > 0 ? (
            <Button
              small
              variant="quiet"
              busy={waive.isPending}
              aria-label={`Let ${collector} keep your ${money(refund)} refund`}
              onClick={() => waive.mutate(undefined)}
            >
              Keep the refund
            </Button>
          ) : null}
        </div>
      )}
      {!editing && !confirming && (mine.toPayCents > 0 || othersOwe) ? (
        <div className="cluster">
          {mine.toPayCents > 100 ? (
            <Button small variant="plain" onClick={() => pay('parts')}>
              Pay in parts
            </Button>
          ) : null}
          {othersOwe ? (
            <Button small variant="plain" onClick={() => pay('someone')}>
              Pay for someone else
            </Button>
          ) : null}
        </div>
      ) : null}
      {mine.state === 'refund' && refund > 0 ? (
        <p className="footnote">
          {collector} sends it back, then you tap Got it. Or let them keep it.
        </p>
      ) : null}
      <FormError message={error ? errorMessage(error) : null} />
    </section>
  );
}

// ---- Collector tools ----

function MarkBought({ pool, onClose }: { pool: PoolDetail; onClose: () => void }) {
  const bought = pool.status === 'bought';
  const [value, setValue] = useState(amountText(pool.finalCents ?? pool.goalCents));
  const checked = checkAmount(value, 'final cost');
  const save = useAction(pool, (finalCents: number) =>
    api.post<{ pool: PoolDetail }>(path(pool, '/bought'), { finalCents }),
  );
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (checked.ok) save.mutate(checked.cents, { onSuccess: onClose });
      }}
    >
      <MoneyField
        label="Final cost"
        value={value}
        onChange={setValue}
        error={!checked.ok && value.trim() ? checked.error : null}
        hint={
          pool.mode === 'pledge'
            ? `Pledges lock. If they add up to more, shares shrink in proportion and the extra is refunded; if less, ${pool.collector.nickname} covers the rest.`
            : 'Shares are worked out again from the final cost, exact to the cent.'
        }
      />
      <Button type="submit" busy={save.isPending} disabled={!checked.ok}>
        {bought ? 'Save final cost' : 'Mark as bought'}
      </Button>
      <p className="footnote muted">People whose share changes are told. It’s logged.</p>
      <FormError message={save.error ? errorMessage(save.error) : null} />
    </form>
  );
}

function HandOff({ pool, onClose }: { pool: PoolDetail; onClose: () => void }) {
  const me = useMe();
  const people = useCollectors(pool.tripId).filter((p) => p.id !== pool.collector.id);
  const save = useAction(pool, (userId: string) =>
    api.post<{ pool: PoolDetail }>(path(pool, '/collector'), { userId }),
  );
  return (
    <>
      <p className="callout muted">
        From now on they collect: people pay them and they tap Got it. Payments already waiting stay
        with {pool.collector.id === me.id ? 'you' : pool.collector.nickname}.
      </p>
      <div className="list" role="group" aria-label="Hand collecting to">
        {people.map((p) => (
          <RowButton
            key={p.id}
            leading={<Avatar person={p} size={32} />}
            title={`${p.nickname}${p.id === me.id ? ' (you)' : ''}${p.kind === 'guest' ? ' · guest' : ''}`}
            disabled={save.isPending}
            onClick={() => save.mutate(p.id, { onSuccess: onClose })}
          />
        ))}
      </div>
      <FormError message={save.error ? errorMessage(save.error) : null} />
    </>
  );
}

function Forgive({ pool, onClose }: { pool: PoolDetail; onClose: () => void }) {
  const owing = pool.people.filter(
    (p) => !p.isCollector && toPay(p.balanceCents, p.waitingCents) > 0,
  );
  const [who, setWho] = useState<PoolPerson | null>(null);
  const [value, setValue] = useState('');
  const checked = checkAmount(value, 'amount');
  const save = useAction(pool, (v: { userId: string; cents: number }) =>
    api.post<{ pool: PoolDetail }>(path(pool, '/forgive'), v),
  );
  if (!owing.length) return <p className="callout">Nobody owes anything on this pool.</p>;
  if (!who) {
    return (
      <>
        <p className="callout muted">Who should owe less? It’s logged for everyone.</p>
        <div className="list" role="group" aria-label="Forgive someone">
          {owing.map((p) => (
            <RowButton
              key={p.person.id}
              leading={<Avatar person={p.person} size={32} />}
              title={p.person.nickname}
              value={money(toPay(p.balanceCents, p.waitingCents))}
              chevron
              onClick={() => {
                setWho(p);
                setValue(amountText(toPay(p.balanceCents, p.waitingCents)));
              }}
            />
          ))}
        </div>
      </>
    );
  }
  const max = toPay(who.balanceCents, who.waitingCents);
  const over = checked.ok && checked.cents > max;
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (checked.ok && !over)
          save.mutate({ userId: who.person.id, cents: checked.cents }, { onSuccess: onClose });
      }}
    >
      <p className="callout">
        {who.person.nickname} owes {money(max)} on {pool.name}.
      </p>
      <MoneyField
        label="Forgive"
        value={value}
        onChange={setValue}
        error={
          over
            ? `That’s more than ${who.person.nickname} owes.`
            : !checked.ok && value.trim()
              ? checked.error
              : null
        }
        hint="All of it, or part. They’re told, and it’s in the history."
      />
      <Button type="submit" busy={save.isPending} disabled={!checked.ok || over}>
        Forgive {checked.ok ? money(checked.cents) : ''}
      </Button>
      <Button variant="quiet" onClick={() => setWho(null)}>
        Pick someone else
      </Button>
      <FormError message={save.error ? errorMessage(save.error) : null} />
    </form>
  );
}

function DeletePool({ pool, onClose }: { pool: PoolDetail; onClose: () => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const tripParam = useTripParam();
  const remove = useMutation({
    mutationFn: () => api.del(path(pool)),
    onSuccess: () => {
      onClose();
      client.removeQueries({ queryKey: keys.pool(pool.id) });
      moneyChanged(client);
      toast('Pool deleted. Restore it from the change history for 30 days.');
      void navigate(withTrip('/money/pools', tripParam), { replace: true });
    },
  });
  return (
    <>
      <p className="callout">
        {pool.name} goes to the trash for 30 days: restore it from the change history. Payments
        still waiting on it are cancelled. A pool with confirmed payments can’t be deleted: forgive
        or refund instead.
      </p>
      <Button
        variant="danger"
        busy={remove.isPending}
        icon={<Trash2 size={20} aria-hidden="true" />}
        onClick={() => remove.mutate()}
      >
        Delete pool
      </Button>
      <FormError message={remove.error ? errorMessage(remove.error) : null} />
    </>
  );
}

type Tool = 'bought' | 'handoff' | 'forgive' | 'delete';

function CollectorTools({ pool }: { pool: PoolDetail }) {
  const me = useMe();
  const tripParam = useTripParam();
  const [open, setOpen] = useState(false);
  const [tool, setTool] = useState<Tool | null>(null);
  const bought = pool.status === 'bought';
  const expense = startedBought(pool);
  const who = pool.collector.id === me.id ? 'you' : pool.collector.nickname;
  const close = () => setTool(null);
  const titles: Record<Tool, string> = {
    bought: bought ? 'Change final cost' : 'Mark as bought',
    handoff: 'Hand off collecting',
    forgive: 'Forgive a debt',
    delete: 'Delete this pool?',
  };
  return (
    <section className="card stack-sm" aria-label="Collector tools">
      <button
        type="button"
        className="disclosure"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="row-icon">
          <Wrench size={18} aria-hidden="true" />
        </span>
        <span className="row-main">
          <strong>Collector tools</strong>
          <span className="row-sub">
            Only {who === 'you' ? 'you' : who}, organizers and admins see this
          </span>
        </span>
        <ChevronDown size={20} aria-hidden="true" className="disclosure-icon" />
      </button>
      {open ? (
        <div className="list tools">
          {!expense ? (
            <RowButton
              icon={<ShoppingCart size={18} aria-hidden="true" />}
              title={bought ? 'Change final cost' : 'Mark as bought'}
              sub={
                bought
                  ? 'Shares adjust to the new cost'
                  : 'Enter the final cost; pledges lock, shares adjust'
              }
              chevron
              onClick={() => setTool('bought')}
            />
          ) : null}
          <RowLink
            to={withTrip(`/money/pools/${pool.id}/edit`, tripParam)}
            icon={<Pencil size={18} aria-hidden="true" />}
            title="Edit pool"
            sub={`Name, ${expense ? 'cost' : 'goal'}, items, deadline, notes, link, photos`}
          />
          <RowButton
            icon={<UserRoundPen size={18} aria-hidden="true" />}
            title="Hand off collecting"
            sub="Someone else collects from now on"
            chevron
            onClick={() => setTool('handoff')}
          />
          {pool.can.forgive ? (
            <RowButton
              icon={<HandCoins size={18} aria-hidden="true" />}
              title="Forgive a debt"
              sub="Only the collector · it’s logged"
              chevron
              onClick={() => setTool('forgive')}
            />
          ) : null}
          <RowButton
            icon={<Trash2 size={18} aria-hidden="true" />}
            title="Delete pool"
            sub="Restorable for 30 days"
            danger
            onClick={() => setTool('delete')}
          />
        </div>
      ) : null}
      <Sheet open={tool !== null} onClose={close} title={tool ? titles[tool] : ''}>
        {tool === 'bought' ? <MarkBought pool={pool} onClose={close} /> : null}
        {tool === 'handoff' ? <HandOff pool={pool} onClose={close} /> : null}
        {tool === 'forgive' ? <Forgive pool={pool} onClose={close} /> : null}
        {tool === 'delete' ? <DeletePool pool={pool} onClose={close} /> : null}
      </Sheet>
    </section>
  );
}

// ---- Tabs ----

function Overview({ pool }: { pool: PoolDetail }) {
  const now = useNow();
  const total = pool.items.reduce((a, i) => a + i.qty * i.unitCents, 0);
  const [zoom, setZoom] = useState<string | null>(null);
  const host = (() => {
    try {
      return pool.link ? new URL(pool.link).hostname.replace(/^www\./, '') : null;
    } catch {
      return null;
    }
  })();
  const empty =
    !pool.items.length && !pool.link && !pool.notes && !pool.photos.length && !pool.receipt;
  return (
    <div className="stack">
      {pool.items.length ? (
        <Panel
          title="What it buys"
          aside={
            total === pool.totals.targetCents
              ? `Itemized · adds up to the ${pool.status === 'bought' ? 'cost' : 'goal'}`
              : 'Itemized'
          }
        >
          <ul>
            {pool.items.map((i, n) => (
              <li key={n} className="item-row">
                <span className="row-main">
                  <span className="row-title">{i.name}</span>
                  <span className="row-sub">
                    {i.qty} × {shortMoney(i.unitCents)}
                  </span>
                </span>
                <span className="amount-sm">{shortMoney(i.qty * i.unitCents)}</span>
              </li>
            ))}
            <li className="item-row item-total">
              <span className="row-main">
                <span className="row-title">Total</span>
                {total === pool.totals.targetCents ? (
                  <span className="row-sub">
                    = the {pool.status === 'bought' ? 'cost' : 'goal'}
                  </span>
                ) : null}
              </span>
              <span className="amount-sm">{shortMoney(total)}</span>
            </li>
          </ul>
          {pool.mode === 'pledge' && pool.status === 'open' ? (
            <p className="footnote panel-foot">
              If the final cost is different, shares are recalculated and any extra is refunded in
              proportion to pledges.
            </p>
          ) : null}
        </Panel>
      ) : null}
      {pool.link ? (
        <a className="card link-card" href={pool.link} target="_blank" rel="noopener noreferrer">
          <span className="row-icon">
            <ExternalLink size={18} aria-hidden="true" />
          </span>
          <span className="row-main">
            <strong>{host ?? 'Store link'}</strong>
            <span className="row-sub">Opens in your browser</span>
          </span>
        </a>
      ) : null}
      {pool.photos.length ? (
        <ul className="photo-grid">
          {pool.photos.map((p, n) => (
            <li key={p.id}>
              <button
                type="button"
                className="photo-button"
                aria-label={`Photo ${n + 1} of ${pool.photos.length}. Tap to zoom`}
                onClick={() => setZoom(p.url)}
              >
                <img src={p.url} alt="" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {pool.notes ? <p className="card pre-line">{pool.notes}</p> : null}
      {pool.receipt && !startedBought(pool) ? (
        <button
          type="button"
          className="card receipt-row"
          onClick={() => setZoom(pool.receipt!.url)}
        >
          <span className="receipt-thumb">
            <img src={pool.receipt.url} alt="" />
          </span>
          <span className="row-main">
            <strong>Receipt</strong>
            <span className="row-sub">Tap to zoom</span>
          </span>
        </button>
      ) : null}
      {empty ? <p className="callout muted">No items, notes or photos yet.</p> : null}
      <p className="footnote muted">
        Started by {pool.createdBy.nickname} · {campDay(pool.createdAt, pool.trip.timeZone, now)}
      </p>
      <Sheet
        open={zoom !== null}
        onClose={() => setZoom(null)}
        title={pool.name}
        closeLabel="Close"
      >
        {zoom ? <img className="receipt-full" src={zoom} alt={`A photo for ${pool.name}`} /> : null}
      </Sheet>
    </div>
  );
}

/** "Pledged", "Waiting for Got it", "Confirmed", "Not paid", "Bought it". */
function personState(pool: PoolDetail, p: PoolPerson): { text: string; amount: number } {
  const amount = pool.mode === 'pledge' ? (p.pledgeCents ?? p.shareCents) : p.shareCents;
  if (p.isCollector) return { text: startedBought(pool) ? 'Bought it' : 'Collects', amount };
  switch (p.state) {
    case 'owes':
      if (p.paidCents > 0)
        return {
          text: `Paid ${shortMoney(p.paidCents)} · ${shortMoney(p.balanceCents)} to go`,
          amount,
        };
      return {
        text: pool.mode === 'pledge' && pool.status === 'open' ? 'Pledged' : 'Not paid',
        amount,
      };
    case 'waiting':
      return { text: 'Waiting for Got it', amount };
    case 'paid':
      return { text: 'Confirmed', amount };
    case 'forgiven':
      return { text: 'Forgiven', amount };
    case 'refund':
      return { text: `Owed a ${money(-p.balanceCents)} refund`, amount };
    default:
      return { text: 'Not in', amount };
  }
}

function RefundSheet({
  pool,
  person,
  onClose,
}: {
  pool: PoolDetail;
  person: PersonLite | null;
  onClose: () => void;
}) {
  // Their payment apps, for the pay buttons.
  const profile = useQuery({
    queryKey: keys.person(person?.id ?? ''),
    enabled: !!person,
    queryFn: () =>
      api
        .get<{ person: PersonProfile }>(`/api/people/${encodeURIComponent(person!.id)}`)
        .then((r) => r.person),
  });
  const p = person ? pool.people.find((x) => x.person.id === person.id) : undefined;
  const cents = p ? toRefund(p.balanceCents, p.waitingCents) : 0;
  const ready = !!person && (!profile.isPending || !!profile.data);
  return (
    <PaySheet
      target={
        person && ready && cents > 0
          ? {
              kind: 'refund',
              tripId: pool.tripId,
              to: person,
              handles: profile.data?.payHandles ?? {},
              lines: [
                { poolId: pool.id, poolName: pool.name, cents, payBy: pool.payBy, kind: 'refund' },
              ],
            }
          : null
      }
      onClose={onClose}
    />
  );
}

function People({ pool }: { pool: PoolDetail }) {
  const me = useMe();
  const name = useName();
  const [all, setAll] = useState(false);
  const [refundTo, setRefundTo] = useState<PersonLite | null>(null);
  const shown = pool.people.filter(
    (p) => p.isCollector || p.shareCents > 0 || (p.pledgeCents ?? 0) > 0 || p.balanceCents !== 0,
  );
  // Mine first, then the collector, then whoever still owes; the confirmed fold at the end.
  const order = (p: PoolPerson) =>
    p.person.id === me.id ? 0 : p.isCollector ? 1 : p.state === 'paid' ? 3 : 2;
  const sorted = [...shown].sort((a, b) => order(a) - order(b));
  const paid = sorted.filter((p) => order(p) === 3);
  const fold = paid.length >= 3;
  const top = fold ? sorted.filter((p) => order(p) !== 3) : sorted;
  const total = pool.mode === 'pledge' ? pool.totals.pledgedCents : pool.totals.targetCents;
  const row = (p: PoolPerson) => {
    const s = personState(pool, p);
    const back = toRefund(p.balanceCents, p.waitingCents);
    return (
      <li key={p.person.id} className="person-money">
        <Avatar person={p.person} size={28} />
        <span className="row-main">
          <span className="row-title">{name(p.person)}</span>
          <span className="row-sub">{s.text}</span>
        </span>
        {pool.can.forgive && p.state === 'refund' && back > 0 ? (
          <Button
            small
            variant="secondary"
            icon={<Send size={16} aria-hidden="true" />}
            aria-label={`Send ${p.person.nickname} a ${money(back)} refund`}
            onClick={() => setRefundTo(p.person)}
          >
            Send refund
          </Button>
        ) : null}
        <span className="amount-sm">{money(s.amount)}</span>
      </li>
    );
  };
  return (
    <div className="stack-sm">
      <p className="footnote">
        {plural(pool.totals.peopleCount, 'person', 'people')} · {shortMoney(total)}
        {pool.mode === 'pledge' && pool.status === 'open'
          ? ' · only people going can pledge'
          : pool.mode === 'optin' && pool.can.join
            ? ' · only people going can opt in'
            : ''}
      </p>
      {shown.length ? (
        <section className="panel" aria-label={pool.mode === 'pledge' ? 'Pledges' : 'Who has paid'}>
          <ul>
            {top.map(row)}
            {fold ? (
              <li>
                <button
                  type="button"
                  className="person-money fold-toggle"
                  aria-expanded={all}
                  aria-label={`${paid.length} confirmed, ${shortMoney(
                    paid.reduce((a, p) => a + p.paidCents, 0),
                  )}. ${all ? 'Show fewer' : `Show all ${shown.length}`}`}
                  onClick={() => setAll((a) => !a)}
                >
                  <span className="faces" aria-hidden="true">
                    {paid.slice(0, 6).map((p) => (
                      <Avatar key={p.person.id} person={p.person} size={24} />
                    ))}
                  </span>
                  <span className="row-main">
                    <span className="row-title">{paid.length} confirmed</span>
                    <span className="row-sub">
                      {all ? 'Show fewer' : `Show all ${shown.length}`}
                    </span>
                  </span>
                  <span className="amount-sm">
                    {shortMoney(paid.reduce((a, p) => a + p.paidCents, 0))}
                  </span>
                </button>
              </li>
            ) : null}
            {fold && all ? paid.map(row) : null}
          </ul>
        </section>
      ) : (
        <p className="callout muted">
          {pool.mode === 'pledge' ? 'No pledges yet.' : 'Nobody’s in yet.'}
        </p>
      )}
      <RefundSheet pool={pool} person={refundTo} onClose={() => setRefundTo(null)} />
    </div>
  );
}

function Comments({ pool }: { pool: PoolDetail }) {
  const now = useNow();
  const [body, setBody] = useState('');
  const [tried, setTried] = useState(false);
  const checked = checkComment(body);
  const send = useAction(pool, (text: string) =>
    api.post<{ pool: PoolDetail }>(path(pool, '/comments'), { body: text }),
  );
  const remove = useAction(pool, (id: string) =>
    api.del<{ pool: PoolDetail }>(path(pool, `/comments/${encodeURIComponent(id)}`)),
  );
  const tz = pool.trip.timeZone;
  return (
    <div className="stack">
      {pool.comments.length ? (
        <ul className="panel comment-list" aria-label="Comments">
          {pool.comments.map((c) => (
            <li key={c.id} className="comment">
              <Avatar person={c.author} size={28} />
              <div className="row-main">
                <span className="footnote">
                  <strong className="comment-author">{c.author.nickname}</strong> ·{' '}
                  {campDay(c.createdAt, tz, now)} · {campTime(c.createdAt, tz)}
                </span>
                <p className="pre-line">{c.body}</p>
              </div>
              {c.canDelete ? (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Delete ${c.author.nickname}’s comment`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(c.id)}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="callout muted">No comments yet.</p>
      )}
      {pool.can.comment ? (
        <form
          className="comment-form"
          onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (checked.ok)
              send.mutate(checked.value, {
                onSuccess: () => {
                  setBody('');
                  setTried(false);
                },
              });
          }}
        >
          <textarea
            className="input textarea comment-input"
            aria-label="Add a comment"
            placeholder="Add a comment…"
            rows={1}
            value={body}
            maxLength={1000}
            onChange={(e) => setBody(e.target.value)}
          />
          <button
            type="submit"
            className="icon-button icon-button-filled"
            aria-label="Send comment"
            disabled={send.isPending}
          >
            <Send size={18} aria-hidden="true" />
          </button>
        </form>
      ) : null}
      <FormError
        message={
          tried && !checked.ok
            ? checked.error
            : send.error
              ? errorMessage(send.error)
              : remove.error
                ? errorMessage(remove.error)
                : null
        }
      />
    </div>
  );
}

function RecentChanges({ pool }: { pool: PoolDetail }) {
  const me = useMe();
  const now = useNow();
  const tripParam = useTripParam();
  const tz = pool.trip.timeZone;
  return (
    <div className="stack-sm">
      {pool.history.length ? (
        <ul className="panel event-list" aria-label="Recent changes">
          {pool.history.map((e) => (
            <li key={e.id} className="event">
              {e.actor ? <Avatar person={e.actor} size={28} /> : <span className="row-icon" />}
              <div className="event-main">
                <span className="event-text">{eventText(e, me.nickname)}</span>
                <span className="event-meta">
                  {campDay(e.at, tz, now)} · {campTime(e.at, tz)}
                </span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="callout muted">No changes yet.</p>
      )}
      <ButtonLink
        to={withTrip(`/money/history?pool=${encodeURIComponent(pool.id)}`, tripParam)}
        variant="quiet"
      >
        See all changes
      </ButtonLink>
    </div>
  );
}

type Tab = 'overview' | 'people' | 'comments' | 'history';

/** One pool or expense: where it stands, your part, the collector's tools, and the details. */
export function Pool() {
  const { id = '' } = useParams();
  const me = useMe();
  const tripParam = useTripParam();
  const home = useHome();
  const query = usePool(id);
  const [tab, setTab] = useState<Tab>('overview');
  const [pay, setPay] = useState<PayTarget | null>(null);
  const pool = query.data;
  const current = home.data?.current?.id ?? null;
  const back = {
    to: withTrip('/money/pools', pool && pool.tripId !== current ? pool.tripId : tripParam),
    label: 'All pools',
  };

  if (!pool) {
    return (
      <div className="page">
        <NavBar back={back} title="Pool" />
        {query.isPending ? (
          <Spinner label="Loading the pool" />
        ) : (
          <Banner
            tone="info"
            title={
              isApiError(query.error, 'not_found')
                ? 'That pool isn’t here'
                : 'The pool isn’t loading'
            }
          >
            {isApiError(query.error, 'not_found')
              ? 'It may have been deleted. Deleted pools can be restored from the change history for 30 days.'
              : errorMessage(query.error)}
          </Banner>
        )}
      </div>
    );
  }

  const peopleCount =
    pool.mode === 'pledge'
      ? pool.people.filter((p) => (p.pledgeCents ?? 0) > 0).length
      : pool.totals.peopleCount;
  const toConfirm = pool.payments.filter(
    (p) => p.recipient.id === me.id && (p.status === 'waiting' || p.status === 'disputed'),
  );

  return (
    <div className="page page-wide">
      <NavBar back={back} title={pool.name} heading={false} />
      <header className="pool-head">
        <h1 className="h1">{pool.name}</h1>
        {pool.trip.status === 'past' || pool.tripId !== current ? (
          <span className="footnote">
            {pool.trip.startDate.slice(0, 4)} · {pool.trip.name}
          </span>
        ) : null}
      </header>

      <div className="pool-layout">
        <div className="stack pool-main">
          <Summary pool={pool} timeZone={pool.trip.timeZone} />
          <MyPart pool={pool} onPay={setPay} />
          <ConfirmList payments={toConfirm} timeZone={pool.trip.timeZone} />
          {pool.can.manage ? <CollectorTools pool={pool} /> : null}
        </div>

        <div className="stack pool-side">
          <div className="pool-tabs">
            <Segmented
              label="Pool details"
              value={tab}
              options={[
                { value: 'overview', label: 'Overview' },
                {
                  value: 'people',
                  label: `${pool.mode === 'pledge' ? 'Pledges' : 'People'} (${peopleCount})`,
                },
                { value: 'comments', label: `Comments (${pool.comments.length})` },
                { value: 'history', label: 'History' },
              ]}
              onChange={setTab}
            />
          </div>
          <div className="pool-tab">
            {tab === 'overview' ? <Overview pool={pool} /> : null}
            {tab === 'people' ? <People pool={pool} /> : null}
            {tab === 'comments' ? <Comments pool={pool} /> : null}
            {tab === 'history' ? <RecentChanges pool={pool} /> : null}
          </div>
        </div>
      </div>

      <PaySheet target={pay} onClose={() => setPay(null)} />
    </div>
  );
}
