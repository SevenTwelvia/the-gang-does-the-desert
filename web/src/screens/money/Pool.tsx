import {
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  checkAmount,
  checkComment,
  dayLabel,
  toPay,
  todayIn,
  toRefund,
  type PersonLite,
  type PersonProfile,
  type PoolComment,
  type PoolDetail,
  type PoolPerson,
} from '@dg/shared/client';
import {
  ChevronDown,
  ExternalLink,
  HandCoins,
  Pencil,
  Send,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
  Trash2,
  UserRoundPen,
  Wrench,
} from 'lucide-react';
import { api, errorMessage, isApiError } from '../../api/client';
import { keys, moneyChanged, useHome, usePool, useTrip } from '../../api/queries';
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
import { eventText, undoableConfirms } from './history';
import {
  Chip,
  ConfirmList,
  KeepRefundBox,
  Legend,
  MoneyBar,
  MoneyField,
  Panel,
  SentList,
  Stepper,
  UndoGotIt,
  amountText,
  campDay,
  commentRows,
  daysAway,
  forgivable,
  heldText,
  marked,
  modeLabel,
  money,
  myControls,
  myShareState,
  personState,
  shortMoney,
  splitText,
  stuckPay,
  toolsNote,
  useFocusLater,
  useName,
  useTripParam,
  withTrip,
  withdrawQuestion,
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

// ---- The top: how far it's got ----

function Summary({ pool, timeZone }: { pool: PoolDetail; timeZone: string }) {
  const me = useMe();
  const now = useNow();
  const t = pool.totals;
  const bought = pool.status === 'bought';
  const collector = pool.collector.id === me.id ? 'you' : pool.collector.nickname;
  const waiting = pool.people.filter((p) => !p.isCollector && p.waitingCents > 0);
  const today = todayIn(timeZone, now);
  const split = pool.mode === 'pledge' ? null : splitText(pool);
  const owed = Math.max(0, t.targetCents - t.paidCents);
  const barLabel =
    pool.mode === 'pledge' && !bought
      ? `Paid ${shortMoney(t.paidCents)} of the ${shortMoney(t.pledgedCents)} pledged`
      : `Paid ${money(t.paidCents)}, owed ${money(owed)} of ${money(t.targetCents)}`;

  return (
    <section className="card stack-sm pool-summary" aria-label="Pool summary">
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
          <span className="money-big">{shortMoney(t.pledgedCents)}</span>
          {bought ? ' pledged in all' : ' pledged so far'}
        </p>
      ) : (
        <p className="pool-progress">
          <span className="money-big">{money(t.targetCents)}</span>
          {bought ? ' final cost' : ' to split'}
        </p>
      )}
      {split ? <p className="footnote">{split}</p> : null}
      {t.payerCount ? (
        <p className="footnote">
          <strong>
            {t.paidCount} of {t.payerCount} paid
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
          {shortMoney(waiting.reduce((a, p) => a + p.waitingCents, 0))} waiting for {collector} to
          confirm · {listNames(waiting.map((p) => p.person.nickname))}
        </p>
      ) : null}
      {pool.payBy || (pool.buyOn && !bought) || bought ? (
        <div className="cluster pool-dates">
          {pool.payBy ? (
            <Chip tone={pool.mine.toPayCents && pool.payBy < today ? 'danger' : 'plain'}>
              Pay by {dayLabel(pool.payBy)} · {daysAway(pool.payBy, today).text}
            </Chip>
          ) : null}
          {pool.buyOn && !bought ? <Chip>Buys {dayLabel(pool.buyOn)}</Chip> : null}
          {bought && pool.boughtAt ? (
            <Chip tone="dark">Bought {campDay(pool.boughtAt, timeZone, now)}</Chip>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

// ---- The viewer's part: pledge, opt in, pay ----

function PledgeEditor({
  pool,
  initial,
  again,
  autoFocus,
  onSaved,
  onCancel,
}: {
  pool: PoolDetail;
  initial: number;
  /** Pledging again, after withdrawing. */
  again?: boolean;
  /** Opened with a tap: the amount box takes focus. */
  autoFocus?: boolean;
  /** `changed`: an existing pledge was changed (rather than made). */
  onSaved: (changed: boolean) => void;
  /** No Cancel without it (the first pledge's editor is there from the start). */
  onCancel?: () => void;
}) {
  const [value, setValue] = useState(amountText(initial));
  const checked = checkAmount(value, 'pledge');
  const save = useAction(pool, (cents: number) =>
    api.put<{ pool: PoolDetail }>(path(pool, '/pledge'), { cents }),
  );
  const changing = pool.mine.pledgeCents !== null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (checked.ok) save.mutate(checked.cents, { onSuccess: () => onSaved(changing) });
  };
  return (
    <form className="stack-sm" onSubmit={submit}>
      <p className="label">
        {again ? 'Pledge again' : changing ? 'Change your pledge' : 'Your pledge'}
      </p>
      <Stepper
        value={value}
        onChange={setValue}
        label="Pledge amount"
        less="Pledge $5 less"
        more="Pledge $5 more"
        autoFocus={autoFocus}
      />
      {!checked.ok && value.trim() ? <p className="field-error">{checked.error}</p> : null}
      <p className="hint">Any amount works. The change shows up in the history.</p>
      <div className="cluster">
        {onCancel ? (
          <Button variant="quiet" small onClick={onCancel}>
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

/**
 * Opting in for an amount of your own (say you use more or less than the others), or changing it.
 * The rest of the cost is split evenly among everyone else who's in.
 */
function OptInEditor({
  pool,
  onSaved,
  onCancel,
}: {
  pool: PoolDetail;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const mine = pool.mine;
  const [value, setValue] = useState(amountText(mine.pledgeCents ?? (mine.shareCents || 2000)));
  const checked = checkAmount(value, 'amount');
  const save = useAction(pool, (cents: number | null) =>
    api.put<{ pool: PoolDetail }>(path(pool, '/optin'), { in: true, cents }),
  );
  const own = mine.pledgeCents !== null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (checked.ok) save.mutate(checked.cents, { onSuccess: onSaved });
  };
  return (
    <form className="stack-sm" onSubmit={submit}>
      <p className="label">Your amount</p>
      <Stepper
        value={value}
        onChange={setValue}
        label="Your amount"
        less="$5 less"
        more="$5 more"
        autoFocus
      />
      {!checked.ok && value.trim() ? <p className="field-error">{checked.error}</p> : null}
      <p className="hint">
        Using more or less than the others? Pay what’s fair. The rest is split evenly among everyone
        else who’s in.
      </p>
      <div className="cluster">
        <Button variant="quiet" small onClick={onCancel}>
          Cancel
        </Button>
        {own ? (
          <Button
            variant="secondary"
            small
            busy={save.isPending && save.variables === null}
            onClick={() => save.mutate(null, { onSuccess: onSaved })}
          >
            Use an even part
          </Button>
        ) : null}
        <Button
          type="submit"
          small
          busy={save.isPending && save.variables !== null}
          disabled={!checked.ok}
        >
          {mine.inPool
            ? 'Save amount'
            : `I’m in for ${checked.ok ? shortMoney(checked.cents) : ''}`}
        </Button>
      </div>
      <FormError message={save.error ? errorMessage(save.error) : null} />
    </form>
  );
}

/**
 * What the viewer's card shows under its head: the usual buttons, the pledge editor (changing a
 * pledge, or pledging again), "Withdraw your pledge?", the note after withdrawing, or "Let them
 * keep your refund?".
 */
type PartMode = 'view' | 'edit' | 'again' | 'withdraw' | 'withdrawn' | 'waive' | 'amount';

function MyPart({ pool, onPay }: { pool: PoolDetail; onPay: (t: PayTarget) => void }) {
  const me = useMe();
  const now = useNow();
  const toast = useToast();
  const [mode, setMode] = useState<PartMode>('view');
  // Where "Let them keep your refund?" goes back to: the note after withdrawing stays.
  const [waiveFrom, setWaiveFrom] = useState<PartMode>('view');
  // The pledge just withdrawn: pledging again starts from it.
  const [lastPledge, setLastPledge] = useState<number | null>(null);
  const card = useRef<HTMLElement>(null);
  const focusLater = useFocusLater(card);
  const focus = (name: string) => focusLater(marked(card, name));
  const mine = pool.mine;
  const can = myControls(pool, me.id);
  const myRow = pool.people.find((p) => p.person.id === me.id);
  const myPaid = myRow?.paidCents ?? 0;
  // Money the viewer took in as an earlier collector: it's owed on, with their own share.
  const myHeld = myRow?.heldCents ?? 0;
  const collector = pool.collector.nickname;
  const bought = pool.status === 'bought';
  const withdraw = useAction(pool, () => api.del<{ pool: PoolDetail }>(path(pool, '/pledge')));
  const optin = useAction(pool, (on: boolean) =>
    api.put<{ pool: PoolDetail }>(path(pool, '/optin'), { in: on }),
  );
  const waive = useAction(pool, () => api.post<{ pool: PoolDetail }>(path(pool, '/waive')));
  const error = withdraw.error ?? optin.error ?? waive.error;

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
  const canChange = can.pledge;
  const until = pool.buyOn ? ` until ${dayLabel(pool.buyOn)}` : ' until it’s bought';
  const refund = can.refund;
  const split = splitText(pool);

  let title: string;
  let line: ReactNode;
  if (pool.mode === 'pledge') {
    title = 'Your pledge';
    if (!pledged && !mine.shareCents && myPaid === 0) {
      line = pool.can.join
        ? `Pledge any amount you like. You can change it${until}.`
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
        ? `You’re in · ${money(mine.shareCents)}${mine.pledgeCents !== null ? (mine.pledgeCents === mine.shareCents ? ' (your own amount)' : ` (you set ${shortMoney(mine.pledgeCents)})`) : ''}`
        : pool.can.join
          ? `Tap I’m in ${can.isCollector ? 'if you share it too' : 'to share it'}${split ? ` (now ${split})` : ''}.`
          : bought
            ? 'It’s been bought, so it’s too late to opt in.'
            : 'Only people going on the trip can opt in.';
  } else {
    title = 'Your share';
    line = mine.shareCents
      ? money(mine.shareCents)
      : 'Even splits are shared by everyone going. You’re not going, so it isn’t yours.';
  }

  const state = myShareState(pool, me.id);
  // The viewer's payments here that the person paid said didn't arrive, or that nobody can tap
  // Received on (the person paid can't open the trip anymore): theirs to answer.
  const asked = pool.payments.filter(
    (p) => p.payer.id === me.id && (p.status === 'disputed' || stuckPay(p)),
  );

  // The note after withdrawing wins over the editor a first pledge gets.
  const shown =
    mode === 'amount' && can.optIn
      ? 'amount'
      : mode === 'edit' || mode === 'again'
        ? 'editor'
        : mode === 'withdraw' && pledged && canChange
          ? 'withdraw'
          : mode === 'withdrawn' && !pledged
            ? 'withdrawn'
            : mode === 'waive' && can.keepRefund
              ? 'waive'
              : canChange && !pledged
                ? 'editor'
                : 'buttons';
  // Asking something, or editing: the other buttons wait.
  const asking =
    mode === 'edit' ||
    mode === 'again' ||
    shown === 'withdraw' ||
    shown === 'waive' ||
    shown === 'amount';

  return (
    <section className="card stack-sm my-part" aria-label={title} ref={card}>
      <div className="my-part-head">
        <Avatar person={me} size={32} />
        {/* Focus comes back here after a change, so the new amount is read out. */}
        <span className="row-main" tabIndex={-1} data-focus="head">
          <span className="label">{title}</span>
          <span className="callout">
            {line}
            {state && (mine.shareCents || myPaid || pledged) ? ` · ${state}` : ''}
          </span>
          {canChange && pledged ? (
            <span className="footnote">Change or withdraw{until}</span>
          ) : null}
          {pool.payBy && mine.toPayCents && !pool.collectorAway ? (
            <span className="footnote">
              Pay {collector} by {dayLabel(pool.payBy)} ·{' '}
              {daysAway(pool.payBy, todayIn(pool.trip.timeZone, now)).text}
            </span>
          ) : null}
          {myHeld > 0 && !can.isCollector ? (
            <span className="footnote">
              You hold {money(myHeld)} collected for this pool · pass it to {collector}
            </span>
          ) : null}
        </span>
      </div>
      {can.isCollector ? (
        <p className="callout">
          People pay you and you tap Received.
          {mine.shareCents ? ` Your own share (${money(mine.shareCents)}) counts as paid.` : ''}
        </p>
      ) : null}
      {asked.length ? (
        <SentList payments={asked} timeZone={pool.trip.timeZone} onDone={() => focus('head')} />
      ) : null}

      {/* The note after withdrawing sits above the buttons that still apply (Keep the refund). */}
      {shown === 'withdrawn' ? (
        <div className="stack-sm">
          <p className="callout" role="status" tabIndex={-1} data-focus="withdrawn">
            You withdrew your pledge. It’s in the change history.
          </p>
          {canChange ? (
            <Button small data-focus="again" onClick={() => setMode('again')}>
              Pledge again
            </Button>
          ) : null}
        </div>
      ) : null}
      {shown === 'amount' ? (
        <OptInEditor
          pool={pool}
          onSaved={() => {
            setMode('view');
            toast('Saved');
            focus('head');
          }}
          onCancel={() => {
            setMode('view');
            focus('optin');
          }}
        />
      ) : shown === 'editor' ? (
        <PledgeEditor
          pool={pool}
          again={mode === 'again'}
          autoFocus={mode === 'edit' || mode === 'again'}
          initial={mine.pledgeCents ?? lastPledge ?? 2000}
          onSaved={(changed) => {
            setMode('view');
            toast(changed ? 'Pledge saved' : 'Pledged');
            focus('head');
          }}
          onCancel={
            mode === 'again'
              ? () => {
                  setMode('withdrawn');
                  focus('again');
                }
              : mode === 'edit'
                ? () => {
                    setMode('view');
                    focus('change');
                  }
                : undefined
          }
        />
      ) : shown === 'withdraw' ? (
        <div className="stack-sm confirm-box" role="group" aria-label="Withdraw your pledge?">
          <p className="callout">{withdrawQuestion(pool, me.id)}</p>
          <div className="cluster">
            <Button
              small
              variant="quiet"
              autoFocus
              onClick={() => {
                setMode('view');
                focus('withdraw');
              }}
            >
              Keep it
            </Button>
            <Button
              small
              variant="danger"
              busy={withdraw.isPending}
              onClick={() => {
                const was = mine.pledgeCents;
                withdraw.mutate(undefined, {
                  onSuccess: () => {
                    setLastPledge(was);
                    setMode('withdrawn');
                    focus('withdrawn');
                  },
                });
              }}
            >
              Withdraw
            </Button>
          </div>
        </div>
      ) : shown === 'waive' ? (
        <KeepRefundBox
          name={collector}
          cents={refund}
          poolName={pool.name}
          busy={waive.isPending}
          onCancel={() => {
            setMode(waiveFrom);
            focus('waive');
          }}
          onKeep={() =>
            waive.mutate(undefined, {
              onSuccess: () => {
                setMode(waiveFrom);
                focus('head');
              },
            })
          }
        />
      ) : can.pay || (canChange && pledged) || can.optIn || can.keepRefund ? (
        <div className="cluster my-part-actions">
          {can.pay ? (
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
              <Button small variant="secondary" data-focus="change" onClick={() => setMode('edit')}>
                Change amount
              </Button>
              <Button
                small
                variant="quiet"
                data-focus="withdraw"
                onClick={() => {
                  withdraw.reset();
                  setMode('withdraw');
                }}
              >
                Withdraw
              </Button>
            </>
          ) : null}
          {can.optIn ? (
            mine.inPool && (mine.shareCents || mine.pledgeCents !== null) ? (
              <>
                <Button small variant="secondary" onClick={() => setMode('amount')}>
                  Change amount
                </Button>
                <Button
                  small
                  variant="quiet"
                  data-focus="optin"
                  busy={optin.isPending}
                  onClick={() => optin.mutate(false, { onSuccess: () => focus('optin') })}
                >
                  Opt out
                </Button>
              </>
            ) : (
              <>
                <Button
                  small
                  data-focus="optin"
                  busy={optin.isPending}
                  onClick={() => optin.mutate(true, { onSuccess: () => focus('optin') })}
                >
                  I’m in
                </Button>
                <Button small variant="secondary" onClick={() => setMode('amount')}>
                  Set my amount
                </Button>
              </>
            )
          ) : null}
          {can.keepRefund ? (
            <Button
              small
              variant="quiet"
              data-focus="waive"
              aria-label={`Let ${collector} keep your ${money(refund)} refund`}
              onClick={() => {
                waive.reset();
                setWaiveFrom(shown === 'withdrawn' ? 'withdrawn' : 'view');
                setMode('waive');
              }}
            >
              Keep the refund
            </Button>
          ) : null}
        </div>
      ) : null}
      {!asking && (can.payInParts || can.payForSomeone) ? (
        <div className="cluster">
          {can.payInParts ? (
            <Button small variant="plain" onClick={() => pay('parts')}>
              Pay in parts
            </Button>
          ) : null}
          {can.payForSomeone ? (
            <Button small variant="plain" onClick={() => pay('someone')}>
              Pay for someone else
            </Button>
          ) : null}
        </div>
      ) : null}
      {can.keepRefund && shown !== 'waive' ? (
        <p className="footnote">
          {collector} sends it back, then you tap Received. Or let them keep it.
        </p>
      ) : null}
      <FormError message={error ? errorMessage(error) : null} />
    </section>
  );
}

// ---- Collector tools ----

function MarkBought({ pool, onClose }: { pool: PoolDetail; onClose: () => void }) {
  if (pool.mode === 'pledge') return <MarkPledgesBought pool={pool} onClose={onClose} />;
  return <MarkSplitBought pool={pool} onClose={onClose} />;
}

/** A pledge pool has no goal: buying it locks the pledges, and their sum is the total. */
function MarkPledgesBought({ pool, onClose }: { pool: PoolDetail; onClose: () => void }) {
  const save = useAction(pool, () => api.post<{ pool: PoolDetail }>(path(pool, '/bought'), {}));
  const total = pool.totals.pledgedCents;
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined, { onSuccess: onClose });
      }}
    >
      <p className="callout">
        {total > 0
          ? `Pledges lock at ${money(total)} in all. Everyone pays what they pledged.`
          : 'Nobody has pledged yet.'}
      </p>
      <Button type="submit" busy={save.isPending} disabled={total <= 0}>
        Mark as bought
      </Button>
      <p className="footnote muted">Everyone who pledged is told. It’s logged.</p>
      <FormError message={save.error ? errorMessage(save.error) : null} />
    </form>
  );
}

function MarkSplitBought({ pool, onClose }: { pool: PoolDetail; onClose: () => void }) {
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
        hint="Shares are worked out again from the final cost, exact to the cent."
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
  const n = pool.collector.nickname;
  return (
    <>
      {pool.collectorAway ? (
        // They can't open the trip (so aren't the viewer): nobody can confirm for them.
        <p className="callout muted">
          From now on they collect: people pay them and they tap Received. {n} can’t see this trip
          anymore, so payments still waiting for {n} can’t be confirmed: whoever sent them cancels
          and pays the new collector. Money {n} already collected for this pool is then owed to
          them.
        </p>
      ) : (
        <p className="callout muted">
          From now on they collect: people pay them and they tap Received. Payments already waiting
          stay with {pool.collector.id === me.id ? 'you' : n} to confirm.{' '}
          {pool.collector.id === me.id
            ? 'Your own share and the money you collected for this pool are then owed to them.'
            : `${n}’s own share and the money ${n} collected for this pool are then owed to them.`}
        </p>
      )}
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

/**
 * Forgive all or part of what someone has left to pay. A payment the collector said didn't arrive
 * counts as not sent here, so it can be forgiven; one still waiting to be confirmed can't.
 */
function Forgive({ pool, onClose }: { pool: PoolDetail; onClose: () => void }) {
  const owing = pool.people.filter((p) => !p.isCollector && forgivable(p) > 0);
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
              sub={p.disputedCents > 0 ? 'A payment didn’t arrive' : undefined}
              value={money(forgivable(p))}
              chevron
              onClick={() => {
                setWho(p);
                setValue(amountText(forgivable(p)));
              }}
            />
          ))}
        </div>
      </>
    );
  }
  const max = forgivable(who);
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
        {who.person.nickname} owes {money(max)} on {pool.name}
        {who.disputedCents > 0 ? ', counting the payment that didn’t arrive as not sent' : ''}.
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
  const pledge = pool.mode === 'pledge';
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
          <span className="row-sub">{toolsNote(pool, me.id)}</span>
        </span>
        <ChevronDown size={20} aria-hidden="true" className="disclosure-icon" />
      </button>
      {open ? (
        <div className="list tools">
          {!(pledge && bought) ? (
            <RowButton
              icon={<ShoppingCart size={18} aria-hidden="true" />}
              title={bought ? 'Change final cost' : 'Mark as bought'}
              sub={
                pledge
                  ? 'Pledges lock; everyone pays what they pledged'
                  : bought
                    ? 'Shares adjust to the new cost'
                    : 'Enter the final cost; shares adjust'
              }
              chevron
              onClick={() => setTool('bought')}
            />
          ) : null}
          <RowLink
            to={withTrip(`/money/pools/${pool.id}/edit`, tripParam)}
            icon={<Pencil size={18} aria-hidden="true" />}
            title="Edit pool"
            sub={`Name, ${pledge ? '' : 'total, '}items, deadline, notes, link, photos`}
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

// ---- Admin tools ----

/**
 * Admins set anyone's pledge or opt-in amount (even once it's bought), or take them out. The
 * person is told, and it's in the history.
 */
function SetAmount({ pool, onClose }: { pool: PoolDetail; onClose: () => void }) {
  const me = useMe();
  const trip = useTrip(pool.tripId);
  const going = trip.data?.rsvp.going ?? [];
  const pledge = pool.mode === 'pledge';
  const [who, setWho] = useState<PersonLite | null>(null);
  const [even, setEven] = useState(false);
  const [value, setValue] = useState('');
  const checked = checkAmount(value, pledge ? 'pledge' : 'amount');
  const save = useAction(pool, (v: { userId: string; in: boolean; cents?: number | null }) =>
    api.put<{ pool: PoolDetail }>(path(pool, `/members/${encodeURIComponent(v.userId)}`), {
      in: v.in,
      ...(v.in ? { cents: v.cents } : {}),
    }),
  );
  const row = (id: string) => pool.people.find((p) => p.person.id === id);
  const inPool = (id: string) => {
    const r = row(id);
    return !!r && (r.pledgeCents !== null || (!pledge && r.shareCents > 0));
  };
  if (trip.isPending) return <Spinner />;
  if (!who) {
    if (!going.length) return <p className="callout">Nobody’s going on this trip yet.</p>;
    return (
      <>
        <p className="callout muted">
          Whose {pledge ? 'pledge' : 'amount'}? They’re told, and it’s logged for everyone.
        </p>
        <div className="list" role="group" aria-label="Set someone’s amount">
          {going.map((p) => {
            const r = row(p.id);
            return (
              <RowButton
                key={p.id}
                leading={<Avatar person={p} size={32} />}
                title={`${p.nickname}${p.id === me.id ? ' (you)' : ''}`}
                sub={
                  !inPool(p.id)
                    ? pledge
                      ? 'No pledge'
                      : 'Not in'
                    : r?.pledgeCents !== null
                      ? `${pledge ? 'Pledged' : 'Set'} ${money(r!.pledgeCents!)}`
                      : 'An even part'
                }
                value={r && r.shareCents ? money(r.shareCents) : undefined}
                chevron
                onClick={() => {
                  setWho(p);
                  setEven(!pledge && inPool(p.id) && r?.pledgeCents === null);
                  setValue(amountText(r?.pledgeCents ?? (r?.shareCents || 2000)));
                }}
              />
            );
          })}
        </div>
      </>
    );
  }
  const isIn = inPool(who.id);
  const ready = (!pledge && even) || checked.ok;
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        save.mutate(
          {
            userId: who.id,
            in: true,
            cents: !pledge && even ? null : checked.ok ? checked.cents : null,
          },
          { onSuccess: onClose },
        );
      }}
    >
      {!pledge ? (
        <Segmented
          label={`What ${who.nickname} pays`}
          value={even ? 'even' : 'own'}
          options={[
            { value: 'even', label: 'An even part' },
            { value: 'own', label: 'Set amount' },
          ]}
          onChange={(v) => setEven(v === 'even')}
        />
      ) : null}
      {pledge || !even ? (
        <MoneyField
          label={pledge ? `${who.nickname}’s pledge` : `${who.nickname} pays`}
          value={value}
          onChange={setValue}
          error={!checked.ok && value.trim() ? checked.error : null}
          hint={
            pledge
              ? 'Their pledge, even once it’s bought.'
              : 'The rest of the cost is split evenly among the others who are in.'
          }
        />
      ) : (
        <p className="hint">
          They pay an even part of what’s left once others’ amounts are taken out.
        </p>
      )}
      <Button type="submit" busy={save.isPending && save.variables?.in === true} disabled={!ready}>
        {isIn ? 'Save' : pledge ? 'Pledge for them' : 'Opt them in'}
      </Button>
      {isIn ? (
        <Button
          variant="quiet"
          busy={save.isPending && save.variables?.in === false}
          onClick={() => save.mutate({ userId: who.id, in: false }, { onSuccess: onClose })}
        >
          {pledge ? 'Withdraw their pledge' : 'Take them out'}
        </Button>
      ) : null}
      <Button variant="quiet" onClick={() => setWho(null)}>
        Pick someone else
      </Button>
      <FormError message={save.error ? errorMessage(save.error) : null} />
    </form>
  );
}

/**
 * Admins record that someone paid the collector (cash at camp, say): it counts at once. The
 * collector or an admin can undo it from the history.
 */
function RecordPaid({ pool, onClose }: { pool: PoolDetail; onClose: () => void }) {
  const owing = pool.people.filter(
    (p) => !p.isCollector && toPay(p.balanceCents, p.waitingCents) > 0,
  );
  const [who, setWho] = useState<PoolPerson | null>(null);
  const [value, setValue] = useState('');
  const checked = checkAmount(value, 'amount');
  const save = useAction(pool, (v: { userId: string; cents: number }) =>
    api.post<{ pool: PoolDetail }>(path(pool, '/record'), v),
  );
  const collector = pool.collector.nickname;
  if (!owing.length)
    return <p className="callout">Nobody has anything left to pay on this pool.</p>;
  if (!who) {
    return (
      <>
        <p className="callout muted">
          Who paid {collector}? It counts at once, without them tapping I paid or {collector}{' '}
          confirming. Both are told, and it’s logged for everyone.
        </p>
        <div className="list" role="group" aria-label="Mark someone paid">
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
        {who.person.nickname} has {money(max)} left to pay {collector} on {pool.name}.
      </p>
      <MoneyField
        label="They paid"
        value={value}
        onChange={setValue}
        error={
          over
            ? `That’s more than ${who.person.nickname} has left to pay.`
            : !checked.ok && value.trim()
              ? checked.error
              : null
        }
        hint="All of it, or part."
      />
      <Button type="submit" busy={save.isPending} disabled={!checked.ok || over}>
        Mark {checked.ok ? money(checked.cents) : ''} paid
      </Button>
      <Button variant="quiet" onClick={() => setWho(null)}>
        Pick someone else
      </Button>
      <FormError message={save.error ? errorMessage(save.error) : null} />
    </form>
  );
}

type AdminTool = 'amount' | 'paid';

function AdminTools({ pool }: { pool: PoolDetail }) {
  const [open, setOpen] = useState(false);
  const [tool, setTool] = useState<AdminTool | null>(null);
  const close = () => setTool(null);
  const pledge = pool.mode === 'pledge';
  const titles: Record<AdminTool, string> = {
    amount: pledge ? 'Set someone’s pledge' : 'Set someone’s amount',
    paid: 'Mark someone paid',
  };
  return (
    <section className="card stack-sm" aria-label="Admin tools">
      <button
        type="button"
        className="disclosure"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="row-icon">
          <ShieldCheck size={18} aria-hidden="true" />
        </span>
        <span className="row-main">
          <strong>Admin tools</strong>
          <span className="row-sub">Only admins see this</span>
        </span>
        <ChevronDown size={20} aria-hidden="true" className="disclosure-icon" />
      </button>
      {open ? (
        <div className="list tools">
          {pool.mode !== 'even' ? (
            <RowButton
              icon={<SlidersHorizontal size={18} aria-hidden="true" />}
              title={titles.amount}
              sub="Opt them in or out, or change what they pay · even once it’s bought"
              chevron
              onClick={() => setTool('amount')}
            />
          ) : null}
          <RowButton
            icon={<HandCoins size={18} aria-hidden="true" />}
            title="Mark someone paid"
            sub={`Cash and the like: counts at once, no confirming`}
            chevron
            onClick={() => setTool('paid')}
          />
        </div>
      ) : null}
      <Sheet open={tool !== null} onClose={close} title={tool ? titles[tool] : ''}>
        {tool === 'amount' ? <SetAmount pool={pool} onClose={close} /> : null}
        {tool === 'paid' ? <RecordPaid pool={pool} onClose={close} /> : null}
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
            total === pool.totals.targetCents && pool.mode !== 'pledge'
              ? `Itemized · adds up to the ${pool.status === 'bought' ? 'cost' : 'total'}`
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
                {total === pool.totals.targetCents && pool.mode !== 'pledge' ? (
                  <span className="row-sub">
                    = the {pool.status === 'bought' ? 'cost' : 'total'}
                  </span>
                ) : null}
              </span>
              <span className="amount-sm">{shortMoney(total)}</span>
            </li>
          </ul>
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
      {pool.receipt ? (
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

/** A refund the collector is sending, fixed when the sheet opens. */
interface Refund {
  person: PersonLite;
  cents: number;
  /** They can't open the trip anymore: it counts once it's sent. */
  countsWhenSent?: boolean;
}

function RefundSheet({
  pool,
  refund,
  onClose,
}: {
  pool: PoolDetail;
  refund: Refund | null;
  onClose: () => void;
}) {
  const person = refund?.person;
  // Their payment apps, for the pay buttons.
  const profile = useQuery({
    queryKey: keys.person(person?.id ?? ''),
    enabled: !!person,
    queryFn: () =>
      api
        .get<{ person: PersonProfile }>(`/api/people/${encodeURIComponent(person!.id)}`)
        .then((r) => r.person),
  });
  const ready = !!person && (!profile.isPending || !!profile.data);
  // The amount stays as it was when the sheet opened: after "I sent", the pool reloads with the
  // refund waiting, and the sheet stays to say so.
  return (
    <PaySheet
      target={
        refund && ready
          ? {
              kind: 'refund',
              tripId: pool.tripId,
              to: refund.person,
              countsWhenSent: refund.countsWhenSent,
              handles: profile.data?.payHandles ?? {},
              lines: [
                {
                  poolId: pool.id,
                  poolName: pool.name,
                  cents: refund.cents,
                  payBy: pool.payBy,
                  kind: 'refund',
                },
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
  const [refundTo, setRefundTo] = useState<Refund | null>(null);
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
          {pool.mode === 'optin' && p.pledgeCents !== null ? (
            <span className="row-sub">Set their own amount</span>
          ) : null}
          {p.heldCents > 0 ? (
            <span className="row-sub">{heldText(p.heldCents, pool.collector, me.id)}</span>
          ) : null}
        </span>
        {pool.can.forgive && p.state === 'refund' && back > 0 ? (
          <Button
            small
            variant="secondary"
            icon={<Send size={16} aria-hidden="true" />}
            aria-label={`Send ${p.person.nickname} a ${money(back)} refund`}
            onClick={() =>
              setRefundTo({ person: p.person, cents: back, countsWhenSent: p.countsWhenSent })
            }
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
      <RefundSheet pool={pool} refund={refundTo} onClose={() => setRefundTo(null)} />
    </div>
  );
}

/** Comments deleted on this pool's screen, by id: each keeps an Undo in its place. */
type DeletedComments = Record<string, PoolComment>;

function Comments({
  pool,
  deleted,
  setDeleted,
}: {
  pool: PoolDetail;
  deleted: DeletedComments;
  setDeleted: Dispatch<SetStateAction<DeletedComments>>;
}) {
  const client = useQueryClient();
  const now = useNow();
  const list = useRef<HTMLUListElement>(null);
  const focusLater = useFocusLater(list);
  const [body, setBody] = useState('');
  const [tried, setTried] = useState(false);
  const checked = checkComment(body);
  const send = useAction(pool, (text: string) =>
    api.post<{ pool: PoolDetail }>(path(pool, '/comments'), { body: text }),
  );
  const remove = useMutation({
    mutationFn: (c: PoolComment) =>
      api.del<{ pool: PoolDetail }>(path(pool, `/comments/${encodeURIComponent(c.id)}`)),
    // Its place keeps an Undo for as long as the pool's screen is open (other tabs included).
    onSuccess: (r, c) => {
      setDeleted((d) => ({ ...d, [c.id]: c }));
      client.setQueryData(keys.pool(pool.id), r.pool);
      moneyChanged(client);
    },
  });
  const restore = useAction(pool, (id: string) =>
    api.post<{ pool: PoolDetail }>(path(pool, `/comments/${encodeURIComponent(id)}/restore`)),
  );
  const forget = (id: string) =>
    setDeleted((d) => {
      const next = { ...d };
      delete next[id];
      return next;
    });
  const rows = commentRows(pool.comments, deleted);
  const tz = pool.trip.timeZone;
  return (
    <div className="stack">
      {rows.length ? (
        <ul className="panel comment-list" aria-label="Comments" ref={list}>
          {rows.map(({ c, deleted: gone }) =>
            gone ? (
              <li key={c.id} className="comment comment-deleted">
                <p className="row-main callout muted">Comment deleted</p>
                <Button
                  small
                  variant="plain"
                  data-focus={`undo:${c.id}`}
                  busy={restore.isPending && restore.variables === c.id}
                  aria-label={`Undo deleting ${c.author.nickname}’s comment`}
                  onClick={() =>
                    restore.mutate(c.id, {
                      onSuccess: () => {
                        forget(c.id);
                        focusLater(marked(list, `delete:${c.id}`));
                      },
                    })
                  }
                >
                  Undo
                </Button>
              </li>
            ) : (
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
                    data-focus={`delete:${c.id}`}
                    aria-label={`Delete ${c.author.nickname}’s comment`}
                    disabled={remove.isPending && remove.variables?.id === c.id}
                    onClick={() =>
                      remove.mutate(c, {
                        // The trash button is gone: Undo, where it was, takes focus.
                        onSuccess: () => focusLater(marked(list, `undo:${c.id}`)),
                      })
                    }
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            ),
          )}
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
                : restore.error
                  ? errorMessage(restore.error)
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
  // The viewer's own confirmations that still stand can be taken back from here too.
  const undoable = undoableConfirms(pool.history, me.id, me.isAdmin);
  return (
    <div className="stack-sm">
      {pool.history.length ? (
        <ul className="panel event-list" aria-label="Recent changes">
          {pool.history.map((e) => {
            const undo = undoable.get(e.id);
            return (
              <li key={e.id} className="event">
                {e.actor ? <Avatar person={e.actor} size={28} /> : <span className="row-icon" />}
                <div className="event-main">
                  <span className="event-text">{eventText(e, me.nickname)}</span>
                  <span className="event-meta">
                    {campDay(e.at, tz, now)} · {campTime(e.at, tz)}
                  </span>
                  {undo ? <UndoGotIt undo={undo} /> : null}
                </div>
              </li>
            );
          })}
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

/** One pool: where it stands, your part, the collector's tools, and the details. */
export function Pool() {
  const { id = '' } = useParams();
  // Another pool (from a notification, say) starts afresh: the tab, open forms and answers
  // belong to the last one.
  return <PoolScreen key={id} id={id} />;
}

function PoolScreen({ id }: { id: string }) {
  const me = useMe();
  const tripParam = useTripParam();
  const home = useHome();
  const query = usePool(id);
  const [tab, setTab] = useState<Tab>('overview');
  const [pay, setPay] = useState<PayTarget | null>(null);
  // Comments deleted here keep their Undo until the screen is left, whichever tab is showing.
  const [deletedComments, setDeletedComments] = useState<DeletedComments>({});
  const page = useRef<HTMLDivElement>(null);
  const focusLater = useFocusLater(page);
  const pool = query.data;
  const current = home.data?.current?.id ?? null;
  const back = {
    to: withTrip('/money/pools', pool && pool.tripId !== current ? pool.tripId : tripParam),
    label: 'All pools',
  };

  // Deleted while open: the last copy stays in the cache, but its buttons would all fail.
  if (!pool || isApiError(query.error, 'not_found')) {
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
  // Admins can confirm for whoever was paid.
  const othersToConfirm = me.isAdmin
    ? pool.payments.filter((p) => p.recipient.id !== me.id && p.status === 'waiting')
    : [];

  return (
    <div className="page page-wide" ref={page}>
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
          {pool.collectorAway ? (
            <Banner tone="warning" title={`${pool.collector.nickname} can’t take payments anymore`}>
              {pool.collector.nickname} can’t see this trip anymore,{' '}
              {pool.can.manage
                ? 'so nobody can pay them. Hand off collecting in Collector tools so people can settle up.'
                : 'so payments wait until someone else collects.'}
            </Banner>
          ) : null}
          <MyPart pool={pool} onPay={setPay} />
          {/* A row that went (its payer can't see the trip): focus goes to your part's top,
              which is always there and reads out where you stand now. */}
          <ConfirmList
            payments={toConfirm}
            timeZone={pool.trip.timeZone}
            onDone={() => focusLater(marked(page, 'head'))}
          />
          {/* Always there for admins: a row just confirmed keeps its Undo once the list empties. */}
          {me.isAdmin ? (
            <ConfirmList payments={othersToConfirm} timeZone={pool.trip.timeZone} asAdmin />
          ) : null}
          {pool.can.manage ? <CollectorTools pool={pool} /> : null}
          {pool.can.admin ? <AdminTools pool={pool} /> : null}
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
            {tab === 'comments' ? (
              <Comments pool={pool} deleted={deletedComments} setDeleted={setDeletedComments} />
            ) : null}
            {tab === 'history' ? <RecentChanges pool={pool} /> : null}
          </div>
        </div>
      </div>

      <PaySheet target={pay} onClose={() => setPay(null)} />
    </div>
  );
}
