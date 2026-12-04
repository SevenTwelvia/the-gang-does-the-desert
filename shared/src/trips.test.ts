import { describe, expect, it } from 'vitest';
import {
  accentFrom,
  addDays,
  aqiLabel,
  contrastRatio,
  createTripSchema,
  dateRange,
  daySummary,
  descriptionSchema,
  heatLevel,
  inAlertWindow,
  isDate,
  mapLinks,
  milesBetween,
  moonInfo,
  moonTimes,
  offRampSchema,
  parseCoordinates,
  shortRange,
  sunTimes,
  todayIn,
  tripDates,
  tripStatus,
  zonedTime,
} from './index';

const TZ = 'America/Los_Angeles';
const CAMP = { lat: 34.8461, lon: -116.3209 };
const clock = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return zonedTime(date, h * 60 + m, TZ);
};
const local = (ms: number | null) =>
  ms === null
    ? null
    : new Date(ms).toLocaleTimeString('en-US', {
        timeZone: TZ,
        hour: 'numeric',
        minute: '2-digit',
      });

describe('calendar dates', () => {
  it('checks real dates and steps across months, years and leap days', () => {
    expect(isDate('2028-02-29')).toBe(true);
    expect(isDate('2027-02-29')).toBe(false);
    expect(isDate('2028-1-5')).toBe(false);
    expect(addDays('2027-12-31', 1)).toBe('2028-01-01');
    expect(dateRange('2028-02-28', '2028-03-01')).toEqual([
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
    ]);
  });

  it('uses camp’s calendar, not the server’s', () => {
    // 11:30 PM in California is already the next day in UTC.
    const lateNight = Date.UTC(2028, 0, 27, 7, 30);
    expect(todayIn(TZ, lateNight)).toBe('2028-01-26');
    expect(todayIn('America/Denver', lateNight)).toBe('2028-01-27');
    expect(local(zonedTime('2028-01-27', 0, TZ))).toBe('12:00 AM');
    // Across the spring daylight-saving change.
    expect(local(zonedTime('2028-03-12', 9 * 60, TZ))).toBe('9:00 AM');
  });

  it('words a trip’s dates the way people say them', () => {
    expect(tripDates('2028-01-27', '2028-01-30')).toBe('Thu, Jan 27 – Sun, Jan 30');
    expect(tripDates('2028-01-27', '2028-01-30', { year: true })).toBe(
      'Thu, Jan 27 – Sun, Jan 30, 2028',
    );
    expect(tripDates('2027-12-30', '2028-01-02')).toBe('Thu, Dec 30, 2027 – Sun, Jan 2, 2028');
    expect(shortRange('2027-01-28', '2027-01-31')).toBe('Jan 28 – 31');
    expect(shortRange('2027-01-30', '2027-02-02')).toBe('Jan 30 – Feb 2');
  });

  it('knows whether a trip is upcoming, under way or over', () => {
    const trip = { startDate: '2028-01-27', endDate: '2028-01-30', timeZone: TZ };
    expect(tripStatus(trip, clock('2028-01-26', '23:59'))).toBe('upcoming');
    expect(tripStatus(trip, clock('2028-01-27', '00:00'))).toBe('during');
    expect(tripStatus(trip, clock('2028-01-30', '23:59'))).toBe('during');
    expect(tripStatus(trip, clock('2028-01-31', '00:00'))).toBe('past');
    expect(inAlertWindow(trip, clock('2028-01-12', '12:00'))).toBe(false);
    expect(inAlertWindow(trip, clock('2028-01-13', '00:10'))).toBe(true);
    expect(inAlertWindow(trip, clock('2028-01-31', '00:10'))).toBe(false);
  });
});

describe('sun and moon', () => {
  it('match published times for the Mojave to within a few minutes', () => {
    // Barstow-area times: sunrise ~6:49 AM, sunset ~5:09 PM on Jan 27, 2028.
    const s = sunTimes(clock('2028-01-27', '12:00'), CAMP.lat, CAMP.lon);
    expect(local(s.sunrise)).toMatch(/^6:4[6-9] AM|^6:5[0-2] AM/);
    expect(local(s.sunset)).toMatch(/^5:(0[6-9]|1[0-2]) PM/);
    expect(s.civilDusk! - s.sunset!).toBeGreaterThan(20 * 60_000);
    expect(s.astroDusk! - s.sunset!).toBeGreaterThan(80 * 60_000);
    // Midsummer: long days.
    const june = sunTimes(clock('2027-06-21', '12:00'), CAMP.lat, CAMP.lon);
    expect(local(june.sunrise)).toMatch(/^5:3\d AM/);
    expect(local(june.sunset)).toMatch(/^8:0\d PM/);
  });

  it('finds the new moon of Jan 26, 2028 and the full moon two weeks later', () => {
    const newMoon = moonInfo(clock('2028-01-26', '12:00'));
    expect(newMoon.name).toBe('New moon');
    expect(newMoon.illumination).toBeLessThan(0.02);
    const full = moonInfo(clock('2028-02-10', '22:00'));
    expect(full.illumination).toBeGreaterThan(0.97);
    const crescent = moonInfo(clock('2028-01-29', '22:00'));
    expect(crescent.name).toBe('Waxing crescent');
    const times = moonTimes(clock('2028-01-29', '00:00'), CAMP.lat, CAMP.lon);
    // A young crescent rises after sunrise and sets in the evening.
    expect(times.rise).not.toBeNull();
    expect(times.set).not.toBeNull();
    expect(times.set!).toBeGreaterThan(times.rise!);
  });

  it('measures straight-line miles', () => {
    const la = { lat: 34.0522, lon: -118.2437 };
    expect(milesBetween(la, CAMP)).toBeGreaterThan(120);
    expect(milesBetween(la, CAMP)).toBeLessThan(125);
    expect(milesBetween(CAMP, CAMP)).toBe(0);
  });
});

describe('weather words', () => {
  it('names conditions, air quality and heat', () => {
    expect(daySummary(0, 14)).toBe('Sunny');
    expect(daySummary(2, 32)).toBe('Windy · gusts 32');
    expect(aqiLabel(28)).toBe('Good');
    expect(aqiLabel(88)).toBe('Moderate');
    expect(aqiLabel(160)).toBe('Unhealthy');
    expect(heatLevel(68)).toBe('none');
    expect(heatLevel(95)).toBe('extreme-caution');
    expect(heatLevel(110)).toBe('danger');
  });
});

describe('trip details', () => {
  it('reads pasted coordinates in either common form', () => {
    expect(parseCoordinates('34.8461, -116.3209')).toEqual(CAMP);
    expect(parseCoordinates('34.8461° N, 116.3209° W')).toEqual(CAMP);
    expect(parseCoordinates('(34.8461,-116.3209)')).toEqual(CAMP);
    expect(parseCoordinates('Exit 42')).toBeNull();
    expect(parseCoordinates('95, 10')).toBeNull();
  });

  it('keeps the off-ramp in the US', () => {
    expect(offRampSchema.safeParse({ name: 'Exit 42', ...CAMP }).success).toBe(true);
    expect(offRampSchema.safeParse({ name: 'Exit 42', lat: 48.85, lon: 2.35 }).success).toBe(false);
  });

  it('hands off to each maps app', () => {
    const links = mapLinks(CAMP);
    expect(links.google).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=34.8461,-116.3209&travelmode=driving',
    );
    expect(links.apple).toContain('daddr=34.8461,-116.3209');
    expect(links.waze).toContain('ll=34.8461,-116.3209');
  });

  it('turns a photo’s colour into an accent that’s easy to read', () => {
    for (const photo of ['#f5a623', '#ffe066', '#1e3a8a', '#7a7a7a', '#ffffff']) {
      const a = accentFrom(photo);
      expect(contrastRatio(a.accent, '#ffffff')).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(a.accentInk, '#f5f3f0')).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(a.accentInkDark, '#1c1917')).toBeGreaterThanOrEqual(4.5);
    }
    expect(accentFrom('#1e3a8a').adjusted).toBe(false);
    expect(accentFrom('#ffe066').adjusted).toBe(true);
  });

  it('checks a new trip’s dates and organizers', () => {
    const base = {
      name: '  Golden   Hour ',
      startDate: '2028-01-27',
      endDate: '2028-01-30',
      organizerIds: ['a'],
    };
    expect(createTripSchema.parse(base).name).toBe('Golden Hour');
    expect(createTripSchema.safeParse({ ...base, endDate: '2028-01-26' }).success).toBe(false);
    expect(createTripSchema.safeParse({ ...base, endDate: '2028-03-01' }).success).toBe(false);
    expect(createTripSchema.safeParse({ ...base, organizerIds: [] }).success).toBe(false);
    expect(
      createTripSchema.safeParse({ ...base, organizerIds: ['a', 'b', 'c', 'd'] }).success,
    ).toBe(false);
    expect(createTripSchema.safeParse({ ...base, startDate: '2028-02-30' }).success).toBe(false);
  });

  it('keeps line breaks in descriptions but not control characters', () => {
    expect(descriptionSchema.parse('  Same spot.\r\n\r\n\r\nMore   firewood. ')).toBe(
      'Same spot.\n\nMore firewood.',
    );
    expect(descriptionSchema.safeParse('Sneaky‮text').success).toBe(false);
  });
});
