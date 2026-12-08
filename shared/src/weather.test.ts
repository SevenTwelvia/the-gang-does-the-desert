import { describe, expect, it } from 'vitest';
import {
  comparedWithUsual,
  dayFlags,
  inches,
  oneIn,
  takeawayDays,
  weatherTakeaways,
  type TypicalSummary,
  type WeatherDay,
} from './index';

// The 2028 trip: Thu, Jan 27 – Sun, Jan 30.
const TRIP = { startDate: '2028-01-27', endDate: '2028-01-30' };

const day = (date: string, o: Partial<WeatherDay> = {}): WeatherDay => ({
  date,
  source: 'forecast',
  code: 0,
  summary: 'Sunny',
  high: 64,
  low: 38,
  wind: 8,
  gust: 14,
  rainChance: 5,
  rain: 0,
  uv: 3,
  feelsLikeHigh: 62,
  heat: 'none',
  aqi: 30,
  dust: 5,
  hours: [],
  pastYears: null,
  sun: { sunrise: null, sunset: null, civilDusk: null, astroDusk: null },
  moon: { illumination: 0.04, phase: 0.02, name: 'New moon', rise: null, set: null },
  ...o,
});

const averaged = (date: string, o: Partial<WeatherDay> = {}) =>
  day(date, {
    source: 'typical',
    code: null,
    summary: 'Usually dry',
    rainChance: 10,
    aqi: null,
    dust: null,
    pastYears: { years: 10, highRange: [57, 70], lowRange: [29, 42], windyYears: 2, rainYears: 1 },
    ...o,
  });

/** The forecast in the mockups: windy and dusty Friday, showers Saturday, a freezing Sunday. */
const forecast = [
  day('2028-01-27', { high: 68 }),
  day('2028-01-28', { gust: 32, aqi: 112, dust: 140 }),
  day('2028-01-29', { rainChance: 40, high: 61, low: 36 }),
  day('2028-01-30', { low: 31 }),
];

const lines = (days: WeatherDay[], today: string) =>
  weatherTakeaways(days, today).map((t) => `${t.lead} ${t.rest}`);

describe('what’s worth knowing about a day', () => {
  it('flags gusts of 30+, lows of 32° or below, a 30%+ rain chance and air quality over 100', () => {
    expect(dayFlags(day('2028-01-27'))).toEqual({
      windy: false,
      cold: false,
      wet: false,
      poorAir: false,
    });
    expect(dayFlags(day('2028-01-27', { gust: 30, low: 32, rainChance: 30, aqi: 101 }))).toEqual({
      windy: true,
      cold: true,
      wet: true,
      poorAir: true,
    });
    expect(dayFlags(day('2028-01-27', { gust: 29, low: 33, rainChance: 29, aqi: 100 }))).toEqual({
      windy: false,
      cold: false,
      wet: false,
      poorAir: false,
    });
  });

  it('counts rain that fell (0.1 in or more) on days that happened, and never flags averages', () => {
    const past = { source: 'actual' as const, rainChance: null };
    expect(dayFlags(day('2027-01-29', { ...past, rain: 0.01 })).wet).toBe(false);
    expect(dayFlags(day('2027-01-29', { ...past, rain: 0.1 })).wet).toBe(true);
    expect(dayFlags(averaged('2028-01-29', { gust: 40, low: 20, rainChance: 80 }))).toEqual({
      windy: false,
      cold: false,
      wet: false,
      poorAir: false,
    });
  });

  it('says how often in plain numbers', () => {
    expect(oneIn(3, 12)).toBe('1 in 4');
    expect(oneIn(5, 10)).toBe('1 in 2');
    expect(oneIn(7, 10)).toBe('7 in 10');
    expect(oneIn(0, 40)).toBe('None');
    expect(inches(0.006)).toBe('0.01');
    expect(inches(1.2)).toBe('1.2');
  });
});

describe('the weather in a few lines', () => {
  it('before the trip: one line for each thing worth knowing, in date order', () => {
    expect(lines(forecast, '2028-01-20')).toEqual([
      'Windy Friday, gusts to 32 mph, with blowing dust.',
      '40% chance of rain Saturday.',
      'Below freezing Sunday morning: 31°.',
    ]);
    expect(weatherTakeaways(forecast, '2028-01-20').map((t) => t.kind)).toEqual([
      'wind',
      'rain',
      'cold',
    ]);
  });

  it('during the trip: today and tomorrow by name', () => {
    const during = takeawayDays(
      [
        day('2028-01-26'),
        day('2028-01-27', { source: 'actual', gust: 40, rainChance: null }),
        day('2028-01-28', { gust: 45 }),
        day('2028-01-29', { rainChance: 40 }),
        day('2028-01-30', { low: 31 }),
        day('2028-01-31', { low: 20 }),
      ],
      TRIP,
      '2028-01-28',
    );
    expect(during.map((d) => d.date)).toEqual(['2028-01-28', '2028-01-29', '2028-01-30']);
    expect(lines(during, '2028-01-28')).toEqual([
      'Windy today, gusts to 45 mph.',
      '40% chance of rain tomorrow.',
      'Below freezing Sunday morning: 31°.',
    ]);
  });

  it('beyond the forecast: what those dates are usually like', () => {
    const farOut = [
      day('2028-01-27'),
      day('2028-01-28', { gust: 32 }),
      averaged('2028-01-29', { high: 63, low: 36 }),
      averaged('2028-01-30', { high: 64, low: 36 }),
    ];
    expect(lines(farOut, '2028-01-13')).toEqual([
      'Windy Friday, gusts to 32 mph.',
      'No forecast for Saturday and Sunday yet. Those dates are usually dry: highs around 64°, lows around 36°.',
    ]);
    expect(
      lines(
        forecast.map((d) => averaged(d.date)),
        '2027-12-01',
      ),
    ).toEqual([
      'Too far out for a forecast. These dates are usually dry: highs around 64°, lows around 38°.',
    ]);
    const windyYears = [
      averaged('2028-01-29', { pastYears: { ...averaged('x').pastYears!, windyYears: 4 } }),
    ];
    expect(lines(windyYears, '2027-12-01')[0]).toContain('This date is often windy:');
    expect(lines(farOut.slice(0, 3), '2028-01-13')[1]).toBe(
      'No forecast for Saturday yet. That date is usually dry: highs around 63°, lows around 36°.',
    );
  });

  it('when nothing stands out, says so with the highs and lows', () => {
    const calm = [
      day('2028-01-27', { high: 60, low: 33 }),
      day('2028-01-28', { high: 68, low: 41 }),
    ];
    expect(lines(calm, '2028-01-20')).toEqual(['Nothing stands out. Highs 60–68°, lows 33–41°.']);
  });

  it('a trip that happened: what it did, then how warm it was', () => {
    const past = { source: 'actual' as const, rainChance: null };
    const mirage = [
      day('2027-01-28', { ...past, high: 62, low: 34 }),
      day('2027-01-29', { ...past, high: 59, low: 38, gust: 38 }),
      day('2027-01-30', { ...past, high: 61, low: 36, rain: 0.01 }),
      day('2027-01-31', { ...past, high: 66, low: 33 }),
    ];
    expect(lines(mirage, '2027-12-08')).toEqual([
      'Windy Friday, gusts to 38 mph.',
      'A little rain Saturday, 0.01 in.',
      'Highs 59–66°, lows 33–38°.',
    ]);
    expect(
      lines(
        mirage.map((d) => ({ ...d, rain: 0, gust: 12 })),
        '2027-12-08',
      ),
    ).toEqual(['Dry all trip: highs 59–66°, lows 33–38°.']);
    expect(lines([{ ...mirage[0]!, rain: 0.4 }], '2027-12-08')[0]).toBe('Rain Thursday, 0.4 in.');
  });

  it('groups days, and spells out dates when a week has two Fridays', () => {
    expect(
      lines(
        [
          day('2028-01-27', { gust: 31 }),
          day('2028-01-28', { gust: 38, low: 29 }),
          day('2028-01-29', { low: 30, rainChance: 60 }),
          day('2028-01-30', { rainChance: 35 }),
        ],
        '2028-01-20',
      ),
    ).toEqual([
      'Windy Thursday and Friday, gusts to 38 mph.',
      'Below freezing Friday and Saturday mornings, down to 29°.',
      'Chance of rain Saturday and Sunday, up to 60%.',
    ]);
    const week = Array.from({ length: 9 }, (_, i) => day(`2028-02-0${i + 1}`, { gust: 33 }));
    expect(lines(week, '2028-01-20')[0]).toBe('Windy on 9 days, gusts to 33 mph.');
    expect(lines([day('2028-02-01'), day('2028-02-09', { gust: 33 })], '2028-01-20')[0]).toBe(
      'Windy Feb 9, gusts to 33 mph.',
    );
  });

  it('gives poor air its own line unless it’s dust on a windy day', () => {
    expect(lines([day('2028-01-28', { aqi: 120 })], '2028-01-20')).toEqual([
      'Poor air Friday, air quality 120, unhealthy for sensitive groups.',
    ]);
    expect(lines([day('2028-01-28', { aqi: 160, dust: 300 })], '2028-01-20')).toEqual([
      'Dusty Friday, air quality 160, unhealthy.',
    ]);
  });
});

describe('a past trip against the usual', () => {
  const usual: TypicalSummary = {
    years: 10,
    firstYear: 2017,
    lastYear: 2026,
    high: 64,
    low: 36,
    highRange: [52, 74],
    lowRange: [25, 45],
    rainDays: 3,
    windyDays: 10,
    dayCount: 40,
    wind: 12,
  };
  const past = { source: 'actual' as const, rainChance: null };
  const trip = [
    day('2027-01-28', { ...past, high: 62 }),
    day('2027-01-29', { ...past, high: 59, gust: 38 }),
    day('2027-01-30', { ...past, high: 61 }),
    day('2027-01-31', { ...past, high: 66 }),
  ];

  it('says how much warmer or cooler, and how windy, it was', () => {
    expect(comparedWithUsual(trip, usual)).toBe(
      'This trip ran about 2° cooler than usual, with the usual one windy day.',
    );
    expect(comparedWithUsual(trip, { ...usual, high: 62, windyDays: 0 })).toBe(
      'This trip ran about as warm as usual, with more wind than usual: one windy day.',
    );
    expect(comparedWithUsual(trip, { ...usual, high: 58, windyDays: 30 })).toBe(
      'This trip ran about 4° warmer than usual, with less wind than usual: one windy day.',
    );
  });
});
