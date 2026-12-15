import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHAT_TRASH_DAYS,
  LATE_MS,
  TITLE_MAX,
  messageCursor,
  type ChatMessage,
  type SearchResults,
  type SeenBy,
  type ThreadListItem,
  type ThreadView,
} from '@dg/shared';
import { DAY, HOUR, MIN, addMember, type Client, type TestApp } from './helpers';
import {
  changes,
  chatState,
  clientId,
  gang,
  messages,
  ok,
  post,
  say,
  texts,
  type Gang,
} from './chatKit';

// Messages (requirements §8): sending, pages, catching up, threads, edits, the trash,
// reactions, polls, pins, bookmarks and read receipts.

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

describe('sending', () => {
  it('saves a text message and shows it with its author, mentions and permissions', async () => {
    const m = await say(mari, {
      text: 'Who has the *big* cooler? @Theo @everyone',
      mentions: [g.id.theo, g.id.owner],
    });
    expect(m).toMatchObject({
      kind: 'text',
      text: 'Who has the *big* cooler? @Theo @everyone',
      author: { nickname: 'Marisol' },
      late: false,
      deleted: null,
      threadId: null,
      canEdit: true,
      canUnsend: true,
      canRemove: false,
      seenCount: 0,
      mentionsMe: true,
    });
    // Dustin was sent as a mention but isn't named in the text, so only Theo is kept.
    expect(m.mentions.everyone).toBe(true);
    expect(m.mentions.people.map((p) => p.nickname)).toEqual(['Theo']);
    const seen = (await messages(owner)).messages[0]!;
    expect(seen).toMatchObject({ canEdit: false, canRemove: true, seenCount: null });
    expect(seen.clientId).toBeNull();
  });

  it('treats a repeated clientId from the same person as the same message', async () => {
    const id = clientId();
    const first = await mari.post<ChatMessage>('/api/chat/messages', { clientId: id, text: 'Hi' });
    const again = await mari.post<ChatMessage>('/api/chat/messages', {
      clientId: id,
      text: 'Hi',
    });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(again.body.clientId).toBe(id);
    // Someone else may use the same id.
    const other = await theo.post<ChatMessage>('/api/chat/messages', { clientId: id, text: 'Yo' });
    expect(other.status).toBe(201);
    expect(texts(await messages(owner))).toEqual(['Hi', 'Yo']);
  });

  it('refuses empty messages, text with extras, and two extras', async () => {
    expect((await post(mari, '   ')).status).toBe(400);
    expect(
      (await post(mari, { text: 'hi', poll: { question: 'Q?', options: ['a', 'b'] } })).status,
    ).toBe(400);
    expect(
      (
        await post(mari, {
          poll: { question: 'Q?', options: ['a', 'b'] },
          location: { minutes: 15, lat: 34, lon: -116 },
        })
      ).status,
    ).toBe(400);
  });

  it('puts late messages back where they were written, flags them, and counts them as new', async () => {
    await say(owner, 'one');
    t.clock.advance(10 * MIN);
    await say(owner, 'two');
    const before = await chatState(mari);
    await ok(mari.post('/api/chat/read', { seq: before.unread }));
    // Theo wrote this offline 5 minutes ago (between one and two).
    const late = await say(theo, { text: 'written offline', writtenAt: t.clock.now() - 5 * MIN });
    expect(late.late).toBe(true);
    expect(late.createdAt - late.writtenAt).toBeGreaterThanOrEqual(LATE_MS);
    expect(texts(await messages(mari))).toEqual(['one', 'written offline', 'two']);
    const st = await chatState(mari);
    expect(st.unread).toBe(1);
    expect(st.firstUnreadId).toBe(late.id);
    // Claims more than a week back, or in the future, are clamped.
    const old = await say(theo, { text: 'ancient', writtenAt: t.clock.now() - 30 * DAY });
    expect(old.writtenAt).toBe(t.clock.now() - 7 * DAY);
    const future = await say(theo, { text: 'future', writtenAt: t.clock.now() + DAY });
    expect(future.writtenAt).toBe(t.clock.now());
    expect(future.late).toBe(false);
  });

  it('sends polls, GIPHY and location messages, and checks GIF addresses', async () => {
    const poll = await say(mari, {
      poll: { question: 'Tacos or burgers?', options: ['Tacos', 'Burgers', 'Both'] },
    });
    expect(poll.kind).toBe('poll');
    expect(poll.poll).toMatchObject({
      question: 'Tacos or burgers?',
      total: 0,
      myVote: null,
      closedAt: null,
      canClose: true,
    });
    expect(poll.poll!.options.map((o) => o.text)).toEqual(['Tacos', 'Burgers', 'Both']);

    const gif = {
      source: 'giphy',
      id: 'abc123',
      title: 'Cat dance',
      url: 'http://fake.test/giphy/media/abc123/giphy.gif',
      mp4: 'http://fake.test/giphy/media/abc123/giphy.mp4',
      width: 200,
      height: 150,
    };
    const g1 = await say(theo, { gif });
    expect(g1.gif).toMatchObject({ source: 'giphy', id: 'abc123', title: 'Cat dance' });
    expect((await post(theo, { gif: { ...gif, url: 'https://evil.example/x.gif' } })).status).toBe(
      400,
    );
    expect((await post(theo, { gif: { ...gif, mp4: 'https://evil.example/x.mp4' } })).status).toBe(
      400,
    );
    expect((await post(theo, { gif: { source: 'house', id: 'nope' } })).status).toBe(400);
    expect((await post(theo, { sticker: 'nope' })).status).toBe(400);

    const loc = await say(owner, { location: { minutes: 15, lat: 34.9, lon: -116.4 } });
    expect(loc.kind).toBe('location');
    expect(loc.location).toMatchObject({
      active: true,
      lat: 34.9,
      lon: -116.4,
      mine: true,
      endsAt: t.clock.now() + 15 * MIN,
    });
    expect(loc.location!.milesToOffRamp).toBeGreaterThan(0);
  });

  it('stores the first link and asks for its preview once', async () => {
    const asked: string[] = [];
    t.s.chat.onPreviewNeeded = (url) => asked.push(url);
    const m = await say(mari, 'Forecast: https://weather.gov/x and alerts.weather.gov');
    expect(m.preview).toBeNull();
    await say(theo, 'Same link https://weather.gov/x');
    expect(asked).toEqual(['https://weather.gov/x']);
    const row = t.db
      .prepare('SELECT status FROM link_previews WHERE url = ?')
      .get('https://weather.gov/x') as { status: string };
    expect(row.status).toBe('pending');
    // Once fetched, messages show it.
    t.db
      .prepare(
        "UPDATE link_previews SET status = 'ready', site = 'weather.gov', title = 'Forecast' WHERE url = ?",
      )
      .run('https://weather.gov/x');
    const { linkPreviewChanged } = await import('../src/chat/repo');
    const rev = (await chatState(owner)).rev;
    linkPreviewChanged(t.s, 'https://weather.gov/x');
    const changed = await changes(owner, rev);
    expect(changed.messages).toHaveLength(2);
    expect(changed.messages[0]!.preview).toMatchObject({ site: 'weather.gov', title: 'Forecast' });
  });
});

describe('pages and catching up', () => {
  it('pages through history, jumps around a message and catches up by rev', async () => {
    const sent: ChatMessage[] = [];
    for (let i = 1; i <= 12; i++) {
      t.clock.advance(MIN);
      sent.push(await say(i % 2 ? mari : theo, `m${i}`));
    }
    const newest = await messages(owner, 'limit=5');
    expect(texts(newest)).toEqual(['m8', 'm9', 'm10', 'm11', 'm12']);
    expect(newest).toMatchObject({ hasBefore: true, hasAfter: false });
    const older = await messages(owner, `limit=5&before=${messageCursor(newest.messages[0]!)}`);
    expect(texts(older)).toEqual(['m3', 'm4', 'm5', 'm6', 'm7']);
    expect(older).toMatchObject({ hasBefore: true, hasAfter: true });
    const oldest = await messages(owner, `limit=5&before=${messageCursor(older.messages[0]!)}`);
    expect(texts(oldest)).toEqual(['m1', 'm2']);
    expect(oldest.hasBefore).toBe(false);
    const after = await messages(owner, `limit=3&after=${messageCursor(sent[2]!)}`);
    expect(texts(after)).toEqual(['m4', 'm5', 'm6']);
    expect(after).toMatchObject({ hasBefore: true, hasAfter: true });

    const around = await messages(owner, `limit=5&around=${sent[5]!.id}`);
    expect(texts(around)).toEqual(['m4', 'm5', 'm6', 'm7', 'm8']);
    expect(around).toMatchObject({ hasBefore: true, hasAfter: true });
    expect((await owner.get('/api/chat/messages?before=nonsense')).status).toBe(400);

    const rev = (await chatState(owner)).rev;
    expect((await changes(owner, rev)).messages).toEqual([]);
    await ok(mari.put(`/api/chat/messages/${sent[0]!.id}/reactions`, { emoji: '🔥', on: true }));
    await say(theo, 'new one');
    const caught = await changes(owner, rev);
    expect(caught.messages.map((m) => m.text)).toEqual(['m1', 'new one']);
    expect(caught.rev).toBe(rev + 2);
    expect(caught.reset).toBe(false);
  });

  it('says to reload when more than 500 messages changed', async () => {
    const insert = t.db.prepare(
      `INSERT INTO messages (id, seq, rev, author_id, kind, body, written_at, created_at)
       VALUES (?, ?, ?, ?, 'text', 'x', ?, ?)`,
    );
    t.db.transaction(() => {
      for (let i = 1; i <= 501; i++) {
        insert.run(`bulk${i}`, i, i, g.id.mari, t.clock.now(), t.clock.now());
      }
    })();
    expect(await changes(owner, 0)).toMatchObject({ reset: true, messages: [] });
    expect((await changes(owner, 1)).messages).toHaveLength(500);
  });
});

describe('threads', () => {
  it('keeps thread replies in the thread unless also sent to the chat', async () => {
    const root = await say(mari, 'Plan for Friday?');
    const rev = (await chatState(owner)).rev;
    const r1 = await say(theo, { text: 'Hike at dawn', threadId: root.id });
    // The first message changes with it (its reply count), in the same change.
    const caught = await changes(owner, rev);
    expect(caught.rev).toBe(rev + 1);
    expect(caught.messages.map((m) => [m.id, m.thread?.count ?? null])).toEqual([
      [root.id, 1],
      [r1.id, null],
    ]);
    // Replying to a reply stays in the root's thread.
    const r2 = await say(owner, {
      text: 'I’m in',
      threadId: r1.id,
      replyTo: r1.id,
      alsoInChat: true,
    });
    expect(r1).toMatchObject({ threadId: root.id, alsoInChat: false });
    expect(r2).toMatchObject({ threadId: root.id, alsoInChat: true });
    expect(r2.replyTo).toMatchObject({ id: r1.id, summary: 'Hike at dawn', deleted: false });

    expect(texts(await messages(mari))).toEqual(['Plan for Friday?', 'I’m in']);
    const thread = await ok(mari.get<ThreadView>(`/api/chat/threads/${r1.id}`));
    expect(thread.root.id).toBe(root.id);
    expect(thread.root.thread).toMatchObject({ count: 2 });
    expect(thread.root.thread!.people.map((p) => p.nickname)).toEqual(['Dustin', 'Theo']);
    expect(thread.replies.map((r) => r.text)).toEqual(['Hike at dawn', 'I’m in']);

    // Thread-only replies don't count as unread; the one also in the chat does.
    expect((await chatState(mari)).unread).toBe(1);
    expect((await chatState(mari)).threadCount).toBe(1);
    // Opening a thread-only reply from a push lands on its thread's first message.
    const around = await messages(mari, `around=${r1.id}`);
    expect(around.messages.map((m) => m.id)).toContain(root.id);

    // Listing all threads returns newest active thread first with count and participants.
    const second = await say(owner, 'Firewood run?');
    await say(mari, { text: 'I grabbed 4 bundles', threadId: second.id });
    const list = await ok(
      mari.get<{ threads: { root: ChatMessage; count: number; people: { nickname: string }[] }[] }>(
        '/api/chat/threads',
      ),
    );
    expect(list.threads.map((x) => [x.root.id, x.count])).toEqual([
      [second.id, 1],
      [root.id, 2],
    ]);
    expect(list.threads[0]!.people.map((p) => p.nickname)).toEqual(['Marisol']);
    expect((await chatState(mari)).threadCount).toBe(2);
  });
});

describe('edit, unsend, remove and restore', () => {
  it('lets the writer edit text and unsend; admins remove; the trash restores for 30 days', async () => {
    const m = await say(mari, 'Bring sunscren');
    const edited = await ok(
      mari.patch<ChatMessage>(`/api/chat/messages/${m.id}`, {
        text: 'Bring sunscreen @Theo',
        mentions: [g.id.theo],
      }),
    );
    expect(edited).toMatchObject({ text: 'Bring sunscreen @Theo', editedAt: t.clock.now() });
    expect(edited.mentions.people.map((p) => p.nickname)).toEqual(['Theo']);
    expect((await theo.patch(`/api/chat/messages/${m.id}`, { text: 'hacked' })).status).toBe(403);
    expect((await theo.del(`/api/chat/messages/${m.id}`)).status).toBe(403);
    const poll = await say(mari, { poll: { question: 'Q?', options: ['a', 'b'] } });
    expect((await mari.patch(`/api/chat/messages/${poll.id}`, { text: 'x' })).status).toBe(400);

    await ok(theo.put(`/api/chat/messages/${m.id}/pin`));
    const unsent = await ok(mari.del<ChatMessage>(`/api/chat/messages/${m.id}`));
    expect(unsent).toMatchObject({
      deleted: 'unsent',
      text: '',
      pinned: null,
      canRestore: true,
      canEdit: false,
    });
    expect((await chatState(theo)).pinCount).toBe(0);
    // Theo can't restore Marisol's message; she can, and an admin can.
    expect((await theo.post(`/api/chat/messages/${m.id}/restore`)).status).toBe(403);
    const back = await ok(mari.post<ChatMessage>(`/api/chat/messages/${m.id}/restore`));
    expect(back).toMatchObject({ deleted: null, text: 'Bring sunscreen @Theo', pinned: null });

    const removed = await ok(owner.del<ChatMessage>(`/api/chat/messages/${m.id}`));
    expect(removed.deleted).toBe('removed');
    expect((await mari.post(`/api/chat/messages/${m.id}/restore`)).status).toBe(403);
    expect((await ok(owner.post<ChatMessage>(`/api/chat/messages/${m.id}/restore`))).deleted).toBe(
      null,
    );

    await ok(mari.del(`/api/chat/messages/${m.id}`));
    t.clock.advance(CHAT_TRASH_DAYS * DAY + HOUR);
    expect((await mari.post(`/api/chat/messages/${m.id}/restore`)).status).toBe(409);
  });
});

describe('reactions, polls, pins and bookmarks', () => {
  it('toggles reactions, several per person, with who reacted', async () => {
    const m = await say(mari, 'Sunset!');
    await ok(theo.put(`/api/chat/messages/${m.id}/reactions`, { emoji: '🔥', on: true }));
    await ok(theo.put(`/api/chat/messages/${m.id}/reactions`, { emoji: '😮', on: true }));
    const r = await ok(
      owner.put<ChatMessage>(`/api/chat/messages/${m.id}/reactions`, { emoji: '🔥', on: true }),
    );
    expect(r.reactions).toEqual([
      { emoji: '🔥', count: 2, mine: true, names: ['Theo', 'Dustin'] },
      { emoji: '😮', count: 1, mine: false, names: ['Theo'] },
    ]);
    const off = await ok(
      theo.put<ChatMessage>(`/api/chat/messages/${m.id}/reactions`, { emoji: '🔥', on: false }),
    );
    expect(off.reactions.find((x) => x.emoji === '🔥')).toMatchObject({ count: 1, mine: false });
    expect(
      (await theo.put(`/api/chat/messages/${m.id}/reactions`, { emoji: 'not one', on: true }))
        .status,
    ).toBe(400);
  });

  it('counts poll votes without saying who, until the creator closes it', async () => {
    const p = await say(mari, { poll: { question: 'Dinner?', options: ['Tacos', 'Chili'] } });
    const [tacos, chili] = p.poll!.options;
    await ok(theo.put(`/api/chat/messages/${p.id}/vote`, { optionId: tacos!.id }));
    await ok(owner.put(`/api/chat/messages/${p.id}/vote`, { optionId: tacos!.id }));
    const changed = await ok(
      theo.put<ChatMessage>(`/api/chat/messages/${p.id}/vote`, { optionId: chili!.id }),
    );
    expect(changed.poll).toMatchObject({ total: 2, myVote: chili!.id, canClose: false });
    expect(changed.poll!.options.map((o) => o.votes)).toEqual([1, 1]);
    expect((await theo.put(`/api/chat/messages/${p.id}/vote`, { optionId: 'zz' })).status).toBe(
      400,
    );
    expect((await theo.post(`/api/chat/messages/${p.id}/close-poll`)).status).toBe(403);
    const closed = await ok(mari.post<ChatMessage>(`/api/chat/messages/${p.id}/close-poll`));
    expect(closed.poll!.closedAt).toBe(t.clock.now());
    expect((await theo.put(`/api/chat/messages/${p.id}/vote`, { optionId: null })).status).toBe(
      409,
    );
  });

  it('pins for everyone, newest first, and keeps bookmarks private', async () => {
    const a = await say(mari, 'Gate code 1234');
    const b = await say(theo, 'Camp is at mile 12');
    await ok(theo.put(`/api/chat/messages/${a.id}/pin`));
    t.clock.advance(MIN);
    const pinned = await ok(owner.put<ChatMessage>(`/api/chat/messages/${b.id}/pin`));
    expect(pinned.pinned).toMatchObject({ by: { nickname: 'Dustin' } });
    const st = await chatState(mari);
    expect(st.pinCount).toBe(2);
    expect(st.pins.map((m) => m.id)).toEqual([b.id, a.id]);
    const list = await ok(mari.get<{ messages: ChatMessage[] }>('/api/chat/pins'));
    expect(list.messages.map((m) => m.id)).toEqual([b.id, a.id]);
    await ok(mari.del(`/api/chat/messages/${b.id}/pin`));
    expect((await chatState(theo)).pinCount).toBe(1);

    const rev = (await chatState(theo)).rev;
    const bm = await ok(mari.put<ChatMessage>(`/api/chat/messages/${a.id}/bookmark`));
    expect(bm.bookmarked).toBe(true);
    expect((await chatState(mari)).bookmarkCount).toBe(1);
    expect((await chatState(theo)).bookmarkCount).toBe(0);
    const theirs = await changes(theo, rev);
    expect(theirs.messages[0]!.bookmarked).toBe(false);
    const mine = await ok(mari.get<{ messages: ChatMessage[] }>('/api/chat/bookmarks'));
    expect(mine.messages.map((m) => m.id)).toEqual([a.id]);
    expect(
      (await ok(theo.get<{ messages: ChatMessage[] }>('/api/chat/bookmarks'))).messages,
    ).toEqual([]);
    await ok(mari.del(`/api/chat/messages/${a.id}/bookmark`));
    expect((await chatState(mari)).bookmarkCount).toBe(0);
  });
});

describe('read receipts and unread', () => {
  it('moves the read point forward only, counts unread and says who saw it', async () => {
    const mine = await say(mari, 'Hello?');
    await say(theo, 'Hey');
    await say(owner, 'Morning');
    let st = await chatState(mari);
    expect(st.unread).toBe(2);
    expect(st.lastReadSeq).toBe(0);

    const read = await ok(
      theo.post<{ lastReadSeq: number; unread: number }>('/api/chat/read', {
        seq: mine.seq,
      }),
    );
    expect(read).toEqual({ lastReadSeq: mine.seq, unread: 1 });
    // Never moves back, and never past the newest message.
    expect(await ok(theo.post('/api/chat/read', { seq: 0 }))).toMatchObject({
      lastReadSeq: mine.seq,
    });
    expect(await ok(theo.post('/api/chat/read', { seq: 999 }))).toMatchObject({
      lastReadSeq: 3,
      unread: 0,
    });
    const seen = await ok(mari.get<SeenBy>(`/api/chat/messages/${mine.id}/seen`));
    expect(seen.people.map((p) => p.nickname)).toEqual(['Theo']);
    const page = await messages(mari);
    expect(page.messages[0]!.seenCount).toBe(1);

    // Deleted messages and your own don't count.
    await ok(owner.del(`/api/chat/messages/${(await messages(owner)).messages[2]!.id}`));
    st = await chatState(mari);
    expect(st.unread).toBe(1);
    expect((await ok(mari.get<{ unread: number }>('/api/chat/badge'))).unread).toBe(1);
  });

  it('starts a new member at the newest message, without listing them in "Seen by"', async () => {
    const old: ChatMessage[] = [];
    for (let i = 0; i < 5; i++) old.push(await say(mari, `old ${i}`));
    t.clock.advance(MIN);
    const kai = (
      await addMember(t, owner, { firstName: 'Kai', lastName: 'Lee', username: 'kai.lee' })
    ).client;
    let st = await chatState(kai);
    expect(st).toMatchObject({ unread: 0, firstUnreadId: null, lastReadSeq: old.at(-1)!.seq });
    expect((await ok(kai.get<{ unread: number }>('/api/chat/badge'))).unread).toBe(0);
    // They can still scroll all of it.
    expect(texts(await messages(kai))).toEqual(expect.arrayContaining(['old 0', 'old 4']));
    // Muting before reading anything doesn't start them over.
    await ok(kai.put('/api/chat/mute', { until: 'forever', mentionsOnly: false }));
    expect((await chatState(kai)).unread).toBe(0);
    // Nobody shows them as having seen the old messages.
    const seen = await ok(mari.get<SeenBy>(`/api/chat/messages/${old[0]!.id}/seen`));
    expect(seen.people.map((p) => p.nickname)).not.toContain('Kai');

    t.clock.advance(MIN);
    const fresh = await say(mari, 'Welcome Kai!');
    st = await chatState(kai);
    expect(st).toMatchObject({ unread: 1, firstUnreadId: fresh.id });
  });

  it('keeps the mute on the server', async () => {
    const until = t.clock.now() + HOUR;
    expect(await ok(mari.put('/api/chat/mute', { until, mentionsOnly: false }))).toEqual({
      until,
      mentionsOnly: false,
    });
    expect((await chatState(mari)).mute).toEqual({ until, mentionsOnly: false });
    t.clock.advance(2 * HOUR);
    expect((await chatState(mari)).mute).toEqual({ until: null, mentionsOnly: false });
    await ok(mari.put('/api/chat/mute', { until: 'forever', mentionsOnly: true }));
    expect((await chatState(mari)).mute).toEqual({ until: 'forever', mentionsOnly: true });
  });

  it('tells about the state: members, GIPHY, transcripts and the current trip', async () => {
    const st = await chatState(mari);
    expect(st).toMatchObject({
      memberCount: 3,
      guestCount: 0,
      guestWindows: [],
      canPost: true,
      isGuest: false,
      giphy: null,
      transcripts: false,
      addToMediaDefault: false,
    });
    t.clock.t = Date.UTC(2027, 0, 28, 20);
    expect((await chatState(mari)).addToMediaDefault).toBe(true);
    const members = await ok(mari.get<{ members: { nickname: string }[] }>('/api/chat/members'));
    expect(members.members.map((m) => m.nickname)).toEqual(['Dustin', 'Marisol', 'Theo']);
  });
});

describe('thread, pin and bookmark titles', () => {
  it('names pins and threads, shares the public title, and clears non-thread pin titles on unpin', async () => {
    const plain = await say(mari, 'Just checking in');
    // Cannot name a message until it is pinned or has a thread reply.
    expect(
      (await mari.put(`/api/chat/messages/${plain.id}/title`, { title: 'Too early' })).status,
    ).toBe(409);

    // Pin a message, name it, and search by its pin title.
    await ok(theo.put(`/api/chat/messages/${plain.id}/pin`));
    const namedPin = await ok(
      mari.put<ChatMessage>(`/api/chat/messages/${plain.id}/title`, {
        title: '  Gate\n  code  ',
      }),
    );
    expect(namedPin.title).toBe('Gate code');
    expect((await chatState(theo)).pins[0]!.title).toBe('Gate code');
    const pinSearch = await ok(theo.get<SearchResults>('/api/search?q=Gate+code&kind=chat'));
    expect(pinSearch.chat).toEqual([
      expect.objectContaining({
        matchedIn: 'pin_title',
        message: expect.objectContaining({ id: plain.id, title: 'Gate code' }),
      }),
    ]);

    // Unpinning a non-thread message clears the shared title and removes it from search.
    const unpinned = await ok(theo.del<ChatMessage>(`/api/chat/messages/${plain.id}/pin`));
    expect(unpinned.pinned).toBeNull();
    expect(unpinned.title).toBeNull();
    const afterUnpin = await ok(theo.get<SearchResults>('/api/search?q=Gate+code&kind=chat'));
    expect(afterUnpin.chat).toEqual([]);

    // Start a thread, pin it too, share one title, and keep it when unpinned.
    const root = await say(mari, 'Who is bringing firewood?');
    await say(theo, { text: 'I have 3 bundles', threadId: root.id });
    await ok(theo.put(`/api/chat/messages/${root.id}/pin`));
    await ok(
      theo.put<ChatMessage>(`/api/chat/messages/${root.id}/title`, { title: 'Firewood plan' }),
    );

    const threadList = await ok(mari.get<{ threads: ThreadListItem[] }>('/api/chat/threads'));
    expect(threadList.threads[0]!.root.title).toBe('Firewood plan');
    const threadView = await ok(mari.get<ThreadView>(`/api/chat/threads/${root.id}`));
    expect(threadView.root.title).toBe('Firewood plan');
    const pinsList = await ok(mari.get<{ messages: ChatMessage[] }>('/api/chat/pins'));
    expect(pinsList.messages[0]!.title).toBe('Firewood plan');

    // Thread title match takes priority in search.
    const threadSearch = await ok(mari.get<SearchResults>('/api/search?q=Firewood+plan&kind=chat'));
    expect(threadSearch.chat).toEqual([
      expect.objectContaining({
        matchedIn: 'thread_title',
        message: expect.objectContaining({ id: root.id, title: 'Firewood plan' }),
      }),
    ]);

    // Unpinning a thread root preserves the thread title.
    const stillTitled = await ok(mari.del<ChatMessage>(`/api/chat/messages/${root.id}/pin`));
    expect(stillTitled.pinned).toBeNull();
    expect(stillTitled.title).toBe('Firewood plan');
    const stillFound = await ok(mari.get<SearchResults>('/api/search?q=Firewood+plan&kind=chat'));
    expect(stillFound.chat).toHaveLength(1);

    // Clearing the title with blank text removes it.
    const cleared = await ok(
      mari.put<ChatMessage>(`/api/chat/messages/${root.id}/title`, { title: '   ' }),
    );
    expect(cleared.title).toBeNull();

    // Rejects titles over TITLE_MAX.
    expect(
      (
        await mari.put(`/api/chat/messages/${root.id}/title`, {
          title: 'x'.repeat(TITLE_MAX + 1),
        })
      ).status,
    ).toBe(400);
  });

  it('keeps bookmark titles private to the owner in lists, changes, and search', async () => {
    const m = await say(mari, 'Pack extra batteries');
    // Must bookmark before naming the bookmark.
    expect(
      (await theo.put(`/api/chat/messages/${m.id}/bookmark/title`, { title: 'Packing' })).status,
    ).toBe(409);

    await ok(theo.put(`/api/chat/messages/${m.id}/bookmark`));
    const mariRev = (await chatState(mari)).rev;
    const named = await ok(
      theo.put<ChatMessage>(`/api/chat/messages/${m.id}/bookmark/title`, {
        title: 'Secret packing checklist',
      }),
    );
    expect(named.bookmarked).toBe(true);
    expect(named.bookmarkTitle).toBe('Secret packing checklist');
    expect(named.title).toBeNull();

    // Visible in Theo's bookmarks list and search, invisible to Mari.
    const theoMarks = await ok(theo.get<{ messages: ChatMessage[] }>('/api/chat/bookmarks'));
    expect(theoMarks.messages[0]!.bookmarkTitle).toBe('Secret packing checklist');
    const theoSearch = await ok(theo.get<SearchResults>('/api/search?q=Secret+packing&kind=chat'));
    expect(theoSearch.chat).toEqual([
      expect.objectContaining({
        matchedIn: 'bookmark_title',
        message: expect.objectContaining({ id: m.id, bookmarkTitle: 'Secret packing checklist' }),
      }),
    ]);

    const mariSearch = await ok(mari.get<SearchResults>('/api/search?q=Secret+packing&kind=chat'));
    expect(mariSearch.chat).toEqual([]);
    const mariChanges = await changes(mari, mariRev);
    expect(mariChanges.messages.every((x) => x.bookmarkTitle === null)).toBe(true);

    // Clearing and removing the bookmark.
    const cleared = await ok(
      theo.put<ChatMessage>(`/api/chat/messages/${m.id}/bookmark/title`, { title: null }),
    );
    expect(cleared.bookmarkTitle).toBeNull();
    await ok(theo.del(`/api/chat/messages/${m.id}/bookmark`));
    expect(
      (await ok(theo.get<{ messages: ChatMessage[] }>('/api/chat/bookmarks'))).messages,
    ).toEqual([]);
  });
});
