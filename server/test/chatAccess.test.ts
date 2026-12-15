import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatBadge, ChatMessage, SearchResults, ThreadView, Trip } from '@dg/shared';
import { DAY, HOUR, MIN, type Client, type TestApp } from './helpers';
import { at, createTrip, joinAsGuest } from './moneyKit';
import { postSystem } from '../src/chat/posts';
import { chatState, connect, gang, messages, ok, post, say, texts, type Gang } from './chatKit';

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
    await createTrip(owner, [g.id.owner], {
      name: 'Spring Fling',
      startDate: '2027-04-10',
      endDate: '2027-04-12',
    });
    // Creating Spring Fling posted "Spring Fling is on…", which Jess can't see.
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
  it('keeps a deleted trip’s automatic posts hidden from guests who couldn’t see it', async () => {
    await rsvp(jess, 'going');
    t.clock.advance(MIN);
    const secret = await createTrip(owner, [g.id.owner], {
      name: 'Secret Spring Fling',
      startDate: '2027-04-10',
      endDate: '2027-04-12',
    });
    expect((await messages(jess)).messages).toEqual([]);
    expect((await owner.del(`/api/trips/${secret.id}`)).status).toBe(200);
    // Still hidden from Jess: in the chat, in search and in her unread count.
    expect((await messages(jess)).messages).toEqual([]);
    const found = await ok(jess.get<{ chat: unknown[] }>('/api/search?q=Secret&kind=chat'));
    expect(found.chat).toEqual([]);
    expect((await chatState(jess)).unread).toBe(0);
    // Members keep the history.
    const kept = (await messages(mari)).messages.map((m) => m.system);
    expect(kept).toEqual([expect.objectContaining({ type: 'trip_created' })]);
  });
  it('stops showing where people are to a guest once her window closes', async () => {
    await rsvp(jess, 'going');
    t.clock.t = at(2027, 2, 6, 23);
    const share = await say(mari, { location: { minutes: null, lat: 34.9, lon: -116.4 } });
    const live = await ok(jess.get<ChatBadge>('/api/chat/badge'));
    expect(live.live.map((l) => l.messageId)).toEqual([share.id]);
    const before = (await messages(jess)).messages[0]!;
    expect(before.location).toMatchObject({ active: true, lat: 34.9 });

    // The window ends; Mari keeps driving with the app open.
    t.clock.t = at(2027, 2, 7, 9);
    const app = await connect(t, jess);
    await ok(mari.put(`/api/chat/locations/${share.id}`, { lat: 34.5, lon: -116 }));
    await new Promise((done) => setTimeout(done, 20));
    expect(app.events.filter((e) => e.type === 'chat')).toEqual([]);
    app.close();
    expect((await ok(jess.get<ChatBadge>('/api/chat/badge'))).live).toEqual([]);
    const after = (await messages(jess)).messages[0]!;
    expect(after.location).toMatchObject({ active: true, lat: null, lon: null, accuracyM: null });
    // Members still see it.
    expect((await messages(owner)).messages.at(-1)!.location).toMatchObject({ lat: 34.5 });
  });
  it('opens a thread through the replies in her window, though it started before', async () => {
    const old = await say(mari, 'Old news');
    const oldReply = await say(mari, { text: 'Still old', threadId: old.id });
    const root = await say(mari, 'Firewood plan');
    await ok(mari.put(`/api/chat/messages/${root.id}/pin`));
    await ok(mari.put(`/api/chat/messages/${root.id}/title`, { title: 'Secret pre-window plan' }));
    t.clock.advance(HOUR);
    await rsvp(jess, 'going');
    t.clock.advance(MIN);
    const reply = await say(g.theo, { text: 'Bringing firewood logs', threadId: root.id });

    // Search finds the reply, and opening it works: the first message is only a stand-in.
    const found = await ok(jess.get<SearchResults>('/api/search?q=firewood&kind=chat'));
    expect(found.chat.map((r) => r.message.id)).toEqual([reply.id]);
    // The hidden root's shared title does not leak in search, thread view, or threads list.
    const secretHit = await ok(jess.get<SearchResults>('/api/search?q=Secret&kind=chat'));
    expect(secretHit.chat).toEqual([]);
    const list = await ok(
      jess.get<{ threads: Array<{ root: ChatMessage; rootHidden?: boolean }> }>(
        '/api/chat/threads',
      ),
    );
    expect(list.threads[0]).toMatchObject({ rootHidden: true });
    expect(list.threads[0]!.root.title).toBeNull();
    for (const id of [root.id, reply.id]) {
      const thread = await ok(jess.get<ThreadView>(`/api/chat/threads/${id}`));
      expect(thread.rootHidden).toBe(true);
      expect(thread.root).toMatchObject({
        id: root.id,
        author: null,
        text: '',
        title: null,
        reactions: [],
      });
      expect(thread.replies.map((r) => r.text)).toEqual(['Bringing firewood logs']);
    }
    // The first message itself stays out of reach (including renaming).
    expect((await jess.get(`/api/chat/messages?around=${root.id}`)).status).toBe(404);
    expect(
      (await jess.put(`/api/chat/messages/${root.id}/reactions`, { emoji: '👍', on: true })).status,
    ).toBe(404);
    expect(
      (await jess.put(`/api/chat/messages/${root.id}/title`, { title: 'Attempt' })).status,
    ).toBe(404);
    // She can reply in it, by the thread or by the reply.
    const mine = await say(jess, { text: 'I have an axe', threadId: root.id });
    expect(mine.threadId).toBe(root.id);
    expect((await say(jess, { text: 'And gloves', threadId: reply.id })).threadId).toBe(root.id);
    // Members see the whole thing, including the shared title.
    const full = await ok(mari.get<ThreadView>(`/api/chat/threads/${root.id}`));
    expect(full.rootHidden).toBeUndefined();
    expect(full.root.text).toBe('Firewood plan');
    expect(full.root.title).toBe('Secret pre-window plan');
    expect(full.replies).toHaveLength(3);

    // A thread with nothing in her window is still a 404, by either message.
    expect((await jess.get(`/api/chat/threads/${old.id}`)).status).toBe(404);
    expect((await jess.get(`/api/chat/threads/${oldReply.id}`)).status).toBe(404);
    expect((await post(jess, { text: 'Hi', threadId: old.id })).status).toBe(404);
  });

  it('lets active guests name visible pins/threads and keeps bookmark titles editable after window closes', async () => {
    await rsvp(jess, 'going');
    t.clock.t = at(2027, 2, 6, 20);
    const m = await say(mari, 'Meet at the off-ramp at 9');
    await ok(jess.put(`/api/chat/messages/${m.id}/pin`));
    const titled = await ok(
      jess.put<ChatMessage>(`/api/chat/messages/${m.id}/title`, { title: 'Meetup time' }),
    );
    expect(titled.title).toBe('Meetup time');
    await ok(jess.put(`/api/chat/messages/${m.id}/bookmark`));

    // After the window closes, she cannot edit shared titles, but can still name her own bookmark.
    t.clock.t = at(2027, 2, 7, 9);
    expect((await jess.put(`/api/chat/messages/${m.id}/title`, { title: 'New name' })).status).toBe(
      403,
    );
    const bm = await ok(
      jess.put<ChatMessage>(`/api/chat/messages/${m.id}/bookmark/title`, {
        title: 'My ride reminder',
      }),
    );
    expect(bm.bookmarkTitle).toBe('My ride reminder');
  });
  it('puts a custom guest chat end back to a week after when the trip moves past it', async () => {
    await rsvp(jess, 'going');
    await ok(owner.put(`/api/trips/${g.trip.id}/guest-chat`, { guestChatEnd: '2027-02-01' }));
    const live = await connect(t, jess);
    const moved = await ok(
      owner.patch<{ trip: Trip }>(`/api/trips/${g.trip.id}`, {
        startDate: '2027-03-10',
        endDate: '2027-03-13',
      }),
    );
    expect(moved.trip.guestChat).toMatchObject({ lastDay: '2027-03-20', custom: false });
    // Her app reloads the chat, and she can still post after the old end.
    expect(await live.next('chat')).toMatchObject({ type: 'chat' });
    live.close();
    t.clock.t = at(2027, 2, 10, 12);
    expect((await chatState(jess)).canPost).toBe(true);
    expect((await post(jess, 'Still here')).status).toBe(201);

    // A custom end still after the new start stays.
    await ok(owner.put(`/api/trips/${g.trip.id}/guest-chat`, { guestChatEnd: '2027-03-25' }));
    const again = await ok(
      owner.patch<{ trip: Trip }>(`/api/trips/${g.trip.id}`, {
        startDate: '2027-03-11',
        endDate: '2027-03-14',
      }),
    );
    expect(again.trip.guestChat).toMatchObject({ lastDay: '2027-03-25', custom: true });
  });
});
