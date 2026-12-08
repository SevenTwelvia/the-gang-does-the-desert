import {
  WINDY_GUST_MPH,
  addDays,
  dateRange,
  daySummary,
  heatLevel,
  inAlertWindow,
  isTimeZone,
  moonInfo,
  moonTimes,
  sunTimes,
  todayIn,
  tripStatus,
  usualDay,
  zonedTime,
  type CurrentWeather,
  type DayInPastYears,
  type HourSample,
  type PastTripWeather,
  type TypicalSummary,
  type WeatherAlert,
  type WeatherDay,
  type WeatherReport,
} from '@dg/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { DB } from '../db';
import type { Notifier } from '../notifications/notifier';
import type { Outside } from '../outside/http';
import { dates, getTrip, goingPeople, tz, type TripRow } from '../trips/repo';
import type { UserRow } from '../users/repo';
import { hourIndex, meteoPaths, num, WeatherCache, type MeteoResponse } from './openmeteo';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Open-Meteo forecasts reach about 16 days out (today plus 15). */
export const FORECAST_DAYS_AHEAD = 15;
/** The weather archive trails today by about 5 days; newer past days come from the forecast. */
const ARCHIVE_LAG_DAYS = 5;
/** Air-quality forecasts reach about 5 days out. */
const AIR_DAYS_AHEAD = 4;
/** Air-quality history is kept about 3 months. */
const AIR_DAYS_BACK = 90;
export const TYPICAL_YEARS = 10;
const SAMPLE_HOURS = [9, 12, 15, 18, 21, 24];

export interface Place {
  name: string;
  lat: number;
  lon: number;
}

function placeOf(trip: TripRow): Place | null {
  if (trip.offramp_name === null || trip.offramp_lat === null || trip.offramp_lon === null)
    return null;
  return { name: trip.offramp_name, lat: trip.offramp_lat, lon: trip.offramp_lon };
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const r = (n: number) => Math.round(n);

/**
 * The dates a trip's weather covers: its own days plus a travel day on each side (the drive
 * out and the drive home), or just its own days once it's over.
 */
export function weatherDates(trip: TripRow, now: number): { from: string; to: string } {
  if (tripStatus(dates(trip), now) === 'past') return { from: trip.start_date, to: trip.end_date };
  return { from: addDays(trip.start_date, -1), to: addDays(trip.end_date, 1) };
}

interface DayNumbers {
  code: number | null;
  high: number | null;
  low: number | null;
  wind: number | null;
  gust: number | null;
  rainChance: number | null;
  rain: number | null;
  uv: number | null;
  feelsLikeHigh: number | null;
}

/** One day out of Open-Meteo's daily block. */
function dailyAt(m: MeteoResponse, date: string): DayNumbers | null {
  const d = m.daily;
  const i = d?.time.indexOf(date) ?? -1;
  if (!d || i < 0) return null;
  return {
    code: num(d.weather_code?.[i]),
    high: num(d.temperature_2m_max?.[i]),
    low: num(d.temperature_2m_min?.[i]),
    wind: num(d.wind_speed_10m_max?.[i]),
    gust: num(d.wind_gusts_10m_max?.[i]),
    rainChance: num(d.precipitation_probability_max?.[i]),
    rain: num(d.precipitation_sum?.[i]),
    uv: num(d.uv_index_max?.[i]),
    feelsLikeHigh: num(d.apparent_temperature_max?.[i]),
  };
}

export class WeatherService {
  readonly cache: WeatherCache;

  constructor(
    private readonly db: DB,
    private readonly outside: Outside,
    private readonly notifier: Notifier,
    private readonly log: FastifyBaseLogger,
    private readonly now: () => number,
  ) {
    this.cache = new WeatherCache(db, outside, now);
  }

  // ---- The report ----

  /** Weather at the off-ramp, for the trip's days and travel days (see weatherDates). */
  async report(
    trip: TripRow,
    opts: { from?: string; to?: string; extras?: boolean } = {},
  ): Promise<WeatherReport> {
    const extras = opts.extras ?? true;
    const place = placeOf(trip);
    if (!place) throw new Error('The trip has no off-ramp yet.');
    let timeZone = tz(trip);
    const now = this.now();
    const covers = weatherDates(trip, now);
    const from = opts.from ?? covers.from;
    const to = opts.to ?? covers.to;
    const today = todayIn(timeZone, now);
    const forecastFrom = addDays(today, -ARCHIVE_LAG_DAYS);
    const forecastTo = addDays(today, FORECAST_DAYS_AHEAD);
    let stale = false;
    let updatedAt: number | null = null;

    // The real forecast (and the last few days, which the archive doesn't have yet).
    let forecast: MeteoResponse | null = null;
    const fFrom = from > forecastFrom ? from : forecastFrom;
    const fTo = to < forecastTo ? to : forecastTo;
    if (fFrom <= fTo) {
      try {
        const hourEnd = addDays(fTo, 1) <= forecastTo ? addDays(fTo, 1) : fTo;
        const got = await this.cache.get<MeteoResponse>(
          'forecast',
          meteoPaths.forecast(place.lat, place.lon, fFrom, hourEnd),
          fTo < today ? 6 * HOUR : HOUR,
        );
        forecast = got.data;
        stale ||= got.stale;
        updatedAt = got.fetchedAt;
      } catch {
        stale = true;
      }
    }
    if (forecast?.timezone && isTimeZone(forecast.timezone) && forecast.timezone !== timeZone) {
      // Camp's time zone, now that the weather service has told us.
      this.db
        .prepare('UPDATE trips SET time_zone = ? WHERE id = ?')
        .run(forecast.timezone, trip.id);
      timeZone = forecast.timezone;
    }

    // What actually happened, for older days.
    let archive: MeteoResponse | null = null;
    const aTo = addDays(forecastFrom, -1) < to ? addDays(forecastFrom, -1) : to;
    if (from <= aTo) {
      try {
        const got = await this.cache.get<MeteoResponse>(
          'archive',
          meteoPaths.archive(place.lat, place.lon, from, addDays(aTo, 1)),
          30 * DAY,
        );
        archive = got.data;
        stale ||= got.stale;
        updatedAt ??= got.fetchedAt;
      } catch {
        stale = true;
      }
    }

    // Dust and air quality, where there's a forecast or recent history.
    let air: MeteoResponse | null = null;
    const airFrom = addDays(today, -AIR_DAYS_BACK);
    const airTo = addDays(today, AIR_DAYS_AHEAD);
    const qFrom = from > airFrom ? from : airFrom;
    const qTo = to < airTo ? to : airTo;
    if (qFrom <= qTo) {
      try {
        air = (
          await this.cache.get<MeteoResponse>(
            'air',
            meteoPaths.air(place.lat, place.lon, qFrom, qTo),
            HOUR,
          )
        ).data;
      } catch {
        // Air quality is a nice-to-have; the rest still shows.
      }
    }

    const needTypical = extras || to > forecastTo;
    const climate = needTypical
      ? await this.climate(place, { from, to }, trip, timeZone, now).catch(() => null)
      : null;

    const days: WeatherDay[] = dateRange(from, to).map((date) => {
      const sun = this.sunFor(date, place, timeZone);
      const base = { date, sun: sun.sun, moon: sun.moon };
      const source = date < forecastFrom ? archive : date <= forecastTo ? forecast : null;
      const n = source ? dailyAt(source, date) : null;
      if (n) {
        const airDay = this.airFor(air, date);
        return {
          ...base,
          source: date < today ? 'actual' : 'forecast',
          code: n.code,
          summary: daySummary(n.code, n.gust),
          high: n.high,
          low: n.low,
          wind: n.wind,
          gust: n.gust,
          rainChance: n.rainChance,
          rain: n.rain,
          uv: n.uv,
          feelsLikeHigh: n.feelsLikeHigh,
          heat: heatLevel(n.feelsLikeHigh),
          aqi: airDay.aqi,
          dust: airDay.dust,
          hours: this.hoursFor(source!, date, timeZone),
          pastYears: null,
        };
      }
      const typical = climate?.byDate.get(date);
      return {
        ...base,
        source: 'typical',
        code: null,
        summary: typical?.pastYears ? usualDay(typical.pastYears) : 'No data',
        high: typical?.high ?? null,
        low: typical?.low ?? null,
        wind: typical?.wind ?? null,
        gust: typical?.gust ?? null,
        rainChance: typical?.rainChance ?? null,
        rain: typical?.rain ?? null,
        uv: null,
        feelsLikeHigh: null,
        heat: heatLevel(typical?.high ?? null),
        aqi: null,
        dust: null,
        hours: [],
        pastYears: typical?.pastYears ?? null,
      };
    });
    const onTrip = trip.start_date <= today && today <= trip.end_date;

    return {
      tripId: trip.id,
      from,
      to,
      timeZone,
      place,
      days,
      typical: climate?.summary ?? null,
      current: onTrip ? this.currentFrom(forecast, air, timeZone) : null,
      previousTrip: extras ? await this.previousTrip(trip).catch(() => null) : null,
      updatedAt,
      stale,
    };
  }

  private sunFor(date: string, place: Place, timeZone: string) {
    const s = sunTimes(zonedTime(date, 12 * 60, timeZone), place.lat, place.lon);
    const m = moonInfo(zonedTime(date, 22 * 60, timeZone));
    const times = moonTimes(zonedTime(date, 0, timeZone), place.lat, place.lon);
    return {
      sun: {
        sunrise: s.sunrise,
        sunset: s.sunset,
        civilDusk: s.civilDusk,
        astroDusk: s.astroDusk,
      },
      moon: { ...m, rise: times.rise, set: times.set },
    };
  }

  private hoursFor(m: MeteoResponse, date: string, timeZone: string): HourSample[] {
    const idx = hourIndex(m.hourly);
    const out: HourSample[] = [];
    for (const h of SAMPLE_HOURS) {
      const day = h === 24 ? addDays(date, 1) : date;
      const key = `${day}T${String(h % 24).padStart(2, '0')}:00`;
      const i = idx.get(key);
      if (i === undefined) continue;
      out.push({
        time: zonedTime(day, (h % 24) * 60, timeZone),
        temp: num(m.hourly?.temperature_2m?.[i]),
        wind: num(m.hourly?.wind_speed_10m?.[i]),
        code: num(m.hourly?.weather_code?.[i]),
      });
    }
    return out;
  }

  private airFor(air: MeteoResponse | null, date: string) {
    const h = air?.hourly;
    if (!h) return { aqi: null, dust: null };
    let aqi: number | null = null;
    let dust: number | null = null;
    h.time.forEach((t, i) => {
      if (!t.startsWith(date)) return;
      const a = num(h.us_aqi?.[i]);
      const d = num(h.dust?.[i]);
      if (a !== null) aqi = Math.max(aqi ?? 0, a);
      if (d !== null) dust = Math.max(dust ?? 0, d);
    });
    return { aqi: aqi === null ? null : r(aqi), dust: dust === null ? null : r(dust) };
  }

  private currentFrom(
    m: MeteoResponse | null,
    air: MeteoResponse | null,
    timeZone: string,
  ): CurrentWeather | null {
    const c = m?.current;
    if (!c) return null;
    const [date = '', time = '00:00'] = c.time.split('T');
    const [hh = 0, mm = 0] = time.split(':').map(Number);
    const at = zonedTime(date, hh * 60 + mm, timeZone);
    let aqi: number | null = null;
    const h = air?.hourly;
    if (h) {
      const i = h.time.indexOf(`${date}T${String(hh).padStart(2, '0')}:00`);
      if (i >= 0) aqi = num(h.us_aqi?.[i]);
    }
    const code = num(c.weather_code);
    const gust = num(c.wind_gusts_10m);
    return {
      time: at,
      temp: num(c.temperature_2m),
      feelsLike: num(c.apparent_temperature),
      code,
      summary: daySummary(code, gust),
      wind: num(c.wind_speed_10m),
      gust,
      aqi: aqi === null ? null : r(aqi),
      uv: num(c.uv_index),
    };
  }

  // ---- Typical weather: the same dates over the last 10 years ----

  /**
   * Each date in the range averaged over the last 10 years, with how it varied; and a summary of
   * the trip's own dates (not the travel days).
   */
  private async climate(
    place: Place,
    { from, to }: { from: string; to: string },
    trip: TripRow,
    timeZone: string,
    now: number,
  ) {
    // The latest 10 years whose dates are fully in the archive.
    const lastDone = addDays(todayIn(timeZone, now), -ARCHIVE_LAG_DAYS - 1);
    const spanDays = dateRange(from, to).length;
    let lastYear = Number(from.slice(0, 4)) - 1;
    const shift = (date: string, years: number) =>
      `${Number(date.slice(0, 4)) + years}${date.slice(4)}`.replace(/-02-29$/, '-02-28');
    while (
      lastYear > 1950 &&
      addDays(shift(from, lastYear - Number(from.slice(0, 4))), spanDays - 1) > lastDone
    )
      lastYear--;
    const firstYear = lastYear - TYPICAL_YEARS + 1;
    const offset = (y: number) => y - Number(from.slice(0, 4));
    const start = shift(from, offset(firstYear));
    const end = addDays(shift(from, offset(lastYear)), spanDays - 1);
    const got = await this.cache.get<MeteoResponse>(
      'archive',
      meteoPaths.climate(place.lat, place.lon, start, end),
      30 * DAY,
    );
    const d = got.data.daily;
    if (!d) return null;
    const byDate = new Map<
      string,
      {
        high: number | null;
        low: number | null;
        wind: number | null;
        gust: number | null;
        rain: number | null;
        rainChance: number | null;
        pastYears: DayInPastYears | null;
      }
    >();
    const highs: number[] = [];
    const lows: number[] = [];
    const winds: number[] = [];
    let rainDays = 0;
    let windyDays = 0;
    let dayCount = 0;
    dateRange(from, to).forEach((date, k) => {
      const hs: number[] = [];
      const ls: number[] = [];
      const ws: number[] = [];
      const gs: number[] = [];
      const rs: number[] = [];
      for (let y = firstYear; y <= lastYear; y++) {
        const past = addDays(shift(from, offset(y)), k);
        const i = d.time.indexOf(past);
        if (i < 0) continue;
        const hi = num(d.temperature_2m_max?.[i]);
        const lo = num(d.temperature_2m_min?.[i]);
        const w = num(d.wind_speed_10m_max?.[i]);
        const g = num(d.wind_gusts_10m_max?.[i]);
        if (g !== null) gs.push(g);
        const rain = num(d.precipitation_sum?.[i]);
        if (hi !== null) hs.push(hi);
        if (lo !== null) ls.push(lo);
        if (w !== null) ws.push(w);
        if (rain !== null) rs.push(rain);
      }
      const windyYears = gs.filter((g) => g >= WINDY_GUST_MPH).length;
      const rainYears = rs.filter((x) => x >= 0.01).length;
      if (date >= trip.start_date && date <= trip.end_date) {
        highs.push(...hs);
        lows.push(...ls);
        winds.push(...ws);
        rainDays += rainYears;
        windyDays += windyYears;
        dayCount += rs.length;
      }
      byDate.set(date, {
        high: hs.length ? r(avg(hs)) : null,
        low: ls.length ? r(avg(ls)) : null,
        wind: ws.length ? r(avg(ws)) : null,
        gust: gs.length ? r(avg(gs)) : null,
        rain: rs.length ? Math.round(avg(rs) * 100) / 100 : null,
        rainChance: rs.length ? r((rainYears / rs.length) * 100) : null,
        pastYears:
          hs.length && ls.length
            ? {
                years: hs.length,
                highRange: [r(Math.min(...hs)), r(Math.max(...hs))],
                lowRange: [r(Math.min(...ls)), r(Math.max(...ls))],
                windyYears,
                rainYears,
              }
            : null,
      });
    });
    if (!highs.length || !lows.length) return { byDate, summary: null };
    const summary: TypicalSummary = {
      years: lastYear - firstYear + 1,
      firstYear,
      lastYear,
      high: r(avg(highs)),
      low: r(avg(lows)),
      highRange: [r(Math.min(...highs)), r(Math.max(...highs))],
      lowRange: [r(Math.min(...lows)), r(Math.max(...lows))],
      rainDays,
      windyDays,
      dayCount,
      wind: winds.length ? r(avg(winds)) : 0,
    };
    return { byDate, summary };
  }

  /** The trip before this one, in a line, to compare against. */
  private async previousTrip(trip: TripRow): Promise<PastTripWeather | null> {
    const prev = this.db
      .prepare(
        `SELECT * FROM trips WHERE start_date < ? AND offramp_lat IS NOT NULL
         ORDER BY start_date DESC LIMIT 1`,
      )
      .get(trip.start_date) as TripRow | undefined;
    if (!prev || tripStatus(dates(prev), this.now()) !== 'past') return null;
    const report = await this.actual(prev);
    if (!report) return null;
    return {
      tripId: prev.id,
      name: prev.name,
      startDate: prev.start_date,
      endDate: prev.end_date,
      line: summaryLine(report),
    };
  }

  /** A finished trip's actual weather (from the archive, or the forecast for the last few days). */
  async actual(trip: TripRow): Promise<WeatherDay[] | null> {
    if (!placeOf(trip)) return null;
    const rep = await this.report(trip, {
      from: trip.start_date,
      to: trip.end_date,
      extras: false,
    });
    return rep.days.every((d) => d.high !== null) ? rep.days : null;
  }

  // ---- National Weather Service alerts ----

  /** Asks the NWS about camp, records alerts and pushes new or upgraded ones to attendees. */
  async checkAlerts(trip: TripRow): Promise<number> {
    const place = placeOf(trip);
    if (!place) return 0;
    const res = await this.outside.json<NwsResponse>(
      'nws',
      `/alerts/active?point=${place.lat.toFixed(4)},${place.lon.toFixed(4)}`,
      { headers: { accept: 'application/geo+json' } },
    );
    const now = this.now();
    const seen = new Set<string>();
    let pushed = 0;
    for (const f of res.features ?? []) {
      const p = f.properties;
      if (!p?.id || !p.event) continue;
      if (p.messageType === 'Cancel' || p.status !== 'Actual') {
        for (const ref of p.references ?? []) {
          this.db
            .prepare('UPDATE weather_alerts SET ended_at = ? WHERE id = ? AND ended_at IS NULL')
            .run(now, ref.identifier);
        }
        continue;
      }
      seen.add(p.id);
      const level = alertLevel(p.event, p.severity);
      const existing = this.db.prepare('SELECT * FROM weather_alerts WHERE id = ?').get(p.id) as
        AlertRow | undefined;
      const ends = time(p.ends) ?? time(p.expires);
      if (existing) {
        this.db
          .prepare(
            'UPDATE weather_alerts SET last_seen_at = ?, ends = ?, ended_at = NULL WHERE id = ?',
          )
          .run(now, ends, p.id);
        continue;
      }
      // An update or upgrade refers to earlier alerts; follow them to the first one.
      let chain = p.id;
      let earlier: AlertRow | undefined;
      for (const ref of p.references ?? []) {
        earlier = this.db
          .prepare('SELECT * FROM weather_alerts WHERE id = ?')
          .get(ref.identifier) as AlertRow | undefined;
        if (earlier) {
          chain = earlier.chain_id;
          this.db
            .prepare('UPDATE weather_alerts SET ended_at = ? WHERE id = ? AND ended_at IS NULL')
            .run(now, earlier.id);
          break;
        }
      }
      // Push once per alert, and again only if an update makes it more serious.
      const pushedBefore = this.db
        .prepare(
          'SELECT max(level) AS level FROM weather_alerts WHERE chain_id = ? AND pushed_at IS NOT NULL',
        )
        .get(chain) as { level: number | null };
      const shouldPush =
        inAlertWindow(dates(trip), now) &&
        (pushedBefore.level === null || level > pushedBefore.level);
      this.db
        .prepare(
          `INSERT INTO weather_alerts (id, trip_id, chain_id, event, severity, headline, description,
             instruction, onset, ends, level, first_seen_at, last_seen_at, pushed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          p.id,
          trip.id,
          chain,
          p.event,
          p.severity ?? 'Unknown',
          p.headline ?? p.event,
          (p.description ?? '').slice(0, 4000),
          (p.instruction ?? '').slice(0, 2000),
          time(p.onset) ?? time(p.effective),
          ends,
          level,
          now,
          now,
          shouldPush ? now : null,
        );
      if (shouldPush) {
        pushed++;
        const going = goingPeople(this.db, trip.id).filter((u) => u.status === 'active');
        for (const u of going) {
          this.notifier.notify(
            u.id,
            'weather_alert',
            { tripId: trip.id, alertId: p.id, event: p.event, headline: p.headline ?? p.event },
            {
              title: `NWS ${p.event}`,
              body: firstSentence(p.headline ?? p.description ?? p.event),
              url: '/',
              tag: `nws-${chain}`,
              kind: 'alert',
            },
            { category: 'weather' },
          );
        }
      }
    }
    // Alerts the NWS no longer lists are over.
    const active = this.db
      .prepare('SELECT id FROM weather_alerts WHERE trip_id = ? AND ended_at IS NULL')
      .all(trip.id) as { id: string }[];
    for (const { id } of active) {
      if (!seen.has(id))
        this.db.prepare('UPDATE weather_alerts SET ended_at = ? WHERE id = ?').run(now, id);
    }
    return pushed;
  }

  /** Alerts on Home: active ones for the trip, from 2 weeks before it through its end. */
  alertsFor(user: UserRow, trip: TripRow): { shown: WeatherAlert[]; hidden: WeatherAlert[] } {
    const now = this.now();
    if (!inAlertWindow(dates(trip), now)) return { shown: [], hidden: [] };
    const rows = this.db
      .prepare(
        `SELECT a.*, d.level AS hidden_level FROM weather_alerts a
         LEFT JOIN alert_dismissals d ON d.chain_id = a.chain_id AND d.user_id = ?
         WHERE a.trip_id = ? AND a.ended_at IS NULL AND (a.ends IS NULL OR a.ends > ?)
         ORDER BY a.level DESC, a.first_seen_at DESC`,
      )
      .all(user.id, trip.id, now) as (AlertRow & { hidden_level: number | null })[];
    const shown: WeatherAlert[] = [];
    const hidden: WeatherAlert[] = [];
    for (const row of rows) {
      (row.hidden_level !== null && row.hidden_level >= row.level ? hidden : shown).push(
        toAlert(row),
      );
    }
    return { shown, hidden };
  }

  alertRow(id: string): AlertRow | undefined {
    return this.db.prepare('SELECT * FROM weather_alerts WHERE id = ?').get(id) as
      AlertRow | undefined;
  }

  /** The scheduled job: keep the current trip's forecast warm and check for warnings. */
  async refresh(): Promise<void> {
    const trip = this.db
      .prepare('SELECT * FROM trips ORDER BY start_date DESC, created_at DESC LIMIT 1')
      .get() as TripRow | undefined;
    if (!trip || !placeOf(trip)) return;
    const status = tripStatus(dates(trip), this.now());
    if (status !== 'past') await this.report(trip);
    if (inAlertWindow(dates(trip), this.now())) {
      await this.checkAlerts(getTrip(this.db, trip.id)!);
    }
    this.cache.prune(60 * DAY);
  }
}

interface NwsResponse {
  features?: {
    properties?: {
      id?: string;
      event?: string;
      severity?: string;
      status?: string;
      messageType?: string;
      headline?: string | null;
      description?: string | null;
      instruction?: string | null;
      effective?: string | null;
      onset?: string | null;
      ends?: string | null;
      expires?: string | null;
      references?: { identifier: string }[];
    };
  }[];
}

export interface AlertRow {
  id: string;
  trip_id: string;
  chain_id: string;
  event: string;
  severity: string;
  headline: string;
  description: string;
  instruction: string;
  onset: number | null;
  ends: number | null;
  level: number;
  first_seen_at: number;
  last_seen_at: number;
  ended_at: number | null;
  pushed_at: number | null;
}

function toAlert(row: AlertRow): WeatherAlert {
  return {
    id: row.id,
    event: row.event,
    severity: row.severity,
    headline: row.headline,
    description: row.description,
    instruction: row.instruction,
    onset: row.onset,
    ends: row.ends,
    pushedAt: row.pushed_at,
    level: row.level,
  };
}

const SEVERITY: Record<string, number> = { Minor: 1, Moderate: 2, Severe: 3, Extreme: 4 };

/**
 * How serious an alert is: warnings beat watches beat advisories beat statements, then the
 * NWS severity. A Wind Advisory becoming a High Wind Warning goes up; a routine update doesn't.
 */
export function alertLevel(event: string, severity: string | undefined): number {
  const kind = /warning$/i.test(event)
    ? 3
    : /watch$/i.test(event)
      ? 2
      : /advisory$/i.test(event)
        ? 1
        : 0;
  return kind * 10 + (SEVERITY[severity ?? ''] ?? 0);
}

function time(s: string | null | undefined): number | null {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

function firstSentence(s: string): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > 180 ? `${one.slice(0, 177)}…` : one;
}

/** "highs 59–66°, lows 33–38°, one windy day, 0.01 in of rain" */
export function summaryLine(days: WeatherDay[]): string {
  const highs = days.map((d) => d.high).filter((x): x is number => x !== null);
  const lows = days.map((d) => d.low).filter((x): x is number => x !== null);
  const parts: string[] = [];
  const range = (xs: number[]) =>
    Math.round(Math.min(...xs)) === Math.round(Math.max(...xs))
      ? `${Math.round(xs[0]!)}°`
      : `${Math.round(Math.min(...xs))}–${Math.round(Math.max(...xs))}°`;
  if (highs.length) parts.push(`highs ${range(highs)}`);
  if (lows.length) parts.push(`lows ${range(lows)}`);
  const windy = days.filter((d) => (d.gust ?? 0) >= WINDY_GUST_MPH).length;
  if (windy) parts.push(windy === 1 ? 'one windy day' : `${windy} windy days`);
  const rain = days.reduce((a, d) => a + (d.rain ?? 0), 0);
  parts.push(rain >= 0.005 ? `${Math.round(rain * 100) / 100} in of rain` : 'no rain');
  return parts.join(', ');
}
