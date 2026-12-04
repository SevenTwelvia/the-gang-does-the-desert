import { useState } from 'react';
import { useParams } from 'react-router';
import {
  WEATHER_RANGE_MAX,
  addDays,
  aqiLabel,
  dayLabel,
  daysBetween,
  HEAT_TEXT,
  isDate,
  moonSkyText,
  shortRange,
  todayIn,
  tripDates,
  uvLabel,
  weekdayShort,
  type Trip,
  type WeatherDay,
  type WeatherReport,
} from '@dg/shared/client';
import { CalendarSearch, ChevronDown } from 'lucide-react';
import { errorMessage } from '../api/client';
import { useHome, useTrip, useWeather } from '../api/queries';
import { Sheet } from '../components/Sheet';
import { Banner, Button, Field, FormError, NavBar, Segmented, Spinner } from '../components/ui';
import { campHour, campTime, deg, formatDate } from '../lib/format';
import { useNow } from '../session';
import { OfflineNote, WEATHER_CREDIT } from './trip/parts';

type Tab = 'forecast' | 'typical';

/** One day's row; tap it for the hours, wind, rain, dust, UV and the sky. */
function DayRow({
  day,
  trip,
  open,
  onToggle,
}: {
  day: WeatherDay;
  trip: Trip;
  open: boolean;
  onToggle: () => void;
}) {
  const tz = trip.timeZone;
  const inTrip = day.date >= trip.startDate && day.date <= trip.endDate;
  const dayNo = inTrip ? daysBetween(trip.startDate, day.date) + 1 : null;
  const longName = new Date(`${day.date}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'long',
    timeZone: 'UTC',
  });
  const label = `${longName}, ${day.summary.toLowerCase()}, high ${deg(day.high)}, low ${deg(
    day.low,
  )}, gusts ${day.gust === null ? 'unknown' : `${Math.round(day.gust)} miles per hour`}, rain ${
    day.rainChance === null ? 'unknown' : `${Math.round(day.rainChance)}%`
  }. ${open ? 'Showing details' : 'Show details'}`;
  return (
    <li className={open ? 'wx-day is-open' : 'wx-day'}>
      <button
        type="button"
        className="wx-row"
        aria-expanded={open}
        aria-label={label}
        onClick={onToggle}
      >
        <span className="wx-name">
          {weekdayShort(day.date)} {Number(day.date.slice(8))}
        </span>
        <span className="wx-low">{deg(day.low)}</span>
        <span className="wx-high">{deg(day.high)}</span>
        <span className="wx-gust">{day.gust === null ? '–' : Math.round(day.gust)}</span>
        <span className="wx-rain">
          {day.rainChance === null ? '–' : `${Math.round(day.rainChance)}%`}
        </span>
        <ChevronDown size={18} aria-hidden="true" className="disclosure-icon" />
      </button>
      {open ? (
        <div className="wx-detail">
          <p className="footnote muted">
            {dayLabel(day.date)}
            {dayNo ? ` · day ${dayNo}` : ''}
            {day.source === 'typical' ? ' · typical, last 10 years' : ''}
            {day.source === 'actual' ? ' · what actually happened' : ''}
          </p>
          <p>
            <strong>{day.summary}</strong>
          </p>
          {day.hours.length ? (
            <ol className="wx-hours">
              {day.hours.map((h) => (
                <li key={h.time}>
                  <span className="footnote muted">{campHour(h.time, tz)}</span>
                  <strong>{deg(h.temp)}</strong>
                  <span className="footnote">
                    {h.wind === null ? '–' : `${Math.round(h.wind)} mph`}
                  </span>
                </li>
              ))}
            </ol>
          ) : null}
          <dl className="wx-facts">
            <div>
              <dt>Wind</dt>
              <dd>
                {day.wind === null ? '–' : `${Math.round(day.wind)} mph`}
                {day.gust !== null ? ` · gusts ${Math.round(day.gust)}` : ''}
              </dd>
            </div>
            <div>
              <dt>Rain</dt>
              <dd>
                {day.rainChance === null ? '–' : `${Math.round(day.rainChance)}%`}
                {day.rain !== null ? ` · ${Math.round(day.rain * 100) / 100} in` : ''}
              </dd>
            </div>
            {day.aqi !== null ? (
              <div>
                <dt>Dust</dt>
                <dd>
                  AQI {Math.round(day.aqi)} · {aqiLabel(day.aqi)}
                </dd>
              </div>
            ) : null}
            <div>
              <dt>UV &amp; heat</dt>
              <dd>
                {day.uv === null ? 'UV –' : `UV ${Math.round(day.uv)} ${uvLabel(day.uv)}`} ·{' '}
                {HEAT_TEXT[day.heat]}
              </dd>
            </div>
            {day.sun.sunrise ? (
              <div>
                <dt>Sunrise</dt>
                <dd>{campTime(day.sun.sunrise, tz)}</dd>
              </div>
            ) : null}
            {day.sun.sunset ? (
              <div>
                <dt>Sunset</dt>
                <dd>{campTime(day.sun.sunset, tz)}</dd>
              </div>
            ) : null}
            {day.sun.civilDusk ? (
              <div>
                <dt>Dark by</dt>
                <dd>{campTime(day.sun.civilDusk, tz)}</dd>
              </div>
            ) : null}
            {day.sun.astroDusk ? (
              <div>
                <dt>Dark skies</dt>
                <dd>{campTime(day.sun.astroDusk, tz)}</dd>
              </div>
            ) : null}
            <div>
              <dt>Moon</dt>
              <dd>
                {Math.round(day.moon.illumination * 100)}% · {day.moon.name}
                {day.moon.rise ? ` · rises ${campTime(day.moon.rise, tz)}` : ''}
                {day.moon.set ? ` · sets ${campTime(day.moon.set, tz)}` : ''}
              </dd>
            </div>
          </dl>
        </div>
      ) : null}
    </li>
  );
}

function Typical({ r }: { r: WeatherReport }) {
  const t = r.typical;
  if (!t) {
    return <p className="callout muted">Typical weather isn’t available for these dates yet.</p>;
  }
  return (
    <div className="card stack">
      <p className="footnote muted">
        Typical for {shortRange(r.from, r.to)} · last {t.years} years ({t.firstYear}–{t.lastYear})
      </p>
      <dl className="wx-typical">
        <div>
          <dt>High</dt>
          <dd>{deg(t.high)}</dd>
        </div>
        <div>
          <dt>Low</dt>
          <dd>{deg(t.low)}</dd>
        </div>
        <div>
          <dt>Rain</dt>
          <dd>
            {t.rainDays === 0
              ? 'Dry every year'
              : `1 day in ${Math.max(1, Math.round(t.dayCount / t.rainDays))}`}
          </dd>
        </div>
        <div>
          <dt>Wind</dt>
          <dd>{Math.round(t.wind)} mph avg</dd>
        </div>
      </dl>
      <p className="footnote">
        Highs {deg(t.highRange[0])}–{deg(t.highRange[1])} and lows {deg(t.lowRange[0])}–
        {deg(t.lowRange[1])} over those years.
      </p>
      {r.previousTrip ? (
        <p className="callout">
          {r.previousTrip.startDate.slice(0, 4)} trip (
          {shortRange(r.previousTrip.startDate, r.previousTrip.endDate)}
          ): {r.previousTrip.line}
        </p>
      ) : null}
    </div>
  );
}

/** Check other dates: up to two weeks at a time. */
function DatePicker({
  open,
  onClose,
  trip,
  range,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  trip: Trip;
  range: { from: string; to: string } | null;
  onPick: (r: { from: string; to: string } | null) => void;
}) {
  const [from, setFrom] = useState(range?.from ?? trip.startDate);
  const [to, setTo] = useState(range?.to ?? trip.endDate);
  const [error, setError] = useState<string | null>(null);
  const apply = () => {
    if (!isDate(from) || !isDate(to)) return setError('Pick both dates.');
    if (to < from) return setError('Pick an end date after the start date.');
    if (daysBetween(from, to) + 1 > WEATHER_RANGE_MAX) {
      return setError(`Check up to ${WEATHER_RANGE_MAX} days at a time.`);
    }
    setError(null);
    onPick(from === trip.startDate && to === trip.endDate ? null : { from, to });
    onClose();
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Check other dates"
      trailing={
        <button type="button" className="btn btn-plain" onClick={apply}>
          Show
        </button>
      }
    >
      <div className="stack">
        <p className="callout muted">
          Forecasts reach about 16 days out; further than that shows typical weather from the last
          10 years. Past dates show what actually happened.
        </p>
        <Field label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Field
          label="To"
          type="date"
          value={to}
          min={from}
          max={isDate(from) ? addDays(from, WEATHER_RANGE_MAX - 1) : undefined}
          onChange={(e) => setTo(e.target.value)}
        />
        <FormError message={error} />
        <Button onClick={apply}>Show the weather</Button>
        {range ? (
          <Button
            variant="secondary"
            onClick={() => {
              onPick(null);
              onClose();
            }}
          >
            Back to the trip’s dates
          </Button>
        ) : null}
      </div>
    </Sheet>
  );
}

function WeatherBody({ trip }: { trip: Trip }) {
  const now = useNow();
  const home = useHome();
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [tab, setTab] = useState<Tab>('forecast');
  const [picking, setPicking] = useState(false);
  const [openDay, setOpenDay] = useState<string | null>(null);
  const weather = useWeather(trip.offRamp ? trip.id : undefined, range ?? undefined);
  const r = weather.data;
  const today = todayIn(trip.timeZone, now);
  const shownOpen = openDay ?? r?.days.find((d) => d.date === today)?.date ?? null;
  const alerts = home.data?.current?.id === trip.id ? home.data.alerts : [];

  return (
    <>
      <NavBar
        back={{
          to: trip.status === 'past' ? `/trips/${trip.id}` : '/',
          label: trip.status === 'past' ? trip.name : 'Home',
        }}
        title="Weather"
        action={
          trip.offRamp ? (
            <button
              type="button"
              className="icon-button"
              aria-label="Check other dates"
              onClick={() => setPicking(true)}
            >
              <CalendarSearch size={22} aria-hidden="true" />
            </button>
          ) : null
        }
      />
      <OfflineNote />
      {!trip.offRamp ? (
        <Banner tone="info" title="No off-ramp yet">
          Weather shows once the trip has an off-ramp location.
        </Banner>
      ) : !r ? (
        weather.isPending ? (
          <Spinner label="Loading the weather" />
        ) : (
          <Banner tone="info" title="Weather isn’t loading">
            {errorMessage(weather.error)}
          </Banner>
        )
      ) : (
        <>
          <Segmented
            label="Forecast or typical weather"
            value={tab}
            options={[
              {
                value: 'forecast',
                label: r.days.every((d) => d.source === 'actual') ? 'What happened' : 'Forecast',
              },
              { value: 'typical', label: 'Typical weather' },
            ]}
            onChange={setTab}
          />
          <div className="wx-head">
            <strong>{tripDates(r.from, r.to)}</strong>
            <span className="footnote muted">
              {r.stale ? 'Couldn’t refresh · ' : ''}
              {r.updatedAt
                ? `Updated ${formatDate(r.updatedAt, now)}, ${campTime(r.updatedAt, trip.timeZone)}`
                : ''}
            </span>
          </div>
          {range ? (
            <p className="footnote muted">
              Other dates.{' '}
              <button type="button" className="link-button" onClick={() => setRange(null)}>
                Back to the trip’s dates
              </button>
            </p>
          ) : null}
          {tab === 'forecast' ? (
            <>
              {r.days.some((d) => d.source === 'typical') ? (
                <p className="footnote muted">
                  {r.days.every((d) => d.source === 'typical')
                    ? 'Too far out for a forecast. These are typical days from the last 10 years.'
                    : 'Later days are too far out for a forecast and show typical weather.'}
                </p>
              ) : null}
              <div className="list wx-table">
                <div className="wx-row wx-labels" aria-hidden="true">
                  <span className="wx-name" />
                  <span className="wx-low">Low</span>
                  <span className="wx-high">High</span>
                  <span className="wx-gust">Gust</span>
                  <span className="wx-rain">Rain</span>
                  <span className="disclosure-icon" />
                </div>
                <ul>
                  {r.days.map((d) => (
                    <DayRow
                      key={d.date}
                      day={d}
                      trip={trip}
                      open={shownOpen === d.date}
                      onToggle={() => setOpenDay(shownOpen === d.date ? '' : d.date)}
                    />
                  ))}
                </ul>
              </div>
            </>
          ) : (
            <Typical r={r} />
          )}
          <p className="callout">{skyLine(r)} Tap any day for its details.</p>
          {trip.status !== 'past' ? (
            alerts.length ? (
              <p className="callout">
                {alerts.length === 1
                  ? `NWS ${alerts[0]!.event} for camp.`
                  : `${alerts.length} NWS alerts for camp.`}{' '}
                See Home.
              </p>
            ) : (
              <p className="footnote muted">
                No NWS alerts for camp. We’ll push one to everyone going if any are issued from 2
                weeks before the trip.
              </p>
            )
          ) : null}
          <p className="footnote muted">Gusts in mph · times are camp time · {WEATHER_CREDIT}</p>
        </>
      )}
      <DatePicker
        open={picking}
        onClose={() => setPicking(false)}
        trip={trip}
        range={range}
        onPick={(next) => {
          setRange(next);
          setOpenDay(null);
        }}
      />
    </>
  );
}

function skyLine(r: WeatherReport): string {
  if (!r.days.length) return '';
  const darkest = r.days.reduce((a, d) => (d.moon.illumination < a.moon.illumination ? d : a));
  const brightest = r.days.reduce((a, d) => (d.moon.illumination > a.moon.illumination ? d : a));
  if (brightest.moon.illumination <= 0.15) return 'Little moon, so dark skies all trip.';
  return `Moon: ${moonSkyText(darkest.moon)} on ${weekdayShort(darkest.date)}, ${moonSkyText(
    brightest.moon,
  )} on ${weekdayShort(brightest.date)}.`;
}

export function Weather() {
  const { id = '' } = useParams();
  const trip = useTrip(id);
  return (
    <div className="page">
      {trip.data ? (
        <WeatherBody trip={trip.data} />
      ) : trip.isPending ? (
        <Spinner label="Loading the trip" />
      ) : (
        <>
          <NavBar back={{ to: '/', label: 'Home' }} title="Weather" />
          <Banner tone="info" title="Weather isn’t loading">
            {errorMessage(trip.error)}
          </Banner>
        </>
      )}
    </div>
  );
}
