import { describe, expect, it } from 'vitest';
import { addDays, type WeatherReport } from '@dg/shared/client';
import {
  airNote,
  dayTag,
  flagWords,
  isQuiet,
  listedDays,
  listFlags,
  rainCell,
  skyLine,
  starsLine,
  sunAndHeatLine,
  sunLine,
  tileFlag,
  tripPhase,
  updatedLine,
} from './weatherWords';
import { TRIP, TZ, at, day, hours, plain } from './weatherTestDays';

const moon = (illumination: number, rise: number | null, set: number | null) => ({
  illumination,
  phase: 0.5,
  name: 'Moon',
  rise,
  set,
});

describe('a day in a line', () => {
  it('says when the wind is worst', () => {
    const fri = day('2028-01-28', {
      gust: 32,
      hours: hours('2028-01-28', [12, 22, 28, 24, 16, 10]),
    });
    expect(skyLine(fri, TZ)).toBe('Windy, worst mid-afternoon: gusts to 32 mph.');
    const noon = day('2028-01-28', { gust: 34, hours: hours('2028-01-28', [12, 30, 22, 9, 6, 5]) });
    expect(skyLine(noon, TZ)).toBe('Windy, worst around midday: gusts to 34 mph.');
  });

  it('gives rain, freezing starts and quiet days in a few words', () => {
    expect(skyLine(day('2028-01-29', { code: 61, rainChance: 40, rain: 0.06 }), TZ)).toBe(
      '40% chance of rain, about 0.06 in.',
    );
    expect(skyLine(day('2028-01-30', { low: 31 }), TZ)).toBe(
      'Sunny after a freezing start: 31° at dawn.',
    );
    expect(skyLine(day('2028-01-27'), TZ)).toBe('Sunny and calm.');
    expect(skyLine(day('2028-01-31', { code: 2, gust: 16 }), TZ)).toBe('Partly cloudy.');
    expect(
      skyLine(day('2027-01-30', { source: 'actual', code: 61, rain: 0.02, rainChance: null }), TZ),
    ).toBe('Light rain: 0.02 in.');
    expect(skyLine(day('2027-01-30', { source: 'actual', rain: 0.4, rainChance: null }), TZ)).toBe(
      'Rain: 0.4 in.',
    );
  });

  it('describes an averaged day by how often things happened', () => {
    const avg = (windyYears: number, rainYears: number) =>
      day('2028-01-29', {
        source: 'typical',
        code: null,
        pastYears: { years: 10, highRange: [57, 70], lowRange: [29, 42], windyYears, rainYears },
      });
    expect(skyLine(avg(2, 1), TZ)).toBe(
      'Usually dry: rain on this date in 1 of the last 10 years.',
    );
    expect(skyLine(avg(0, 0), TZ)).toBe('Usually dry: no rain on this date in the last 10 years.');
    expect(skyLine(avg(4, 1), TZ)).toBe(
      'Often windy: gusts of 30+ mph on this date in 4 of the last 10 years.',
    );
    expect(skyLine(avg(1, 3), TZ)).toBe('Rain some years: on this date in 3 of the last 10 years.');
  });

  it('gives sunrise and sunset, poor air, and strong sun or heat', () => {
    expect(plain(sunLine(day('2028-01-28'), TZ))).toBe('Sunrise 6:50 AM · sunset 5:18 PM');
    expect(airNote({ aqi: 112, dust: 140 })).toBe(
      'Blowing dust: air quality 112, unhealthy for sensitive groups.',
    );
    expect(airNote({ aqi: 120, dust: 10 })).toBe(
      'Poor air quality 120, unhealthy for sensitive groups.',
    );
    expect(airNote({ aqi: 88, dust: 140 })).toBeNull();
    expect(sunAndHeatLine(day('2028-01-28'))).toBeNull();
    expect(sunAndHeatLine(day('2028-06-28', { uv: 7 }))).toBe('UV 7, high');
    expect(sunAndHeatLine(day('2028-06-28', { uv: 9, heat: 'caution', feelsLikeHigh: 92 }))).toBe(
      'UV 9, very high · feels like 92° (heat caution)',
    );
  });
});

describe('the star window', () => {
  const d = '2028-01-28';
  const next = (m: ReturnType<typeof moon>) => day(addDays(d, 1), { moon: m });

  it('starts at full dark when there’s little or no moon', () => {
    expect(plain(starsLine(day(d, { moon: moon(0.01, null, null) }), TZ))).toBe(
      'Stars from 6:44 PM · no moon',
    );
    expect(plain(starsLine(day(d), TZ))).toBe('Stars from 6:44 PM · almost no moon (4%)');
    expect(plain(starsLine(day(d, { moon: moon(0.16, at(d, '09:10'), at(d, '21:05')) }), TZ))).toBe(
      'Stars from 6:44 PM · thin moon (16%) sets 9:05 PM',
    );
  });

  it('waits for a bright moon to set, or says when it rises', () => {
    expect(plain(starsLine(day(d, { moon: moon(0.62, at(d, '11:20'), at(d, '23:40')) }), TZ))).toBe(
      'Stars from 11:40 PM, once the moon (62%) sets',
    );
    // Setting after midnight: the next day knows when.
    const late = day(d, { moon: moon(0.7, at(d, '12:30'), null) });
    expect(
      plain(
        starsLine(
          late,
          TZ,
          next(moon(0.75, at(addDays(d, 1), '13:20'), at(addDays(d, 1), '02:10'))),
        ),
      ),
    ).toBe('Stars from 2:10 AM, once the moon (70%) sets');
    expect(plain(starsLine(day(d, { moon: moon(0.62, at(d, '23:40'), at(d, '11:05')) }), TZ))).toBe(
      'Stars from 6:44 PM · moon (62%) rises 11:40 PM',
    );
  });

  it('says so when a bright moon is up all night', () => {
    const full = day(d, { moon: moon(0.97, at(d, '16:50'), at(d, '06:10')) });
    expect(
      starsLine(full, TZ, next(moon(0.99, at(addDays(d, 1), '17:40'), at(addDays(d, 1), '07:05')))),
    ).toBe('Full moon (97%) all night, so few stars');
    // First light is about 5:24 AM: setting at 4:50 leaves too little dark sky.
    const earlyMorning = (time: string) =>
      next(moon(0.96, at(addDays(d, 1), '17:40'), at(addDays(d, 1), time)));
    const bright = day(d, { moon: moon(0.95, at(d, '16:10'), null) });
    expect(plain(starsLine(bright, TZ, earlyMorning('04:50')))).toBe(
      'Full moon (95%) until 4:50 AM, so few stars',
    );
    expect(plain(starsLine(bright, TZ, earlyMorning('04:10')))).toBe(
      'Stars from 4:10 AM, once the moon (95%) sets',
    );
    expect(plain(starsLine(day(d, { moon: moon(0.8, at(d, '19:20'), at(d, '08:40')) }), TZ))).toBe(
      'Bright moon (80%) from 7:20 PM, so few stars',
    );
  });

  it('adds “if it clears” when clouds or rain are forecast', () => {
    expect(plain(starsLine(day(d, { code: 3, moon: moon(0.09, null, null) }), TZ))).toBe(
      'Stars from 6:44 PM if it clears · almost no moon (9%)',
    );
    expect(plain(starsLine(day(d, { rainChance: 40 }), TZ))).toBe(
      'Stars from 6:44 PM if it clears · almost no moon (4%)',
    );
  });
});

describe('the day list', () => {
  const report = [
    day('2028-01-26'),
    day('2028-01-27', { source: 'actual', rainChance: null, gust: 40 }),
    day('2028-01-28', { gust: 32 }),
    day('2028-01-29', { rainChance: 40 }),
    day('2028-01-30', { low: 31 }),
    day('2028-01-31', { gust: 45 }),
  ];

  it('knows where the trip is', () => {
    expect(tripPhase(TRIP, at('2028-01-26', '12:00'))).toBe('before');
    expect(tripPhase(TRIP, at('2028-01-28', '08:00'))).toBe('during');
    expect(tripPhase(TRIP, at('2028-01-31', '08:00'))).toBe('after');
  });

  it('shows travel days until the trip starts, then drops the drive out, then shows only the trip', () => {
    const dates = (p: 'before' | 'during' | 'after') =>
      listedDays(report, TRIP, p).map((x) => x.date);
    expect(dates('before')).toHaveLength(6);
    expect(dates('during')).toEqual([
      '2028-01-27',
      '2028-01-28',
      '2028-01-29',
      '2028-01-30',
      '2028-01-31',
    ]);
    expect(dates('after')).toEqual(['2028-01-27', '2028-01-28', '2028-01-29', '2028-01-30']);
  });

  it('never flags travel days, days gone by or averages', () => {
    const today = '2028-01-28';
    const flagged = report.map((x) => {
      const f = listFlags(x, isQuiet(x, TRIP, 'during', today));
      return Object.entries(f)
        .filter(([, on]) => on)
        .map(([k]) => k)
        .join(',');
    });
    expect(flagged).toEqual(['', '', 'windy', 'wet', 'cold', '']);
    expect(isQuiet(day('2028-01-29', { source: 'typical' }), TRIP, 'before', '2028-01-10')).toBe(
      true,
    );
  });

  it('labels the travel days, today and its neighbours, and averages', () => {
    const today = '2028-01-28';
    expect(report.map((x) => dayTag(x, TRIP, today))).toEqual([
      'Day before',
      'Yesterday',
      'Today',
      'Tomorrow',
      null,
      'Day after',
    ]);
    expect(dayTag(day('2028-01-30', { source: 'typical' }), TRIP, '2028-01-10')).toBe('Average');
  });

  it('shows rain as a chance, or in inches once it’s happened', () => {
    const past = { source: 'actual' as const, rainChance: null };
    expect(rainCell(day('2028-01-29', { rainChance: 40 }), false)).toBe('40%');
    expect(rainCell(day('2027-01-29', { ...past, rain: 0 }), true)).toBe('dry');
    expect(rainCell(day('2027-01-29', { ...past, rain: 0.02 }), true)).toBe('0.02');
    expect(rainCell(day('2027-01-29', { ...past, rain: 0.02 }), false)).toBe('0.02″');
  });

  it('gives a flagged day a short pill and words', () => {
    const fri = day('2028-01-28', { gust: 32 });
    const flags = listFlags(fri, false);
    expect(tileFlag(fri, flags)).toBe('gusts 32');
    expect(flagWords(fri, flags)).toBe('Windy, gusts to 32 mph');
    const sat = day('2028-01-29', { rainChance: 40 });
    expect(tileFlag(sat, listFlags(sat, false))).toBe('rain 40%');
    expect(flagWords(sat, listFlags(sat, false))).toBe('40% chance of rain');
    const sun = day('2028-01-30', { low: 31 });
    expect(tileFlag(sun, listFlags(sun, false))).toBe('low 31°');
    const air = day('2028-01-30', { aqi: 120 });
    expect(tileFlag(air, listFlags(air, false))).toBe('air 120');
    expect(tileFlag(day('2028-01-27'), listFlags(day('2028-01-27'), false))).toBeNull();
  });
});

describe('the line under the dates', () => {
  const now = at('2028-01-20', '09:00');
  const r = (o: Partial<WeatherReport> = {}) =>
    ({ updatedAt: at('2028-01-20', '06:10'), stale: false, ...o }) as WeatherReport;
  const forecast = [day('2028-01-27'), day('2028-01-28')];

  it('says when the forecast was updated, and how far it reaches', () => {
    expect(plain(updatedLine(r(), forecast, TZ, now))).toBe('Forecast updated 6:10 AM');
    expect(
      plain(updatedLine(r(), [...forecast, day('2028-01-29', { source: 'typical' })], TZ, now)),
    ).toBe('Forecast updated 6:10 AM · it reaches Fri, Jan 28');
    expect(plain(updatedLine(r({ stale: true }), forecast, TZ, now))).toBe(
      'Couldn’t refresh: forecast from 6:10 AM',
    );
  });

  it('says what the days are when there’s no forecast', () => {
    const past = forecast.map((x) => ({ ...x, source: 'actual' as const }));
    expect(updatedLine(r(), past, TZ, now)).toBe('What actually happened');
    const avg = forecast.map((x) => ({ ...x, source: 'typical' as const }));
    expect(updatedLine(r({ updatedAt: null }), avg, TZ, now)).toBe(
      'No forecast yet: 10-year averages',
    );
  });
});
