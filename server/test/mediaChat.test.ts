import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, MediaItem, Trip, TripSetupData } from '@dg/shared';
import { eraseChatTrash } from '../src/chat/trash';
import { DAY, MIN, type Client, type TestApp } from './helpers';
import { PNG, clientId, connect, messages, say, upload } from './chatKit';
import {
  gang,
  guest,
  ids,
  item,
  markReady,
  ok,
  pastTrip,
  readyItem,
  timeline,
  type Gang,
} from './mediaKit';

// The chat and Media (requirements §7): "Also add to Media" makes items from a message's
// photos and videos, which follow their message; the writer can add them later; items can be
// shared in the chat; and Media's files reach people who can see the item even when they can't
// see the chat message. Plus live updates.

let g: Gang;
let t: TestApp;
let owner: Client;
let mari: Client;
let theo: Client;
let tripId: string;

beforeEach(async () => {
  g = await gang();
  ({ t, owner, mari, theo } = g);
  tripId = g.trip.id;
});
afterEach(async () => {
  await t.close();
});

/** Sends photos (two unless told) with captions. */
async function sendPhotos(c: Client, addToMedia: boolean, n = 2): Promise<ChatMessage> {
  const uploads = [];
  for (let i = 0; i < n; i++) {
    uploads.push({ id: await upload(t, c, PNG, { mime: 'image/png' }), caption: `Shot ${i + 1}` });
  }
  return say(c, { uploads, addToMedia });
}

const mediaRows = () =>
  t.db.prepare('SELECT * FROM media_items ORDER BY taken_at, rowid').all() as {
    id: string;
    trip_id: string;
    source: string;
    status: string;
    message_id: string;
    attachment_id: string;
    caption: string;
    taken_at: number;
    taken_source: string;
  }[];

const chatMessage = async (c: Client, id: string) =>
  (await messages(c)).messages.find((m) => m.id === id)!;

describe('Also add to Media', () => {
  it('makes an item for each photo, in the current trip, shown once ready', async () => {
    t.clock.advance(MIN);
    const m = await sendPhotos(mari, true);
    const rows = mediaRows();
    expect(rows.map((r) => [r.trip_id, r.source, r.status, r.caption, r.taken_source])).toEqual([
      [tripId, 'chat', 'processing', 'Shot 1', 'chat'],
      [tripId, 'chat', 'processing', 'Shot 2', 'chat'],
    ]);
    expect(rows[0]!.taken_at).toBe(m.writtenAt);
    // The writer sees "Also in Media" (their own items, processing); others once ready.
    expect((await chatMessage(mari, m.id)).attachments.map((a) => a.mediaId)).toEqual(
      rows.map((r) => r.id),
    );
    expect((await chatMessage(theo, m.id)).attachments.map((a) => a.mediaId)).toEqual([null, null]);
    for (const r of rows) markReady(t, r.id);
    expect((await chatMessage(theo, m.id)).attachments.map((a) => a.mediaId)).toEqual(
      rows.map((r) => r.id),
    );
    const tl = await timeline(theo);
    // The same capture time: the timeline orders them by id.
    expect(ids(tl)).toEqual(rows.map((r) => r.id).sort());
    expect(tl.items.find((i) => i.id === rows[0]!.id)).toMatchObject({
      fromChat: true,
      caption: 'Shot 1',
    });
    const one = await item(theo, rows[0]!.id);
    expect(one).toMatchObject({
      takenSource: 'chat',
      chatMessageId: m.id,
      original: { name: 'chat-photo.png', mime: 'image/png', size: PNG.length },
    });
    // The display copy is the chat's own photo.
    expect(one.display).toBe(m.attachments[0]!.file!.url);
    // Editing the chat caption leaves Media's alone.
    await ok(mari.patch(`/api/chat/messages/${m.id}`, { text: 'Edited' }));
    expect((await item(theo, rows[0]!.id)).caption).toBe('Shot 1');
  });

  it('makes nothing without the toggle, and the writer can add them later', async () => {
    const m = await sendPhotos(mari, false);
    expect(mediaRows()).toEqual([]);
    expect((await theo.post(`/api/chat/messages/${m.id}/add-to-media`)).status).toBe(403);
    const after = await ok(mari.post<ChatMessage>(`/api/chat/messages/${m.id}/add-to-media`));
    expect(after.attachments.map((a) => a.addToMedia)).toEqual([true, true]);
    expect(after.attachments.every((a) => a.mediaId)).toBe(true);
    // Once only.
    await ok(mari.post(`/api/chat/messages/${m.id}/add-to-media`));
    expect(mediaRows()).toHaveLength(2);
    const text = await say(mari, 'Just words');
    expect((await mari.post(`/api/chat/messages/${text.id}/add-to-media`)).status).toBe(400);
  });

  it('follows its message: unsent leaves Media, restored comes back, erased is erased', async () => {
    const m = await sendPhotos(mari, true, 1);
    const [row] = mediaRows();
    markReady(t, row!.id);
    const files = t.db
      .prepare('SELECT file_id, owned FROM media_files WHERE media_id = ?')
      .all(row!.id) as {
      file_id: string;
      owned: number;
    }[];
    const theoSocket = await connect(t, theo);
    await ok(mari.del(`/api/chat/messages/${m.id}`));
    expect(await theoSocket.next('media-changed')).toEqual({ type: 'media-changed', tripId });
    expect(ids(await timeline(theo))).toEqual([]);
    expect(ids(await timeline(mari))).toEqual([]);
    expect((await mari.get(`/api/media/items/${row!.id}`)).status).toBe(404);
    await ok(mari.post(`/api/chat/messages/${m.id}/restore`));
    expect(ids(await timeline(theo))).toEqual([row!.id]);
    theoSocket.close();

    // Deleting the Media item takes it out of Media only.
    await ok(mari.del(`/api/media/items/${row!.id}`));
    expect((await chatMessage(theo, m.id)).attachments[0]!.file).not.toBeNull();
    await ok(owner.post(`/api/media/items/${row!.id}/restore`));

    // Erased with the message after 30 days in the chat's trash, the chat's files and its own.
    await ok(mari.del(`/api/chat/messages/${m.id}`));
    t.clock.advance(30 * DAY + MIN);
    expect(eraseChatTrash(t.s)).toBe(1);
    expect(mediaRows()).toEqual([]);
    for (const f of files) expect(t.s.files.row(f.file_id)).toBeUndefined();
  });

  it('takes an unsent chat photo off the trip cover, and updates messages sharing it', async () => {
    const m = await sendPhotos(mari, true, 1);
    const [row] = mediaRows();
    markReady(t, row!.id);
    await ok(owner.put(`/api/trips/${tripId}/cover-media`, { mediaId: row!.id }));
    const shared = await ok(
      theo.post<ChatMessage>(`/api/media/items/${row!.id}/share`, { clientId: clientId() }),
      201,
    );
    const rev = () =>
      (t.db.prepare('SELECT rev FROM messages WHERE id = ?').get(shared.id) as { rev: number }).rev;
    const before = rev();
    await ok(mari.del(`/api/chat/messages/${m.id}`));
    // The cover's file isn't served anymore, so the trip goes back to its fallback.
    const { trip } = await ok(theo.get<{ trip: Trip }>(`/api/trips/${tripId}`));
    expect(trip.cover).toBeNull();
    const setup = await ok(owner.get<TripSetupData>(`/api/trips/${tripId}/setup`));
    expect(setup.edits[0]!.changes).toEqual([
      { field: 'Cover', from: 'photo from Media', to: 'none (its chat message was deleted)' },
    ]);
    // The message sharing it changed (open apps refetch it) and shows it unavailable.
    expect(rev()).toBeGreaterThan(before);
    expect((await chatMessage(theo, shared.id)).media?.available).toBe(false);
    // Restored: back in Media and in the shared message (the cover stays as it is now).
    await ok(mari.post(`/api/chat/messages/${m.id}/restore`));
    expect((await chatMessage(theo, shared.id)).media?.available).toBe(true);
    expect((await item(theo, row!.id)).inUse).toEqual([]);
  });

  it('puts a guest’s photos in Media only if the current trip is theirs', async () => {
    const jess = await guest(g);
    t.clock.advance(MIN);
    await sendPhotos(jess.client, true, 1);
    expect(mediaRows().map((r) => r.trip_id)).toEqual([tripId]);
    // Once Golden Hour ends, a newer trip Jess isn't on becomes the current one (while her chat
    // window is still open for a week after Golden Hour): no Media item for her photos.
    t.clock.t = Date.UTC(2027, 1, 1, 20);
    await ok(
      owner.post('/api/trips', {
        name: 'Spring Fling',
        startDate: '2027-04-10',
        endDate: '2027-04-12',
        organizerIds: [g.id.owner],
      }),
    );
    await sendPhotos(jess.client, true, 1);
    expect(mediaRows()).toHaveLength(1);
  });
});

describe('share to chat', () => {
  it('posts the item, shown to each person as they can see it', async () => {
    const past = await pastTrip(g);
    const jess = await guest(g);
    t.clock.advance(MIN);
    const here = await readyItem(t, mari, tripId, { caption: 'Camp at dusk' });
    const there = await readyItem(t, mari, past.id, { caption: 'Last year' });
    const cid = clientId();
    const res = await theo.post<ChatMessage>(`/api/media/items/${here.id}/share`, {
      clientId: cid,
      text: 'Look at this',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      kind: 'text',
      text: 'Look at this',
      media: {
        id: here.id,
        type: 'photo',
        caption: 'Camp at dusk',
        tripName: 'Golden Hour',
        available: true,
      },
    });
    expect(res.body.media!.thumb).toMatch(/^\/api\/files\//);
    // The same clientId returns the same message.
    const again = await theo.post<ChatMessage>(`/api/media/items/${here.id}/share`, {
      clientId: cid,
    });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(res.body.id);

    const other = await ok(
      theo.post<ChatMessage>(`/api/media/items/${there.id}/share`, { clientId: clientId() }),
      201,
    );
    const forJess = await chatMessage(jess.client, other.id);
    expect(forJess.media).toEqual({
      id: there.id,
      type: 'photo',
      thumb: null,
      caption: '',
      tripName: '',
      durationMs: null,
      available: false,
    });
    expect((await chatMessage(jess.client, res.body.id)).media?.available).toBe(true);

    // Hidden later: unavailable to others; hidden items can't be shared.
    await ok(mari.put(`/api/media/items/${here.id}/hidden`, { hidden: true }));
    expect((await chatMessage(theo, res.body.id)).media?.available).toBe(false);
    expect((await chatMessage(mari, res.body.id)).media?.available).toBe(true);
    expect(
      (await mari.post(`/api/media/items/${here.id}/share`, { clientId: clientId() })).status,
    ).toBe(409);
  });

  it('needs the chat’s posting rights', async () => {
    const jess = await guest(g);
    t.clock.advance(MIN);
    const a = await readyItem(t, mari, tripId);
    // After the guest window closes, Jess still sees Media but can't post.
    t.clock.t = Date.UTC(2027, 1, 20, 18);
    expect((await item(jess.client, a.id)).can.share).toBe(false);
    expect(
      (await jess.client.post(`/api/media/items/${a.id}/share`, { clientId: clientId() })).status,
    ).toBe(403);
  });
});

describe('files', () => {
  it('serves a chat photo in Media to a guest who can’t see the message', async () => {
    // Written before Jess's window opened: she can't see the message, only the Media item.
    const m = await sendPhotos(mari, true, 1);
    const plain = await sendPhotos(mari, false, 1);
    const [row] = mediaRows();
    markReady(t, row!.id);
    t.clock.advance(MIN);
    const jess = await guest(g);
    const seen = await item(jess.client, row!.id);
    expect(seen.chatMessageId).toBeNull();
    expect(seen.display).toBe(m.attachments[0]!.file!.url);
    expect((await jess.client.get(seen.display!)).status).toBe(200);
    expect((await jess.client.get(seen.thumb!)).status).toBe(200);
    // Range, as for chat files.
    const part = await jess.client.get(seen.display!, { range: 'bytes=0-3' });
    expect(part.status).toBe(206);
    // A chat photo not in Media stays the chat's.
    expect((await jess.client.get(plain.attachments[0]!.file!.url)).status).toBe(404);
    // Another trip's Media files are a 404.
    const past = await pastTrip(g);
    const other = await readyItem(t, mari, past.id);
    expect((await jess.client.get(other.thumb!)).status).toBe(404);
    expect((await theo.get(other.thumb!)).status).toBe(200);
    // Hidden: only the uploader and admins.
    await ok(mari.put(`/api/media/items/${other.id}/hidden`, { hidden: true }));
    expect((await theo.get(other.thumb!)).status).toBe(404);
    expect((await owner.get(other.thumb!)).status).toBe(200);
  });
});

describe('live updates', () => {
  it('tells only people who can see the trip', async () => {
    const past = await pastTrip(g);
    const jess = await guest(g);
    const jessSocket = await connect(t, jess.client);
    const theoSocket = await connect(t, theo);
    const a = await readyItem(t, mari, past.id);
    expect(await theoSocket.next('media-changed')).toEqual({
      type: 'media-changed',
      tripId: past.id,
    });
    await ok(theo.put(`/api/media/items/${a.id}/favorite`, { on: true }));
    const b = await readyItem(t, mari, tripId);
    expect(await jessSocket.next('media-changed')).toEqual({ type: 'media-changed', tripId });
    await ok(jess.client.post(`/api/media/items/${b.id}/comments`, { body: 'Nice' }), 201);
    expect(await theoSocket.next('media-changed')).toEqual({
      type: 'media-changed',
      tripId: past.id,
    });
    // Jess never heard about the other trip.
    expect(
      jessSocket.events.filter((e) => e.type === 'media-changed' && e.tripId === past.id),
    ).toEqual([]);
    jessSocket.close();
    theoSocket.close();
    void ({} as MediaItem);
  });
});
