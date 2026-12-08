import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { MoneyEvent, MoneyFilter } from '@dg/shared/client';
import { ChevronDown, History as HistoryIcon, Lock } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import { moneyChanged, useMoneyHistory } from '../../api/queries';
import { Avatar } from '../../components/art';
import { Banner, Button, FormError, NavBar, Segmented, Spinner } from '../../components/ui';
import { campTime } from '../../lib/format';
import { useMe, useNow, useToast } from '../../session';
import { Chip, UndoGotIt, tripLabel, useTripParam, withTrip } from './parts';
import {
  confirmedState,
  eventDetail,
  eventText,
  historyDays,
  paymentPart,
  paymentStates,
  undoableConfirms,
  type HistoryItem,
  type PaymentState,
  type UndoableConfirm,
} from './history';

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'pledges', label: 'Pledges' },
  { value: 'payments', label: 'Payments' },
  { value: 'edits', label: 'Edits' },
] as const;

const STATE_CHIP: Record<PaymentState, { text: string; tone: 'warning' | 'success' | 'plain' }> = {
  waiting: { text: 'Waiting', tone: 'warning' },
  confirmed: { text: 'Received', tone: 'success' },
  counted: { text: 'Counted', tone: 'success' },
  disputed: { text: 'Not received', tone: 'warning' },
  cancelled: { text: 'Cancelled', tone: 'plain' },
};

function EventRow({
  e,
  timeZone,
  states,
  undoable,
  tripParam,
}: {
  e: MoneyEvent;
  timeZone: string;
  states: Map<string, PaymentState>;
  /** The viewer's confirmations that still stand, by the entry that offers Undo. */
  undoable: Map<string, UndoableConfirm>;
  tripParam?: string;
}) {
  const me = useMe();
  const client = useQueryClient();
  const toast = useToast();
  const restore = useMutation({
    mutationFn: (poolId: string) => api.post(`/api/pools/${encodeURIComponent(poolId)}/restore`),
    onSuccess: () => {
      moneyChanged(client);
      toast('Pool restored');
    },
  });
  const detail = eventDetail(e);
  const undo = undoable.get(e.id);
  const state =
    e.type === 'paid' && e.paymentId
      ? states.get(paymentPart(e))
      : e.type === 'confirmed'
        ? confirmedState(e)
        : undefined;
  return (
    <li className="event">
      {e.actor ? (
        <Avatar person={e.actor} size={28} />
      ) : (
        <span className="row-icon">
          <HistoryIcon size={16} aria-hidden="true" />
        </span>
      )}
      <div className="event-main">
        <span className="event-text">{eventText(e, me.nickname)}</span>
        {detail ? <span className="row-sub">{detail}</span> : null}
        <span className="event-meta">
          <span>{campTime(e.at, timeZone)}</span>
          {e.pool ? (
            e.type === 'pool_deleted' ? (
              <span>{e.pool.name}</span>
            ) : (
              <Link to={withTrip(`/money/pools/${e.pool.id}`, tripParam)}>{e.pool.name}</Link>
            )
          ) : null}
          {state ? <Chip tone={STATE_CHIP[state].tone}>{STATE_CHIP[state].text}</Chip> : null}
          {e.private ? (
            <Chip icon={<Lock size={12} aria-hidden="true" />}>Only the two of you see this</Chip>
          ) : null}
        </span>
        {e.canRestore && e.pool ? (
          <div className="cluster">
            <Button
              small
              variant="secondary"
              busy={restore.isPending}
              aria-label={`Restore ${e.pool.name}`}
              onClick={() => restore.mutate(e.pool!.id)}
            >
              Restore
            </Button>
            <span className="footnote">Deleted pools can be restored for 30 days.</span>
          </div>
        ) : null}
        {undo ? <UndoGotIt undo={undo} /> : null}
        <FormError message={restore.error ? errorMessage(restore.error) : null} />
      </div>
    </li>
  );
}

/** Several alike entries as one line ("Sandy and 5 others say they paid"); tap to list them. */
function FoldedRow({
  item,
  ...rest
}: {
  item: Extract<HistoryItem, { kind: 'many' }>;
  timeZone: string;
  states: Map<string, PaymentState>;
  undoable: Map<string, UndoableConfirm>;
  tripParam?: string;
}) {
  const [open, setOpen] = useState(false);
  const first = item.events[0]!;
  return (
    <li className="event-fold">
      <button
        type="button"
        className="event event-toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {first.actor ? (
          <Avatar person={first.actor} size={28} />
        ) : (
          <span className="row-icon">
            <HistoryIcon size={16} aria-hidden="true" />
          </span>
        )}
        <span className="event-main">
          <span className="event-text">
            {item.text}
            <ChevronDown size={14} aria-hidden="true" className="disclosure-icon" />
          </span>
          <span className="event-meta">
            <span>{campTime(first.at, rest.timeZone)}</span>
            {first.pool ? <span>{first.pool.name}</span> : null}
          </span>
        </span>
      </button>
      {open ? (
        <ul className="event-list event-list-inner">
          {item.events.map((e) => (
            <EventRow key={e.id} e={e} {...rest} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** Every pledge, payment and edit on a trip's money, newest first. */
export function MoneyHistory() {
  const me = useMe();
  const tripParam = useTripParam();
  const [params] = useSearchParams();
  const poolParam = params.get('pool') || undefined;
  const [filter, setFilter] = useState<MoneyFilter>('all');
  const now = useNow();
  const history = useMoneyHistory(tripParam, filter, poolParam);
  const pages = history.data?.pages ?? [];
  const trip = pages[0]?.trip;
  const events = pages.flatMap((p) => p.events);
  const states = paymentStates(events);
  const undoable = undoableConfirms(events, me.id, me.isAdmin);
  const timeZone = trip?.timeZone ?? 'UTC';
  const poolName = poolParam ? events.find((e) => e.pool?.id === poolParam)?.pool?.name : null;
  const days = historyDays(events, timeZone, now);

  return (
    <div className="page">
      <NavBar back={{ to: withTrip('/money', tripParam), label: 'Money' }} />
      <header className="stack-sm">
        <h1 className="h1">Change history</h1>
        <p className="footnote">
          {trip ? `${tripLabel(trip)} · ` : ''}
          {poolParam ? (poolName ?? 'one pool') : 'all pools'} · visible to everyone
          {poolParam ? (
            <>
              {' · '}
              <Link to={withTrip('/money/history', tripParam)} className="link-button">
                Show all pools
              </Link>
            </>
          ) : null}
        </p>
      </header>

      <Segmented label="Show" value={filter} options={FILTERS} onChange={setFilter} />

      {history.isPending ? (
        <Spinner label="Loading the history" />
      ) : history.error && !events.length ? (
        <Banner tone="info" title="The history isn’t loading">
          {errorMessage(history.error)}
        </Banner>
      ) : !events.length ? (
        <div className="card empty">
          <span className="empty-icon">
            <HistoryIcon size={30} aria-hidden="true" />
          </span>
          <p className="section-title">Nothing here yet</p>
          <p className="lede">Pledges, payments and edits show here as they happen.</p>
        </div>
      ) : (
        <div className="stack">
          {days.map((d) => (
            <section key={d.date} className="panel" aria-label={d.label}>
              <div className="panel-head">
                <h2 className="panel-title">{d.label}</h2>
              </div>
              <ul className="event-list">
                {d.items.map((item) =>
                  item.kind === 'one' ? (
                    <EventRow
                      key={item.event.id}
                      e={item.event}
                      timeZone={timeZone}
                      states={states}
                      undoable={undoable}
                      tripParam={tripParam}
                    />
                  ) : (
                    <FoldedRow
                      key={item.key}
                      item={item}
                      timeZone={timeZone}
                      states={states}
                      undoable={undoable}
                      tripParam={tripParam}
                    />
                  ),
                )}
              </ul>
            </section>
          ))}
          {history.hasNextPage ? (
            <Button
              variant="quiet"
              busy={history.isFetchingNextPage}
              onClick={() => void history.fetchNextPage()}
            >
              Show earlier changes
            </Button>
          ) : null}
          <FormError message={history.error ? errorMessage(history.error) : null} />
        </div>
      )}

      <p className="footnote center">Records stay editable; every change is logged here.</p>
    </div>
  );
}
