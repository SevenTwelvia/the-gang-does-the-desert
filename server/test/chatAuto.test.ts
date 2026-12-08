import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@dg/shared';
import { postSystem, systemPostText } from '../src/chat/posts';
import { messages, ok, type Gang } from './chatKit';
import { MIN, type Client, type TestApp } from './helpers';
import { act, at, createTrip, gang, going, joinAsGuest, newPool, paid } from './moneyKit';

// Automatic chat posts: only a new trip, nickname changes (and the ceremony starting, in
// prizesCeremony.test.ts) still reach the chat. Money, trip edits, "starts soon" and the
// countdown send their own alerts and stay out of the chat. Also who sees trip posts.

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

describe('posts that stay out of the chat', () => {
  it('posts nothing for trip edits, money, the countdown or "starts soon"', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    await ok(owner.patch(`/api/trips/${g.trip.id}`, { name: 'Golden Hour II' }));
    const pool = await newPool(owner, { payBy: '2027-01-20' });
    const pledge = await newPool(owner, { name: 'Tarp', mode: 'pledge', goalCents: 5000 });
    await act(mari.put(`/api/pools/${pledge.id}/pledge`, { cents: 2000 }));
    await act(owner.post(`/api/pools/${pledge.id}/bought`, {}));
    await act(owner.post(`/api/pools/${pool.id}/collector`, { userId: g.id.mari }));
    const mine = await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 2000 });
    await ok(owner.post(`/api/payments/${mine.id}/confirm`));
    for (const day of [13, 15, 20, 24, 25, 26]) {
      t.clock.t = at(2027, 1, day, 7);
      await reminders();
    }
    expect(await types()).toEqual(['trip_created']);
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
    postSystem(
      t.s,
      {
        type: 'trip_changed',
        tripId: g.trip.id,
        tripName: 'Golden Hour',
        fields: ['name'],
        byId: g.id.owner,
      },
      g.trip.id,
    );
    await createTrip(owner, [g.id.owner], {
      name: 'Next Year',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    expect(await types(owner)).toEqual(['trip_created', 'trip_changed', 'trip_created']);
    expect(await types(jess)).toEqual(['trip_changed']);
  });
});
