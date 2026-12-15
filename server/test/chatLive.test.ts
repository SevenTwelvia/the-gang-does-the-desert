import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { Trip } from '@dg/shared';
import { HOUR, MIN, type Client, type TestApp } from './helpers';
import { joinAsGuest, settle, subscribePush } from './moneyKit';
import { postSystem } from '../src/chat/posts';
import { chatState, connect, gang, ok, say, type Gang } from './chatKit';

// Pushes for chat messages (requirements §8 and §12) and the live channel: change events,
// typing, read points and "the chat is on screen".

let g: Gang;
let t: TestApp;
let owner: Client;
let mari: Client;
let theo: Client;
const ends: Record<string, string> = {};

beforeEach(async () => {
  g = await gang();
  ({ t, owner, mari, theo } = g);
  ends.owner = await subscribePush(owner);
  ends.mari = await subscribePush(mari);
  ends.theo = await subscribePush(theo);
});
afterEach(async () => {
  await t.close();
});

/** Who got pushes since the last call, by name, with what they said. */
function pushed(): Record<string, { title: string; body: string; url?: string; tag?: string }> {
  const out: Record<string, { title: string; body: string; url?: string; tag?: string }> = {};
  for (const p of t.pushes) {
    const who = Object.entries(ends).find(([, e]) => e === p.endpoint)?.[0] ?? p.endpoint;
    out[who] = p.message;
  }
  t.pushes.length = 0;
  return out;
}

describe('chat pushes', () => {
  it('pushes new messages to everyone but the writer, with the text or what was sent', async () => {
    const m = await say(mari, 'Ice run at *4*? ||secret||');
    await settle();
    const got = pushed();
    expect(Object.keys(got).sort()).toEqual(['owner', 'theo']);
    expect(got.theo).toMatchObject({
      title: 'Marisol',
      body: 'Ice run at 4? ▒▒▒',
      url: `/chat?m=${m.id}`,
      tag: 'chat',
    });
    await say(theo, { poll: { question: 'Ice?', options: ['Yes', 'No'] } });
    await settle();
    expect(pushed().mari!.body).toBe('Poll: Ice?');
    // Edits, reactions, pins and votes notify nobody.
    await ok(mari.patch(`/api/chat/messages/${m.id}`, { text: 'Ice run at 5?' }));
    await ok(theo.put(`/api/chat/messages/${m.id}/reactions`, { emoji: '👍', on: true }));
    await ok(theo.put(`/api/chat/messages/${m.id}/pin`));
    // Automatic posts don't push either.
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
    await settle();
    expect(pushed()).toEqual({});
  });

  it('respects mutes, mentions-only and the Chat switch, but @mentions get through', async () => {
    await ok(theo.put('/api/chat/mute', { until: t.clock.now() + HOUR, mentionsOnly: false }));
    await ok(owner.put('/api/chat/mute', { until: null, mentionsOnly: true }));
    await say(mari, 'Anyone up?');
    await settle();
    expect(pushed()).toEqual({});

    await say(mari, { text: 'Hey @Theo', mentions: [g.id.theo] });
    await settle();
    let got = pushed();
    expect(Object.keys(got)).toEqual(['theo']);
    expect(got.theo!.title).toBe('Marisol mentioned you');

    await say(mari, 'Dinner @everyone');
    await settle();
    expect(Object.keys(pushed()).sort()).toEqual(['owner', 'theo']);

    // Turning Chat off in Settings works like a mute.
    await ok(theo.put('/api/chat/mute', { until: null, mentionsOnly: false }));
    await ok(theo.patch('/api/me', { notify: { chat: false } }));
    await say(owner, 'Morning');
    await settle();
    got = pushed();
    expect(Object.keys(got)).toEqual(['mari']);

    // The mute ends by itself.
    await ok(theo.patch('/api/me', { notify: { chat: true } }));
    await ok(theo.put('/api/chat/mute', { until: t.clock.now() + HOUR, mentionsOnly: false }));
    t.clock.advance(2 * HOUR);
    await say(owner, 'Later');
    await settle();
    expect(Object.keys(pushed()).sort()).toEqual(['mari', 'theo']);
  });

  it('sends thread replies only to the thread’s people', async () => {
    const root = await say(mari, 'Firewood plan');
    await settle();
    pushed();
    await say(theo, { text: 'I’ll bring some', threadId: root.id });
    await settle();
    expect(Object.keys(pushed())).toEqual(['mari']);
    await say(mari, { text: 'Thanks', threadId: root.id });
    await settle();
    expect(Object.keys(pushed())).toEqual(['theo']);
    await say(theo, { text: 'Everyone see this', threadId: root.id, alsoInChat: true });
    await settle();
    expect(Object.keys(pushed()).sort()).toEqual(['mari', 'owner']);
  });

  it('opens a thread-only reply in its thread, and @mentions reach people outside the thread', async () => {
    const root = await say(mari, 'Firewood plan');
    await settle();
    pushed();
    const reply = await say(theo, { text: 'I’ll bring some', threadId: root.id });
    await settle();
    expect(pushed().mari!.url).toBe(`/chat/thread/${root.id}?m=${reply.id}`);
    // Dustin hasn't written in the thread, but he's mentioned by name.
    const ask = await say(mari, {
      text: 'Hey @Dustin can you bring the axe?',
      threadId: root.id,
      mentions: [g.id.owner],
    });
    await settle();
    const got = pushed();
    expect(Object.keys(got).sort()).toEqual(['owner', 'theo']);
    expect(got.owner).toMatchObject({
      title: 'Marisol mentioned you',
      url: `/chat/thread/${root.id}?m=${ask.id}`,
    });
    // @everyone in a thread-only reply stays with the thread (Dustin still hasn't written in it).
    await say(theo, { text: '@everyone look', threadId: root.id });
    await settle();
    expect(Object.keys(pushed())).toEqual(['mari']);
    // Messages in the chat open there.
    const plain = await say(theo, 'Back in the chat');
    await settle();
    expect(pushed().mari!.url).toBe(`/chat?m=${plain.id}`);
  });

  it('skips people with the chat on screen, and guests outside their window', async () => {
    const live = await connect(t, theo);
    await live.next('hello');
    live.send({ type: 'viewing', chat: true });
    live.send('not json');
    live.send({ type: 'bogus' });
    await settle();
    await say(mari, 'Theo is looking');
    await settle();
    expect(Object.keys(pushed())).toEqual(['owner']);
    live.send({ type: 'viewing', chat: false });
    await settle();
    await say(mari, 'Now he isn’t');
    await settle();
    expect(Object.keys(pushed()).sort()).toEqual(['owner', 'theo']);
    live.close();

    const jess = await joinAsGuest(t, owner, g.trip.id);
    ends.jess = await subscribePush(jess.client);
    await say(mari, 'Before Jess is going');
    await settle();
    expect(pushed().jess).toBeUndefined();
    await ok(jess.client.put<{ trip: Trip }>(`/api/trips/${g.trip.id}/rsvp`, { status: 'going' }));
    t.clock.advance(MIN);
    await say(mari, 'Jess is in');
    await settle();
    expect(pushed().jess).toBeDefined();
  });
});

describe('the live channel', () => {
  it('sends a chat event per change to people who can see it', async () => {
    const live = await connect(t, theo);
    await live.next('hello');
    const m = await say(mari, 'hello');
    const e = await live.next('chat');
    expect(e.rev).toBe((await chatState(theo)).rev);
    await ok(mari.put(`/api/chat/messages/${m.id}/bookmark`));
    await ok(theo.put(`/api/chat/messages/${m.id}/reactions`, { emoji: '🔥', on: true }));
    const next = await live.next('chat');
    // Marisol's bookmark went to her apps only.
    expect(next.rev).toBe((e.rev as number) + 2);

    const jess = await joinAsGuest(t, owner, g.trip.id);
    const guestLive = await connect(t, jess.client);
    await guestLive.next('hello');
    await say(mari, 'Jess can’t see this');
    await live.next('chat');
    await new Promise((r) => setTimeout(r, 50));
    expect(guestLive.events.filter((x) => x.type === 'chat')).toEqual([]);
    live.close();
    guestLive.close();
  });

  it('relays typing to others (once per 2 seconds) and read points', async () => {
    const a = await connect(t, mari);
    const b = await connect(t, theo);
    await a.next('hello');
    await b.next('hello');
    a.send({ type: 'typing', threadId: null });
    expect(await b.next('typing')).toEqual({
      type: 'typing',
      userId: g.id.mari,
      nickname: 'Marisol',
      threadId: null,
    });
    a.send({ type: 'typing', threadId: null });
    await new Promise((r) => setTimeout(r, 50));
    expect(b.events.filter((x) => x.type === 'typing')).toHaveLength(1);
    expect(a.events.filter((x) => x.type === 'typing')).toHaveLength(0);

    // Typing in a thread names the thread's first message, even from a reply.
    const root = await say(theo, 'Thread');
    const reply = await say(theo, { text: 'reply', threadId: root.id });
    t.clock.advance(3000);
    a.send({ type: 'typing', threadId: reply.id });
    expect(await b.next('typing')).toMatchObject({ threadId: root.id });

    await ok(mari.post('/api/chat/read', { seq: reply.seq }));
    expect(await b.next('chat-read')).toEqual({
      type: 'chat-read',
      userId: g.id.mari,
      seq: reply.seq,
    });
    a.close();
    b.close();
  });

  it('sends read points only to people who can see that place in the chat', async () => {
    // Jess is a guest who isn't going: she has no window.
    const jess = await joinAsGuest(t, owner, g.trip.id);
    const guestLive = await connect(t, jess.client);
    const b = await connect(t, theo);
    await guestLive.next('hello');
    await b.next('hello');
    const m = await say(owner, 'Members only');
    await ok(mari.post('/api/chat/read', { seq: m.seq }));
    expect(await b.next('chat-read')).toMatchObject({ userId: g.id.mari, seq: m.seq });
    await new Promise((r) => setTimeout(r, 50));
    expect(guestLive.events.filter((x) => x.type === 'chat-read')).toEqual([]);
    // And her own read point can't go past what she can see.
    expect(await ok(jess.client.post('/api/chat/read', { seq: 10_000 }))).toMatchObject({
      lastReadSeq: 0,
    });
    guestLive.close();
    b.close();
  });

  it('tracks online members across multiple connections without echoing to self', async () => {
    const base = await t.app.listen({ port: 0, host: '127.0.0.1' });
    const openReal = (c: Client) =>
      new Promise<{
        ws: WebSocket;
        events: Record<string, unknown>[];
        next: (type?: string) => Promise<Record<string, unknown>>;
        close: () => void;
      }>((resolve, reject) => {
        const events: Record<string, unknown>[] = [];
        let seen = 0;
        const ws = new WebSocket(`${base.replace('http', 'ws')}/api/live`, {
          headers: c.headers(),
        });
        ws.on('message', (data: Buffer) => {
          events.push(JSON.parse(data.toString()) as Record<string, unknown>);
        });
        ws.once('error', reject);
        ws.once('open', () => {
          const next = async (type?: string) => {
            for (let i = 0; i < 100; i++) {
              while (seen < events.length) {
                const e = events[seen++]!;
                if (!type || e.type === type) return e;
              }
              await new Promise((r) => setTimeout(r, 10));
            }
            throw new Error(`no ${type ?? ''} event came`);
          };
          resolve({ ws, events, next, close: () => ws.close(1000) });
        });
      });

    const a1 = await openReal(mari);
    const helloA1 = await a1.next('hello');
    expect(helloA1.online).toEqual([g.id.mari]);
    expect(a1.events.filter((e) => e.type === 'presence')).toEqual([]);

    const b = await openReal(theo);
    const helloB = await b.next('hello');
    expect((helloB.online as string[]).sort()).toEqual([g.id.mari, g.id.theo].sort());
    expect(await a1.next('presence')).toEqual({
      type: 'presence',
      userId: g.id.theo,
      online: true,
    });
    // Opening a second connection for Marisol doesn't send a duplicate online event.
    const a2 = await openReal(mari);
    await a2.next('hello');
    await settle();
    expect(b.events.filter((e) => e.type === 'presence')).toEqual([]);

    // GET /api/chat and GET /api/chat/members include visible online user IDs.
    const state = await chatState(theo);
    expect([...(state.online ?? [])].sort()).toEqual([g.id.mari, g.id.theo].sort());
    const members = await ok<{ online: string[] }>(theo.get('/api/chat/members'));
    expect([...members.online].sort()).toEqual([g.id.mari, g.id.theo].sort());

    // Closing one of Marisol's two connections keeps her online.
    a1.close();
    await settle();
    expect(b.events.filter((e) => e.type === 'presence')).toEqual([]);

    // Closing her last connection marks her offline.
    a2.close();
    expect(await b.next('presence')).toEqual({
      type: 'presence',
      userId: g.id.mari,
      online: false,
    });
    b.close();
  });

  it('keeps guest online presence inside open chat windows and hides guests from each other', async () => {
    const jess = await joinAsGuest(t, owner, g.trip.id);
    const sam = await joinAsGuest(t, owner, g.trip.id, {
      firstName: 'Sam',
      lastName: 'Park',
      username: 'sam',
    });

    const m = await connect(t, mari);
    await m.next('hello');

    // Jess hasn't RSVP'd going yet: she sees no online users, and members aren't told she connected.
    const jessLive = await connect(t, jess.client);
    const helloClosed = await jessLive.next('hello');
    expect(helloClosed.online).toEqual([]);
    await settle();
    expect(m.events.filter((e) => e.type === 'presence')).toEqual([]);

    // Theo connects: Marisol sees it, Jess (outside her window) does not.
    const b = await connect(t, theo);
    await b.next('hello');
    expect(await m.next('presence')).toEqual({
      type: 'presence',
      userId: g.id.theo,
      online: true,
    });
    await settle();
    expect(jessLive.events.filter((e) => e.type === 'presence')).toEqual([]);

    // Jess RSVPs going while connected: members immediately see her come online.
    await ok(jess.client.put<{ trip: Trip }>(`/api/trips/${g.trip.id}/rsvp`, { status: 'going' }));
    expect(await m.next('presence')).toEqual({
      type: 'presence',
      userId: jess.me.id,
      online: true,
    });
    // Now Jess sees members + herself in /api/chat.
    const jessState = await chatState(jess.client);
    expect([...(jessState.online ?? [])].sort()).toEqual([g.id.mari, g.id.theo, jess.me.id].sort());

    // Sam RSVPs going and connects: members see Sam, but Jess never sees Sam.
    await ok(sam.client.put<{ trip: Trip }>(`/api/trips/${g.trip.id}/rsvp`, { status: 'going' }));
    const samLive = await connect(t, sam.client);
    const samHello = await samLive.next('hello');
    expect([...(samHello.online as string[])].sort()).toEqual(
      [g.id.mari, g.id.theo, sam.me.id].sort(),
    );
    expect(await m.next('presence')).toEqual({
      type: 'presence',
      userId: sam.me.id,
      online: true,
    });
    await settle();
    expect(jessLive.events.filter((e) => e.type === 'presence' && e.userId === sam.me.id)).toEqual(
      [],
    );

    // Jess changes RSVP to not going while connected: members see her leave online status.
    await ok(
      jess.client.put<{ trip: Trip }>(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' }),
    );
    expect(await m.next('presence')).toEqual({
      type: 'presence',
      userId: jess.me.id,
      online: false,
    });

    samLive.close();
    jessLive.close();
    b.close();
    m.close();
  });
});
