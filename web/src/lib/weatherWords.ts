// The weather screens' short lines: a day's sky, the star window, sunrise and sunset, dust and
// heat. Plain and short; times are camp time.

import {
  AIR_POOR_AQI,
  addDays,
  aqiLabel,
  dayFlags,
  dayLabel,
  daysBetween,
  inches,
  isDusty,
  monthDay,
  oftenRainy,
  oftenWindy,
  RAIN_LIKELY_PCT,
  todayIn,
  uvLabel,
  weatherCodeText,
  type CurrentWeather,
  type DayFlags,
  type HeatLevel,
  type HourSample,
  type WeatherDay,
  type WeatherReport,
} from '@dg/shared/client';
import { campTime, formatDate } from './format';

const HOUR = 60 * 60 * 1000;
const NO_FLAGS: DayFlags = { windy: false, cold: false, wet: false, poorAir: false };

type TripDates = { startDate: string; endDate: string };

/** Where the trip is, at camp: before it, on its days, or over. */
export type TripPhase = 'before' | 'during' | 'after';

export function tripPhase(trip: TripDates & { timeZone: string }, now: number): TripPhase {
  const today = todayIn(trip.timeZone, now);
  return today < trip.startDate ? 'before' : today > trip.endDate ? 'after' : 'during';
}

/** A trip's own days, without the travel days on either side. */
export function tripDays(days: WeatherDay[], trip: TripDates): WeatherDay[] {
  return days.filter((d) => d.date >= trip.startDate && d.date <= trip.endDate);
}

/**
 * The days the weather list shows: a travel day on each side, minus the drive out once the trip
 * has started, and just the trip's days once it's over.
 */
export function listedDays(days: WeatherDay[], trip: TripDates, phase: TripPhase): WeatherDay[] {
  if (phase === 'after') return tripDays(days, trip);
  if (phase === 'during') return days.filter((d) => d.date >= trip.startDate);
  return days;
}

/**
 * Days that are shown quietly and never flagged: travel days, days already gone while the trip
 * is under way, and averages from past years.
 */
export function isQuiet(day: WeatherDay, trip: TripDates, phase: TripPhase, today: string) {
  return (
    day.date < trip.startDate ||
    day.date > trip.endDate ||
    day.source === 'typical' ||
    (phase === 'during' && day.date < today)
  );
}

/** What's worth knowing about a day in the list (nothing on quiet days). */
export function listFlags(day: WeatherDay, quiet: boolean): DayFlags {
  return quiet ? NO_FLAGS : dayFlags(day);
}

/** "Day before", "Today", "Average"…: the small label under a day's name. */
export function dayTag(day: WeatherDay, trip: TripDates, today: string): string | null {
  if (day.date < trip.startDate) return 'Day before';
  if (day.date > trip.endDate) return 'Day after';
  if (day.date === today) return 'Today';
  if (day.date === addDays(today, -1)) return 'Yesterday';
  if (day.date === addDays(today, 1)) return 'Tomorrow';
  if (day.source === 'typical') return 'Average';
  return null;
}

const LONG_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** What a screen reader says for a day's row. */
export function dayRowLabel(
  day: WeatherDay,
  trip: TripDates,
  today: string,
  o: { flags: DayFlags; rain: string; open: boolean },
): string {
  const name = `${LONG_DAYS[new Date(`${day.date}T12:00:00Z`).getUTCDay()]}, ${monthDay(day.date)}`;
  const which =
    day.date < trip.startDate
      ? 'the day before the trip'
      : day.date > trip.endDate
        ? 'the day after the trip'
        : day.date === today
          ? 'today'
          : `day ${daysBetween(trip.startDate, day.date) + 1}`;
  const flags = [
    o.flags.windy ? 'windy' : '',
    o.flags.cold ? 'below freezing' : '',
    o.flags.wet ? 'rain likely' : '',
    o.flags.poorAir ? 'poor air' : '',
  ].filter(Boolean);
  const parts = [
    name,
    which,
    day.source === 'typical' ? 'no forecast yet, a 10-year average' : day.summary.toLowerCase(),
    `low ${num(day.low)}`,
    `high ${num(day.high)}`,
    `gusts ${day.gust === null ? 'unknown' : `${Math.round(day.gust)} miles per hour`}`,
    `rain ${o.rain === '–' ? 'unknown' : o.rain === 'dry' ? 'none' : o.rain}`,
    ...flags,
  ];
  return `${parts.join(', ')}. ${o.open ? 'Showing details' : 'Show details'}`;
}

const num = (n: number | null) => (n === null ? 'unknown' : String(Math.round(n)));

/** The rain column: a chance in percent, or inches for days that already happened. */
export function rainCell(day: WeatherDay, unitless: boolean): string {
  if (day.source === 'actual') {
    if (day.rain === null) return '–';
    if (day.rain < 0.005) return 'dry';
    return unitless ? inches(day.rain) : `${inches(day.rain)}″`;
  }
  return day.rainChance === null ? '–' : `${Math.round(day.rainChance)}%`;
}

/** "gusts 32", "rain 40%", "low 31°", "air 112": a day's tile on Home, or nothing. */
export function tileFlag(day: WeatherDay, flags: DayFlags): string | null {
  if (flags.windy) return `gusts ${Math.round(day.gust!)}`;
  if (flags.wet) {
    return day.source === 'actual'
      ? `rain ${inches(day.rain ?? 0)}″`
      : `rain ${Math.round(day.rainChance ?? 0)}%`;
  }
  if (flags.cold) return `low ${Math.round(day.low!)}°`;
  if (flags.poorAir) return `air ${Math.round(day.aqi!)}`;
  return null;
}

/** "Windy, gusts to 34 mph": a flagged day in a few words, for Tomorrow on Home. */
export function flagWords(day: WeatherDay, flags: DayFlags): string | null {
  if (flags.windy) return `Windy, gusts to ${Math.round(day.gust!)} mph`;
  if (flags.wet) {
    return day.source === 'actual'
      ? `Rain, ${inches(day.rain ?? 0)} in`
      : `${Math.round(day.rainChance ?? 0)}% chance of rain`;
  }
  if (flags.cold) return `Below freezing at dawn: ${Math.round(day.low!)}°`;
  if (flags.poorAir) return `Air quality ${Math.round(day.aqi!)}`;
  return null;
}

/** The hour of the day at camp, 0–23. */
function campHour24(ms: number, timeZone: string): number {
  const h = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(ms)
    .find((p) => p.type === 'hour')?.value;
  return Number(h ?? 0) % 24;
}

/** "mid-afternoon", "around midday": when in the day an hour falls. */
function partOfDay(ms: number, timeZone: string): string {
  const h = campHour24(ms, timeZone);
  if (h < 5) return 'overnight';
  if (h < 11) return 'in the morning';
  if (h < 14) return 'around midday';
  if (h < 17) return 'mid-afternoon';
  if (h < 21) return 'in the evening';
  return 'at night';
}

/** An averaged day, in one line: "Usually dry: rain on this date in 1 of the last 10 years." */
function usualLine(day: WeatherDay): string {
  const p = day.pastYears;
  if (!p) return 'No forecast yet.';
  const of = `of the last ${p.years} years`;
  if (oftenWindy(p)) return `Often windy: gusts of 30+ mph on this date in ${p.windyYears} ${of}.`;
  if (oftenRainy(p)) return `Rain some years: on this date in ${p.rainYears} ${of}.`;
  return p.rainYears
    ? `Usually dry: rain on this date in ${p.rainYears} ${of}.`
    : `Usually dry: no rain on this date in the last ${p.years} years.`;
}

/**
 * The first line of an open day: "Windy, worst mid-afternoon: gusts to 32 mph.", "Sunny after
 * a freezing start: 31° at dawn.", "Sunny and calm."
 */
export function skyLine(day: WeatherDay, timeZone: string): string {
  if (day.source === 'typical') return usualLine(day);
  const flags = dayFlags(day);
  const sky = day.code === null ? null : weatherCodeText(day.code);
  const out: string[] = [];
  if (flags.windy) {
    const windiest = day.hours.reduce<HourSample | null>(
      (a, h) => (h.wind !== null && (a === null || h.wind > (a.wind ?? -1)) ? h : a),
      null,
    );
    out.push(
      `Windy${windiest ? `, worst ${partOfDay(windiest.time, timeZone)}` : ''}: gusts to ${Math.round(
        day.gust!,
      )} mph.`,
    );
  }
  if (flags.wet) {
    out.push(
      day.source === 'actual'
        ? `Rain: ${inches(day.rain ?? 0)} in.`
        : `${Math.round(day.rainChance ?? 0)}% chance of rain${
            (day.rain ?? 0) >= 0.01 ? `, about ${inches(day.rain!)} in` : ''
          }.`,
    );
  }
  if (flags.cold) {
    const low = Math.round(day.low!);
    out.push(
      out.length || !sky
        ? `Below freezing at dawn: ${low}°.`
        : `${sky} after a freezing start: ${low}° at dawn.`,
    );
  }
  if (!out.length) {
    const rained = day.source === 'actual' && (day.rain ?? 0) >= 0.01;
    const calm = day.gust !== null && day.gust < 15;
    if (!sky) return rained ? `Rain: ${inches(day.rain!)} in.` : 'No details for this day.';
    out.push(rained ? `${sky}: ${inches(day.rain!)} in.` : `${sky}${calm ? ' and calm' : ''}.`);
  }
  return out.join(' ');
}

/** "Sunrise 6:50 AM · sunset 5:18 PM" */
export function sunLine(day: WeatherDay, timeZone: string): string | null {
  const { sunrise, sunset } = day.sun;
  if (!sunrise && !sunset) return null;
  const parts = [];
  if (sunrise) parts.push(`Sunrise ${campTime(sunrise, timeZone)}`);
  if (sunset) parts.push(`${sunrise ? 'sunset' : 'Sunset'} ${campTime(sunset, timeZone)}`);
  return parts.join(' · ');
}

/**
 * The star window for a day's night: "Stars from 6:44 PM · almost no moon (4%)", "Stars from
 * 11:40 PM, once the moon (62%) sets", "Full moon (97%) all night, so few stars". Pass the next
 * day too, for the moon after midnight.
 */
export function starsLine(day: WeatherDay, timeZone: string, next?: WeatherDay): string {
  const t = (ms: number) => campTime(ms, timeZone);
  const pct = Math.round(day.moon.illumination * 100);
  const dark = day.sun.astroDusk ?? day.sun.civilDusk;
  const cloudy =
    (day.code !== null && day.code >= 3) ||
    (day.source !== 'actual' && (day.rainChance ?? 0) >= RAIN_LIKELY_PCT);
  const clears = cloudy && day.source !== 'actual' ? ' if it clears' : '';
  if (!dark) return pct <= 10 ? 'Almost no moon' : `Moon ${pct}%`;
  // The night runs from full dark to first light, which comes about as long before the
  // next sunrise as full dark comes after sunset.
  const twilight = day.sun.sunset ? dark - day.sun.sunset : 0;
  const nightEnd = day.sun.sunrise ? day.sun.sunrise + 24 * HOUR - twilight : dark + 10 * HOUR;
  const tonight = (xs: (number | null | undefined)[]) =>
    xs
      .filter((x): x is number => typeof x === 'number' && x > dark && x < nightEnd)
      .sort((a, b) => a - b)[0];
  const sets = tonight([day.moon.set, next?.moon.set]);
  const rises = tonight([day.moon.rise, next?.moon.rise]);
  const from = `Stars from ${t(dark)}${clears}`;
  if (pct <= 2) return `${from} · no moon`;
  if (pct <= 10) return `${from} · almost no moon (${pct}%)`;
  if (pct <= 30) {
    const when =
      sets !== undefined && (rises === undefined || sets < rises)
        ? ` sets ${t(sets)}`
        : rises !== undefined
          ? ` rises ${t(rises)}`
          : '';
    return `${from} · thin moon (${pct}%)${when}`;
  }
  // Under an hour of dark sky isn't worth calling a star window.
  const bright = `${pct >= 90 ? 'Full' : 'Bright'} moon (${pct}%)`;
  if (sets !== undefined && (rises === undefined || sets < rises)) {
    if (nightEnd - sets < HOUR) return `${bright} until ${t(sets)}, so few stars`;
    return `Stars from ${t(sets)}${clears}, once the moon (${pct}%) sets`;
  }
  if (rises !== undefined) {
    if (rises - dark < HOUR) return `${bright} from ${t(rises)}, so few stars`;
    return `${from} · moon (${pct}%) rises ${t(rises)}`;
  }
  return `${bright} all night, so few stars`;
}

/** "Blowing dust: air quality 112, unhealthy for sensitive groups." when the air is poor. */
export function airNote(d: { aqi: number | null; dust: number | null }): string | null {
  if (d.aqi === null || d.aqi <= AIR_POOR_AQI) return null;
  const words = `air quality ${Math.round(d.aqi)}, ${aqiLabel(d.aqi).toLowerCase()}.`;
  return isDusty(d) ? `Blowing dust: ${words}` : `Poor ${words}`;
}

const HEAT_WORDS: Record<HeatLevel, string> = {
  none: '',
  caution: 'heat caution',
  'extreme-caution': 'extreme heat caution',
  danger: 'heat danger',
  'extreme-danger': 'extreme heat danger',
};

/** "UV 7, high · feels like 92° (heat caution)", on days with strong sun or heat. */
export function sunAndHeatLine(day: WeatherDay): string | null {
  const parts: string[] = [];
  if (day.uv !== null && day.uv >= 6) {
    parts.push(`UV ${Math.round(day.uv)}, ${uvLabel(day.uv).toLowerCase()}`);
  }
  if (day.heat !== 'none' && day.feelsLikeHigh !== null) {
    parts.push(`feels like ${Math.round(day.feelsLikeHigh)}° (${HEAT_WORDS[day.heat]})`);
  }
  if (!parts.length) return null;
  const line = parts.join(' · ');
  return line[0]!.toUpperCase() + line.slice(1);
}

/** "Windy · gusts 32 mph", "Partly cloudy": right now at camp, in a few words. */
export function nowSummary(c: CurrentWeather): string {
  if (c.gust !== null && c.gust >= 30) return `Windy · gusts ${Math.round(c.gust)} mph`;
  return c.code === null ? c.summary : weatherCodeText(c.code);
}

/**
 * Under the dates: "Forecast updated 6:10 AM", "… · it reaches Fri, Jan 28", "What actually
 * happened" or "No forecast yet: 10-year averages".
 */
export function updatedLine(r: WeatherReport, days: WeatherDay[], tz: string, now: number) {
  if (days.length && days.every((d) => d.source === 'actual')) return 'What actually happened';
  if (days.length && days.every((d) => d.source === 'typical')) {
    return 'No forecast yet: 10-year averages';
  }
  const parts: string[] = [];
  if (r.updatedAt) {
    const sameDay = todayIn(tz, r.updatedAt) === todayIn(tz, now);
    parts.push(
      `${r.stale ? 'Couldn’t refresh: forecast from' : 'Forecast updated'} ${
        sameDay ? '' : `${formatDate(r.updatedAt, now)}, `
      }${campTime(r.updatedAt, tz)}`,
    );
  }
  const lastForecast = [...days].reverse().find((d) => d.source === 'forecast');
  if (lastForecast && days.some((d) => d.source === 'typical')) {
    parts.push(`it reaches ${dayLabel(lastForecast.date)}`);
  }
  return parts.join(' · ');
}
