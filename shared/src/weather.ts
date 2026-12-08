// Weather at camp: what the server sends, and the words for it. Units are °F, mph, inches and
// miles; times are milliseconds since 1970, shown in camp's time zone.

import { addDays, daysBetween, monthDay, weekday } from './dates';

/** Where a day's numbers come from. */
export type WeatherSource = 'forecast' | 'actual' | 'typical';

export interface HourSample {
  time: number;
  temp: number | null;
  wind: number | null;
  code: number | null;
}

export interface DaySun {
  sunrise: number | null;
  sunset: number | null;
  /** End of civil twilight ("dark by"). */
  civilDusk: number | null;
  /** End of astronomical twilight (dark skies, moon permitting). */
  astroDusk: number | null;
}

export interface DayMoon {
  /** 0–1 lit. */
  illumination: number;
  phase: number;
  name: string;
  rise: number | null;
  set: number | null;
}

export type HeatLevel = 'none' | 'caution' | 'extreme-caution' | 'danger' | 'extreme-danger';

/** An averaged day: how the same date went in each of the past years. */
export interface DayInPastYears {
  years: number;
  highRange: [number, number];
  lowRange: [number, number];
  /** Years with gusts of 30 mph or more on this date. */
  windyYears: number;
  /** Years with measurable rain (0.01 in or more) on this date. */
  rainYears: number;
}

export interface WeatherDay {
  date: string;
  source: WeatherSource;
  /** WMO weather code (forecast and actual days). */
  code: number | null;
  summary: string;
  high: number | null;
  low: number | null;
  /** Strongest sustained wind, mph (a typical day: the average of those). */
  wind: number | null;
  gust: number | null;
  /** Chance of rain, %. Typical days: the share of past years with rain that day. */
  rainChance: number | null;
  /** Inches. */
  rain: number | null;
  uv: number | null;
  /** The day's highest "feels like" temperature. */
  feelsLikeHigh: number | null;
  heat: HeatLevel;
  /** The day's worst US air quality index, when there's an air-quality forecast. */
  aqi: number | null;
  /** Dust, µg/m³ (the day's highest hour). */
  dust: number | null;
  /** A few hours through the day (9a, 12p, 3p, 6p, 9p, 12a), forecast and actual days only. */
  hours: HourSample[];
  /** Averaged (typical) days only: the spread over the past years. */
  pastYears: DayInPastYears | null;
  sun: DaySun;
  moon: DayMoon;
}

export interface CurrentWeather {
  time: number;
  temp: number | null;
  feelsLike: number | null;
  code: number | null;
  summary: string;
  wind: number | null;
  gust: number | null;
  aqi: number | null;
  uv: number | null;
}

/** Typical weather for the same dates over the last 10 years. */
export interface TypicalSummary {
  years: number;
  firstYear: number;
  lastYear: number;
  high: number;
  low: number;
  highRange: [number, number];
  lowRange: [number, number];
  /** Of the days looked at, how many had measurable rain (0.01 in or more). */
  rainDays: number;
  /** Of the days looked at, how many had gusts of 30 mph or more. */
  windyDays: number;
  dayCount: number;
  /** Average of each day's strongest wind. */
  wind: number;
}

/** A finished trip's weather in one line, for comparing ("2027 trip: highs 59–66°…"). */
export interface PastTripWeather {
  tripId: string;
  name: string;
  startDate: string;
  endDate: string;
  line: string;
}

export interface WeatherReport {
  tripId: string;
  /** The trip's dates plus a travel day on each side (the day before and the day after). */
  from: string;
  to: string;
  timeZone: string;
  place: { name: string; lat: number; lon: number };
  days: WeatherDay[];
  /** The trip's own dates (not the travel days) over the last 10 years. */
  typical: TypicalSummary | null;
  /** Right now at camp, on the trip's days once the forecast is loaded. */
  current: CurrentWeather | null;
  previousTrip: PastTripWeather | null;
  /** When the forecast was last fetched. */
  updatedAt: number | null;
  /** True when the weather service couldn't be reached and older numbers are shown. */
  stale: boolean;
}

/** A National Weather Service alert for camp. */
export interface WeatherAlert {
  id: string;
  event: string;
  severity: string;
  headline: string;
  description: string;
  instruction: string;
  /** When it starts and ends (or expires). */
  onset: number | null;
  ends: number | null;
  /** When attendees were pushed about it (null: not pushed). */
  pushedAt: number | null;
  /** Higher is more serious; a dismissed alert comes back when this goes up. */
  level: number;
}

// ---- Words ----

/** WMO weather codes, as Open-Meteo reports them. */
export function weatherCodeText(code: number | null): string {
  if (code === null) return 'No data';
  if (code === 0) return 'Sunny';
  if (code === 1) return 'Mostly sunny';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Cloudy';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code === 66 || code === 67) return 'Freezing rain';
  if (code === 61 || code === 80) return 'Light rain';
  if (code === 63 || code === 81) return 'Rain';
  if (code === 65 || code === 82) return 'Heavy rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'Snow';
  if (code >= 95) return 'Thunderstorms';
  return 'Mixed';
}

/** Gusts this strong make a day "windy". */
export const WINDY_GUST_MPH = 30;

/** "Sunny", "Windy · gusts 32", "Partly cloudy". */
export function daySummary(code: number | null, gust: number | null): string {
  if (gust !== null && gust >= WINDY_GUST_MPH) return `Windy · gusts ${Math.round(gust)}`;
  return weatherCodeText(code);
}

/** The US EPA's air quality categories. */
export function aqiLabel(aqi: number): string {
  if (aqi <= 50) return 'Good';
  if (aqi <= 100) return 'Moderate';
  if (aqi <= 150) return 'Unhealthy for sensitive groups';
  if (aqi <= 200) return 'Unhealthy';
  if (aqi <= 300) return 'Very unhealthy';
  return 'Hazardous';
}

/** The WHO's UV index bands. */
export function uvLabel(uv: number): string {
  if (uv < 3) return 'Low';
  if (uv < 6) return 'Moderate';
  if (uv < 8) return 'High';
  if (uv < 11) return 'Very high';
  return 'Extreme';
}

/** The National Weather Service's heat index bands, from the day's highest "feels like". */
export function heatLevel(feelsLikeF: number | null): HeatLevel {
  if (feelsLikeF === null || feelsLikeF < 80) return 'none';
  if (feelsLikeF < 91) return 'caution';
  if (feelsLikeF < 104) return 'extreme-caution';
  if (feelsLikeF < 125) return 'danger';
  return 'extreme-danger';
}

export const HEAT_TEXT: Record<HeatLevel, string> = {
  none: 'no heat risk',
  caution: 'heat: caution',
  'extreme-caution': 'heat: extreme caution',
  danger: 'heat: danger',
  'extreme-danger': 'heat: extreme danger',
};

// ---- What's worth knowing ----

/** Lows at or below this are "below freezing". */
export const FREEZING_F = 32;
/** A forecast rain chance at or above this is worth knowing. */
export const RAIN_LIKELY_PCT = 30;
/** On a day that already happened, this much rain (inches) is worth knowing. */
export const RAIN_REAL_IN = 0.1;
/** Air quality above this is unhealthy for sensitive groups (the EPA's categories). */
export const AIR_POOR_AQI = 100;
/** Dust (µg/m³) at or above this, with poor air, reads as blowing dust. */
export const DUSTY_UGM3 = 50;

export interface DayFlags {
  windy: boolean;
  cold: boolean;
  wet: boolean;
  poorAir: boolean;
}

const NO_FLAGS: DayFlags = { windy: false, cold: false, wet: false, poorAir: false };

/**
 * What's worth knowing about a day: gusts of 30 mph or more, a low of 32° or below, a 30% or
 * higher chance of rain (0.1 in or more on a day that already happened) and air quality over 100.
 * Averages from past years are never flagged.
 */
export function dayFlags(d: WeatherDay): DayFlags {
  if (d.source === 'typical') return NO_FLAGS;
  return {
    windy: d.gust !== null && d.gust >= WINDY_GUST_MPH,
    cold: d.low !== null && d.low <= FREEZING_F,
    wet:
      d.source === 'actual'
        ? (d.rain ?? 0) >= RAIN_REAL_IN
        : (d.rainChance ?? 0) >= RAIN_LIKELY_PCT,
    poorAir: d.aqi !== null && d.aqi > AIR_POOR_AQI,
  };
}

/** Poor air with plenty of dust in it: blowing dust. */
export function isDusty(d: Pick<WeatherDay, 'aqi' | 'dust'>): boolean {
  return d.aqi !== null && d.aqi > AIR_POOR_AQI && d.dust !== null && d.dust >= DUSTY_UGM3;
}

/** On an averaged date, "often" means in 3 or more of every 10 past years. */
const often = (count: number, years: number) => years > 0 && count * 10 >= years * 3;
/** An averaged date with gusts of 30 mph or more in 3 or more of every 10 past years. */
export const oftenWindy = (p: DayInPastYears) => often(p.windyYears, p.years);
/** An averaged date with measurable rain in 3 or more of every 10 past years. */
export const oftenRainy = (p: DayInPastYears) => often(p.rainYears, p.years);

/** "These dates are", or "That date is" when one averaged day follows forecast days. */
function theseDates(all: boolean, count: number): string {
  if (count === 1) return all ? 'This date is' : 'That date is';
  return all ? 'These dates are' : 'Those dates are';
}

/** "Often windy", "Rain some years" or "Usually dry": an averaged day in a few words. */
export function usualDay(p: DayInPastYears): string {
  return oftenWindy(p) ? 'Often windy' : oftenRainy(p) ? 'Rain some years' : 'Usually dry';
}

/** "0.01", "0.35", "1.2": rain in inches. */
export function inches(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** "1 in 4", "7 in 10" or "None": how often something happened. */
export function oneIn(count: number, of: number): string {
  if (count <= 0 || of <= 0) return 'None';
  if (count * 2 > of) return `${Math.round((count / of) * 10)} in 10`;
  return `1 in ${Math.round(of / count)}`;
}

/** The days a trip's weather summary is about: its own days, from today on while it's under way. */
export function takeawayDays(
  days: WeatherDay[],
  trip: { startDate: string; endDate: string },
  today: string,
): WeatherDay[] {
  const from = today > trip.startDate && today <= trip.endDate ? today : trip.startDate;
  return days.filter((d) => d.date >= from && d.date <= trip.endDate);
}

export type TakeawayKind = 'wind' | 'rain' | 'cold' | 'air' | 'average' | 'range';

/** One line of a weather summary: "**Windy Friday,** gusts to 32 mph." */
export interface Takeaway {
  kind: TakeawayKind;
  /** Said first, in bold. */
  lead: string;
  rest: string;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const FLAG_ORDER: TakeawayKind[] = ['wind', 'rain', 'cold', 'air'];

/** "Friday", "Friday and Saturday", "Friday, Saturday and Sunday", "on 4 days". */
function listDays(words: string[]): string {
  if (words.length > 3) return `on ${words.length} days`;
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

const range = (xs: number[]) => {
  const lo = Math.round(Math.min(...xs));
  const hi = Math.round(Math.max(...xs));
  return lo === hi ? `${lo}°` : `${lo}–${hi}°`;
};
const numbers = (xs: (number | null)[]) => xs.filter((x): x is number => x !== null);
const average = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);

/**
 * A few plain lines on what stands out, in date order: wind, rain, freezing mornings and poor
 * air; averaged days beyond the forecast; and, for days that already happened, how warm it was.
 * Pass the days the summary is about (see takeawayDays) and camp's date today.
 */
export function weatherTakeaways(days: WeatherDay[], today: string): Takeaway[] {
  if (!days.length) return [];
  const longSpan = daysBetween(days[0]!.date, days[days.length - 1]!.date) >= 7;
  const word = (date: string) =>
    date === today
      ? 'today'
      : date === addDays(today, 1)
        ? 'tomorrow'
        : longSpan
          ? monthDay(date)
          : WEEKDAYS[weekday(date)]!;
  const morning = (date: string) =>
    date === today
      ? 'this morning'
      : date === addDays(today, 1)
        ? 'tomorrow morning'
        : `${word(date)} morning`;
  const past = days.every((d) => d.source === 'actual');
  const known = days.filter((d) => d.source !== 'typical');
  const flagged = (kind: keyof DayFlags) => known.filter((d) => dayFlags(d)[kind]);
  const lines: (Takeaway & { first: string })[] = [];

  const windy = flagged('windy');
  if (windy.length) {
    const dusty = windy.some(isDusty);
    lines.push({
      kind: 'wind',
      first: windy[0]!.date,
      lead: `Windy ${listDays(windy.map((d) => word(d.date)))},`,
      rest: `gusts to ${Math.round(Math.max(...numbers(windy.map((d) => d.gust))))} mph${
        dusty ? ', with blowing dust' : ''
      }.`,
    });
  }

  if (past) {
    const rainy = known.filter((d) => (d.rain ?? 0) >= 0.01);
    if (rainy.length) {
      const total = rainy.reduce((a, d) => a + (d.rain ?? 0), 0);
      lines.push({
        kind: 'rain',
        first: rainy[0]!.date,
        lead: `${total >= RAIN_REAL_IN ? 'Rain' : 'A little rain'} ${listDays(
          rainy.map((d) => word(d.date)),
        )},`,
        rest: `${inches(total)} in.`,
      });
    }
  } else {
    const wet = flagged('wet');
    if (wet.length === 1) {
      lines.push({
        kind: 'rain',
        first: wet[0]!.date,
        lead: `${Math.round(wet[0]!.rainChance ?? 0)}% chance of rain`,
        rest: `${word(wet[0]!.date)}.`,
      });
    } else if (wet.length) {
      lines.push({
        kind: 'rain',
        first: wet[0]!.date,
        lead: 'Chance of rain',
        rest: `${listDays(wet.map((d) => word(d.date)))}, up to ${Math.round(
          Math.max(...numbers(wet.map((d) => d.rainChance))),
        )}%.`,
      });
    }
  }

  const cold = flagged('cold');
  if (cold.length === 1) {
    lines.push({
      kind: 'cold',
      first: cold[0]!.date,
      lead: 'Below freezing',
      rest: `${morning(cold[0]!.date)}: ${Math.round(cold[0]!.low!)}°.`,
    });
  } else if (cold.length) {
    lines.push({
      kind: 'cold',
      first: cold[0]!.date,
      lead: 'Below freezing',
      rest: `${
        cold.length > 3
          ? `on ${cold.length} mornings`
          : `${listDays(cold.map((d) => word(d.date)))} mornings`
      }, down to ${Math.round(Math.min(...numbers(cold.map((d) => d.low))))}°.`,
    });
  }

  // Blowing dust on a windy day is already said; poor air on other days gets its own line.
  const air = flagged('poorAir').filter((d) => !(dayFlags(d).windy && isDusty(d)));
  if (air.length) {
    const worst = Math.round(Math.max(...numbers(air.map((d) => d.aqi))));
    lines.push({
      kind: 'air',
      first: air[0]!.date,
      lead: `${air.every(isDusty) ? 'Dusty' : 'Poor air'} ${listDays(air.map((d) => word(d.date)))},`,
      rest: `air quality ${air.length > 1 ? 'up to ' : ''}${worst}, ${aqiLabel(worst).toLowerCase()}.`,
    });
  }

  lines.sort(
    (a, b) =>
      a.first.localeCompare(b.first) || FLAG_ORDER.indexOf(a.kind) - FLAG_ORDER.indexOf(b.kind),
  );
  const out: Takeaway[] = lines.map(({ kind, lead, rest }) => ({ kind, lead, rest }));

  const averaged = days.filter((d) => d.source === 'typical');
  if (averaged.length) {
    const highs = numbers(averaged.map((d) => d.high));
    const lows = numbers(averaged.map((d) => d.low));
    const windyYears = averaged.some((d) =>
      d.pastYears ? oftenWindy(d.pastYears) : (d.gust ?? 0) >= WINDY_GUST_MPH,
    );
    const rainyYears = averaged.some((d) =>
      d.pastYears ? oftenRainy(d.pastYears) : (d.rainChance ?? 0) >= RAIN_LIKELY_PCT,
    );
    const usually =
      windyYears && rainyYears
        ? 'often windy and rainy some years'
        : windyYears
          ? 'often windy'
          : rainyYears
            ? 'rainy some years'
            : 'usually dry';
    const all = averaged.length === days.length;
    out.push({
      kind: 'average',
      lead: all
        ? 'Too far out for a forecast.'
        : `No forecast for ${listDays(averaged.map((d) => word(d.date)))} yet.`,
      rest:
        highs.length && lows.length
          ? `${theseDates(all, averaged.length)} ${usually}: highs around ${average(
              highs,
            )}°, lows around ${average(lows)}°.`
          : 'The forecast reaches about 16 days out.',
    });
  }

  const highs = numbers(known.map((d) => d.high));
  const lows = numbers(known.map((d) => d.low));
  if (past && highs.length && lows.length) {
    const dry = !out.some((t) => t.kind === 'rain');
    out.push(
      dry
        ? {
            kind: 'range',
            lead: 'Dry all trip:',
            rest: `highs ${range(highs)}, lows ${range(lows)}.`,
          }
        : { kind: 'range', lead: `Highs ${range(highs)},`, rest: `lows ${range(lows)}.` },
    );
  } else if (!past && !lines.length && known.length && highs.length && lows.length) {
    out.unshift({
      kind: 'range',
      lead: averaged.length ? 'Nothing stands out in the forecast.' : 'Nothing stands out.',
      rest: `Highs ${range(highs)}, lows ${range(lows)}.`,
    });
  }
  return out;
}

/**
 * How a trip that happened compares with the same dates in past years: "This trip ran about 2°
 * cooler than usual, with the usual one windy day."
 */
export function comparedWithUsual(days: WeatherDay[], t: TypicalSummary): string {
  const highs = numbers(days.map((d) => d.high));
  if (!highs.length || !t.dayCount) return '';
  const diff = average(highs) - t.high;
  const warmth =
    Math.abs(diff) <= 1
      ? 'about as warm as usual'
      : `about ${Math.abs(diff)}° ${diff > 0 ? 'warmer' : 'cooler'} than usual`;
  const windy = days.filter((d) => dayFlags(d).windy).length;
  const usual = Math.round((t.windyDays / t.dayCount) * days.length);
  const count = (n: number) =>
    n === 0 ? 'no windy days' : n === 1 ? 'one windy day' : `${n} windy days`;
  const wind =
    windy === usual
      ? windy === 0
        ? 'with no windy days, as usual'
        : `with the usual ${count(windy)}`
      : `with ${windy > usual ? 'more' : 'less'} wind than usual: ${count(windy)}`;
  return `This trip ran ${warmth}, ${wind}.`;
}
