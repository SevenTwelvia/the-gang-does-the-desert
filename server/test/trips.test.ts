import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppNotification, HomeData, Trip, TripSetupData, TripSummary } from '@dg/shared';
import { MARISOL, addMember, makeApp, setupOwner, type Client, type TestApp } from './helpers';

// The clock starts on Tue, Jan 5, 2027, 10 AM in California.
const OFFRAMP = { name: 'Exit 42 · Old Mine Rd', lat: 34.8461, lon: -116.3209 };

let t: TestApp;
let owner: Client;
let ownerId: string;
let mari: Client;
let mariId: string;

beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t);
  ownerId = (await owner.me())!.id;
  const m = await addMember(t, owner, MARISOL);
  mari = m.client;
  mariId = m.me.id;
});
afterEach(async () => {
  await t.close();
});

async function createTrip(
  by: Client,
  body: Partial<{
    name: string;
    startDate: string;
    endDate: string;
    description: string;
    offRamp: typeof OFFRAMP;
  }> = {},
) {
  return by.post<{ trip: Trip }>('/api/trips', {
    name: 'Golden Hour',
    startDate: '2027-01-27',
    endDate: '2027-01-30',
    description: 'Same spot, more firewood.',
    offRamp: OFFRAMP,
    ...body,
  });
}

const home = (c: Client) => c.get<HomeData>('/api/home').then((r) => r.body);
const alerts = (c: Client) =>
  c
    .get<{ notifications: AppNotification[] }>('/api/notifications')
    .then((r) => r.body.notifications);

describe('creating trips', () => {
  it('starts with no trip; an admin creates one and members hear about it', async () => {
    expect(await home(mari)).toMatchObject({ mode: 'none', current: null, canCreateTrip: false });
    expect((await home(owner)).canCreateTrip).toBe(true);
    expect((await createTrip(mari)).status).toBe(403);

    const res = await createTrip(owner);
    expect(res.status).toBe(200);
    expect(res.body.trip).toMatchObject({
      name: 'Golden Hour',
      status: 'upcoming',
      offRamp: OFFRAMP,
      organizers: [],
      dayCount: 4,
      canEdit: true,
    });

    const setup = await owner.get<TripSetupData>(`/api/trips/${res.body.trip.id}/setup`);
    expect(setup.status).toBe(200);
    expect(setup.body.candidates).toEqual([]);
    expect(setup.body.trip.organizers).toEqual([]);

    const h = await home(mari);
    expect(h.mode).toBe('before');
    expect(h.current?.canEdit).toBe(false);
    expect(h.current?.organizers).toEqual([]);
    expect(h.current?.rsvp.noAnswer.map((p) => p.nickname)).toEqual(['Dustin', 'Marisol']);
    const types = (await alerts(mari)).map((n) => n.type);
    expect(types).toContain('trip_created');
    // The creator isn't told about their own trip.
    expect((await alerts(owner)).map((n) => n.type)).not.toContain('trip_created');
  });

  it('needs real dates, US off-ramp coordinates, and no overlap', async () => {
    expect((await createTrip(owner, { endDate: '2027-01-20' })).status).toBe(400);
    expect((await createTrip(owner, { startDate: '2027-02-30' })).status).toBe(400);
    expect(
      (await createTrip(owner, { offRamp: { name: 'Paris', lat: 48.85, lon: 2.35 } })).status,
    ).toBe(400);
    expect((await createTrip(owner)).status).toBe(200);
    const clash = await createTrip(owner, { startDate: '2027-01-30', endDate: '2027-02-02' });
    expect(clash.status).toBe(409);
    expect(clash.text).toContain('overlap Golden Hour');
  });

  it('supports planning multiple upcoming trips and hands off current once the first ends', async () => {
    await createTrip(owner);
    expect((await home(mari)).canCreateTrip).toBe(false);
    expect(
      (
        await createTrip(mari, {
          name: 'Blue Hour',
          startDate: '2028-01-26',
          endDate: '2028-01-29',
        })
      ).status,
    ).toBe(403);
    const next = await createTrip(owner, {
      name: 'Blue Hour',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    expect(next.status).toBe(200);

    // While both trips are upcoming, the soonest stays current and the later one is in upcoming.
    const both = await home(mari);
    expect(both.current?.name).toBe('Golden Hour');
    expect(both.upcoming.map((u: TripSummary) => u.name)).toEqual(['Blue Hour']);
    expect(both.past).toEqual([]);
    expect(both.canCreateTrip).toBe(false);

    // Once Golden Hour ends, Blue Hour becomes current and Golden Hour moves to past.
    t.clock.t = Date.UTC(2027, 0, 31, 9); // Jan 31, 2027, 1 AM at camp
    const afterFirst = await home(mari);
    expect(afterFirst.current?.name).toBe('Blue Hour');
    expect(afterFirst.upcoming).toEqual([]);
    expect(afterFirst.past.map((p: TripSummary) => p.name)).toEqual(['Golden Hour']);
    expect(afterFirst.canCreateTrip).toBe(false);
  });
});

describe('Home through a trip', () => {
  it('counts down, then shows today, then the recap until the next trip exists', async () => {
    const past = await createTrip(owner, {
      name: 'Mirage',
      startDate: '2026-01-28',
      endDate: '2026-01-31',
    });
    expect(past.body.trip.status).toBe('past');
    await createTrip(owner);
    let h = await home(mari);
    expect(h.mode).toBe('before');
    expect(h.past.map((p: TripSummary) => p.name)).toEqual(['Mirage']);

    t.clock.t = Date.UTC(2027, 0, 28, 20); // Thu, Jan 28, noon at camp: day 2 of 4
    h = await home(mari);
    expect(h.mode).toBe('during');
    expect(h.current).toMatchObject({ dayNumber: 2, dayCount: 4, status: 'during' });

    t.clock.t = Date.UTC(2027, 0, 31, 7); // Sat, Jan 30, 11 PM: still the last day at camp
    expect((await home(mari)).mode).toBe('during');
    t.clock.t = Date.UTC(2027, 0, 31, 9); // 1 AM: the trip is over
    h = await home(mari);
    expect(h.mode).toBe('after');
    expect(h.current?.name).toBe('Golden Hour');
  });
});

describe('editing a trip', () => {
  let trip: Trip;
  beforeEach(async () => {
    trip = (await createTrip(owner)).body.trip;
  });

  it('is for admins, logs every change, and tells attendees', async () => {
    expect((await mari.patch(`/api/trips/${trip.id}`, { name: 'Nope' })).status).toBe(403);
    expect((await mari.get(`/api/trips/${trip.id}/setup`)).status).toBe(403);
    await mari.put(`/api/trips/${trip.id}/rsvp`, { status: 'going' });

    const res = await owner.patch<{ trip: Trip }>(`/api/trips/${trip.id}`, {
      startDate: '2027-01-28',
      endDate: '2027-01-31',
      description: 'Same spot. Even more firewood.',
    });
    expect(res.status).toBe(200);
    expect(res.body.trip).toMatchObject({ startDate: '2027-01-28', endDate: '2027-01-31' });

    const setup = await owner.get<TripSetupData>(`/api/trips/${trip.id}/setup`);
    const changes = setup.body.edits[0]!.changes.map((c) => c.field);
    expect(changes).toEqual(['Dates', 'Description']);
    expect(setup.body.edits[0]!.changes[0]).toMatchObject({
      from: 'Wed, Jan 27 – Sat, Jan 30, 2027',
      to: 'Thu, Jan 28 – Sun, Jan 31, 2027',
    });
    expect(setup.body.edits.at(-1)!.changes[0]!.field).toBe('Trip');

    const changed = (await alerts(mari)).find((n) => n.type === 'trip_changed');
    expect(changed?.data).toMatchObject({ what: ['dates'] });
    // Once made an admin, Mari can edit it too.
    expect((await owner.put(`/api/admin/members/${mariId}/admin`, { isAdmin: true })).status).toBe(
      200,
    );
    expect((await mari.patch(`/api/trips/${trip.id}`, { name: 'Golden Hour II' })).status).toBe(
      200,
    );
  });

  it('keeps past trips editable, with changes logged', async () => {
    t.clock.t = Date.UTC(2027, 1, 10, 18);
    const res = await owner.patch<{ trip: Trip }>(`/api/trips/${trip.id}`, {
      description: 'The wind won.',
    });
    expect(res.status).toBe(200);
    const setup = await owner.get<TripSetupData>(`/api/trips/${trip.id}/setup`);
    expect(setup.body.edits[0]!.changes).toEqual([
      { field: 'Description', from: 'Same spot, more firewood.', to: 'The wind won.' },
    ]);
    // A past trip can't be deleted.
    expect((await owner.del(`/api/trips/${trip.id}`)).status).toBe(409);
  });

  it('deletes a trip that hasn’t started', async () => {
    expect((await mari.del(`/api/trips/${trip.id}`)).status).toBe(403);
    expect((await owner.del(`/api/trips/${trip.id}`)).status).toBe(200);
    expect((await home(mari)).mode).toBe('none');
  });
});

describe('RSVP', () => {
  it('is going or not going, until the trip ends; admins can fix answers', async () => {
    const { trip } = (await createTrip(owner)).body;
    const a = await mari.put<{ trip: Trip }>(`/api/trips/${trip.id}/rsvp`, { status: 'going' });
    expect(a.body.trip.rsvp.mine).toBe('going');
    await owner.put(`/api/trips/${trip.id}/rsvp`, { status: 'not_going' });
    const { rsvp } = (await home(mari)).current!;
    expect(rsvp.going.map((p) => p.nickname)).toEqual(['Marisol']);
    expect(rsvp.notGoing.map((p) => p.nickname)).toEqual(['Dustin']);
    expect(rsvp.noAnswer).toEqual([]);
    expect((await mari.put(`/api/trips/${trip.id}/rsvp`, { status: 'maybe' })).status).toBe(400);
    // Only admins answer for someone else.
    expect(
      (await mari.put(`/api/trips/${trip.id}/rsvp`, { status: 'going', userId: ownerId })).status,
    ).toBe(403);

    t.clock.t = Date.UTC(2027, 1, 2, 18);
    expect((await mari.put(`/api/trips/${trip.id}/rsvp`, { status: 'not_going' })).status).toBe(
      409,
    );
    const fixed = await owner.put<{ trip: Trip }>(`/api/trips/${trip.id}/rsvp`, {
      status: 'going',
      userId: ownerId,
    });
    expect(fixed.status).toBe(200);
    expect(fixed.body.trip.rsvp.going.map((p) => p.nickname)).toEqual(['Dustin', 'Marisol']);
  });
});

describe('cover photos', () => {
  // A tiny real JPEG (1×1 pixel).
  const JPEG = Buffer.from(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
    'base64',
  );

  it('are encrypted on disk and shown to members', async () => {
    const golden = (await createTrip(owner)).body.trip;
    const put = (c: Client, body: Buffer, type = 'image/jpeg', accent = '%23f5a623') =>
      t.app.inject({
        method: 'PUT',
        url: `/api/trips/${golden.id}/cover?accent=${accent}`,
        payload: body,
        headers: { ...c.headers(), 'content-type': type },
      });
    expect((await put(mari, JPEG)).statusCode).toBe(403);
    expect((await put(owner, Buffer.from('not an image'))).statusCode).toBe(400);
    expect((await put(owner, JPEG, 'image/jpeg', 'orange')).statusCode).toBe(400);
    const res = await put(owner, JPEG);
    expect(res.statusCode).toBe(200);
    const trip = (JSON.parse(res.body) as { trip: Trip }).trip;
    expect(trip.cover).toMatchObject({ adjusted: true });
    expect(trip.cover!.url).toMatch(/^\/api\/files\//);

    const got = await mari.get(trip.cover!.url);
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('image/jpeg');
    // What's on disk isn't the photo.
    const fileId = trip.cover!.url.split('/').pop()!;
    const onDisk = fs.readFileSync(
      path.join(t.config.dataDir, 'files', fileId.slice(0, 2), fileId),
    );
    expect(onDisk.includes(JPEG.subarray(0, 40))).toBe(false);
    expect(t.s.files.read(fileId)!.bytes.equals(JPEG)).toBe(true);

    // Replacing the cover removes the old file.
    const again = await put(owner, JPEG);
    expect(again.statusCode).toBe(200);
    expect(t.s.files.read(fileId)).toBeNull();
  });
});
