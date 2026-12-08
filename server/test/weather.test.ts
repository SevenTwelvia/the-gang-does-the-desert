import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HomeData, Trip, WeatherReport } from '@dg/shared';
import { fakeDay, nwsAlert } from './fakeServices';
import { Client, HOUR, MARISOL, addMember, makeApp, setupOwner, type TestApp } from './helpers';

// The clock starts on Tue, Jan 5, 2027, 10 AM in California. The trip is Jan 27–30.
const OFFRAMP = { name: 'Exit 42 · Old Mine Rd', lat: 34.8461, lon: -116.3209 };
const at = (y: number, m: number, d: number, hourPacific: number) =>
  Date.UTC(y, m - 1, d, hourPacific + 8);

let t: TestApp;
let owner: Client;
let ownerId: string;
let mari: Client;
let trip: Trip;

beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t);
  ownerId = (await owner.me())!.id;
  mari = (await addMember(t, owner, MARISOL)).client;
  trip = (
    await owner.post<{ trip: Trip }>('/api/trips', {
      name: 'Golden Hour',
      startDate: '2027-01-27',
      endDate: '2027-01-30',
      offRamp: OFFRAMP,
      organizerIds: [ownerId],
    })
  ).body.trip;
});
afterEach(async () => {
  await t.close();
});

const weather = (c: Client, query = '') =>
  c.get<{ weather: WeatherReport }>(`/api/trips/${trip.id}/weather${query}`);
const on = (w: WeatherReport, date: string) => w.days.find((d) => d.date === date)!;
/** The same date in each of the 10 years before 2027. */
const pastYears = (monthDay: string) =>
  Array.from({ length: 10 }, (_, i) => fakeDay(`${2017 + i}-${monthDay}`));
const notes = (userId: string, type: string) =>
  (
    t.db
      .prepare('SELECT count(*) AS n FROM notifications WHERE user_id = ? AND type = ?')
      .get(userId, type) as { n: number }
  ).n;

describe('trip weather', () => {
  it('shows typical weather from the last 10 years while the trip is out of forecast range', async () => {
    const res = await weather(mari);
    expect(res.status).toBe(200);
    const w = res.body.weather;
    expect(w.days.every((d) => d.source === 'typical')).toBe(true);
    expect(w.typical).toMatchObject({ years: 10, firstYear: 2017, lastYear: 2026 });
    expect(t.fake.calls.find((c) => c.startsWith('archive'))).toContain(
      'start_date=2017-01-26&end_date=2026-01-31',
    );
    // Each typical day averages the same date over the 10 years, and says how it varied.
    const years = pastYears('01-27');
    const highs = years.map((d) => d.high);
    const lows = years.map((d) => d.low);
    const day = on(w, '2027-01-27');
    expect(day.high).toBe(Math.round(highs.reduce((a, b) => a + b) / 10));
    expect(day.pastYears).toEqual({
      years: 10,
      highRange: [Math.min(...highs), Math.max(...highs)],
      lowRange: [Math.min(...lows), Math.max(...lows)],
      windyYears: years.filter((d) => d.gust >= 30).length,
      rainYears: years.filter((d) => d.rain >= 0.01).length,
    });
    expect(day.summary).toMatch(/^(Often windy|Rain some years|Usually dry)$/);
    expect(day.moon.name).toBeTruthy();
    expect(day.sun.sunset).toBeGreaterThan(day.sun.sunrise!);
    // Asking again uses the saved answer.
    await weather(mari);
    expect(t.fake.count('archive')).toBe(1);
    expect(t.fake.count('forecast')).toBe(0);
  });

  it('uses the forecast within about 16 days, with hours, dust and air quality', async () => {
    t.clock.t = at(2027, 1, 26, 9);
    const w = (await weather(mari)).body.weather;
    expect(w.timeZone).toBe('America/Los_Angeles');
    expect(w.days.every((d) => d.source === 'forecast')).toBe(true);
    const day = on(w, '2027-01-27');
    const f = fakeDay('2027-01-27');
    expect(day).toMatchObject({ high: f.high, low: f.low, gust: f.gust, uv: 4, aqi: f.aqi });
    expect(day.pastYears).toBeNull();
    expect(day.hours.map((h) => new Date(h.time).getUTCHours())).toEqual([17, 20, 23, 2, 5, 8]);
    expect(w.updatedAt).toBe(t.clock.t);
    expect(w.stale).toBe(false);
    // Today is the drive out, not a trip day: no "right now at camp" yet.
    expect(w.current).toBeNull();
  });

  it('shows right now at camp during the trip, and what already happened', async () => {
    t.clock.t = at(2027, 1, 28, 14);
    const w = (await weather(mari)).body.weather;
    expect(w.days.map((d) => d.source)).toEqual([
      'actual',
      'actual',
      'forecast',
      'forecast',
      'forecast',
      'forecast',
    ]);
    expect(w.current).toMatchObject({ temp: fakeDay('2027-01-28').high - 1 });
  });

  it('shows past trips’ actual weather, and compares with the last trip', async () => {
    const mirage = (
      await owner.post<{ trip: Trip }>('/api/trips', {
        name: 'Mirage',
        startDate: '2026-01-28',
        endDate: '2026-01-31',
        offRamp: OFFRAMP,
        organizerIds: [ownerId],
      })
    ).body.trip;
    const past = (await mari.get<{ weather: WeatherReport }>(`/api/trips/${mirage.id}/weather`))
      .body.weather;
    // Once a trip is over, just its own days.
    expect(past.days.map((d) => d.date)).toEqual([
      '2026-01-28',
      '2026-01-29',
      '2026-01-30',
      '2026-01-31',
    ]);
    expect(past.days.every((d) => d.source === 'actual')).toBe(true);
    expect(past.days[0]!.hours.length).toBe(6);
    const w = (await weather(mari)).body.weather;
    expect(w.previousTrip).toMatchObject({ name: 'Mirage', startDate: '2026-01-28' });
    expect(w.previousTrip!.line).toMatch(/^highs \d+–\d+°, lows \d+–\d+°/);
  });

  it('keeps showing the last forecast when the weather service is down', async () => {
    t.clock.t = at(2027, 1, 20, 9);
    expect((await weather(mari)).body.weather.stale).toBe(false);
    t.clock.advance(2 * HOUR);
    t.fake.down.add('forecast');
    const w = (await weather(mari)).body.weather;
    expect(w.stale).toBe(true);
    expect(w.days[0]!.source).toBe('forecast');
    // Dates never loaded fall back to typical weather.
    await owner.patch(`/api/trips/${trip.id}`, { startDate: '2027-02-01', endDate: '2027-02-04' });
    const moved = (await weather(mari)).body.weather;
    expect(moved.stale).toBe(true);
    expect(moved.days.every((d) => d.source === 'typical')).toBe(true);
  });

  it('covers the drive out and the drive home, and sums up only the trip’s own days', async () => {
    const w = (await weather(mari)).body.weather;
    expect([w.from, w.to]).toEqual(['2027-01-26', '2027-01-31']);
    expect(w.days.map((d) => d.date)).toEqual([
      '2027-01-26',
      '2027-01-27',
      '2027-01-28',
      '2027-01-29',
      '2027-01-30',
      '2027-01-31',
    ]);
    const tripDays = ['01-27', '01-28', '01-29', '01-30'].flatMap(pastYears);
    expect(w.typical).toMatchObject({
      dayCount: 40,
      windyDays: tripDays.filter((d) => d.gust >= 30).length,
      rainDays: tripDays.filter((d) => d.rain >= 0.01).length,
      highRange: [
        Math.min(...tripDays.map((d) => d.high)),
        Math.max(...tripDays.map((d) => d.high)),
      ],
    });
    // Other dates aren't offered: a date range in the address changes nothing.
    expect((await weather(mari, '?from=2027-02-10&to=2027-02-12')).body.weather.from).toBe(
      '2027-01-26',
    );
    await owner.patch(`/api/trips/${trip.id}`, { offRamp: null });
    expect((await weather(mari)).status).toBe(409);
  });
});

describe('NWS warnings', () => {
  const home = (c: Client) => c.get<HomeData>('/api/home').then((r) => r.body);
  let mariId: string;
  beforeEach(async () => {
    mariId = (await mari.me())!.id;
    await mari.put(`/api/trips/${trip.id}/rsvp`, { status: 'going' });
  });

  it('are checked from two weeks before the trip, shown on Home and pushed to attendees', async () => {
    t.fake.alerts = [nwsAlert('urn:a1', 'Wind Advisory', { severity: 'Minor', now: t.clock.t })];
    await t.s.jobs.runNow('weather');
    expect(t.fake.count('nws')).toBe(0);
    expect((await home(mari)).alerts).toEqual([]);

    t.clock.t = at(2027, 1, 13, 9);
    t.fake.alerts = [nwsAlert('urn:a1', 'Wind Advisory', { severity: 'Minor', now: t.clock.t })];
    await t.s.jobs.runNow('weather');
    expect(t.fake.count('nws')).toBe(1);
    expect(t.fake.calls.find((c) => c.startsWith('nws'))).toBe(
      'nws /alerts/active?point=34.8461,-116.3209',
    );
    const h = await home(mari);
    expect(h.alerts.map((a) => a.event)).toEqual(['Wind Advisory']);
    expect(h.alerts[0]!.pushedAt).toBe(t.clock.t);
    expect(notes(mariId, 'weather_alert')).toBe(1);
    // The owner hasn't said they're going: they see the banner but get no push.
    expect((await home(owner)).alerts.length).toBe(1);
    expect(notes(ownerId, 'weather_alert')).toBe(0);
  });

  it('can be hidden by each person, and come back when upgraded', async () => {
    t.clock.t = at(2027, 1, 28, 9);
    const now = t.clock.t;
    t.fake.alerts = [nwsAlert('urn:a1', 'Wind Advisory', { severity: 'Minor', now })];
    await t.s.jobs.runNow('weather');
    expect((await mari.post('/api/alerts/urn:a1/hide')).status).toBe(200);
    let h = await home(mari);
    expect(h.alerts).toEqual([]);
    expect(h.hiddenAlerts.map((a) => a.id)).toEqual(['urn:a1']);
    expect((await home(owner)).alerts.length).toBe(1);

    // A routine update: still hidden, not pushed again.
    t.fake.alerts = [
      nwsAlert('urn:a2', 'Wind Advisory', { severity: 'Minor', references: ['urn:a1'], now }),
    ];
    await t.s.jobs.runNow('weather');
    h = await home(mari);
    expect(h.alerts).toEqual([]);
    expect(h.hiddenAlerts.map((a) => a.id)).toEqual(['urn:a2']);
    expect(notes(mariId, 'weather_alert')).toBe(1);

    // Upgraded to a warning: back on Home, and pushed.
    t.fake.alerts = [
      nwsAlert('urn:a3', 'High Wind Warning', { severity: 'Severe', references: ['urn:a2'], now }),
    ];
    await t.s.jobs.runNow('weather');
    h = await home(mari);
    expect(h.alerts.map((a) => a.event)).toEqual(['High Wind Warning']);
    expect(notes(mariId, 'weather_alert')).toBe(2);

    // Undo works on the whole chain.
    await mari.post('/api/alerts/urn:a3/hide');
    await mari.del('/api/alerts/urn:a3/hide');
    expect((await home(mari)).alerts.length).toBe(1);

    // Once the NWS stops listing it, it's gone.
    t.fake.alerts = [];
    await t.s.jobs.runNow('weather');
    expect((await home(mari)).alerts).toEqual([]);
  });
});

describe('map tiles', () => {
  it('come through the server, with links pointing back at it', async () => {
    const style = await mari.get('/api/map/style.json');
    expect(style.status).toBe(200);
    expect(style.text).toContain('"url":"https://desert.example.com/api/map/t/planet"');
    expect(style.text).not.toContain('openfreemap.org');
    const tilejson = await mari.get<{ tiles: string[] }>('/api/map/t/planet');
    expect(tilejson.body.tiles[0]).toBe(
      'https://desert.example.com/api/map/t/planet/20260101_000000_pt/{z}/{x}/{y}.pbf',
    );
    const tile = await mari.get('/api/map/t/planet/20260101_000000_pt/5/5/12.pbf');
    expect(tile.status).toBe(200);
    expect(tile.headers['content-type']).toBe('application/x-protobuf');
    expect(tile.headers['cache-control']).toBe('private, max-age=86400');
  });

  it('only pass on map files, and only for people signed in', async () => {
    expect((await mari.get('/api/map/t/admin/secrets')).status).toBe(404);
    expect((await mari.get('/api/map/t/planet/..%2F..%2Fetc')).status).toBe(404);
    expect((await new Client(t).get('/api/map/style.json')).status).toBe(401);
  });
});

describe('the job queue', () => {
  it('backs off a failing job without stopping the others', async () => {
    let ran = 0;
    t.s.jobs.register({
      name: 'flaky',
      everyMs: HOUR,
      run: () => {
        ran++;
        throw new Error('nope');
      },
    });
    await t.s.jobs.runDue();
    expect(ran).toBe(1);
    const row = t.s.jobs.status().find((j) => j.name === 'flaky')!;
    expect(row).toMatchObject({ failures: 1, last_error: 'nope', next_run_at: t.clock.t + 60_000 });
    expect(t.s.jobs.status().find((j) => j.name === 'maintenance')!.last_ok_at).toBe(t.clock.t);
  });

  it('nudges people who haven’t answered, and reminds those going, once each', async () => {
    const mariId = (await mari.me())!.id;
    await t.s.jobs.runNow('trip-reminders');
    expect(notes(mariId, 'rsvp_nudge')).toBe(0);
    t.clock.t = at(2027, 1, 8, 9); // 19 days out
    await t.s.jobs.runNow('trip-reminders');
    await t.s.jobs.runNow('trip-reminders');
    expect(notes(mariId, 'rsvp_nudge')).toBe(1);
    expect(notes(ownerId, 'rsvp_nudge')).toBe(1);
    await mari.put(`/api/trips/${trip.id}/rsvp`, { status: 'going' });
    t.clock.t = at(2027, 1, 21, 9); // 6 days out: the owner still hasn't answered
    await t.s.jobs.runNow('trip-reminders');
    expect(notes(mariId, 'rsvp_nudge')).toBe(1);
    expect(notes(ownerId, 'rsvp_nudge')).toBe(2);
    t.clock.t = at(2027, 1, 25, 9);
    await t.s.jobs.runNow('trip-reminders');
    await t.s.jobs.runNow('trip-reminders');
    expect(notes(mariId, 'trip_reminder')).toBe(1);
    expect(notes(ownerId, 'trip_reminder')).toBe(0);
  });
});
