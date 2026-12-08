import { Download, PiggyBank, Plus } from 'lucide-react';
import { useHome, useMoney } from '../../api/queries';
import { ButtonLink } from '../../components/ui';
import { plural } from '../../lib/format';
import {
  Chip,
  Legend,
  MoneyFallback,
  MoneyHeader,
  MoneyViews,
  OtherTrip,
  PoolRow,
  shortMoney,
  useTripParam,
  withTrip,
} from './parts';

/** Money · All pools: every pool on the trip, how far each has got, and the CSV for admins. */
export function Pools() {
  const tripParam = useTripParam();
  const query = useMoney(tripParam);
  const home = useHome();
  const m = query.data;
  if (!m)
    return <MoneyFallback error={query.error} label="Loading the pools" tripParam={tripParam} />;
  const current = home.data?.current?.id ?? null;
  const other = tripParam && tripParam !== current ? m.trip : null;
  const t = m.totals;

  return (
    <div className="page page-top">
      <MoneyHeader trip={m.trip} canCreate={m.canCreate} tripParam={tripParam} />
      <MoneyViews current="pools" tripParam={tripParam} />
      {other ? <OtherTrip trip={other} /> : null}

      {m.pools.length ? (
        <>
          <p className="callout muted">
            {shortMoney(t.totalCents)} across {plural(t.poolCount, 'pool')} ·{' '}
            {shortMoney(t.paidCents)} paid
            {t.waitingCents ? ` · ${shortMoney(t.waitingCents)} waiting` : ''}
            {t.settled ? ' · all settled' : ''}
          </p>
          <section className="panel" aria-label="Pools">
            <div className="panel-head pools-legend">
              <Legend
                items={[
                  { tone: 'paid', label: 'Paid (once confirmed)' },
                  { tone: 'rest', label: 'Pledged or owed' },
                ]}
              />
              <span aria-hidden="true">
                <Chip tone="dark">Bought</Chip>
              </span>
            </div>
            <ul>
              {m.pools.map((p) => (
                <PoolRow key={p.id} pool={p} to={withTrip(`/money/pools/${p.id}`, tripParam)} />
              ))}
            </ul>
          </section>
        </>
      ) : (
        <div className="card empty">
          <span className="empty-icon">
            <PiggyBank size={30} aria-hidden="true" />
          </span>
          <p className="section-title">
            {m.trip.status === 'past' ? 'No pools on this trip' : 'No pools yet'}
          </p>
          <p className="lede">
            {m.trip.status === 'past'
              ? `Nothing was pooled for ${m.trip.name}.`
              : m.canCreate
                ? 'Start one for firewood, a kitchen run or anything the group buys together.'
                : 'Pools for this trip show here once someone starts one.'}
          </p>
          {m.canCreate ? (
            <ButtonLink
              to={withTrip('/money/new', tripParam)}
              icon={<Plus size={20} aria-hidden="true" />}
            >
              New pool
            </ButtonLink>
          ) : null}
        </div>
      )}

      {m.canExport ? (
        <div className="list">
          <a
            className="row"
            href={`/api/money/export.csv?${new URLSearchParams({ trip: m.trip.id })}`}
            download
          >
            <span className="row-icon">
              <Download size={18} aria-hidden="true" />
            </span>
            <span className="row-main">
              <span className="row-title">Export to CSV</span>
              <span className="row-sub">Admins only · every pool, payment and change</span>
            </span>
          </a>
        </div>
      ) : null}

      <p className="footnote center">Everyone sees every pool and every change.</p>
    </div>
  );
}
