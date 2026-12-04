// Weather at camp: what the server sends, and the words for it. Units are °F, mph, inches and
// miles; times are milliseconds since 1970, shown in camp's time zone.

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
  from: string;
  to: string;
  timeZone: string;
  place: { name: string; lat: number; lon: number };
  days: WeatherDay[];
  typical: TypicalSummary | null;
  /** Right now at camp, when today is in the range and the forecast is loaded. */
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

/** "1%", "new moon, dark skies" style wording for how much the moon lights the night. */
export function moonSkyText(m: Pick<DayMoon, 'illumination' | 'name'>): string {
  const pct = Math.round(m.illumination * 100);
  if (pct <= 10) return `${m.name.toLowerCase()}, dark skies`;
  if (pct >= 90) return `${m.name.toLowerCase()}, bright nights`;
  return `${m.name.toLowerCase()}, ${pct}% lit`;
}
