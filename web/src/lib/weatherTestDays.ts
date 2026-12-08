// Weather days for tests: the 2028 trip, Thu, Jan 27 – Sun, Jan 30, at camp.

import { addDays, zonedTime, type WeatherDay } from '@dg/shared/client';

export const TZ = 'America/Los_Angeles';
export const TRIP = { startDate: '2028-01-27', endDate: '2028-01-30', timeZone: TZ };

/** A time at camp: at('2028-01-28', '18:44'). */
export const at = (date: string, hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return zonedTime(date, h * 60 + m, TZ);
};

/** Times read with a plain space before AM/PM, whatever the runtime's formatting. */
export const plain = (s: string | null) => (s === null ? null : s.replace(/\s/g, ' '));

/** A sunny, calm forecast day, with whatever's given on top. */
export const day = (date: string, o: Partial<WeatherDay> = {}): WeatherDay => ({
  date,
  source: 'forecast',
  code: 0,
  summary: 'Sunny',
  high: 64,
  low: 38,
  wind: 8,
  gust: 12,
  rainChance: 5,
  rain: 0,
  uv: 3,
  feelsLikeHigh: 62,
  heat: 'none',
  aqi: 30,
  dust: 5,
  hours: [],
  pastYears: null,
  sun: {
    sunrise: at(date, '06:50'),
    sunset: at(date, '17:18'),
    civilDusk: at(date, '17:45'),
    astroDusk: at(date, '18:44'),
  },
  moon: { illumination: 0.04, phase: 0.02, name: 'New moon', rise: null, set: null },
  ...o,
});

/** A day beyond the forecast: the 10-year average for its date. */
export const averaged = (date: string, o: Partial<WeatherDay> = {}): WeatherDay =>
  day(date, {
    source: 'typical',
    code: null,
    summary: 'Usually dry',
    gust: 19,
    rainChance: 10,
    pastYears: { years: 10, highRange: [57, 70], lowRange: [29, 42], windyYears: 2, rainYears: 1 },
    ...o,
  });

/** Every three hours from 9 AM to midnight, with these winds. */
export const hours = (date: string, winds: number[]) =>
  [9, 12, 15, 18, 21, 24].map((h, i) => ({
    time: h === 24 ? at(addDays(date, 1), '00:00') : at(date, `${h}:00`),
    temp: 50,
    wind: winds[i] ?? 5,
    code: 0,
  }));
