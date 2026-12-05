import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, MediaItem, Trip } from '@dg/shared';
import { whoAdded } from '../src/media/maintenance';
import { MIN, type Client, type TestApp } from './helpers';
import { clientId, connect, say, upload } from './chatKit';
import { createTrip } from './moneyKit';
import {
  PNG,
  addItem,
  alerts,
  gang,
  ids,
  item,
  markReady,
  ok,
  readyItem,
  timeline,
  type Gang,
} from './mediaKit';

// Fixes from the milestone 5 review: who hears about tags and duplicates of hidden items,
// admins and other people's unfinished uploads in the trash, limits on tagging and edits, the
// trip cover, deleting a trip, fallback covers following chat messages, "Add to Media" after a
// delete in Media, and the digest's names.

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

const tag = (c: Client, id: string, userId: string, on = true) =>
  c.put<MediaItem>(`/api/media/items/${id}/tags`, { userId, on });

describe('tag alerts', () => {
  it('waits while the item is hidden from the person tagged, and goes out once it isn’t', async () => {
    const a = await readyItem(t, mari, tripId, { caption: 'Secret caption' });
    await ok(mari.put(`/api/media/items/${a.id}/hidden`, { hidden: true }));
    // An admin can still tag someone in it, but they aren't told about a photo they can't see.
    await ok(tag(owner, a.id, g.id.theo));
    expect(alerts(t, g.id.theo, 'media_tagged')).toEqual([]);
    await ok(mari.put(`/api/media/items/${a.id}/hidden`, { hidden: false }));
    expect(alerts(t, g.id.theo, 'media_tagged')).toMatchObject([
      { mediaId: a.id, body: 'Secret caption' },
    ]);
    // Once only.
    await ok(mari.put(`/api/media/items/${a.id}/hidden`, { hidden: true }));
    await ok(mari.put(`/api/media/items/${a.id}/hidden`, { hidden: false }));
    expect(alerts(t, g.id.theo, 'media_tagged')).toHaveLength(1);
  });

  it('waits for an item deleted while processing, until it’s restored', async () => {
    const a = await addItem(t, mari, tripId, { tags: [g.id.theo] });
    await ok(mari.del(`/api/media/items/${a.id}`));
    // Its conversion finishes in the trash.
    markReady(t, a.id);
    expect(alerts(t, g.id.theo, 'media_tagged')).toEqual([]);
    await ok(mari.post(`/api/media/items/${a.id}/restore`));
    expect(alerts(t, g.id.theo, 'media_tagged')).toMatchObject([{ mediaId: a.id }]);
  });

  it('waits for an item hidden while processing', async () => {
    const a = await addItem(t, mari, tripId, { tags: [g.id.theo] });
    await ok(mari.put(`/api/media/items/${a.id}/hidden`, { hidden: true }));
    markReady(t, a.id);
    expect(alerts(t, g.id.theo, 'media_tagged')).toEqual([]);
    await ok(mari.put(`/api/media/items/${a.id}/hidden`, { hidden: false }));
    expect(alerts(t, g.id.theo, 'media_tagged')).toHaveLength(1);
  });
});

describe('duplicates of hidden items', () => {
  it('don’t name the first item to someone who can’t see it', async () => {
    const first = await readyItem(t, mari, tripId);
    await ok(owner.put(`/api/media/items/${first.id}/hidden`, { hidden: true }));
    const dup = async (c: Client) => {
      const made = await addItem(t, c, tripId);
      t.db
        .prepare("UPDATE media_items SET status = 'duplicate', duplicate_of = ? WHERE id = ?")
        .run(first.id, made.id);
      return item(c, made.id);
    };
    expect((await dup(theo)).duplicateOf).toBeNull();
    // The uploader and admins can see it, so it's named to them.
    expect((await dup(owner)).duplicateOf).toMatchObject({ id: first.id });
    expect((await dup(mari)).duplicateOf).toMatchObject({ id: first.id });
    // Nor one in the trash.
    await ok(mari.put(`/api/media/items/${first.id}/hidden`, { hidden: false }));
    await ok(mari.del(`/api/media/items/${first.id}`));
    expect((await dup(theo)).duplicateOf).toBeNull();
  });
});

describe('the trash', () => {
  it('keeps someone else’s unfinished upload from admins once it’s deleted', async () => {
    const failed = await addItem(t, mari, tripId);
    t.db.prepare("UPDATE media_items SET status = 'failed' WHERE id = ?").run(failed.id);
    const processing = await addItem(t, mari, tripId);
    const ready = await readyItem(t, mari, tripId);
    for (const a of [failed, processing, ready]) await ok(mari.del(`/api/media/items/${a.id}`));
    const trash = (c: Client) => ok(c.get<{ items: { id: string }[] }>('/api/media/trash'));
    expect(ids(await trash(owner))).toEqual([ready.id]);
    expect((await timeline(owner)).trashCount).toBe(1);
    for (const a of [failed, processing]) {
      expect((await owner.get(`/api/media/items/${a.id}?trash=1`)).status).toBe(404);
      expect((await owner.get(`/api/media/items/${a.id}/original`)).status).toBe(404);
      expect((await owner.post(`/api/media/items/${a.id}/restore`)).status).toBe(404);
    }
    // The uploader still has all three.
    expect(new Set(ids(await trash(mari)))).toEqual(new Set([failed.id, processing.id, ready.id]));
    expect((await timeline(mari)).trashCount).toBe(3);
    expect((await mari.get(`/api/media/items/${failed.id}?trash=1`)).status).toBe(200);
  });
});

describe('limits', () => {
  it('limits tagging others, and favorites, reactions and edits, per minute', async () => {
    const a = await readyItem(t, theo, tripId);
    const b = await readyItem(t, theo, tripId);
    for (let i = 0; i < 60; i++) t.s.limits.hit(`media-tag:${g.id.theo}`, MIN);
    expect((await tag(theo, a.id, g.id.mari)).status).toBe(429);
    // Tagging yourself tells nobody.
    await ok(tag(theo, a.id, g.id.theo));
    expect(alerts(t, g.id.mari, 'media_tagged')).toEqual([]);
    t.clock.advance(MIN + 1);
    await ok(tag(theo, a.id, g.id.mari));

    for (let i = 0; i < 120; i++) t.s.limits.hit(`media-edit:${g.id.theo}`, MIN);
    expect((await theo.put(`/api/media/items/${b.id}/favorite`, { on: true })).status).toBe(429);
    expect(
      (await theo.put(`/api/media/items/${b.id}/reactions`, { emoji: '🔥', on: true })).status,
    ).toBe(429);
    expect((await theo.patch(`/api/media/items/${b.id}`, { caption: 'x' })).status).toBe(429);
    t.clock.advance(MIN + 1);
    await ok(theo.put(`/api/media/items/${b.id}/favorite`, { on: true }));
  });
});

describe('trip covers', () => {
  it('removes an uploaded cover', async () => {
    const res = await t.app.inject({
      method: 'PUT',
      url: `/api/trips/${tripId}/cover?accent=%23f5a623`,
      payload: PNG,
      headers: { ...owner.headers(), 'content-type': 'image/png' },
    });
    expect(res.statusCode).toBe(200);
    const fileId = (JSON.parse(res.body) as { trip: Trip }).trip.cover!.url.split('/').pop()!;
    const { trip } = await ok(
      owner.patch<{ trip: Trip }>(`/api/trips/${tripId}`, { removeCover: true }),
    );
    expect(trip.cover).toBeNull();
    expect(t.s.files.read(fileId)).toBeNull();
  });

  it('follows a chat photo shown as the fallback cover when its message is unsent or restored', async () => {
    const m = await say(mari, {
      uploads: [{ id: await upload(t, mari, PNG, { mime: 'image/png' }), caption: 'Ridge' }],
      addToMedia: true,
    });
    const mediaId = (
      t.db.prepare('SELECT id FROM media_items WHERE message_id = ?').get(m.id) as { id: string }
    ).id;
    markReady(t, mediaId);
    await ok(theo.put(`/api/media/items/${mediaId}/favorite`, { on: true }));
    const cover = async () =>
      (await ok(theo.get<{ trip: Trip }>(`/api/trips/${tripId}`))).trip.cover;
    expect(await cover()).toMatchObject({ source: 'favorite' });
    const socket = await connect(t, theo);
    await ok(mari.del(`/api/chat/messages/${m.id}`));
    await socket.next('trips-changed');
    expect(await cover()).toBeNull();
    await ok(mari.post(`/api/chat/messages/${m.id}/restore`));
    await socket.next('trips-changed');
    expect(await cover()).toMatchObject({ source: 'favorite' });
    socket.close();
  });
});

describe('deleting a trip', () => {
  it('updates chat messages sharing its items', async () => {
    const later = await createTrip(owner, [g.id.owner], {
      name: 'Blue Hour',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    const a = await readyItem(t, mari, later.id);
    const shared = await ok(
      mari.post<ChatMessage>(`/api/media/items/${a.id}/share`, { clientId: clientId(), text: '' }),
      201,
    );
    expect(shared.media).toMatchObject({ id: a.id });
    const rev = () =>
      (t.db.prepare('SELECT rev FROM messages WHERE id = ?').get(shared.id) as { rev: number }).rev;
    const was = rev();
    await ok(owner.del(`/api/trips/${later.id}`));
    expect(rev()).toBeGreaterThan(was);
  });
});

describe('Add to Media again', () => {
  it('brings back items the writer deleted in Media', async () => {
    const m = await say(mari, {
      uploads: [{ id: await upload(t, mari, PNG, { mime: 'image/png' }), caption: 'Ridge' }],
      addToMedia: true,
    });
    const mediaId = (
      t.db.prepare('SELECT id FROM media_items WHERE message_id = ?').get(m.id) as { id: string }
    ).id;
    markReady(t, mediaId);
    await ok(mari.del(`/api/media/items/${mediaId}`));
    expect(ids(await timeline(theo))).toEqual([]);
    const after = await ok(mari.post<ChatMessage>(`/api/chat/messages/${m.id}/add-to-media`));
    expect(after.attachments[0]!.mediaId).toBe(mediaId);
    expect(ids(await timeline(theo))).toEqual([mediaId]);
  });
});

describe('the daily digest', () => {
  it('names three people, then "and N others"', () => {
    expect(whoAdded(['Sandy'])).toBe('Sandy');
    expect(whoAdded(['Sandy', 'Chef', 'Dusty'])).toBe('Sandy, Chef and Dusty');
    expect(whoAdded(['Sandy', 'Chef', 'Dusty', 'Big Mike'])).toBe('Sandy, Chef, Dusty and 1 other');
    expect(whoAdded(['Sandy', 'Chef', 'Dusty', 'Big Mike', 'Scout'])).toBe(
      'Sandy, Chef, Dusty and 2 others',
    );
  });
});
