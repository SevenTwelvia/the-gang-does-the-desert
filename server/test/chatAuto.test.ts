import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, SystemPost } from '@dg/shared';
import { systemPostText } from '../src/chat/posts';
import { messages, ok, type Gang } from './chatKit';
import { HOUR, MIN, type Client, type TestApp } from './helpers';
import { act, at, createTrip, gang, going, joinAsGuest, newPool, paid } from './moneyKit';

// Automatic chat posts (requirements §8): nickname changes, money (new pools, bought, hand-offs,
// confirmed payments, and not the rest), trips (new, changed, starting soon) and the countdown
// at 6 AM camp time, and who sees trip posts.

let g: Gang;
let t: TestApp;
let owner: Client;
let mari: Client;
let theo: Client;

beforeEach(async () => {
  g = await gang();
  ({ t, owner, mari, theo } = g);
});
afterEach(async () => {
  await t.close();
});

/** Automatic posts someone sees, oldest first. */
async function posts(c: Client = owner): Promise<ChatMessage[]> {
  return (await messages(c, 'limit=100')).messages.filter((m) => m.kind === 'system');
}
const types = async (c: Client = owner) => (await posts(c)).map((m) => m.system!.type);
/** The newest post's sentence, as `viewer` reads it. */
async function lastSentence(c: Client = owner, viewerId: string | null = null): Promise<string> {
  const all = await posts(c);
  return systemPostText(all.at(-1)!.system!, viewerId);
}
const reminders = () => t.s.jobs.runNow('trip-reminders');

describe('trip posts', () => {
  it('posts a new trip, and not one already over', async () => {
    const all = await posts();
    expect(all.map((m) => m.system)).toEqual([
      {
        type: 'trip_created',
        tripId: g.trip.id,
        tripName: 'Golden Hour',
        startDate: '2027-01-27',
        endDate: '2027-01-30',
      },
    ]);
    expect(await lastSentence()).toBe('2027 · Golden Hour is on: Jan 27 – 30. RSVP on Home');
    // Everyone sees it, and it counts as unread (but isn't pushed).
    expect((await types(mari)).length).toBe(1);
    expect(t.pushes.filter((p) => p.message.tag === 'chat')).toEqual([]);

    await createTrip(owner, [g.id.owner], {
      name: 'Back Then',
      startDate: '2026-01-10',
      endDate: '2026-01-12',
    });
    expect(await types()).toEqual(['trip_created']);
  });

  it('posts changes to the name, dates and off-ramp, and nothing else', async () => {
    const edit = (body: Record<string, unknown>) =>
      ok(owner.patch(`/api/trips/${g.trip.id}`, body));
    await edit({ description: 'Bring layers' });
    expect(await types()).toEqual(['trip_created']);
    await edit({ name: 'Golden Hour II', startDate: '2027-01-28', endDate: '2027-01-31' });
    expect((await posts()).at(-1)!.system).toEqual({
      type: 'trip_changed',
      tripId: g.trip.id,
      tripName: 'Golden Hour II',
      fields: ['name', 'dates'],
      by: expect.objectContaining({ id: g.id.owner, nickname: 'Dustin' }),
    });
    expect(await lastSentence()).toBe('Dustin changed the name and dates for Golden Hour II');
    await edit({ offRamp: { name: 'Exit 50', lat: 34.9, lon: -116.4 } });
    expect((await posts()).at(-1)!.system).toMatchObject({ fields: ['offRamp'] });
    expect(await types()).toEqual(['trip_created', 'trip_changed', 'trip_changed']);
  });
});

describe('nickname posts', () => {
  it('posts each change with who made it', async () => {
    await ok(mari.put(`/api/people/${g.id.theo}/nickname`, { nickname: 'Smokey' }));
    expect((await posts()).at(-1)!.system).toMatchObject({
      type: 'nickname',
      person: { id: g.id.theo, nickname: 'Smokey' },
      by: { id: g.id.mari },
      oldNickname: 'Theo',
      newNickname: 'Smokey',
    });
    expect(await lastSentence()).toBe('Marisol changed Theo’s nickname to Smokey');
    // Theo, still signing up, picks a nickname: a first one, not a change, so nothing's posted.
    await ok(theo.put(`/api/people/${g.id.theo}/nickname`, { nickname: 'Smoke' }));
    expect(await types()).toEqual(['trip_created', 'nickname']);
    g.t.db.prepare("UPDATE users SET onboarding_step = 'done' WHERE id = ?").run(g.id.theo);
    await ok(theo.put(`/api/people/${g.id.theo}/nickname`, { nickname: 'Smokey the Bear' }));
    expect(await lastSentence()).toBe('Smoke changed their nickname to Smokey the Bear');
    // The same name again isn't a change.
    await ok(theo.put(`/api/people/${g.id.theo}/nickname`, { nickname: 'Smokey the Bear' }));
    expect(await types()).toEqual(['trip_created', 'nickname', 'nickname']);
  });
});

describe('money posts', () => {
  beforeEach(async () => {
    await going(t, g.trip.id, owner, mari, theo);
  });

  it('posts a new pool with its share and pay-by date, unless told not to', async () => {
    const p = await newPool(owner, { payBy: '2027-01-20' });
    expect((await posts()).at(-1)!.system).toMatchObject({
      type: 'pool_created',
      tripId: g.trip.id,
      poolId: p.id,
      poolName: 'Firewood',
      by: { id: g.id.owner },
      collector: { id: g.id.owner },
      mode: 'even',
      bought: false,
      goalCents: 9000,
      eachCents: 3000,
      payBy: '2027-01-20',
    });
    expect(await lastSentence()).toBe('Dustin started Firewood · $30 each · pay by Wed, Jan 20');

    // $100 among three: the share most people pay.
    await newPool(mari, { name: 'Ice', goalCents: 10_000 });
    expect((await posts()).at(-1)!.system).toMatchObject({ poolName: 'Ice', eachCents: 3333 });

    await newPool(owner, { name: 'Quiet one', postInChat: false });
    await newPool(owner, { name: 'Camp kitchen run', bought: true, goalCents: 18_640 });
    expect(await lastSentence()).toBe('Dustin added Camp kitchen run (already bought, $186.40)');
    await newPool(owner, { name: 'Tarp', mode: 'pledge', goalCents: 5000 });
    expect((await posts()).at(-1)!.system).toMatchObject({ mode: 'pledge', eachCents: null });
    expect(await types()).toEqual([
      'trip_created',
      'pool_created',
      'pool_created',
      'pool_created',
      'pool_created',
    ]);
  });

  it('posts a pool bought and a hand-off, but not pledges, opt-ins, edits or deletes', async () => {
    const pledge = await newPool(owner, { name: 'Tarp', mode: 'pledge', goalCents: 5000 });
    const optin = await newPool(owner, { name: 'Kayaks', mode: 'optin', goalCents: 6000 });
    const count = (await posts()).length;
    await act(mari.put(`/api/pools/${pledge.id}/pledge`, { cents: 2000 }));
    await act(theo.put(`/api/pools/${optin.id}/optin`, { in: true }));
    await act(owner.patch(`/api/pools/${pledge.id}`, { name: 'Big tarp' }));
    expect((await posts()).length).toBe(count);

    // A pledge pool is bought for what was pledged.
    await act(owner.post(`/api/pools/${pledge.id}/bought`, {}));
    expect((await posts()).at(-1)!.system).toMatchObject({
      type: 'pool_bought',
      poolId: pledge.id,
      poolName: 'Big tarp',
      by: { id: g.id.owner },
      finalCents: 2000,
    });
    expect(await lastSentence()).toBe('Dustin bought Big tarp for $20');
    // Marking it bought again changes nothing, so it isn't news.
    await act(owner.post(`/api/pools/${pledge.id}/bought`, {}));

    await act(owner.post(`/api/pools/${optin.id}/collector`, { userId: g.id.mari }));
    expect((await posts()).at(-1)!.system).toMatchObject({
      type: 'collector_changed',
      poolName: 'Kayaks',
      by: { id: g.id.owner },
      collector: { id: g.id.mari },
    });
    expect(await lastSentence()).toBe('Dustin handed collecting for Kayaks to Marisol');

    expect((await owner.del(`/api/pools/${optin.id}`)).status).toBe(200);
    expect(await types()).toEqual([
      'trip_created',
      'pool_created',
      'pool_created',
      'pool_bought',
      'collector_changed',
    ]);
  });

  it('posts a confirmed payment once, and not "Didn’t get it", undo or forgiving', async () => {
    const p = await newPool(owner);
    const count = (await posts()).length;
    const mine = await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    const theirs = await paid(mari, {
      tripId: g.trip.id,
      to: g.id.owner,
      cents: 1000,
      forUserId: g.id.theo,
    });
    // Sending isn't confirming.
    expect((await posts()).length).toBe(count);
    await ok(owner.post(`/api/payments/${theirs.id}/dispute`));
    expect((await posts()).length).toBe(count);

    await ok(owner.post(`/api/payments/${mine.id}/confirm`));
    expect((await posts()).at(-1)!.system).toMatchObject({
      type: 'payment_confirmed',
      tripId: g.trip.id,
      recipient: { id: g.id.owner },
      payer: { id: g.id.mari },
      forPerson: null,
      kind: 'pay',
      cents: 3000,
    });
    expect(await lastSentence(mari, g.id.mari)).toBe('Dustin confirmed your $30 payment');
    expect(await lastSentence(theo, g.id.theo)).toBe('Dustin confirmed Marisol’s $30 payment');

    // Undo and Got it again: still the one post.
    await ok(owner.post(`/api/payments/${mine.id}/undo`));
    await ok(owner.post(`/api/payments/${mine.id}/confirm`));
    await act(owner.post(`/api/pools/${p.id}/forgive`, { userId: g.id.theo, cents: 500 }));
    expect((await posts()).length).toBe(count + 1);

    // Paid for someone else.
    await ok(owner.post(`/api/payments/${theirs.id}/undo`));
    await ok(owner.post(`/api/payments/${theirs.id}/confirm`));
    expect((await posts()).at(-1)!.system).toMatchObject({
      payer: { id: g.id.mari },
      forPerson: { id: g.id.theo },
      cents: 1000,
    });
    expect(await lastSentence(theo, g.id.theo)).toBe(
      'Dustin confirmed Marisol’s $10 payment for you',
    );
  });

  it('never fails the change when posting fails', async () => {
    t.db.exec('DROP TABLE chat_search');
    const p = await newPool(owner, { name: 'Still works' });
    expect(p.name).toBe('Still works');
    await ok(mari.put(`/api/people/${g.id.theo}/nickname`, { nickname: 'Still Theo' }));
  });
});

describe('the countdown', () => {
  const countdowns = async (c: Client = owner) =>
    (await posts(c))
      .map((m) => m.system!)
      .filter((p): p is Extract<SystemPost, { type: 'countdown' }> => p.type === 'countdown');

  it('posts at 6 AM camp time 14, 7, 3 and 1 days before, once each', async () => {
    // Golden Hour: Wed, Jan 27 – Sat, Jan 30. Two weeks before is Wed, Jan 13.
    t.clock.t = at(2027, 1, 13, 5) + 59 * MIN;
    await reminders();
    expect(await countdowns()).toEqual([]);
    t.clock.advance(MIN);
    await reminders();
    t.clock.advance(HOUR);
    await reminders();
    expect(await countdowns()).toEqual([
      {
        type: 'countdown',
        tripId: g.trip.id,
        tripName: 'Golden Hour',
        daysToGo: 14,
        forecastCoversTrip: false,
        tripDays: 4,
      },
    ]);
    expect(await lastSentence()).toBe('14 days to go');

    // A day that isn't a countdown day posts nothing.
    t.clock.t = at(2027, 1, 14, 9);
    await reminders();
    expect((await countdowns()).length).toBe(1);

    // A server that was off at 6 AM posts when it's back, the same day.
    t.clock.t = at(2027, 1, 20, 22);
    await reminders();
    t.clock.t = at(2027, 1, 24, 6);
    await reminders();
    t.clock.t = at(2027, 1, 26, 7);
    await reminders();
    // The day it starts: nothing.
    t.clock.t = at(2027, 1, 27, 7);
    await reminders();
    expect((await countdowns()).map((c) => [c.daysToGo, c.forecastCoversTrip])).toEqual([
      [14, false],
      [7, true],
      [3, true],
      [1, true],
    ]);
    expect(systemPostText((await countdowns()).at(-1)!)).toBe(
      '1 day to go. The forecast now covers all 4 days',
    );
  });

  it('says so the first morning the forecast covers the whole trip', async () => {
    // The forecast reaches 15 days past today: Fri, Jan 15 is the first day it reaches Jan 30.
    t.clock.t = at(2027, 1, 14, 6);
    await reminders();
    expect(await countdowns()).toEqual([]);
    t.clock.t = at(2027, 1, 15, 6);
    await reminders();
    expect(await countdowns()).toEqual([
      expect.objectContaining({ daysToGo: 12, forecastCoversTrip: true, tripDays: 4 }),
    ]);
    expect(await lastSentence()).toBe('12 days to go. The forecast now covers all 4 days');
    t.clock.t = at(2027, 1, 16, 6);
    await reminders();
    expect((await countdowns()).length).toBe(1);
  });

  it('counts down again when the dates move', async () => {
    t.clock.t = at(2027, 1, 20, 6);
    await reminders();
    expect((await countdowns()).map((c) => c.daysToGo)).toEqual([7]);
    await ok(
      owner.patch(`/api/trips/${g.trip.id}`, { startDate: '2027-01-28', endDate: '2027-01-31' }),
    );
    // Later the same day: today is no countdown day for the new dates.
    t.clock.advance(HOUR);
    await reminders();
    t.clock.t = at(2027, 1, 21, 6);
    await reminders();
    expect((await countdowns()).map((c) => c.daysToGo)).toEqual([7, 7]);
  });

  it('posts "starts soon" once, two days before', async () => {
    t.clock.t = at(2027, 1, 25, 1);
    await reminders();
    t.clock.advance(HOUR);
    await reminders();
    const soon = (await posts()).filter((m) => m.system!.type === 'trip_starts_soon');
    expect(soon.map((m) => m.system)).toEqual([
      {
        type: 'trip_starts_soon',
        tripId: g.trip.id,
        tripName: 'Golden Hour',
        startDate: '2027-01-27',
      },
    ]);
    t.clock.t = at(2027, 1, 26, 9);
    await reminders();
    expect((await posts()).filter((m) => m.system!.type === 'trip_starts_soon').length).toBe(1);
  });
});

describe('who sees trip posts', () => {
  it('shows a guest posts about their trip in their window, never about other trips', async () => {
    const jess = (await joinAsGuest(t, owner, g.trip.id)).client;
    // Before Jess is going, Jess sees nothing.
    expect(await types(jess)).toEqual([]);
    t.clock.advance(MIN);
    await ok(jess.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'going' }));
    t.clock.advance(MIN);
    await ok(owner.patch(`/api/trips/${g.trip.id}`, { name: 'Golden Hour Plus' }));
    await createTrip(owner, [g.id.owner], {
      name: 'Next Year',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    await ok(mari.put(`/api/people/${g.id.theo}/nickname`, { nickname: 'Smokey' }));
    expect(await types(owner)).toEqual([
      'trip_created',
      'trip_changed',
      'trip_created',
      'nickname',
    ]);
    expect(await types(jess)).toEqual(['trip_changed', 'nickname']);
  });
});
