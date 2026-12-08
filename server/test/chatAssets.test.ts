import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatAsset, ChatAssets, ChatMessage, SearchResults } from '@dg/shared';
import { type Client, type TestApp } from './helpers';
import { joinAsGuest, newPool } from './moneyKit';
import { GIF, MP4, PNG, addAsset, gang, ok, post, say, type Gang } from './chatKit';
import { ftsQuery, searchWords } from '../src/chat/search';

// Custom emoji, stickers and house GIFs (requirements §8), and app-wide search (§4).

const MB = 1024 * 1024;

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

describe('emoji, stickers and house GIFs', () => {
  it('lets members add them, checks their bytes, names and sizes', async () => {
    const emoji = await addAsset(t, mari, 'kind=emoji&name=tumbleweed&width=128&height=128');
    expect(emoji.statusCode).toBe(200);
    expect(emoji.json()).toMatchObject({
      kind: 'emoji',
      name: 'tumbleweed',
      mime: 'image/png',
      canRemove: true,
      addedBy: { nickname: 'Marisol' },
    });
    // Names are unique among the emoji still listed.
    expect(
      (await addAsset(t, theo, 'kind=emoji&name=tumbleweed&width=1&height=1')).statusCode,
    ).toBe(409);
    expect((await addAsset(t, theo, 'kind=emoji&name=Bad Name&width=1&height=1')).statusCode).toBe(
      400,
    );
    // Stickers can't be MP4s; GIFs can. The bytes decide, not the label.
    expect(
      (await addAsset(t, theo, 'kind=sticker&name=Cactus&width=1&height=1', MP4, 'video/mp4'))
        .statusCode,
    ).toBe(400);
    expect(
      (await addAsset(t, theo, 'kind=gif&name=Dance&width=1&height=1', MP4, 'video/mp4'))
        .statusCode,
    ).toBe(200);
    expect(
      (await addAsset(t, theo, 'kind=gif&name=Spin&width=1&height=1', GIF, 'image/gif')).statusCode,
    ).toBe(200);
    expect(
      (await addAsset(t, theo, 'kind=sticker&name=Fake&width=1&height=1', Buffer.from('nope')))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await addAsset(
          t,
          theo,
          'kind=emoji&name=huge&width=1&height=1',
          Buffer.concat([PNG, Buffer.alloc(300_000)]),
        )
      ).statusCode,
    ).toBe(413);
    const jess = await joinAsGuest(t, owner, g.trip.id);
    expect(
      (await addAsset(t, jess.client, 'kind=emoji&name=jess&width=1&height=1')).statusCode,
    ).toBe(403);

    const all = await ok(theo.get<ChatAssets>('/api/chat/assets'));
    expect(all.emoji.map((a) => a.name)).toEqual(['tumbleweed']);
    expect(all.emoji[0]!.canRemove).toBe(false);
    expect(all.gifs.map((a) => [a.name, a.mime])).toEqual([
      ['Dance', 'video/mp4'],
      ['Spin', 'image/gif'],
    ]);
    // Guests read them (pictures included).
    expect((await jess.client.get(all.emoji[0]!.url)).status).toBe(200);
  });

  it('lets MP4 house GIFs be bigger than GIF or WebP ones', async () => {
    const pad = (head: Buffer, n: number) => Buffer.concat([head, Buffer.alloc(n - head.length)]);
    const add = (name: string, bytes: Buffer, type: string) =>
      addAsset(t, theo, `kind=gif&name=${name}&width=1&height=1`, bytes, type);
    // MP4 up to 100 MB; GIF and WebP up to 25 MB.
    expect((await add('Long', pad(MP4, 30 * MB), 'video/mp4')).statusCode).toBe(200);
    expect((await add('Big', pad(GIF, 25 * MB), 'image/gif')).statusCode).toBe(200);
    expect((await add('Bigger', pad(GIF, 25 * MB + 1), 'image/gif')).statusCode).toBe(413);
    expect((await add('Huge', pad(MP4, 100 * MB + 1), 'video/mp4')).statusCode).toBe(413);
  });

  it('sends stickers and house GIFs, and keeps them in old messages once removed', async () => {
    const sticker = (
      await addAsset(t, mari, 'kind=sticker&name=Cactus&width=512&height=512')
    ).json() as ChatAsset;
    const gif = (
      await addAsset(t, mari, 'kind=gif&name=Dance&width=320&height=240', MP4, 'video/mp4')
    ).json() as ChatAsset;
    const s1 = await say(theo, { sticker: sticker.id });
    expect(s1.sticker).toEqual({
      id: sticker.id,
      name: 'Cactus',
      url: sticker.url,
      removed: false,
    });
    const g1 = await say(theo, { gif: { source: 'house', id: gif.id } });
    expect(g1.gif).toEqual({
      source: 'house',
      id: gif.id,
      title: 'Dance',
      url: gif.url,
      mp4: gif.url,
      width: 320,
      height: 240,
    });
    // Theo didn't add it; Marisol (who did) and admins can remove it.
    expect((await theo.del(`/api/chat/assets/${sticker.id}`)).status).toBe(403);
    expect((await mari.del(`/api/chat/assets/${sticker.id}`)).status).toBe(204);
    expect((await owner.del(`/api/chat/assets/${gif.id}`)).status).toBe(204);
    expect((await ok(theo.get<ChatAssets>('/api/chat/assets'))).stickers).toEqual([]);
    expect((await post(theo, { sticker: sticker.id })).status).toBe(400);
    const old = (await ok(theo.get<{ messages: ChatMessage[] }>('/api/chat/messages'))).messages;
    expect(old[0]!.sticker).toMatchObject({ name: 'Cactus', removed: true });
    expect(old[1]!.gif).toMatchObject({ title: 'Dance' });
    // A removed emoji's name is free again.
    await addAsset(t, mari, 'kind=emoji&name=sun&width=1&height=1');
    const sun = (await ok(theo.get<ChatAssets>('/api/chat/assets'))).emoji[0]!;
    await ok(mari.del(`/api/chat/assets/${sun.id}`), 204);
    expect((await addAsset(t, theo, 'kind=emoji&name=sun&width=1&height=1')).statusCode).toBe(200);
  });
});

describe('search', () => {
  it('builds safe FTS queries with a prefix on the last word', () => {
    expect(ftsQuery(searchWords('fire "wood" OR* (x)'))).toBe('"fire" "wood" "OR" "x"*');
    expect(ftsQuery(searchWords('  "" '))).toBeNull();
  });

  it('finds nothing at all for a search of only symbols', async () => {
    for (const q of ['"*"', '(', '[]']) {
      const found = await ok(mari.get<SearchResults>(`/api/search?q=${encodeURIComponent(q)}`));
      expect(found).toEqual({ query: q, chat: [], pools: [], people: [], media: [], prizes: [] });
    }
  });

  it('finds chat, pools and people, only what the searcher can see, newest first', async () => {
    await say(mari, 'Firewood is in the truck');
    const p = await say(theo, { poll: { question: 'More firewood?', options: ['Yes', 'No'] } });
    await say(owner, 'Nothing here');
    await say(mari, {
      gif: {
        source: 'giphy',
        id: 'x1',
        title: 'Fire dance',
        url: 'http://fake.test/giphy/1.gif',
        mp4: null,
        width: 1,
        height: 1,
      },
    });
    await newPool(owner, { name: 'Firewood', notes: 'Split oak', postInChat: false });
    await newPool(owner, {
      name: 'Ice',
      items: [{ name: 'Fire starters', qty: 2, unitCents: 500 }],
    });

    const res = await ok(mari.get<SearchResults>('/api/search?q=fire'));
    expect(res.chat.map((r) => [r.message.kind, r.matchedIn])).toEqual([
      ['gif', 'gif'],
      ['poll', 'poll'],
      ['text', 'text'],
    ]);
    expect(res.pools.map((x) => x.name).sort()).toEqual(['Firewood', 'Ice']);
    expect(res.people).toEqual([]);
    const people = await ok(mari.get<SearchResults>('/api/search?q=theo park'));
    expect(people.people.map((x) => x.nickname)).toEqual(['Theo']);
    const onlyChat = await ok(mari.get<SearchResults>('/api/search?q=fire&kind=chat'));
    expect(onlyChat.pools).toEqual([]);
    expect(onlyChat.chat).toHaveLength(3);

    // Unsent messages leave the index and come back when restored.
    await ok(theo.del(`/api/chat/messages/${p.id}`));
    expect((await ok(mari.get<SearchResults>('/api/search?q=more fire'))).chat).toEqual([]);
    await ok(theo.post(`/api/chat/messages/${p.id}/restore`));
    expect((await ok(mari.get<SearchResults>('/api/search?q=more fire'))).chat).toHaveLength(1);

    // Edits are searchable at once; a guest outside any window finds no chat.
    const m = await say(mari, 'old words');
    await ok(mari.patch(`/api/chat/messages/${m.id}`, { text: 'brand new words' }));
    expect((await ok(theo.get<SearchResults>('/api/search?q=brand'))).chat).toHaveLength(1);
    expect((await ok(theo.get<SearchResults>('/api/search?q=old'))).chat).toHaveLength(0);
    const jess = await joinAsGuest(t, owner, g.trip.id);
    const guest = await ok(jess.client.get<SearchResults>('/api/search?q=fire'));
    expect(guest.chat).toEqual([]);
    expect(guest.pools.map((x) => x.name).sort()).toEqual(['Firewood', 'Ice']);
  });

  it('finds voice-note transcripts', async () => {
    const { touchMessages } = await import('../src/chat/repo');
    const m = await say(mari, 'placeholder');
    // Stand in for the transcript the chat-media job writes.
    t.db.prepare(`UPDATE messages SET kind = 'voice', body = '', data = json(?) WHERE id = ?`).run(
      JSON.stringify({
        voice: {
          durationMs: 5000,
          peaks: [],
          status: 'ready',
          fileId: null,
          sourceFileId: null,
          transcript: { status: 'done', text: 'meet at the dry lake bed' },
        },
      }),
      m.id,
    );
    touchMessages(t.s, [m.id]);
    const res = await ok(theo.get<SearchResults>('/api/search?q=dry lake'));
    expect(res.chat.map((r) => r.matchedIn)).toEqual(['transcript']);
    await ok(mari.del(`/api/chat/messages/${m.id}/transcript`));
    expect((await ok(theo.get<SearchResults>('/api/search?q=dry lake'))).chat).toEqual([]);
    const after = (await ok(theo.get<{ messages: ChatMessage[] }>('/api/chat/messages')))
      .messages[0]!;
    expect(after.voice!.transcript).toEqual({ status: 'deleted' });
  });
});
