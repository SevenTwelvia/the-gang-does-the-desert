import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHAT_TRASH_DAYS,
  type ChatBadge,
  type ChatMessage,
  type PersonLite,
  type SearchResults,
  type SystemPost,
  systemText,
} from '@dg/shared';

const postsOf = (page: { messages: ChatMessage[] }) =>
  page.messages.flatMap((m) => (m.system ? [m.system] : []));
import { DAY, HOUR, MIN, type Client, type TestApp } from './helpers';
import { JPEG, settle } from './moneyKit';
import { postSystem, postSystemOnce, rewordSystemPosts, systemPostText } from '../src/chat/posts';
import { indexMessage } from '../src/chat/repo';
import { runMaintenance } from '../src/maintenance';
import { changes, chatState, gang, messages, ok, say, upload, type Gang } from './chatKit';

// Automatic posts and their wording, live locations, and emptying the trash.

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

const person = (id: string, nickname: string): PersonLite => ({
  id,
  nickname,
  firstName: nickname,
  lastName: '',
  color: '#000000',
  avatarUrl: null,
  kind: 'member',
});
const mike = person('m', 'Big Mike');
const dusty = person('d', 'Dusty');
const smokey = person('s', 'Smokey');
const chef = person('c', 'Chef');

describe('automatic post wording', () => {
  const cases: Array<[SystemPost, string, string?]> = [
    [
      {
        type: 'nickname',
        person: smokey,
        by: dusty,
        oldNickname: 'Smokey',
        newNickname: 'Smokey the Bear',
      },
      'Dusty changed Smokey’s nickname to Smokey the Bear',
    ],
    [
      {
        type: 'nickname',
        person: smokey,
        by: smokey,
        oldNickname: 'Smokey',
        newNickname: 'Smokes',
      },
      'Smokey changed their nickname to Smokes',
    ],
    [
      {
        type: 'pool_created',
        tripId: 't',
        poolId: 'p',
        poolName: 'Firewood',
        by: mike,
        collector: mike,
        mode: 'even',
        bought: false,
        goalCents: 35_000,
        eachCents: 2500,
        payBy: '2028-01-20',
      },
      'Big Mike started Firewood · $25 each · pay by Thu, Jan 20',
    ],
    [
      {
        type: 'pool_created',
        tripId: 't',
        poolId: 'p',
        poolName: 'Shade',
        by: mike,
        collector: mike,
        mode: 'pledge',
        bought: false,
        goalCents: 20_000,
        payBy: null,
      },
      'Big Mike started Shade · pledge any amount',
    ],
    [
      {
        type: 'pool_created',
        tripId: 't',
        poolId: 'p',
        poolName: 'Camp kitchen run',
        by: mike,
        collector: mike,
        mode: 'even',
        bought: true,
        goalCents: 18_640,
        payBy: null,
      },
      'Big Mike added Camp kitchen run (already bought, $186.40)',
    ],
    [
      {
        type: 'pool_bought',
        tripId: 't',
        poolId: 'p',
        poolName: 'Firewood',
        by: mike,
        finalCents: 34_012,
      },
      'Big Mike bought Firewood for $340.12',
    ],
    [
      {
        type: 'collector_changed',
        tripId: 't',
        poolId: 'p',
        poolName: 'Ice',
        by: mike,
        collector: chef,
      },
      'Big Mike handed collecting for Ice to Chef',
    ],
    [
      {
        type: 'payment_confirmed',
        tripId: 't',
        recipient: mike,
        payer: dusty,
        forPerson: null,
        kind: 'pay',
        cents: 3831,
      },
      'Big Mike confirmed Dusty’s $38.31 payment',
    ],
    [
      {
        type: 'payment_confirmed',
        tripId: 't',
        recipient: mike,
        payer: dusty,
        forPerson: null,
        kind: 'pay',
        cents: 3831,
      },
      'Big Mike confirmed your $38.31 payment',
      'd',
    ],
    [
      {
        type: 'payment_confirmed',
        tripId: 't',
        recipient: dusty,
        payer: mike,
        forPerson: chef,
        kind: 'refund',
        cents: 1200,
      },
      'Dusty confirmed Big Mike’s $12 refund for Chef',
    ],
    [
      {
        type: 'countdown',
        tripId: 't',
        tripName: 'Golden Hour',
        daysToGo: 10,
        forecastCoversTrip: true,
        tripDays: 4,
      },
      '10 days to go. The forecast now covers all 4 days',
    ],
    [
      {
        type: 'countdown',
        tripId: 't',
        tripName: 'Golden Hour',
        daysToGo: 30,
        forecastCoversTrip: false,
        tripDays: 4,
      },
      '30 days to go',
    ],
    [
      {
        type: 'trip_created',
        tripId: 't',
        tripName: 'Golden Hour',
        startDate: '2029-01-22',
        endDate: '2029-01-25',
      },
      '2029 · Golden Hour is on: Jan 22 – 25. RSVP on Home',
    ],
    [
      {
        type: 'trip_changed',
        tripId: 't',
        tripName: 'Golden Hour',
        fields: ['name', 'dates', 'offRamp'],
        by: dusty,
      },
      'Dusty changed the name, dates and off-ramp for Golden Hour',
    ],
    [
      { type: 'trip_starts_soon', tripId: 't', tripName: 'Golden Hour', startDate: '2027-01-27' },
      'Golden Hour starts Wed, Jan 27',
    ],
  ];
  it.each(cases)('%# reads plainly', (post, text, viewer) => {
    expect(systemPostText(post, viewer ?? null)).toBe(text);
  });
});

describe('automatic posts', () => {
  it('stores the sentence the chat shows, so search matches what it says', async () => {
    const soon = postSystem(
      t.s,
      {
        type: 'trip_starts_soon',
        tripId: g.trip.id,
        tripName: 'Golden Hour',
        startDate: '2027-01-27',
      },
      g.trip.id,
    );
    expect(soon.body).toBe(systemText(postsOf(await messages(theo)).at(-1)!, null));
    const search = async (q: string) =>
      (await ok(theo.get<SearchResults>(`/api/search?q=${q}&kind=chat`))).chat.map(
        (r) => r.message.id,
      );
    expect(await search('directions')).toEqual([]);
    expect(await search('starts')).toEqual([soon.id]);

    // Bodies stored in an older wording are redone once at startup.
    t.db.prepare('UPDATE messages SET body = ? WHERE id = ?').run('Grab directions', soon.id);
    indexMessage(t.db, soon.id);
    t.db.prepare("DELETE FROM app_state WHERE key = 'system_post_wording'").run();
    expect(rewordSystemPosts(t.s)).toBe(1);
    expect(rewordSystemPosts(t.s)).toBe(0);
    expect(await search('directions')).toEqual([]);
    expect(await search('starts')).toEqual([soon.id]);
  });

  it('saves them with people resolved, counts them as unread, never pushes, and makes them searchable', async () => {
    const row = postSystem(
      t.s,
      {
        type: 'nickname',
        personId: g.id.theo,
        byId: g.id.mari,
        oldNickname: 'Theo',
        newNickname: 'T-Bone',
      },
      null,
    );
    expect(row.body).toBe('Marisol changed Theo’s nickname to T-Bone');
    const [m] = (await messages(theo)).messages as ChatMessage[];
    expect(m).toMatchObject({
      kind: 'system',
      author: null,
      text: '',
      canEdit: false,
      canUnsend: false,
    });
    expect(m!.system).toMatchObject({
      type: 'nickname',
      person: { id: g.id.theo },
      by: { nickname: 'Marisol' },
      newNickname: 'T-Bone',
    });
    expect((await chatState(theo)).unread).toBe(1);
    await settle();
    expect(t.pushes).toEqual([]);
    const found = await ok(theo.get<SearchResults>('/api/search?q=t-bone'));
    expect(found.chat.map((r) => r.matchedIn)).toEqual(['post']);

    const key = `countdown:${g.trip.id}:2027-01-17`;
    const post = {
      type: 'countdown',
      tripId: g.trip.id,
      tripName: 'Golden Hour',
      daysToGo: 10,
      forecastCoversTrip: true,
      tripDays: 4,
    } as const;
    expect(postSystemOnce(t.s, key, post, g.trip.id)).not.toBeNull();
    expect(postSystemOnce(t.s, key, post, g.trip.id)).toBeNull();
    expect((await messages(theo)).messages).toHaveLength(2);
  });
});

describe('live location', () => {
  it('updates while active, stops, and erases the position when it ends', async () => {
    const m = await say(mari, { location: { minutes: 60, lat: 34.9, lon: -116.4, accuracyM: 20 } });
    const badge = await ok(theo.get<ChatBadge>('/api/chat/badge'));
    expect(badge.live).toEqual([
      expect.objectContaining({
        messageId: m.id,
        person: expect.objectContaining({ nickname: 'Marisol' }),
      }),
    ]);
    t.clock.advance(MIN);
    const moved = await ok(
      mari.put<ChatMessage>(`/api/chat/locations/${m.id}`, { lat: 34.85, lon: -116.33 }),
    );
    expect(moved.location).toMatchObject({ active: true, lat: 34.85, updatedAt: t.clock.now() });
    expect((await theo.put(`/api/chat/locations/${m.id}`, { lat: 1, lon: 1 })).status).toBe(403);
    const stopped = await ok(mari.post<ChatMessage>(`/api/chat/locations/${m.id}/stop`));
    expect(stopped.location).toMatchObject({
      active: false,
      lat: null,
      lon: null,
      accuracyM: null,
    });
    expect((await mari.put(`/api/chat/locations/${m.id}`, { lat: 1, lon: 1 })).status).toBe(409);
    expect((await ok(theo.get<ChatBadge>('/api/chat/badge'))).live).toEqual([]);
    const row = t.db.prepare('SELECT lat, lon FROM live_locations WHERE message_id = ?').get(m.id);
    expect(row).toEqual({ lat: null, lon: null });
  });

  it('ends a share past its time, or "until stopped" after 12 idle hours, and a new share ends the old', async () => {
    const short = await say(mari, { location: { minutes: 15, lat: 34.9, lon: -116.4 } });
    const forever = await say(theo, { location: { minutes: null, lat: 34.9, lon: -116.4 } });
    const rev = (await chatState(owner)).rev;
    t.clock.advance(16 * MIN);
    runMaintenance(t.s);
    const ended = await changes(owner, rev);
    expect(ended.messages.map((x) => x.id)).toEqual([short.id]);
    expect(ended.messages[0]!.location).toMatchObject({ active: false, lat: null });
    t.clock.advance(11 * HOUR);
    expect(
      (await ok(owner.get<ChatBadge>('/api/chat/badge'))).live.map((l) => l.messageId),
    ).toEqual([forever.id]);
    t.clock.advance(2 * HOUR);
    // Reading notices it ran out, without waiting for maintenance.
    expect((await ok(owner.get<ChatBadge>('/api/chat/badge'))).live).toEqual([]);

    const a = await say(owner, { location: { minutes: null, lat: 34.9, lon: -116.4 } });
    await say(owner, { location: { minutes: 60, lat: 34.9, lon: -116.4 } });
    const old = (await messages(owner)).messages.find((x) => x.id === a.id)!;
    expect(old.location!.active).toBe(false);
  });
  it('ends the shares of someone removed or who left, erasing their position', async () => {
    const theos = await say(theo, { location: { minutes: null, lat: 34.9, lon: -116.4 } });
    const maris = await say(mari, { location: { minutes: 60, lat: 34.8, lon: -116.3 } });
    expect((await ok(owner.get<ChatBadge>('/api/chat/badge'))).live).toHaveLength(2);
    expect((await owner.post(`/api/admin/members/${g.id.theo}/remove`)).status).toBe(200);
    expect((await mari.post('/api/me/leave')).status).toBe(200);
    expect((await ok(owner.get<ChatBadge>('/api/chat/badge'))).live).toEqual([]);
    const shown = (await messages(owner)).messages;
    for (const id of [theos.id, maris.id]) {
      expect(shown.find((x) => x.id === id)!.location).toMatchObject({
        active: false,
        lat: null,
        lon: null,
      });
    }
    expect(
      t.db.prepare('SELECT count(*) AS n FROM live_locations WHERE lat IS NOT NULL').get(),
    ).toEqual({ n: 0 });
  });
});

describe('the trash', () => {
  it('erases unsent and removed messages after 30 days, keeping the trace', async () => {
    const photo = await upload(t, mari, JPEG);
    const m = await say(mari, { text: 'Oops wrong chat', uploads: [{ id: photo }] });
    const fileUrl = m.attachments[0]!.file!.url;
    const fileId = fileUrl.split('/').pop()!;
    await ok(theo.put(`/api/chat/messages/${m.id}/reactions`, { emoji: '😂', on: true }));
    await ok(theo.put(`/api/chat/messages/${m.id}/bookmark`));
    const keep = await say(theo, 'This stays');
    await ok(mari.del(`/api/chat/messages/${m.id}`));
    await ok(owner.del(`/api/chat/messages/${keep.id}`));
    await ok(owner.post(`/api/chat/messages/${keep.id}/restore`));

    t.clock.advance((CHAT_TRASH_DAYS - 1) * DAY);
    runMaintenance(t.s);
    expect(t.s.files.row(fileId)).toBeDefined();
    t.clock.advance(2 * DAY);
    runMaintenance(t.s);
    const row = t.db
      .prepare('SELECT body, data, deleted, erased_at FROM messages WHERE id = ?')
      .get(m.id) as {
      body: string;
      data: string;
      deleted: string;
      erased_at: number | null;
    };
    expect(row).toMatchObject({ body: '', data: '{}', deleted: 'unsent' });
    expect(row.erased_at).not.toBeNull();
    expect(t.s.files.row(fileId)).toBeUndefined();
    for (const table of [
      'message_reactions',
      'message_bookmarks',
      'message_attachments',
      'message_files',
    ]) {
      expect(
        t.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE message_id = ?`).get(m.id),
      ).toEqual({ n: 0 });
    }
    const shown = (await messages(theo)).messages;
    expect(shown.map((x) => [x.text, x.deleted, x.canRestore])).toEqual([
      ['', 'unsent', false],
      ['This stays', null, false],
    ]);
  });
});
