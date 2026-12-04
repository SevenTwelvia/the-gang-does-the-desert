import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { shortRange, tripDates, weekdayShort, type Trip } from '@dg/shared/client';
import { Pencil } from 'lucide-react';
import { errorMessage } from '../api/client';
import { useTrip, useWeather } from '../api/queries';
import { Avatar } from '../components/art';
import { Banner, NavBar, RowLink, Section, Segmented, Spinner } from '../components/ui';
import { deg, listNames, plural } from '../lib/format';
import {
  Faces,
  OfflineNote,
  RsvpCard,
  TripCover,
  WEATHER_CREDIT,
  tripYear,
  weatherLine,
} from './trip/parts';

type Tab = 'people' | 'weather';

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
            { value: 'weather', label: 'Weather' },
          ]}
          onChange={setTab}
        />
        {tab === 'people' ? <WhoWent trip={trip} /> : <TripWeather trip={trip} />}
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
          Winners, photos, money and Desert Wrapped show here once those parts of the app arrive.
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
