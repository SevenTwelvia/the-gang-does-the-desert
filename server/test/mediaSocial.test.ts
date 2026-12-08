import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  HomeData,
  MediaBadge,
  MediaItem,
  PersonProfile,
  SearchResults,
  Trip,
  TripSetupData,
} from '@dg/shared';
import { runMaintenance } from '../src/maintenance';
import { sendDigests } from '../src/media/maintenance';
import { DAY, HOUR, MIN, type Client, type TestApp } from './helpers';
import { subscribePush } from './moneyKit';
import {
  addItem,
  alerts,
  gang,
  guest,
  item,
  markReady,
  ok,
  pastTrip,
  readyItem,
  timeline,
  type Gang,
} from './mediaKit';

// Media around the app: alerts (comments, tags, take-downs), the daily digest, the badge,
// search, Home, profiles and trip covers.

let g: Gang;
let t: TestApp;
let owner: Client;
let mari: Client;
let theo: Client;
let tripId: string;
let nick: { owner: string; mari: string; theo: string };

beforeEach(async () => {
  g = await gang();
  ({ t, owner, mari, theo } = g);
  tripId = g.trip.id;
  nick = {
    owner: (await owner.me())!.nickname,
    mari: (await mari.me())!.nickname,
    theo: (await theo.me())!.nickname,
  };
});
afterEach(async () => {
  await t.close();
});

describe('alerts', () => {
  it('tells the uploader about comments (not their own), pushed under Media', async () => {
    const phone = await subscribePush(mari);
    const a = await readyItem(t, mari, tripId, { caption: 'Ridge' });
    await ok(mari.post(`/api/media/items/${a.id}/comments`, { body: 'My own' }), 201);
    await ok(theo.post(`/api/media/items/${a.id}/comments`, { body: 'Stunning   shot' }), 201);
    expect(alerts(t, g.id.mari)).toMatchObject([
      {
        type: 'media_comment',
        mediaId: a.id,
        title: `${nick.theo} commented on your photo`,
        body: 'Stunning shot',
        url: `/media/item/${a.id}`,
      },
    ]);
    expect(t.pushes.filter((p) => p.endpoint === phone).map((p) => p.message.title)).toEqual([
      `${nick.theo} commented on your photo`,
    ]);
    // Media alerts off: stored, not pushed.
    await ok(mari.patch('/api/me', { notify: { media: false } }));
    await ok(owner.post(`/api/media/items/${a.id}/comments`, { body: 'Agreed' }), 201);
    expect(alerts(t, g.id.mari)).toHaveLength(2);
    expect(t.pushes.filter((p) => p.endpoint === phone)).toHaveLength(1);
  });

  it('lists Media alerts on their own (?kind=media), so the Media screen can show them', async () => {
    const a = await readyItem(t, mari, tripId, { caption: 'Ridge' });
    await ok(theo.post(`/api/media/items/${a.id}/comments`, { body: 'Stunning' }), 201);
    await ok(theo.put(`/api/media/items/${a.id}/tags`, { userId: g.id.mari, on: true }));
    type List = { notifications: Array<{ id: string; type: string; readAt: number | null }> };
    const media = await ok<List>(mari.get('/api/notifications?kind=media'));
    expect(media.notifications.map((n) => n.type).sort()).toEqual([
      'media_comment',
      'media_tagged',
    ]);
    expect((await ok<List>(mari.get('/api/notifications?kind=money'))).notifications).toEqual([]);
    // Marking them read by kind leaves other kinds alone.
    const read = await ok<List>(mari.post('/api/notifications/read?kind=media', {}));
    expect(read.notifications.every((n) => n.readAt !== null)).toBe(true);
  });

  it('tells people tagged at upload once the item is ready, and later tags at once', async () => {
    const a = await addItem(t, mari, tripId, { tags: [g.id.theo, g.id.mari] });
    expect(alerts(t, g.id.theo)).toEqual([]);
    markReady(t, a.id);
    expect(alerts(t, g.id.theo)).toMatchObject([
      { type: 'media_tagged', mediaId: a.id, title: `${nick.mari} tagged you in a photo` },
    ]);
    // Self-tags tell nobody; a second ready call doesn't repeat it.
    expect(alerts(t, g.id.mari)).toEqual([]);
    t.db.prepare("UPDATE media_items SET status = 'ready' WHERE id = ?").run(a.id);
    const { onItemReady } = await import('../src/media/ready');
    onItemReady(t.s, a.id);
    expect(alerts(t, g.id.theo)).toHaveLength(1);
    await ok(theo.put(`/api/media/items/${a.id}/tags`, { userId: g.id.owner, on: true }));
    expect(alerts(t, g.id.owner)).toMatchObject([
      { type: 'media_tagged', title: `${nick.theo} tagged you in a photo` },
    ]);
    // Removing and adding the tag again doesn't repeat it.
    await ok(owner.put(`/api/media/items/${a.id}/tags`, { userId: g.id.owner, on: false }));
    await ok(mari.put(`/api/media/items/${a.id}/tags`, { userId: g.id.owner, on: true }));
    expect(alerts(t, g.id.owner)).toHaveLength(1);
  });

  it('never repeats a tag alert, even after read alerts are pruned', async () => {
    const a = await readyItem(t, mari, tripId);
    await ok(mari.put(`/api/media/items/${a.id}/tags`, { userId: g.id.theo, on: true }));
    expect(alerts(t, g.id.theo, 'media_tagged')).toHaveLength(1);
    await ok(theo.post('/api/notifications/read?kind=media', {}));
    // Maintenance prunes read alerts after 180 days.
    t.clock.advance(181 * DAY);
    runMaintenance(t.s);
    expect(alerts(t, g.id.theo, 'media_tagged')).toEqual([]);
    // Hiding and unhiding, deleting and restoring, or tagging again tell nobody again.
    await ok(mari.put(`/api/media/items/${a.id}/hidden`, { hidden: true }));
    await ok(mari.put(`/api/media/items/${a.id}/hidden`, { hidden: false }));
    await ok(mari.del(`/api/media/items/${a.id}`));
    await ok(owner.post(`/api/media/items/${a.id}/restore`, {}));
    await ok(mari.put(`/api/media/items/${a.id}/tags`, { userId: g.id.theo, on: false }));
    await ok(owner.put(`/api/media/items/${a.id}/tags`, { userId: g.id.theo, on: true }));
    expect(alerts(t, g.id.theo, 'media_tagged')).toEqual([]);
  });

  it('tells the uploader and admins about take-down requests, and the requester the outcome', async () => {
    const a = await readyItem(t, mari, tripId);
    await ok(theo.post(`/api/media/items/${a.id}/takedown`, { reason: 'Not my best angle' }));
    expect(alerts(t, g.id.mari)).toMatchObject([
      {
        type: 'media_takedown',
        requester: nick.theo,
        reason: 'Not my best angle',
        title: `${nick.theo} asked to take down your photo`,
        body: '“Not my best angle”',
      },
    ]);
    expect(alerts(t, g.id.owner)).toMatchObject([
      { type: 'media_takedown', title: `${nick.theo} asked to take down ${nick.mari}’s photo` },
    ]);
    await ok(mari.del(`/api/media/items/${a.id}`));
    expect(alerts(t, g.id.theo)).toMatchObject([
      {
        type: 'media_takedown_done',
        outcome: 'deleted',
        title: `${nick.mari} deleted the photo you asked about`,
      },
    ]);
  });
});

describe('the daily digest', () => {
  const digests = (id: string) => alerts(t, id, 'media_digest');
  // Items arrive after everyone joined.
  beforeEach(() => t.clock.advance(MIN));

  it('goes out at 7 PM camp time, once a day, only with new items from others', async () => {
    const a = await readyItem(t, mari, tripId);
    await readyItem(t, mari, tripId);
    // 10 AM: too early.
    expect(sendDigests(t.s)).toBe(0);
    t.clock.advance(9 * HOUR + 30 * MIN);
    expect(sendDigests(t.s)).toBe(2);
    expect(digests(g.id.theo)).toMatchObject([
      {
        title: '2 new photos in 2027 · Golden Hour',
        body: `${nick.mari} added photos to Golden Hour.`,
        url: `/media?trip=${tripId}`,
        tripId,
        count: 2,
      },
    ]);
    expect(digests(g.id.mari)).toEqual([]);
    // Once a day: Theo's photo an hour later reaches only Marisol (her first today).
    t.clock.advance(MIN);
    await readyItem(t, theo, tripId);
    t.clock.advance(HOUR);
    expect(sendDigests(t.s)).toBe(1);
    expect(digests(g.id.mari)).toMatchObject([
      {
        title: '1 new photo in 2027 · Golden Hour',
        body: `${nick.theo} added a photo to Golden Hour.`,
      },
    ]);
    // Next evening: Dustin gets Theo's, which came after his last one.
    t.clock.advance(DAY);
    expect(sendDigests(t.s)).toBe(1);
    expect(digests(g.id.owner)[0]).toMatchObject({
      title: '1 new photo in 2027 · Golden Hour',
      body: `${nick.theo} added a photo to Golden Hour.`,
    });
    expect(digests(g.id.owner)).toHaveLength(2);
    expect(digests(g.id.theo)).toHaveLength(1);
    // A day with nothing new: nothing.
    t.clock.advance(DAY);
    expect(sendDigests(t.s)).toBe(0);
    void a;
  });

  it('skips what the person already saw in Media, and gives guests only their trips', async () => {
    const past = await pastTrip(g);
    const jess = await guest(g);
    await readyItem(t, mari, past.id);
    await ok(theo.post<MediaBadge>('/api/media/seen'));
    t.clock.advance(MIN);
    await readyItem(t, mari, tripId, { mime: 'video/mp4', name: 'clip.mp4' });
    t.clock.advance(9 * HOUR + 30 * MIN);
    sendDigests(t.s);
    expect(digests(jess.id)).toMatchObject([
      { title: '1 new video in 2027 · Golden Hour', count: 1 },
    ]);
    expect(digests(g.id.theo)).toMatchObject([
      { title: '1 new video in 2027 · Golden Hour', count: 1 },
    ]);
    expect(digests(g.id.owner)).toMatchObject([
      {
        title: '1 new video in 2027 · Golden Hour',
        body: `${nick.mari} added a video to Golden Hour. Plus 1 more on another trip.`,
        count: 2,
      },
    ]);
  });

  it('names who added the most first, and "and N others" past three', async () => {
    const extra = [];
    for (const [i, c] of [mari, mari, theo, owner].entries()) {
      extra.push(await readyItem(t, c, tripId));
      void i;
    }
    t.clock.advance(9 * HOUR + 30 * MIN);
    sendDigests(t.s);
    expect(digests(g.id.owner)[0]).toMatchObject({
      title: '3 new photos in 2027 · Golden Hour',
      body: `${nick.mari} and ${nick.theo} added photos to Golden Hour.`,
    });
  });
});

describe('the badge', () => {
  it('counts ready items from others since Media was last opened', async () => {
    const badge = (c: Client) => ok(c.get<MediaBadge>('/api/media/badge'));
    expect(await badge(theo)).toEqual({ count: 0 });
    const a = await addItem(t, mari, tripId);
    expect(await badge(theo)).toEqual({ count: 0 });
    t.clock.advance(MIN);
    markReady(t, a.id);
    await readyItem(t, theo, tripId);
    expect(await badge(theo)).toEqual({ count: 1 });
    expect(await badge(mari)).toEqual({ count: 1 });
    expect(await ok(theo.post<MediaBadge>('/api/media/seen'))).toEqual({ count: 0 });
    expect(await badge(theo)).toEqual({ count: 0 });
    // Hidden items don't count for others.
    t.clock.advance(MIN);
    const b = await readyItem(t, mari, tripId);
    await ok(mari.put(`/api/media/items/${b.id}/hidden`, { hidden: true }));
    expect(await badge(theo)).toEqual({ count: 0 });
    // A guest counts only their trip, from when they joined.
    const past = await pastTrip(g);
    t.clock.advance(MIN);
    const jess = await guest(g);
    t.clock.advance(MIN);
    await readyItem(t, mari, past.id);
    await readyItem(t, mari, tripId);
    expect(await badge(jess.client)).toEqual({ count: 1 });
  });

  it('still counts from when someone joined after a daily digest, until Media opens', async () => {
    const badge = (c: Client) => ok(c.get<MediaBadge>('/api/media/badge'));
    t.clock.advance(MIN);
    await readyItem(t, mari, tripId);
    // Jess joins after that photo, then gets the evening digest about a later one.
    t.clock.advance(MIN);
    const jess = await guest(g);
    t.clock.advance(MIN);
    await readyItem(t, mari, tripId);
    t.clock.advance(9 * HOUR + 30 * MIN);
    sendDigests(t.s);
    expect(alerts(t, jess.id, 'media_digest')).toHaveLength(1);
    expect(await badge(jess.client)).toEqual({ count: 1 });
  });
});

describe('search', () => {
  it('finds captions, hashtags and people tagged, only in items the searcher can see', async () => {
    const past = await pastTrip(g);
    const jess = await guest(g);
    const a = await readyItem(t, mari, tripId, {
      caption: 'Golden hour from the ridge',
      hashtags: ['sunset'],
    });
    t.clock.advance(-MIN);
    const b = await readyItem(t, theo, past.id, { caption: 'Ridge at noon' });
    t.clock.advance(MIN);
    const c = await readyItem(t, theo, tripId, { tags: [g.id.mari] });
    const search = async (u: Client, q: string, kind = 'all') =>
      (await ok(u.get<SearchResults>(`/api/search?q=${encodeURIComponent(q)}&kind=${kind}`))).media;
    expect((await search(owner, 'ridg')).map((h) => [h.item.id, h.matchedIn, h.tripName])).toEqual([
      [a.id, 'caption', 'Golden Hour'],
      [b.id, 'caption', 'Dust Devils'],
    ]);
    expect((await search(jess.client, 'ridge')).map((h) => h.item.id)).toEqual([a.id]);
    expect((await search(owner, '#sunset', 'media')).map((h) => [h.item.id, h.matchedIn])).toEqual([
      [a.id, 'hashtag'],
    ]);
    expect((await search(owner, nick.mari)).map((h) => [h.item.id, h.matchedIn])).toEqual([
      [c.id, 'person'],
    ]);
    expect(await search(owner, 'ridge', 'chat')).toEqual([]);
    // Edits, hiding and the trash keep it in step.
    await ok(mari.patch(`/api/media/items/${a.id}`, { caption: 'Sunrise at camp' }));
    expect((await search(owner, 'ridge')).map((h) => h.item.id)).toEqual([b.id]);
    await ok(theo.put(`/api/media/items/${b.id}/hidden`, { hidden: true }));
    expect((await search(mari, 'ridge')).map((h) => h.item.id)).toEqual([]);
    expect((await search(owner, 'ridge')).map((h) => h.item.id)).toEqual([b.id]);
    await ok(theo.del(`/api/media/items/${b.id}`));
    expect(await search(owner, 'ridge')).toEqual([]);
    await ok(owner.post(`/api/media/items/${b.id}/restore`));
    expect((await search(owner, 'ridge')).map((h) => h.item.id)).toEqual([b.id]);
    // A rename finds the tag by the new name.
    await ok(owner.put(`/api/people/${g.id.mari}/nickname`, { nickname: 'Sandy' }));
    expect((await search(theo, 'sandy')).map((h) => h.item.id)).toEqual([c.id]);
  });
});

describe('Home and profiles', () => {
  it('gives Home the current trip’s count and the top of Best of', async () => {
    let home = await ok(theo.get<HomeData>('/api/home'));
    expect(home.media).toEqual({ tripId, count: 0, bestOf: [] });
    const items: MediaItem[] = [];
    for (let i = 0; i < 6; i++) {
      t.clock.advance(MIN);
      items.push(await readyItem(t, mari, tripId));
    }
    for (const it of items.slice(0, 5)) {
      await ok(owner.put(`/api/media/items/${it.id}/favorite`, { on: true }));
      await ok(theo.put(`/api/media/items/${it.id}/favorite`, { on: true }));
    }
    home = await ok(theo.get<HomeData>('/api/home'));
    expect(home.media!.count).toBe(6);
    expect(home.media!.bestOf.map((x) => x.id)).toEqual(items.slice(0, 4).map((x) => x.id));
  });

  it('counts someone’s uploads the viewer can see', async () => {
    const past = await pastTrip(g);
    const jess = await guest(g);
    await readyItem(t, mari, tripId);
    await readyItem(t, mari, past.id);
    const hidden = await readyItem(t, mari, tripId);
    await ok(mari.put(`/api/media/items/${hidden.id}/hidden`, { hidden: true }));
    await addItem(t, mari, tripId);
    const uploads = async (c: Client) =>
      (await ok(c.get<{ person: PersonProfile }>(`/api/people/${g.id.mari}`))).person.uploads;
    expect(await uploads(theo)).toBe(2);
    expect(await uploads(owner)).toBe(3);
    expect(await uploads(mari)).toBe(3);
    expect(await uploads(jess.client)).toBe(1);
  });
});

describe('trip covers', () => {
  it('uses a photo from Media as the cover, organizers and admins only', async () => {
    const a = await readyItem(t, theo, tripId);
    t.db.prepare("UPDATE media_items SET accent = '#336699' WHERE id = ?").run(a.id);
    expect((await mari.put(`/api/trips/${tripId}/cover-media`, { mediaId: a.id })).status).toBe(
      403,
    );
    const { trip } = await ok(
      owner.put<{ trip: Trip }>(`/api/trips/${tripId}/cover-media`, { mediaId: a.id }),
    );
    const display = (await item(owner, a.id)).display;
    expect(trip.cover?.url).toBe(display);
    expect(trip.cover?.accent).toMatch(/^#[0-9a-f]{6}$/);
    const setup = await ok(owner.get<TripSetupData>(`/api/trips/${tripId}/setup`));
    expect(setup.edits[0]!.changes).toEqual([
      { field: 'Cover', from: 'none', to: 'photo from Media' },
    ]);
    // A video, another trip's photo or one still processing won't do.
    const v = await readyItem(t, theo, tripId, { mime: 'video/mp4', name: 'v.mp4' });
    expect((await owner.put(`/api/trips/${tripId}/cover-media`, { mediaId: v.id })).status).toBe(
      400,
    );
    const past = await pastTrip(g);
    const other = await readyItem(t, theo, past.id);
    expect(
      (await owner.put(`/api/trips/${tripId}/cover-media`, { mediaId: other.id })).status,
    ).toBe(404);
    // Still processing: only Theo sees it.
    const p = await addItem(t, theo, tripId);
    expect((await owner.put(`/api/trips/${tripId}/cover-media`, { mediaId: p.id })).status).toBe(
      404,
    );

    // Everyone who sees the trip gets the cover's file.
    const jess = await guest(g);
    expect((await jess.client.get(display!)).status).toBe(200);
    // Removing the cover keeps the photo's file.
    await ok(owner.patch(`/api/trips/${tripId}`, { removeCover: true }));
    expect((await item(theo, a.id)).inUse).toEqual([]);
    expect((await theo.get(display!)).status).toBe(200);
  });

  it('hiding the cover photo takes it off; uploading a cover frees the Media one', async () => {
    const a = await readyItem(t, theo, tripId);
    await ok(owner.put(`/api/trips/${tripId}/cover-media`, { mediaId: a.id }));
    await ok(theo.put(`/api/media/items/${a.id}/hidden`, { hidden: true }));
    let trip = (await ok(mari.get<{ trip: Trip }>(`/api/trips/${tripId}`))).trip;
    expect(trip.cover).toBeNull();
    await ok(theo.put(`/api/media/items/${a.id}/hidden`, { hidden: false }));
    await ok(owner.put(`/api/trips/${tripId}/cover-media`, { mediaId: a.id }));
    const display = (await item(owner, a.id)).display!;
    const upload = await t.app.inject({
      method: 'PUT',
      url: `/api/trips/${tripId}/cover?accent=%23aa5500`,
      payload: (await import('./chatKit')).PNG,
      headers: { ...owner.headers(), 'content-type': 'image/png' },
    });
    expect(upload.statusCode).toBe(200);
    trip = (await ok(mari.get<{ trip: Trip }>(`/api/trips/${tripId}`))).trip;
    expect(trip.cover?.url).not.toBe(display);
    expect((await item(theo, a.id)).inUse).toEqual([]);
    expect((await theo.get(display)).status).toBe(200);
    expect((await theo.del(`/api/media/items/${a.id}`)).status).toBe(200);
  });

  it('falls back to the most-favorited photo', async () => {
    const a = await readyItem(t, mari, tripId);
    const b = await readyItem(t, theo, tripId);
    let trip = (await ok(mari.get<{ trip: Trip }>(`/api/trips/${tripId}`))).trip;
    expect(trip.cover).toBeNull();
    await ok(owner.put(`/api/media/items/${b.id}/favorite`, { on: true }));
    trip = (await ok(mari.get<{ trip: Trip }>(`/api/trips/${tripId}`))).trip;
    expect(trip.cover?.url).toBe((await item(mari, b.id)).display);
    await ok(owner.put(`/api/media/items/${a.id}/favorite`, { on: true }));
    await ok(theo.put(`/api/media/items/${a.id}/favorite`, { on: true }));
    trip = (await ok(mari.get<{ trip: Trip }>(`/api/trips/${tripId}`))).trip;
    expect(trip.cover?.url).toBe((await item(mari, a.id)).display);
    // Hidden photos never stand in.
    await ok(mari.put(`/api/media/items/${a.id}/hidden`, { hidden: true }));
    trip = (await ok(theo.get<{ trip: Trip }>(`/api/trips/${tripId}`))).trip;
    expect(trip.cover?.url).toBe((await item(theo, b.id)).display);
    // A guest gets the fallback's file too.
    const jess = await guest(g);
    expect((await jess.client.get(trip.cover!.url)).status).toBe(200);
  });

  it('deleting a trip erases its photos and videos', async () => {
    const next = await ok(
      owner.post<{ trip: Trip }>('/api/trips', {
        name: 'Spring Fling',
        startDate: '2027-04-10',
        endDate: '2027-04-12',
        organizerIds: [g.id.owner],
      }),
    );
    const id = next.trip.id;
    const a = await readyItem(t, mari, id);
    const b = await readyItem(t, theo, id);
    await ok(theo.del(`/api/media/items/${b.id}`));
    await addItem(t, theo, id);
    await ok(owner.put(`/api/trips/${id}/cover-media`, { mediaId: a.id }));
    const setup = await ok(owner.get<TripSetupData>(`/api/trips/${id}/setup`));
    expect(setup.mediaCount).toBe(2);
    const files = (
      t.db
        .prepare(
          'SELECT f.file_id FROM media_files f JOIN media_items m ON m.id = f.media_id WHERE m.trip_id = ?',
        )
        .all(id) as { file_id: string }[]
    ).map((f) => f.file_id);
    expect((await owner.del(`/api/trips/${id}`)).status).toBe(200);
    expect(t.db.prepare('SELECT count(*) AS n FROM media_items').get()).toEqual({ n: 0 });
    for (const f of files) expect(t.s.files.row(f)).toBeUndefined();
    void timeline;
  });
});
