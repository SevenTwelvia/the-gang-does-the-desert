import { useId, useState } from 'react';
import { Link } from 'react-router';
import {
  addDays,
  comparedWithUsual,
  oneIn,
  shortRange,
  takeawayDays,
  todayIn,
  tripDates,
  uvLabel,
  weatherTakeaways,
  weekdayShort,
  WINDY_GUST_MPH,
  type CurrentWeather,
  type HourSample,
  type Takeaway,
  type TakeawayKind,
  type Trip,
  type WeatherDay,
  type WeatherReport,
} from '@dg/shared/client';
import {
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudMoon,
  CloudRain,
  CloudSnow,
  CloudSun,
  History,
  Moon,
  Snowflake,
  Sparkles,
  Sun,
  Sunrise,
  Thermometer,
  TriangleExclamationPoint,
  Wind,
  type LucideIcon,
} from 'lucide-react';
import { cx } from '../../components/ui';
import { campHour, campTime, deg } from '../../lib/format';
import {
  airNote,
  dayRowLabel,
  dayTag,
  flagWords,
  isQuiet,
  listFlags,
  listedDays,
  nowSummary,
  rainCell,
  skyLine,
  starsLine,
  sunAndHeatLine,
  sunLine,
  tileFlag,
  tripDays,
  tripPhase,
  updatedLine,
  type TripPhase,
} from '../../lib/weatherWords';
import { tripYear } from '../trip/parts';

/** The short credit on Home's weather cards. */
export const SHORT_CREDIT = 'Open-Meteo · NWS';

// ---- Icons ----

type Tone = 'sun' | 'cloud' | 'rain' | 'night' | 'wind' | 'muted';

/** A WMO weather code (or wind, night, or an average) as an icon and its colour. */
function skyIcon(o: {
  code: number | null;
  windy?: boolean;
  night?: boolean;
  average?: boolean;
}): [LucideIcon, Tone] {
  const { code } = o;
  if (o.average) return [History, 'muted'];
  if (o.windy) return [Wind, 'wind'];
  if (code === null) return [Cloud, 'cloud'];
  if (code <= 1) return o.night ? [Moon, 'night'] : [Sun, 'sun'];
  if (code === 2) return o.night ? [CloudMoon, 'night'] : [CloudSun, 'cloud'];
  if (code === 3) return [Cloud, 'cloud'];
  if (code === 45 || code === 48) return [CloudFog, 'cloud'];
  if (code >= 51 && code <= 57) return [CloudDrizzle, 'rain'];
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return [CloudSnow, 'rain'];
  if (code >= 95) return [CloudLightning, 'rain'];
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return [CloudRain, 'rain'];
  return [Cloud, 'cloud'];
}

/** A day's sky: wind on windy days, a clock for averages from past years. */
export function DayIcon({ day, size = 20 }: { day: WeatherDay; size?: number }) {
  const [Icon, tone] = skyIcon({
    code: day.code,
    windy: day.gust !== null && day.gust >= WINDY_GUST_MPH,
    average: day.source === 'typical',
  });
  return <Icon size={size} aria-hidden="true" className={`sky-${tone}`} />;
}

/** Right now's sky beside the big temperature. */
function NowIcon({
  c,
  day,
  size = 28,
}: {
  c: CurrentWeather | null;
  day: WeatherDay | undefined;
  size?: number;
}) {
  const sunrise = day?.sun.sunrise ?? null;
  const sunset = day?.sun.sunset ?? null;
  const night =
    c !== null && ((sunrise !== null && c.time < sunrise) || (sunset !== null && c.time > sunset));
  const [Icon, tone] = skyIcon({
    code: c?.code ?? day?.code ?? null,
    windy:
      (c?.gust !== null && c?.gust !== undefined && c.gust >= WINDY_GUST_MPH) ||
      (c === null && day?.gust !== null && day !== undefined && day.gust >= WINDY_GUST_MPH),
    night,
    average: c === null && day?.source === 'typical',
  });
  return <Icon size={size} aria-hidden="true" className={`now-icon sky-${tone}`} />;
}

function HourIcon({ hour, day }: { hour: HourSample; day: WeatherDay }) {
  const { sunrise, sunset } = day.sun;
  const night =
    (sunrise !== null && hour.time < sunrise) || (sunset !== null && hour.time > sunset);
  const [Icon, tone] = skyIcon({
    code: hour.code,
    windy: hour.wind !== null && hour.wind >= 20,
    night,
  });
  return <Icon size={16} aria-hidden="true" className={`sky-${tone}`} />;
}

const TAKEAWAY_ICON: Record<TakeawayKind, [LucideIcon, Tone]> = {
  wind: [Wind, 'wind'],
  rain: [CloudRain, 'rain'],
  cold: [Snowflake, 'rain'],
  air: [TriangleExclamationPoint, 'wind'],
  average: [History, 'muted'],
  range: [Thermometer, 'sun'],
};

// ---- What stands out ----

export function TakeawayLines({ lines }: { lines: Takeaway[] }) {
  return (
    <ul className="takeaways">
      {lines.map((t) => {
        const [Icon, tone] = TAKEAWAY_ICON[t.kind];
        return (
          <li key={`${t.kind} ${t.lead}`}>
            <Icon size={20} aria-hidden="true" className={`sky-${tone}`} />
            <span>
              <strong>{t.lead}</strong> {t.rest}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The lines as plain text, for a link's name. */
export const takeawayText = (lines: Takeaway[]) =>
  lines.map((t) => `${t.lead} ${t.rest}`).join(' ');

// ---- Day by day ----

type ListTrip = Pick<Trip, 'startDate' | 'endDate' | 'timeZone'>;

/** The closest hour sample to `now` (within 2.5 h) on today's row, or null. */
function currentHourTime(hours: HourSample[], now: number | undefined): number | null {
  if (now === undefined || !hours.length) return null;
  let best: HourSample | null = null;
  let bestDiff = Infinity;
  for (const h of hours) {
    const diff = Math.abs(h.time - now);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = h;
    }
  }
  return best && bestDiff <= 2.5 * 3_600_000 ? best.time : null;
}

const TEMP_STOPS: ReadonlyArray<readonly [number, readonly [number, number, number]]> = [
  [32, [59, 130, 246]], // freezing blue (#3b82f6)
  [45, [56, 189, 248]], // chilly sky (#38bdf8)
  [58, [52, 211, 153]], // mild teal-green (#34d399)
  [70, [245, 158, 11]], // warm amber (#f59e0b)
  [82, [249, 115, 22]], // hot orange (#f97316)
  [95, [239, 68, 68]], // scorching red (#ef4444)
];

/** Maps a Fahrenheit temperature to a color along a cold-to-hot thermal scale. */
export function tempColor(f: number): string {
  const first = TEMP_STOPS[0]!;
  const last = TEMP_STOPS[TEMP_STOPS.length - 1]!;
  if (f <= first[0]) return `rgb(${first[1].join(', ')})`;
  if (f >= last[0]) return `rgb(${last[1].join(', ')})`;
  for (let i = 0; i < TEMP_STOPS.length - 1; i++) {
    const [t0, c0] = TEMP_STOPS[i]!;
    const [t1, c1] = TEMP_STOPS[i + 1]!;
    if (f <= t1) {
      const u = (f - t0) / (t1 - t0);
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * u);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * u);
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * u);
      return `rgb(${r}, ${g}, ${b})`;
    }
  }
  return `rgb(${last[1].join(', ')})`;
}

/** Smooth horizontal thermal gradient from a day's low to its high. */
export function tempBarGradient(low: number, high: number): string {
  const lo = Math.min(low, high);
  const hi = Math.max(low, high);
  if (hi - lo < 1) return tempColor(lo);
  const mid = (lo + hi) / 2;
  return `linear-gradient(90deg, ${tempColor(lo)}, ${tempColor(mid)}, ${tempColor(hi)})`;
}

/** "12 mph · gusts 24 mph", "12 mph", or "Gusts 24 mph" — or null if neither is known. */
export function windDetail(day: Pick<WeatherDay, 'wind' | 'gust'>): string | null {
  const wind = day.wind === null ? null : Math.round(day.wind);
  const gust = day.gust === null ? null : Math.round(day.gust);
  if (wind !== null && gust !== null) {
    return gust > wind ? `${wind} mph · gusts ${gust} mph` : `${wind} mph`;
  }
  if (wind !== null) return `${wind} mph`;
  if (gust !== null) return `Gusts ${gust} mph`;
  return null;
}

function DayRow({
  day,
  next,
  trip,
  today,
  now,
  phase,
  scale,
  divider,
  open,
  onToggle,
}: {
  day: WeatherDay;
  next: WeatherDay | undefined;
  trip: ListTrip;
  today: string;
  now?: number;
  phase: TripPhase;
  scale: { min: number; span: number };
  divider: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const quiet = isQuiet(day, trip, phase, today);
  const flags = listFlags(day, quiet);
  const tag = dayTag(day, trip, today);
  const rain = rainCell(day, phase === 'after');
  const zeroRain = day.source !== 'actual' && day.rainChance === 0;
  const average = day.source === 'typical';
  const travel = day.date < trip.startDate || day.date > trip.endDate;
  const past = phase === 'during' && day.date < today && !travel;
  const isToday = day.date === today && phase === 'during';
  const at = (n: number) => ((n - scale.min) / scale.span) * 100;
  return (
    <li
      className={cx(
        'wx-day',
        quiet && 'is-quiet',
        travel && 'is-travel',
        past && 'is-past',
        average && 'is-average',
        isToday && 'is-today',
        open && 'is-open',
        divider && 'has-divider',
      )}
    >
      {divider ? <p className="wx-divider">No forecast yet · 10-year averages</p> : null}
      <button
        type="button"
        className="wx-grid wx-row"
        aria-expanded={open}
        aria-label={dayRowLabel(day, trip, today, { flags, rain, open })}
        onClick={onToggle}
      >
        <span className="wx-name">
          <span>
            {weekdayShort(day.date)} {Number(day.date.slice(8))}
          </span>
          {tag ? <span className="wx-tag">{tag}</span> : null}
        </span>
        <span className="wx-icon">
          <DayIcon day={day} />
        </span>
        <span className={cx('wx-low', flags.cold && 'wx-flag wx-flag-cool')}>{deg(day.low)}</span>
        <span className="wx-bar" aria-hidden="true">
          {day.low !== null && day.high !== null ? (
            <span
              className="wx-bar-fill"
              style={{
                left: `${at(day.low)}%`,
                width: `${Math.max(4, at(day.high) - at(day.low))}%`,
                background: tempBarGradient(day.low, day.high),
              }}
            />
          ) : null}
        </span>
        <span className="wx-high">{deg(day.high)}</span>
        <span className={cx('wx-pill wx-gust', flags.windy && 'wx-flag wx-flag-wind')}>
          {day.gust === null ? '–' : Math.round(day.gust)}
        </span>
        <span
          className={cx(
            'wx-pill wx-rain',
            flags.wet && 'wx-flag wx-flag-cool',
            rain === 'dry' && 'is-dry',
            zeroRain && 'is-zero',
          )}
        >
          {zeroRain ? '–' : rain}
        </span>
        <span className="wx-chevron" aria-hidden="true">
          <ChevronDown size={16} className={cx(open && 'is-rotated')} />
        </span>
      </button>
      {open ? (
        <OpenDay day={day} next={next} timeZone={trip.timeZone} now={isToday ? now : undefined} />
      ) : null}
    </li>
  );
}

/** An open day: its sky in a line, the hours, then wind, dust, sun and stars. */
function OpenDay({
  day,
  next,
  timeZone,
  now,
}: {
  day: WeatherDay;
  next: WeatherDay | undefined;
  timeZone: string;
  now?: number;
}) {
  const note = airNote(day);
  const heat = sunAndHeatLine(day);
  const sun = sunLine(day, timeZone);
  const wind = windDetail(day);
  const p = day.pastYears;
  const nowHour = currentHourTime(day.hours, now);
  return (
    <div className="wx-open">
      <p className="wx-sky">{skyLine(day, timeZone)}</p>
      {note ? (
        <p className="wx-note">
          <TriangleExclamationPoint size={18} aria-hidden="true" />
          <span>{note}</span>
        </p>
      ) : null}
      {day.hours.length ? (
        <ol className="wx-hours" aria-label="Through the day">
          {day.hours.map((h) => {
            const isNow = nowHour !== null && h.time === nowHour;
            return (
              <li key={h.time} className={cx(isNow && 'is-now')}>
                <span className="caption">
                  {campHour(h.time, timeZone)}
                  {isNow ? <span className="visually-hidden"> (now)</span> : null}
                </span>
                <HourIcon hour={h} day={day} />
                <strong>{deg(h.temp)}</strong>
                <span className="caption">
                  {h.wind === null ? '–' : `${Math.round(h.wind)} mph`}
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
      {p ? (
        <dl className="wx-years" aria-label={`This date in the last ${p.years} years`}>
          <div>
            <dt>Highs</dt>
            <dd>
              {p.highRange[0]}–{deg(p.highRange[1])}
            </dd>
          </div>
          <div>
            <dt>Lows</dt>
            <dd>
              {p.lowRange[0]}–{deg(p.lowRange[1])}
            </dd>
          </div>
          <div>
            <dt>Wind</dt>
            <dd>{wind ?? '–'}</dd>
          </div>
        </dl>
      ) : null}
      <div className="wx-meta-grid">
        {!p && wind ? (
          <div className="wx-meta-tile">
            <span className="wx-meta-label">
              <Wind size={15} aria-hidden="true" className="sky-wind" />
              Wind
            </span>
            <span className="wx-meta-val">{wind}</span>
          </div>
        ) : null}
        {sun ? (
          <div className="wx-meta-tile">
            <span className="wx-meta-label">
              <Sunrise size={15} aria-hidden="true" className="sky-sun" />
              Sun
            </span>
            <span className="wx-meta-val">{sun}</span>
          </div>
        ) : null}
        <div className="wx-meta-tile">
          <span className="wx-meta-label">
            <Sparkles size={15} aria-hidden="true" className="sky-night" />
            Night sky
          </span>
          <span className="wx-meta-val">{starsLine(day, timeZone, next)}</span>
        </div>
        {heat ? (
          <div className="wx-meta-tile wx-meta-wide">
            <span className="wx-meta-label">
              <Thermometer size={15} aria-hidden="true" className="sky-sun" />
              Sun &amp; heat
            </span>
            <span className="wx-meta-val">{heat}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Every day in one list: low, a bar from low to high, high, gusts and rain, with what's worth
 * knowing colour-coded (amber for wind, cool blue for freezing or rain). Travel days, days gone by
 * and averages are quieter and never flagged.
 */
export function DayList({
  days,
  trip,
  today,
  now,
  phase,
  open,
  onToggle,
}: {
  days: WeatherDay[];
  trip: ListTrip;
  today: string;
  now?: number;
  phase: TripPhase;
  open: string | null;
  onToggle: (date: string) => void;
}) {
  const temps = days.flatMap((d) => [d.low, d.high]).filter((n): n is number => n !== null);
  const min = temps.length ? Math.min(...temps) : 0;
  const span = Math.max(1, (temps.length ? Math.max(...temps) : 1) - min);
  // The averages start after a line, unless every day is one (the heading says so then).
  const firstAverage = days.find((d) => d.source === 'typical')?.date;
  return (
    <section className="card wx-list" aria-label="Day by day">
      <div className="wx-grid wx-labels" aria-hidden="true">
        <span />
        <span />
        <span className="wx-right">Low</span>
        <span />
        <span>High</span>
        <span className="wx-right">
          Gust
          <br />
          mph
        </span>
        <span className="wx-right">
          Rain
          {phase === 'after' ? (
            <>
              <br />
              in
            </>
          ) : null}
        </span>
        <span />
      </div>
      <ul>
        {days.map((d, i) => (
          <DayRow
            key={d.date}
            day={d}
            next={days[i + 1]}
            trip={trip}
            today={today}
            now={now}
            phase={phase}
            scale={{ min, span }}
            divider={i > 0 && d.date === firstAverage}
            open={open === d.date}
            onToggle={() => onToggle(d.date)}
          />
        ))}
      </ul>
    </section>
  );
}

// ---- Other years ----

/** The trip's dates over the last 10 years, and the last trip (or, after it, this one) beside them. */
export function OtherYears({
  report,
  trip,
  phase,
}: {
  report: WeatherReport;
  trip: Trip;
  phase: TripPhase;
}) {
  const id = useId();
  const t = report.typical;
  if (!t) return null;
  const prev = report.previousTrip;
  const line =
    phase === 'after'
      ? comparedWithUsual(tripDays(report.days, trip), t)
      : prev
        ? `${tripYear(prev)} trip (${shortRange(prev.startDate, prev.endDate)}): ${prev.line}.`
        : '';
  return (
    <section className="card wx-other" aria-labelledby={id}>
      <h2 id={id} className="wx-h">
        Other years{' '}
        <span>
          · {shortRange(trip.startDate, trip.endDate)}, {t.firstYear}–{t.lastYear}
        </span>
      </h2>
      <dl className="wx-tiles">
        <div>
          <dt>Usual high</dt>
          <dd>{deg(t.high)}</dd>
        </div>
        <div>
          <dt>Usual low</dt>
          <dd>{deg(t.low)}</dd>
        </div>
        <div>
          <dt>Windy days</dt>
          <dd>{oneIn(t.windyDays, t.dayCount)}</dd>
        </div>
        <div>
          <dt>Days with rain</dt>
          <dd>{oneIn(t.rainDays, t.dayCount)}</dd>
        </div>
      </dl>
      {line ? <p className="footnote">{line}</p> : null}
    </section>
  );
}

// ---- Right now at camp ----

/** The big temperature, sky icon, and a few words: "52° · Windy · gusts 32 mph · Feels like 47°…". */
function NowTop({
  c,
  day,
  timeZone,
}: {
  c: CurrentWeather | null;
  day: WeatherDay | undefined;
  timeZone: string;
}) {
  const feels = c?.feelsLike ?? null;
  const high = day?.high ?? null;
  return (
    <span className="now-top">
      <span className="now-temp-group">
        <NowIcon c={c} day={day} size={28} />
        <span className="now-temp">{deg(c?.temp ?? high)}</span>
      </span>
      <span className="now-text">
        <span className="footnote">
          Right now at camp{c ? ` · ${campTime(c.time, timeZone)}` : ''}
        </span>
        <strong className="now-sky">{c ? nowSummary(c) : day?.summary}</strong>
        {feels !== null || high !== null ? (
          <span className="footnote">
            {[
              feels !== null ? `Feels like ${deg(feels)}` : '',
              high !== null ? `${feels !== null ? 'high' : 'High'} today ${deg(high)}` : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        ) : null}
      </span>
    </span>
  );
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Semantic tone matching tileFlag / flagWords precedence: wind & air are amber, rain & cold cool blue. */
function primaryFlagTone(flags: ReturnType<typeof listFlags>): 'warn' | 'cool' | null {
  if (flags.windy) return 'warn';
  if (flags.wet || flags.cold) return 'cool';
  if (flags.poorAir) return 'warn';
  return null;
}

/** On the weather screen during the trip: right now at camp, and tonight. */
function RightNowCard({ report, today }: { report: WeatherReport; today: string }) {
  const day = report.days.find((d) => d.date === today);
  const tomorrow = report.days.find((d) => d.date === addDays(today, 1));
  if (!report.current && !day) return null;
  return (
    <section className="card now-card wx-now" aria-label="Right now at camp">
      <NowTop c={report.current} day={day} timeZone={report.timeZone} />
      {day ? (
        <p className="now-tonight">
          <Moon size={20} aria-hidden="true" className="sky-night" />
          <span>
            <strong>Tonight</strong> low {deg(tomorrow?.low ?? day.low)} ·{' '}
            {lowerFirst(starsLine(day, report.timeZone, tomorrow))}
          </span>
        </p>
      ) : null}
    </section>
  );
}

/** Home during the trip: unified weather card with right now, tonight, and tomorrow deep-links. */
export function NowLink({ report, trip, now }: { report: WeatherReport; trip: Trip; now: number }) {
  const today = todayIn(trip.timeZone, now);
  const day = report.days.find((d) => d.date === today);
  const tomorrow = report.days.find((d) => d.date === addDays(today, 1));
  const c = report.current;
  const note = airNote({ aqi: c?.aqi ?? day?.aqi ?? null, dust: day?.dust ?? null });
  const wind = c?.wind ?? day?.wind ?? null;
  const uv = c?.uv ?? day?.uv ?? null;
  const sunset = day?.sun.sunset ?? null;
  const temp = c?.temp ?? day?.high ?? null;
  const phase = tripPhase(trip, now);
  const tomorrowFlags = tomorrow
    ? listFlags(tomorrow, isQuiet(tomorrow, trip, phase, today))
    : null;
  const tomorrowFlag = tomorrow && tomorrowFlags ? flagWords(tomorrow, tomorrowFlags) : null;
  const tomorrowTone = tomorrowFlags ? primaryFlagTone(tomorrowFlags) : null;
  const baseTo = `/trips/${trip.id}/weather`;
  const label = [
    `Right now at camp: ${temp === null ? 'temperature unknown' : `${Math.round(temp)} degrees`}, ${(c
      ? nowSummary(c)
      : (day?.summary ?? '')
    ).toLowerCase()}.`,
    note ?? '',
    'Open the weather.',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <section className="card now-card now-unified" aria-label="Weather at camp">
      <Link to={baseTo} className="now-main-link" aria-label={label}>
        <span className="now-head">
          <NowTop c={c} day={day} timeZone={trip.timeZone} />
          <ChevronRight size={18} aria-hidden="true" className="row-chevron" />
        </span>
        {note ? (
          <span className="wx-note">
            <TriangleExclamationPoint size={18} aria-hidden="true" />
            <span>{note}</span>
          </span>
        ) : null}
        <span className="now-tiles">
          <span>
            <span className="caption">Wind</span>
            <span>{wind === null ? '–' : `${Math.round(wind)} mph`}</span>
          </span>
          <span>
            <span className="caption">UV</span>
            {uv === null ? (
              <span>–</span>
            ) : (
              <span>
                {Math.round(uv)} <span className="now-word">{uvLabel(uv).toLowerCase()}</span>
              </span>
            )}
          </span>
          <span>
            <span className="caption">Sunset</span>
            <span>{sunset === null ? '–' : campTime(sunset, trip.timeZone)}</span>
          </span>
        </span>
      </Link>
      {day ? (
        <div className="now-sub-list" aria-label="Tonight and tomorrow">
          <Link to={`${baseTo}?day=${encodeURIComponent(today)}`} className="row now-sub-row">
            <span className="row-icon">
              <Moon size={18} aria-hidden="true" className="sky-night" />
            </span>
            <span className="row-main">
              <span className="row-title">Tonight</span>
              <span className="row-sub">{starsLine(day, trip.timeZone, tomorrow)}</span>
            </span>
            <span className="row-end">
              <span className="row-value">{deg(tomorrow?.low ?? day.low)}</span>
              <ChevronRight className="row-chevron" size={18} aria-hidden="true" />
            </span>
          </Link>
          {tomorrow ? (
            <Link
              to={`${baseTo}?day=${encodeURIComponent(tomorrow.date)}`}
              className="row now-sub-row"
            >
              <span className="row-icon">
                <DayIcon day={tomorrow} size={18} />
              </span>
              <span className="row-main">
                <span className="row-title">Tomorrow · {weekdayShort(tomorrow.date)}</span>
                <span
                  className={cx(
                    'row-sub',
                    tomorrowFlag && (tomorrowTone === 'cool' ? 'wx-cool' : 'wx-warn'),
                  )}
                >
                  {tomorrowFlag ?? tomorrow.summary}
                </span>
              </span>
              <span className="row-end">
                <span className="row-value">
                  <strong>{deg(tomorrow.high)}</strong> {deg(tomorrow.low)}
                </span>
                <ChevronRight className="row-chevron" size={18} aria-hidden="true" />
              </span>
            </Link>
          ) : null}
        </div>
      ) : null}
      <span className="caption now-credit">{SHORT_CREDIT}</span>
    </section>
  );
}

// ---- Home before the trip ----

/** Home before the trip: what stands out, and deep-linked tiles for each of the trip's days. */
export function TripForecastCard({
  report,
  trip,
  now,
}: {
  report: WeatherReport;
  trip: Trip;
  now: number;
}) {
  const today = todayIn(trip.timeZone, now);
  const lines = weatherTakeaways(takeawayDays(report.days, trip, today), today);
  const days = tripDays(report.days, trip);
  const baseTo = `/trips/${trip.id}/weather`;
  return (
    <section className="card forecast-card" aria-label="Trip forecast">
      <Link
        to={baseTo}
        className="forecast-head"
        aria-label={`Trip forecast. ${takeawayText(lines)} Open the weather.`}
      >
        <span className="card-head">
          <strong>Trip forecast</strong>
          <span className="card-link">
            Details <ChevronRight size={16} aria-hidden="true" />
          </span>
        </span>
        {lines.length ? <TakeawayLines lines={lines} /> : null}
      </Link>
      <div className="forecast-days" aria-label="Trip days">
        {days.map((d) => {
          const flags = listFlags(d, d.source === 'typical');
          const flag = tileFlag(d, flags);
          const tone = primaryFlagTone(flags);
          return (
            <Link
              key={d.date}
              to={`${baseTo}?day=${encodeURIComponent(d.date)}`}
              className="forecast-day"
              aria-label={`${weekdayShort(d.date)}: high ${deg(d.high)}, low ${deg(d.low)}${flag ? `, ${flag}` : ''}. Open day details`}
            >
              <span className="forecast-name">{weekdayShort(d.date)}</span>
              <DayIcon day={d} />
              <span className="forecast-temps">
                <strong>{deg(d.high)}</strong> <span className="muted">{deg(d.low)}</span>
              </span>
              {flag ? (
                <span className={cx('forecast-flag', tone === 'cool' && 'is-cool')}>{flag}</span>
              ) : null}
            </Link>
          );
        })}
      </div>
      <span className="caption">{SHORT_CREDIT}</span>
    </section>
  );
}

// ---- The whole view ----

/**
 * A trip's weather: the dates, right now (during the trip), what stands out, every day, and the
 * same dates in other years. The weather screen and a past trip's Weather tab both show it.
 */
export function WeatherView({
  trip,
  report,
  now,
  heading,
  initialDay,
}: {
  trip: Trip;
  report: WeatherReport;
  now: number;
  heading?: string;
  initialDay?: string | null;
}) {
  const today = todayIn(trip.timeZone, now);
  const phase = tripPhase(trip, now);
  const days = listedDays(report.days, trip, phase);
  const lines = weatherTakeaways(takeawayDays(report.days, trip, today), today);
  const defaultOpen =
    (initialDay && days.some((d) => d.date === initialDay) ? initialDay : null) ??
    (phase === 'during' && days.some((d) => d.date === today) ? today : null) ??
    days.find((d) => d.date >= trip.startDate && d.date <= trip.endDate)?.date ??
    days[0]?.date ??
    null;
  // Starts on the deep-linked day, today (during trip), or first trip day; tapping toggles.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const open = picked === undefined ? defaultOpen : picked;
  const sub = updatedLine(report, days, trip.timeZone, now);
  return (
    <>
      <div className="wx-head">
        <h2 className="section-title">{heading ?? tripDates(trip.startDate, trip.endDate)}</h2>
        {sub ? <span className="footnote">{sub}</span> : null}
      </div>
      <div className="wx-layout">
        {phase === 'during' ? <RightNowCard report={report} today={today} /> : null}
        {lines.length ? (
          <section
            className="card takeaway-card wx-takeaways"
            aria-label={phase === 'after' ? 'What stood out' : 'What stands out'}
          >
            <TakeawayLines lines={lines} />
          </section>
        ) : null}
        <DayList
          days={days}
          trip={trip}
          today={today}
          now={now}
          phase={phase}
          open={open}
          onToggle={(date) => setPicked(open === date ? null : date)}
        />
        {phase !== 'during' ? <OtherYears report={report} trip={trip} phase={phase} /> : null}
      </div>
    </>
  );
}
