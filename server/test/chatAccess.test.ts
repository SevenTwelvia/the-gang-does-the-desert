import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, Trip } from '@dg/shared';
import { DAY, MIN, type Client, type TestApp } from './helpers';
import { at, createTrip, joinAsGuest } from './moneyKit';
import { postSystem } from '../src/chat/posts';
import { chatState, gang, messages, ok, post, say, texts, type Gang } from './chatKit';

// Guest windows (requirements §3 and §12): a guest sees the chat from their RSVP going until a
// week after the trip (camp time), reads it afterwards but can't post, and sees automatic posts
// only about trips they can see.

let g: Gang;
let t: TestApp;
let owner: Client;
let mari: Client;
let jess: Client;
let jessId: string;

beforeEach(async () => {
  g = await gang();
  ({ t, owner, mari } = g);
  const guest = await joinAsGuest(t, owner, g.trip.id);
  jess = guest.client;
  jessId = guest.me.id;
});
afterEach(async () => {
  await t.close();
});

const rsvp = (c: Client, status: 'going' | 'not_going') =>
  ok(c.put<{ trip: Trip }>(`/api/trips/${g.trip.id}/rsvp`, { status }));

describe('guest windows', () => {
  it('shows nothing before the RSVP, then what was written from it on', async () => {
    await say(mari, 'Before Jess said yes');
    let st = await chatState(jess);
    expect(st).toMatchObject({ isGuest: true, canPost: false, guestWindows: [], unread: 0 });
    expect(texts(await messages(jess))).toEqual([]);
    expect((await post(jess, 'Hi all')).status).toBe(403);

    t.clock.advance(MIN);
    await rsvp(jess, 'going');
    t.clock.advance(MIN);
    const after = await say(mari, 'Welcome Jess!');
    st = await chatState(jess);
    expect(st.canPost).toBe(true);
    expect(st.unread).toBe(1);
    expect(st.guestWindows).toHaveLength(1);
    expect(st.guestWindows[0]).toMatchObject({
      tripId: g.trip.id,
      going: true,
      lastDay: '2027-02-06',
      // The end of Feb 6 in California (UTC−8).
      to: Date.UTC(2027, 1, 7, 8) - 1,
    });
    expect(texts(await messages(jess))).toEqual(['Welcome Jess!']);
    // Older messages are a 404 to them, even by id.
    const before = (await messages(owner)).messages[0]!;
    expect((await jess.get(`/api/chat/threads/${before.id}`)).status).toBe(404);
    expect(
      (await jess.put(`/api/chat/messages/${before.id}/reactions`, { emoji: '👍', on: true }))
        .status,
    ).toBe(404);
    expect((await jess.get(`/api/chat/threads/${after.id}`)).status).toBe(200);

    // Members see the banner and count the guest.
    const members = await chatState(mari);
    expect(members.guestCount).toBe(1);
    expect(members.guestWindows.map((w) => w.person.nickname)).toEqual(['Jess']);
    expect(members.memberCount).toBe(3);
  });

  it('keeps the window readable after it ends, without posting; admins move the end', async () => {
    await rsvp(jess, 'going');
    t.clock.advance(MIN);
    await say(jess, 'Can’t wait');
    t.clock.t = at(2027, 2, 6, 23);
    await say(mari, 'Last night of the window');
    t.clock.t = at(2027, 2, 7, 9);
    const late = await say(mari, 'After the window');
    expect(texts(await messages(jess))).toEqual(['Can’t wait', 'Last night of the window']);
    const st = await chatState(jess);
    expect(st.canPost).toBe(false);
    expect(st.guestWindows).toHaveLength(1);
    expect((await chatState(mari)).guestCount).toBe(0);
    expect((await post(jess, 'still here?')).status).toBe(403);
    const mine = (await messages(jess)).messages[0]!;
    expect((await jess.put(`/api/chat/messages/${mine.id}/pin`)).status).toBe(403);
    expect(
      (await jess.put(`/api/chat/messages/${mine.id}/reactions`, { emoji: '👍', on: true })).status,
    ).toBe(403);
    // Unsending their own still works; bookmarks are private, so they're fine too.
    expect((await jess.put(`/api/chat/messages/${mine.id}/bookmark`)).status).toBe(200);
    expect((await jess.del(`/api/chat/messages/${mine.id}`)).status).toBe(200);
    expect((await jess.get(`/api/chat/threads/${late.id}`)).status).toBe(404);

    // Only admins move it; a date before the trip starts is refused.
    expect(
      (await mari.put(`/api/trips/${g.trip.id}/guest-chat`, { guestChatEnd: '2027-02-10' })).status,
    ).toBe(403);
    expect(
      (await owner.put(`/api/trips/${g.trip.id}/guest-chat`, { guestChatEnd: '2027-01-20' }))
        .status,
    ).toBe(400);
    const moved = await ok(
      owner.put<{ trip: Trip }>(`/api/trips/${g.trip.id}/guest-chat`, {
        guestChatEnd: '2027-02-10',
      }),
    );
    expect(moved.trip.guestChat).toMatchObject({
      lastDay: '2027-02-10',
      custom: true,
      canEdit: true,
    });
    expect(moved.trip.guestChat!.guests[0]).toMatchObject({ going: true, lastDay: '2027-02-10' });
    expect(texts(await messages(jess))).toContain('After the window');
    expect((await chatState(jess)).canPost).toBe(true);
    const back = await ok(
      owner.put<{ trip: Trip }>(`/api/trips/${g.trip.id}/guest-chat`, { guestChatEnd: null }),
    );
    expect(back.trip.guestChat).toMatchObject({ lastDay: '2027-02-06', custom: false });
  });

  it('shows the window in Trip setup to members only, and restarts it on a new RSVP', async () => {
    const { trip } = await ok(mari.get<{ trip: Trip }>(`/api/trips/${g.trip.id}`));
    expect(trip.guestChat).toMatchObject({ lastDay: '2027-02-06', custom: false, canEdit: false });
    expect(trip.guestChat!.guests).toEqual([
      expect.objectContaining({
        going: false,
        from: 0,
        person: expect.objectContaining({ id: jessId }),
      }),
    ]);
    expect(
      (await ok(jess.get<{ trip: Trip }>(`/api/trips/${g.trip.id}`))).trip.guestChat,
    ).toBeNull();

    await rsvp(jess, 'going');
    const first = t.clock.now();
    t.clock.advance(DAY);
    await say(mari, 'Day two');
    await rsvp(jess, 'not_going');
    t.clock.advance(MIN);
    await say(mari, 'While Jess was out');
    expect(texts(await messages(jess))).toEqual([]);
    t.clock.advance(MIN);
    await rsvp(jess, 'going');
    const again = await ok(owner.get<{ trip: Trip }>(`/api/trips/${g.trip.id}`));
    expect(again.trip.guestChat!.guests[0]!.from).toBeGreaterThan(first);
    await say(mari, 'Welcome back');
    expect(texts(await messages(jess))).toEqual(['Welcome back']);
  });

  it('shows automatic posts about a trip only to guests who can see that trip', async () => {
    await rsvp(jess, 'going');
    t.clock.advance(MIN);
    const other = await createTrip(owner, [g.id.owner], {
      name: 'Spring Fling',
      startDate: '2027-04-10',
      endDate: '2027-04-12',
    });
    postSystem(
      t.s,
      {
        type: 'trip_created',
        tripId: other.id,
        tripName: 'Spring Fling',
        startDate: '2027-04-10',
        endDate: '2027-04-12',
      },
      other.id,
    );
    postSystem(
      t.s,
      {
        type: 'trip_starts_soon',
        tripId: g.trip.id,
        tripName: 'Golden Hour',
        startDate: '2027-01-27',
      },
      g.trip.id,
    );
    const seen = (await messages(jess)).messages as ChatMessage[];
    expect(seen.map((m) => m.system?.type)).toEqual(['trip_starts_soon']);
    expect((await messages(mari)).messages).toHaveLength(2);
    expect((await chatState(jess)).unread).toBe(1);
  });
});
