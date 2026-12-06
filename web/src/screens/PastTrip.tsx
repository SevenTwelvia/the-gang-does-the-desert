import { useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { shortRange, tripDates, weekdayShort, type PrizesView, type Trip } from '@dg/shared/client';
import { CircleCheck, Download, History, Images, Pencil } from 'lucide-react';
import { errorMessage } from '../api/client';
import { useBestOf } from '../api/media';
import { usePrizes } from '../api/prizes';
import { useMoney, useTrip, useWeather } from '../api/queries';
import { Avatar } from '../components/art';
import { Banner, NavBar, Row, RowLink, Section, Segmented, Spinner } from '../components/ui';
import { deg, listNames, plural } from '../lib/format';
import { MediaTileLink, tileLabel } from './media/Tile';
import { TripWinners, awardsCount } from './PastTripWinners';
import { bestOfList } from './media/timeline';
import { photoAwards } from './prizes/elsewhere';
import { cantConfirm, didntArrive } from './money/HomeCard';
import { Chip, PoolRow, money, shortMoney, stuckPay, withTrip } from './money/parts';
import {
  Faces,
  OfflineNote,
  RsvpCard,
  TripCover,
  WEATHER_CREDIT,
  tripYear,
  weatherLine,
} from './trip/parts';

type Tab = 'people' | 'winners' | 'weather' | 'money';

function TripWeather({ trip }: { trip: Trip }) {
  const weather = useWeather(trip.offRamp ? trip.id : undefined);
  if (!trip.offRamp) {
    return <p className="callout muted">This trip has no off-ramp location, so no weather.</p>;
  }
  const r = weather.data;
  if (!r) {
    return weather.isPending ? (
      <Spinner label="Loading the weather" />
    ) : (
      <Banner tone="info" title="Weather isn’t loading">
        {errorMessage(weather.error)}
      </Banner>
    );
  }
  const past = trip.status === 'past';
  return (
    <div className="stack-sm">
      <div className="section-header">
        <h2 className="section-title">
          Weather at camp, {shortRange(trip.startDate, trip.endDate)}
        </h2>
      </div>
      <p className="footnote muted">
        {past ? 'What actually happened, from the weather archive' : 'The forecast so far'}
      </p>
      <div className="list wx-table">
        <div className="wx-row wx-labels" aria-hidden="true">
          <span className="wx-name" />
          <span className="wx-low">Low</span>
          <span className="wx-high">High</span>
          <span className="wx-gust">Wind</span>
          <span className="wx-rain">Rain</span>
        </div>
        <ul>
          {r.days.map((d) => (
            <li key={d.date} className="wx-row">
              <span className="wx-name">
                {weekdayShort(d.date)} {Number(d.date.slice(8))}
              </span>
              <span className="wx-low">{deg(d.low)}</span>
              <span className="wx-high">{deg(d.high)}</span>
              <span className="wx-gust">
                {d.gust !== null && d.gust >= 30
                  ? `gusts ${Math.round(d.gust)}`
                  : d.wind === null
                    ? '–'
                    : `${Math.round(d.wind)} mph`}
              </span>
              <span className="wx-rain">
                {d.rain === null
                  ? '–'
                  : d.rain >= 0.01
                    ? `${Math.round(d.rain * 100) / 100} in`
                    : 'Dry'}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <p className="callout">{weatherLine(r)}</p>
      <p className="footnote muted">
        <Link to={`/trips/${trip.id}/weather`}>More weather details</Link> · {WEATHER_CREDIT}
      </p>
    </div>
  );
}

/** The trip's money: what was pooled, whether it's settled, and every pool. */
function TripMoneyTab({ trip }: { trip: Trip }) {
  const query = useMoney(trip.id);
  const m = query.data;
  if (!m) {
    return query.isPending ? (
      <Spinner label="Loading the money" />
    ) : (
      <Banner tone="info" title="Money isn’t loading">
        {errorMessage(query.error)}
      </Banner>
    );
  }
  const year = tripYear(trip);
  const t = m.totals;
  // To confirm: payments waiting for the viewer's Got it (one they said didn't arrive is with
  // the payer). To check: the viewer's own payments the person paid said didn't arrive. Stuck:
  // the viewer's own payments to someone who can't open the trip anymore, theirs to cancel.
  const toConfirm = m.me.toConfirm.filter((p) => p.status === 'waiting').length;
  const toCheck = m.me.sent.filter((p) => p.status === 'disputed' && !stuckPay(p)).length;
  const stuck = m.me.sent.filter(stuckPay).length;
  const owing = m.me.oweCents || m.me.owedCents;
  const mine = owing || toConfirm || toCheck || stuck;
  // Nobody is reminded to pay a collector who can't open the trip anymore: those debts wait for
  // a new collector.
  const remindable = m.me.owe.some((d) => !d.collectorAway) || m.me.owedCents || toConfirm;
  return (
    <div className="stack-sm">
      <div className="section-header">
        <h2 className="section-title">Money for {year}</h2>
      </div>
      {t.poolCount ? (
        <div className="card money-past">
          <p>
            <span className="money-big">{shortMoney(t.totalCents)}</span>{' '}
            <span className="callout">pooled across {plural(t.poolCount, 'pool')}</span>
          </p>
          {t.settled ? (
            <Chip tone="success" icon={<CircleCheck size={14} aria-hidden="true" />}>
              All settled
            </Chip>
          ) : (
            <Chip tone="warning">Not settled yet</Chip>
          )}
        </div>
      ) : (
        <p className="callout muted">No pools on this trip.</p>
      )}
      {mine || t.poolCount ? (
        <div className="list">
          {mine ? (
            <RowLink
              to={withTrip('/money', trip.id)}
              title={
                m.me.oweCents
                  ? `You still owe ${money(m.me.oweCents)}`
                  : m.me.owedCents
                    ? `You’re owed ${money(m.me.owedCents)}`
                    : toConfirm
                      ? `${plural(toConfirm, 'payment')} to confirm`
                      : toCheck
                        ? didntArrive(toCheck)
                        : cantConfirm(stuck)
              }
              sub={
                remindable
                  ? 'Unpaid debts get reminders until paid or forgiven'
                  : toCheck
                    ? 'Check your payment app, then say it’s sent or cancel it'
                    : stuck
                      ? 'Cancel it, then pay whoever collects now'
                      : 'Waiting for a new collector'
              }
            />
          ) : (
            <Row
              icon={<CircleCheck size={18} aria-hidden="true" />}
              title={`Nothing left from ${year}`}
              sub="Unpaid debts get reminders until paid or forgiven"
            />
          )}
        </div>
      ) : null}
      {m.pools.length ? (
        <section className="panel" aria-label={`Pools in ${year}`}>
          <ul>
            {m.pools.map((p) => (
              <PoolRow key={p.id} pool={p} to={withTrip(`/money/pools/${p.id}`, trip.id)} />
            ))}
          </ul>
        </section>
      ) : null}
      <div className="list">
        <RowLink
          to={withTrip('/money/history', trip.id)}
          icon={<History size={18} aria-hidden="true" />}
          title="Change history"
          sub="Every pledge, payment and edit"
        />
        {m.canExport && t.poolCount ? (
          <a
            className="row"
            href={`/api/money/export.csv?${new URLSearchParams({ trip: trip.id })}`}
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
        ) : null}
      </div>
    </div>
  );
}

/** Shown in the strip; Best of keeps up to 24. */
const STRIP_MAX = 6;

/** The trip's Best of (Past-Trip mockup), and the way into its Media. */
function TripBestOf({ trip, prizes }: { trip: Trip; prizes: PrizesView | undefined }) {
  const best = useBestOf(trip.id);
  const location = useLocation();
  const items = best.data ?? [];
  const year = tripYear(trip);
  // The photo that won Photo of the Trip wears it (Past-Trip mockup).
  const awards = photoAwards(
    prizes?.results,
    new Map(prizes?.categories.map((c) => [c.id, c.kinds])),
  );
  const mediaLink = `/media?trip=${encodeURIComponent(trip.id)}`;
  if (!items.length) {
    if (best.isPending) return null;
    return (
      <div className="list">
        <RowLink
          to={mediaLink}
          icon={<Images size={18} aria-hidden="true" />}
          title="Photos & videos"
          sub={`Open ${year} in Media`}
        />
      </div>
    );
  }
  // The viewer steps through Best of, and Close comes back here (requirements §12).
  const list = bestOfList(items, location.pathname + location.search);
  return (
    <section className="best-strip" aria-labelledby="past-best-h">
      <div className="best-strip-head">
        <div>
          <h2 id="past-best-h">Best of {year}</h2>
          <span className="footnote muted">Most-favorited photos & videos</span>
        </div>
        <Link to={mediaLink} className="card-link best-strip-link">
          Open in Media
        </Link>
      </div>
      <div className="past-best-row">
        {items.slice(0, STRIP_MAX).map((t, i) => {
          const award = awards.get(t.id);
          return (
            <MediaTileLink
              key={t.id}
              tile={t}
              state={list}
              className={i === 0 ? 'best-tile-wide' : 'best-tile'}
              award={award}
              label={tileLabel(t, {
                favoritesCount: true,
                award: award ? `${award} ${year}` : undefined,
              })}
            />
          );
        })}
      </div>
      {items.length > STRIP_MAX ? (
        <Link
          to={`/media/best?trip=${encodeURIComponent(trip.id)}`}
          className="footnote past-best-all"
        >
          See all {items.length} in Best of
        </Link>
      ) : null}
    </section>
  );
}

function WhoWent({ trip }: { trip: Trip }) {
  const [names, setNames] = useState(true);
  const people = trip.rsvp.going;
  const past = trip.status === 'past';
  if (!people.length)
    return <p className="callout muted">No one marked as {past ? 'went' : 'going'}.</p>;
  return (
    <Section
      title={past ? 'Who went' : 'Who’s going'}
      aside={
        <button type="button" className="link-button footnote" onClick={() => setNames((n) => !n)}>
          {plural(people.length, 'person', 'people')} · {names ? 'hide names' : 'show names'}
        </button>
      }
    >
      <div className="card stack-sm">
        <Faces people={people} max={7} />
        {names ? <p className="callout">{listNames(people.map((p) => p.nickname))}</p> : null}
      </div>
    </Section>
  );
}

function TripPage({ trip }: { trip: Trip }) {
  const [tab, setTab] = useState<Tab>('people');
  const weather = useWeather(trip.offRamp ? trip.id : undefined);
  const pools = useMoney(trip.id).data?.totals;
  const prizes = usePrizes(trip.id).data;
  const awards = awardsCount(prizes);
  const highs = weather.data?.days.map((d) => d.high).filter((n): n is number => n !== null) ?? [];
  const past = trip.status === 'past';
  return (
    <>
      <TripCover trip={trip} back={{ to: '/', label: 'Home' }}>
        <p className="cover-eyebrow">{tripYear(trip)} trip</p>
        <h1 className="large-title">{trip.name}</h1>
        <p className="callout">{tripDates(trip.startDate, trip.endDate, { year: true })}</p>
      </TripCover>
      <div className="page page-after-cover">
        <OfflineNote />
        {trip.description || trip.canEdit ? (
          <div className="card stack-sm" aria-label="About this trip">
            {trip.description ? <p className="callout pre-line">{trip.description}</p> : null}
            {trip.canEdit ? (
              <Link to={`/trips/${trip.id}/setup`} className="cluster footnote">
                <Pencil size={14} aria-hidden="true" /> Edit trip details · changes are logged
              </Link>
            ) : null}
          </div>
        ) : null}
        <dl className="stat-row" aria-label="Trip in numbers">
          <div>
            <dt>{past ? 'went' : 'going'}</dt>
            <dd>{trip.rsvp.going.length}</dd>
          </div>
          <div>
            <dt>days</dt>
            <dd>{trip.dayCount}</dd>
          </div>
          {awards ? (
            <div>
              <dt>{awards === 1 ? 'award' : 'awards'}</dt>
              <dd>{awards}</dd>
            </div>
          ) : null}
          {pools?.poolCount ? (
            <div>
              <dt>{plural(pools.poolCount, 'pool')}</dt>
              <dd>{shortMoney(pools.totalCents)}</dd>
            </div>
          ) : null}
          {highs.length ? (
            <div>
              <dt>highs</dt>
              <dd>
                {Math.round(Math.min(...highs))}–{deg(Math.max(...highs))}
              </dd>
            </div>
          ) : null}
        </dl>
        {!past ? <RsvpCard trip={trip} /> : null}
        <Segmented
          label="Trip details"
          value={tab}
          options={[
            { value: 'people', label: past ? 'Who went' : 'Who’s going' },
            ...(prizes && prizes.phase !== 'none'
              ? [{ value: 'winners' as const, label: 'Winners' }]
              : []),
            { value: 'weather', label: 'Weather' },
            { value: 'money', label: 'Money' },
          ]}
          onChange={setTab}
        />
        {tab === 'people' ? (
          <>
            <TripBestOf trip={trip} prizes={prizes} />
            <WhoWent trip={trip} />
          </>
        ) : null}
        {tab === 'winners' && prizes ? <TripWinners view={prizes} /> : null}
        {tab === 'weather' ? <TripWeather trip={trip} /> : null}
        {tab === 'money' ? <TripMoneyTab trip={trip} /> : null}
        {trip.offRamp ? (
          <div className="list">
            <RowLink
              to={`/trips/${trip.id}/directions`}
              title="Getting there"
              sub={trip.offRamp.name}
            />
          </div>
        ) : null}
        <p className="footnote muted center">
          Desert Wrapped shows here once that part of the app arrives.
        </p>
        {trip.organizers.length ? (
          <div className="cluster footnote muted">
            {trip.organizers.map((o) => (
              <Avatar key={o.id} person={o} size={24} />
            ))}
            <span>Organized by {listNames(trip.organizers.map((o) => o.nickname))}</span>
          </div>
        ) : null}
      </div>
    </>
  );
}

export function PastTrip() {
  const { id = '' } = useParams();
  const trip = useTrip(id);
  if (trip.data) return <TripPage trip={trip.data} />;
  return (
    <div className="page">
      <NavBar back={{ to: '/', label: 'Home' }} title="Trip" />
      {trip.isPending ? (
        <Spinner label="Loading the trip" />
      ) : (
        <Banner tone="info" title="We couldn’t open that trip">
          {errorMessage(trip.error)}
        </Banner>
      )}
    </div>
  );
}
