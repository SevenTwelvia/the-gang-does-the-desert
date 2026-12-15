import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MediaItem, MediaTile } from '@dg/shared';
import { runMediaMaintenance } from '../src/media/maintenance';
import { DAY, HOUR, MIN, type Client, type TestApp } from './helpers';
import {
  PHOTO,
  addItem,
  gang,
  guest,
  ids,
  item,
  markReady,
  ok,
  pastTrip,
  readyItem,
  startUpload,
  timeline,
  uploadMedia,
  type Gang,
} from './mediaKit';

// Media (requirements §7; design/briefs/MEDIA-BUILD.md): uploads to a trip, who sees and does
// what, captions, hashtags, tags, favorites and Best of, comments, hiding, the trash and
// take-down requests.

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

describe('uploads for Media', () => {
  it('takes photos, videos and typeless camera files, refuses RAW and documents', async () => {
    expect((await startUpload(mari, tripId)).status).toBe(201);
    expect(
      (await startUpload(mari, tripId, { mime: 'video/quicktime', name: 'IMG_2.MOV' })).status,
    ).toBe(201);
    expect(
      (await startUpload(mari, tripId, { mime: 'image/heic', name: 'IMG_3.HEIC' })).status,
    ).toBe(201);
    // Phones send no type for some HEIC files: the name decides.
    expect((await startUpload(mari, tripId, { mime: '', name: 'IMG_4.HEIC' })).status).toBe(201);
    expect(
      (await startUpload(mari, tripId, { mime: 'application/octet-stream', name: 'DJI_0001.MP4' }))
        .status,
    ).toBe(201);
    const raw = await startUpload(mari, tripId, { mime: 'image/x-adobe-dng', name: 'IMG_5.DNG' });
    expect(raw.status).toBe(400);
    expect(raw.text).toContain('RAW photos aren’t supported');
    const rawTyped = await startUpload(mari, tripId, { mime: '', name: 'DSC_1.NEF' });
    expect(rawTyped.status).toBe(400);
    const doc = await startUpload(mari, tripId, { mime: 'application/pdf', name: 'plan.pdf' });
    expect(doc.status).toBe(400);
    expect(doc.text).toContain('isn’t a photo or video');
  });

  it('allows up to 10 GB, names a trip the person can see, and keeps its own hourly limit', async () => {
    const big = await startUpload(mari, tripId, {
      mime: 'video/mp4',
      name: 'drone.mp4',
      size: 10 * 1024 * 1024 * 1024,
    });
    expect(big.status).toBe(201);
    const over = await startUpload(mari, tripId, {
      mime: 'video/mp4',
      name: 'drone.mp4',
      size: 10 * 1024 * 1024 * 1024 + 1,
    });
    expect(over.status).toBe(413);
    expect(
      (await mari.post('/api/uploads', { purpose: 'media', mime: 'image/jpeg', size: 10 })).status,
    ).toBe(400);
    expect((await startUpload(mari, 'nope-not-a-trip')).status).toBe(404);
    // A guest of Golden Hour can't upload to another trip (it doesn't exist for them).
    const past = await pastTrip(g);
    const jess = await guest(g);
    expect((await startUpload(jess.client, past.id)).status).toBe(404);
    expect((await startUpload(jess.client, tripId)).status).toBe(201);
    // The name keeps no folders.
    const id = await uploadMedia(t, mari, tripId, { name: '../../etc/IMG_9.JPG' });
    const row = t.db.prepare('SELECT trip_id, name FROM uploads WHERE id = ?').get(id);
    expect(row).toEqual({ trip_id: tripId, name: 'IMG_9.JPG' });
  });

  it('counts Media uploads separately from the chat’s 200 an hour', async () => {
    for (let i = 0; i < 2000; i++) t.s.limits.hit(`upload-media:${g.id.mari}`, HOUR);
    const refused = await startUpload(mari, tripId);
    expect(refused.status).toBe(429);
    // Retry-After is the real time until one more is allowed, and a refusal doesn't count.
    const wait = Number(refused.headers['retry-after']);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(3600);
    expect((await startUpload(mari, tripId)).status).toBe(429);
    expect(t.s.limits.count(`upload-media:${g.id.mari}`, HOUR)).toBe(2000);
    // Chat uploads are on their own count.
    const chat = await mari.post('/api/uploads', { purpose: 'chat', mime: 'image/jpeg', size: 10 });
    expect(chat.status).toBe(201);
  });
});

describe('turning an upload into an item', () => {
  it('makes one processing item per upload, only the uploader sees it until ready', async () => {
    const uploadId = await uploadMedia(t, mari, tripId, {
      name: 'IMG_1001.HEIC',
      mime: 'image/heic',
    });
    const lastModified = Date.UTC(2027, 0, 4, 20);
    const res = await mari.post<MediaItem>('/api/media', {
      tripId,
      uploadId,
      caption: 'Golden hour from the ridge',
      hashtags: ['#Sunset', 'sunset', 'ridge_walk', 'bad tag!'],
      tags: [g.id.theo, 'someone-else'],
      lastModified,
    });
    expect(res.status).toBe(201);
    const made = res.body;
    expect(made).toMatchObject({
      tripId,
      type: 'photo',
      status: 'processing',
      thumb: null,
      caption: 'Golden hour from the ridge',
      hashtags: ['sunset', 'ridge_walk'],
      tagged: [g.id.theo],
      takenAt: lastModified,
      takenSource: 'file',
      day: '2027-01-04',
      mine: true,
      original: {
        url: `/api/media/items/${made.id}/original`,
        name: 'IMG_1001.HEIC',
        size: PHOTO.length,
        mime: 'image/heic',
      },
    });
    // Asking again returns the same item.
    const again = await mari.post<MediaItem>('/api/media', { tripId, uploadId });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(made.id);
    expect(t.db.prepare('SELECT count(*) AS n FROM media_items').get()).toEqual({ n: 1 });

    // Processing: the uploader sees a "Processing…" tile; others see nothing (and a 404).
    expect(ids(await timeline(mari))).toEqual([made.id]);
    expect(ids(await timeline(theo))).toEqual([]);
    expect((await theo.get(`/api/media/items/${made.id}`)).status).toBe(404);

    markReady(t, made.id);
    const tl = await timeline(theo);
    expect(ids(tl)).toEqual([made.id]);
    expect(tl.items[0]!.thumb).toMatch(/^\/api\/files\//);
    expect(tl.totals).toEqual({ photos: 1, videos: 0, originalBytes: PHOTO.length });
  });

  it('refuses someone else’s upload, unfinished ones, another trip’s and chat uploads', async () => {
    const uploadId = await uploadMedia(t, mari, tripId);
    expect((await theo.post('/api/media', { tripId, uploadId })).status).toBe(404);
    // Unfinished.
    const half = await ok(startUpload(mari, tripId), 201);
    const unfinished = await mari.post('/api/media', { tripId, uploadId: half.id });
    expect(unfinished.status).toBe(409);
    // Started for one trip, sent to another.
    const past = await pastTrip(g);
    const wrong = await mari.post('/api/media', { tripId: past.id, uploadId });
    expect(wrong.status).toBe(400);
    expect(wrong.text).toContain('another trip');
    // A chat upload isn't Media's.
    const chat = await ok(
      mari.post<{ id: string }>('/api/uploads', { purpose: 'chat', mime: 'image/jpeg', size: 10 }),
      201,
    );
    expect((await mari.post('/api/media', { tripId, uploadId: chat.id })).status).toBe(400);
    // A missing upload says so on its field (the web queue then uploads the file again); a
    // missing trip doesn't.
    const gone = await mari.post('/api/media', { tripId, uploadId: 'nope' });
    expect(gone.status).toBe(404);
    expect(gone.text).toContain('"field":"uploadId"');
    const noTrip = await mari.post('/api/media', { tripId: 'nope', uploadId });
    expect(noTrip.status).toBe(404);
    expect(noTrip.text).not.toContain('uploadId');
  });

  it('ignores capture hints from before 2000 or the future', async () => {
    const now = t.clock.now();
    const a = await addItem(t, mari, tripId, { lastModified: Date.UTC(1999, 11, 31) });
    expect(a).toMatchObject({ takenAt: now, takenSource: 'upload' });
    const b = await addItem(t, mari, tripId, { lastModified: now + DAY });
    expect(b).toMatchObject({ takenAt: now, takenSource: 'upload' });
    const c = await addItem(t, mari, tripId, { mime: 'video/mp4', name: 'clip.mp4' });
    expect(c.type).toBe('video');
    expect(c.video).toEqual({ hls: null, mp4: null });
  });
});

describe('who sees what', () => {
  it('shows guests only their trips, and hidden items only to the uploader and admins', async () => {
    const past = await pastTrip(g);
    const here = await readyItem(t, mari, tripId, { caption: 'Here' });
    const there = await readyItem(t, mari, past.id, { caption: 'Then' });
    const jess = await guest(g);
    expect(ids(await timeline(jess.client))).toEqual([here.id]);
    expect((await jess.client.get(`/api/media?trip=${past.id}`)).status).toBe(404);
    expect((await jess.client.get(`/api/media/items/${there.id}`)).status).toBe(404);
    // The picker lists only the guest's trips; members see both, newest first, with counts.
    expect((await timeline(jess.client)).trips.map((x) => x.id)).toEqual([tripId]);
    expect((await timeline(theo)).trips.map((x) => [x.id, x.count])).toEqual([
      [tripId, 1],
      [past.id, 1],
    ]);

    // Hide: gone for others, still there with a chip for the uploader and admins.
    const hidden = await ok(
      mari.put<MediaItem>(`/api/media/items/${here.id}/hidden`, { hidden: true }),
    );
    expect(hidden.hidden).toBe(true);
    expect(ids(await timeline(theo))).toEqual([]);
    expect(ids(await timeline(jess.client))).toEqual([]);
    expect((await theo.get(`/api/media/items/${here.id}`)).status).toBe(404);
    expect((await timeline(owner)).items[0]).toMatchObject({ id: here.id, hidden: true });
    expect((await timeline(mari)).items[0]).toMatchObject({ id: here.id, hidden: true });
    await ok(owner.put(`/api/media/items/${here.id}/hidden`, { hidden: false }));
    expect(ids(await timeline(theo))).toEqual([here.id]);
  });

  it('answers 404 on every route for items the viewer can’t see', async () => {
    const past = await pastTrip(g);
    const there = await readyItem(t, mari, past.id, { caption: 'Then' });
    const hidden = await readyItem(t, mari, tripId, { caption: 'Hidden' });
    const comment = await ok(
      owner.post<MediaItem>(`/api/media/items/${hidden.id}/comments`, { body: 'Hmm' }),
      201,
    );
    await ok(owner.post(`/api/media/items/${hidden.id}/takedown`, { reason: '' }));
    const takedownId = (
      t.db.prepare('SELECT id FROM media_takedowns WHERE media_id = ?').get(hidden.id) as {
        id: string;
      }
    ).id;
    await ok(mari.put(`/api/media/items/${hidden.id}/hidden`, { hidden: true }));
    const jess = await guest(g);
    const routes = (id: string) =>
      [
        ['GET', `/api/media/items/${id}`, undefined],
        ['GET', `/api/media/items/${id}?trash=1`, undefined],
        ['PATCH', `/api/media/items/${id}`, { caption: 'x' }],
        ['PUT', `/api/media/items/${id}/tags`, { userId: g.id.theo, on: true }],
        ['PUT', `/api/media/items/${id}/favorite`, { on: true }],
        ['PUT', `/api/media/items/${id}/reactions`, { emoji: '🔥', on: true }],
        ['POST', `/api/media/items/${id}/comments`, { body: 'Hi' }],
        ['PUT', `/api/media/items/${id}/hidden`, { hidden: false }],
        ['DELETE', `/api/media/items/${id}`, undefined],
        ['POST', `/api/media/items/${id}/restore`, undefined],
        ['POST', `/api/media/items/${id}/takedown`, { reason: '' }],
        ['POST', `/api/media/items/${id}/share`, { clientId: 'share-test-1' }],
        ['GET', `/api/media/items/${id}/original`, undefined],
      ] as const;
    // A guest and another trip's item; a member and someone else's hidden item.
    for (const [who, id] of [
      [jess.client, there.id],
      [theo, hidden.id],
    ] as const) {
      for (const [method, url, body] of routes(id)) {
        expect([method, url, (await who.req(method, url, body)).status]).toEqual([
          method,
          url,
          404,
        ]);
      }
      expect((await who.get(`/api/media/zip?trip=${past.id}&ids=${id}`)).status).toBe(404);
    }
    // Comments and take-down requests on an item they can't see.
    const c = comment.commentList[0]!.id;
    expect((await theo.del(`/api/media/comments/${c}`)).status).toBe(404);
    expect((await theo.post(`/api/media/comments/${c}/restore`)).status).toBe(404);
    expect(
      (await theo.post(`/api/media/takedowns/${takedownId}/resolve`, { outcome: 'kept' })).status,
    ).toBe(404);
    // Files: thumbnails and copies too.
    expect((await jess.client.get(there.thumb!)).status).toBe(404);
    expect((await theo.get(hidden.display!)).status).toBe(404);
    // Nothing changed.
    expect(
      t.db
        .prepare(
          `SELECT (SELECT count(*) FROM media_favorites) + (SELECT count(*) FROM media_reactions)
             + (SELECT count(*) FROM media_tags) AS n`,
        )
        .get(),
    ).toEqual({ n: 0 });
  });

  it('lets only the uploader or an admin edit, hide and delete', async () => {
    const a = await readyItem(t, mari, tripId, { caption: 'Mine' });
    for (const [method, url, body] of [
      ['PATCH', `/api/media/items/${a.id}`, { caption: 'Nope' }],
      ['PUT', `/api/media/items/${a.id}/hidden`, { hidden: true }],
      ['DELETE', `/api/media/items/${a.id}`, undefined],
    ] as const) {
      expect((await theo.req(method, url, body)).status).toBe(403);
    }
    const edited = await ok(
      owner.patch<MediaItem>(`/api/media/items/${a.id}`, {
        caption: '  Edited by an admin  ',
        hashtags: ['#Dusk', 'DUSK', '#camp_life'],
      }),
    );
    expect(edited).toMatchObject({
      caption: 'Edited by an admin',
      hashtags: ['dusk', 'camp_life'],
    });
    expect((await item(mari, a.id)).can.manage).toBe(true);
    expect((await item(theo, a.id)).can).toMatchObject({
      manage: false,
      tag: true,
      comment: true,
      react: true,
      requestTakedown: true,
      share: true,
      setCover: false,
    });
    // Dustin organizes Golden Hour: he can make it the cover.
    expect((await item(owner, a.id)).can.setCover).toBe(true);
    // Too long, or odd characters.
    expect(
      (await mari.patch(`/api/media/items/${a.id}`, { caption: 'x'.repeat(501) })).status,
    ).toBe(400);
    // The timeline's hashtags, most used first.
    await readyItem(t, theo, tripId, { hashtags: ['dusk'] });
    expect((await timeline(mari)).hashtags).toEqual([
      { tag: 'dusk', count: 2 },
      { tag: 'camp_life', count: 1 },
    ]);
  });

  it('orders the timeline by capture time with camp days', async () => {
    const late = await readyItem(t, mari, tripId, { lastModified: Date.UTC(2027, 0, 4, 9) });
    const early = await readyItem(t, theo, tripId, { lastModified: Date.UTC(2027, 0, 3, 20) });
    const tl = await timeline(owner);
    expect(ids(tl)).toEqual([early.id, late.id]);
    // 1 AM UTC on Jan 4 is still Jan 3 at camp (Pacific).
    expect(tl.items.map((i) => i.day)).toEqual(['2027-01-03', '2027-01-04']);
    expect(tl.uploaders.map((p) => p.nickname)).toEqual(
      [...tl.uploaders.map((p) => p.nickname)].sort((a, b) => a.localeCompare(b)),
    );
    expect(tl.taggable.map((p) => p.id).sort()).toEqual([g.id.owner, g.id.mari, g.id.theo].sort());
  });

  it('shows failed items to the uploader only, and duplicates with who had it first', async () => {
    const first = await readyItem(t, mari, tripId);
    const dup = await addItem(t, theo, tripId);
    t.db
      .prepare("UPDATE media_items SET status = 'duplicate', duplicate_of = ? WHERE id = ?")
      .run(first.id, dup.id);
    const seen = await item(theo, dup.id);
    expect(seen.status).toBe('duplicate');
    expect(seen.duplicateOf).toMatchObject({ id: first.id, uploader: { id: g.id.mari } });
    expect(seen.original).toBeNull();
    expect((await mari.get(`/api/media/items/${dup.id}`)).status).toBe(404);
    // Not in anyone's timeline, and gone a day later.
    expect(ids(await timeline(theo))).toEqual([first.id]);
    t.clock.advance(DAY + MIN);
    runMediaMaintenance(t.s);
    expect((await theo.get(`/api/media/items/${dup.id}`)).status).toBe(404);
    expect(t.db.prepare('SELECT count(*) AS n FROM media_items').get()).toEqual({ n: 1 });

    const bad = await addItem(t, theo, tripId);
    t.db.prepare("UPDATE media_items SET status = 'failed' WHERE id = ?").run(bad.id);
    expect((await timeline(theo)).items.find((i) => i.id === bad.id)?.status).toBe('failed');
    expect(ids(await timeline(mari))).toEqual([first.id]);
    // Failed: Delete.
    expect((await theo.del(`/api/media/items/${bad.id}`)).status).toBe(200);
  });
});

describe('tags', () => {
  it('tags people who can see the trip; the tagged person or a manager removes it', async () => {
    const past = await pastTrip(g);
    const jess = await guest(g);
    const a = await readyItem(t, mari, tripId);
    await ok(theo.put(`/api/media/items/${a.id}/tags`, { userId: jess.id, on: true }));
    await ok(theo.put(`/api/media/items/${a.id}/tags`, { userId: g.id.owner, on: true }));
    expect((await item(mari, a.id)).tagged.sort()).toEqual([jess.id, g.id.owner].sort());
    // Jess can't be tagged on a trip she can't see.
    const b = await readyItem(t, mari, past.id);
    expect(
      (await theo.put(`/api/media/items/${b.id}/tags`, { userId: jess.id, on: true })).status,
    ).toBe(404);
    // Theo tagged Dustin but can't untag him; Dustin can, and so can Marisol (the uploader).
    expect(
      (await theo.put(`/api/media/items/${a.id}/tags`, { userId: g.id.owner, on: false })).status,
    ).toBe(403);
    await ok(jess.client.put(`/api/media/items/${a.id}/tags`, { userId: jess.id, on: false }));
    await ok(mari.put(`/api/media/items/${a.id}/tags`, { userId: g.id.owner, on: false }));
    expect((await item(mari, a.id)).tagged).toEqual([]);
    // The filters list who's tagged.
    await ok(theo.put(`/api/media/items/${a.id}/tags`, { userId: g.id.theo, on: true }));
    expect((await timeline(owner)).tagged.map((p) => p.id)).toEqual([g.id.theo]);
  });
});

describe('favorites and Best of', () => {
  const fav = (c: Client, id: string, on = true) =>
    ok(c.put<MediaItem>(`/api/media/items/${id}/favorite`, { on }));
  const best = async (c: Client) =>
    (await ok(c.get<{ items: MediaTile[] }>(`/api/media/best?trip=${tripId}`))).items.map(
      (i) => i.id,
    );

  it('counts items with at least 2 favorites, most first, ties by who got there first', async () => {
    const [a, b, c, d] = [
      await readyItem(t, mari, tripId, { lastModified: Date.UTC(2027, 0, 1) }),
      await readyItem(t, mari, tripId, { lastModified: Date.UTC(2027, 0, 2) }),
      await readyItem(t, theo, tripId, { lastModified: Date.UTC(2027, 0, 3) }),
      await readyItem(t, theo, tripId, { lastModified: Date.UTC(2027, 0, 4) }),
    ];
    // a: 1 favorite (not enough). c reaches 2 before b does. d has 3.
    await fav(owner, a!.id);
    t.clock.advance(MIN);
    await fav(owner, c!.id);
    await fav(mari, c!.id);
    t.clock.advance(MIN);
    await fav(owner, b!.id);
    await fav(theo, b!.id);
    t.clock.advance(MIN);
    for (const p of [owner, mari, theo]) await fav(p, d!.id);
    expect(await best(mari)).toEqual([d!.id, c!.id, b!.id]);
    const tl = await timeline(mari);
    expect(tl.bestOf.count).toBe(3);
    expect(tl.bestOf.preview.map((i) => i.id)).toEqual([d!.id, c!.id, b!.id]);
    const tile = tl.items.find((i) => i.id === d!.id)!;
    expect(tile).toMatchObject({ favorites: 3, favorited: true });
    // Unfavoriting drops c below 2; hidden items never count.
    await fav(mari, c!.id, false);
    await ok(theo.put(`/api/media/items/${d!.id}/hidden`, { hidden: true }));
    expect(await best(owner)).toEqual([b!.id]);
    // Favoriting twice is the same as once.
    await fav(owner, b!.id);
    expect((await item(owner, b!.id)).favorites).toBe(2);
  });
});

describe('reactions and comments', () => {
  it('reacts with any emoji and comments, with delete, Undo and erasing after 30 days', async () => {
    const a = await readyItem(t, mari, tripId);
    await ok(theo.put(`/api/media/items/${a.id}/reactions`, { emoji: '🔥', on: true }));
    await ok(owner.put(`/api/media/items/${a.id}/reactions`, { emoji: '🔥', on: true }));
    const r = await ok(
      owner.put<MediaItem>(`/api/media/items/${a.id}/reactions`, { emoji: '🌵', on: true }),
    );
    expect(r.reactions.map((x) => [x.emoji, x.count, x.mine])).toEqual([
      ['🔥', 2, true],
      ['🌵', 1, true],
    ]);

    const withComment = await ok(
      theo.post<MediaItem>(`/api/media/items/${a.id}/comments`, { body: 'Unreal light' }),
      201,
    );
    const c = withComment.commentList[0]!;
    expect(c).toMatchObject({ body: 'Unreal light', author: { id: g.id.theo }, canDelete: true });
    expect((await item(owner, a.id)).commentList[0]!.canDelete).toBe(true);
    expect((await item(mari, a.id)).commentList[0]!.canDelete).toBe(true);
    const jess = await guest(g);
    expect((await item(jess.client, a.id)).commentList[0]!.canDelete).toBe(false);
    expect((await jess.client.del(`/api/media/comments/${c.id}`)).status).toBe(403);
    expect((await theo.post(`/api/media/items/${a.id}/comments`, { body: '   ' })).status).toBe(
      400,
    );

    // The uploader deletes it, then Undo.
    expect((await ok(mari.del<MediaItem>(`/api/media/comments/${c.id}`))).commentList).toEqual([]);
    expect((await timeline(theo)).items[0]!.comments).toBe(0);
    const back = await ok(mari.post<MediaItem>(`/api/media/comments/${c.id}/restore`));
    expect(back.commentList.map((x) => x.id)).toEqual([c.id]);
    // Deleted for 30 days: erased.
    await ok(theo.del(`/api/media/comments/${c.id}`));
    t.clock.advance(30 * DAY + MIN);
    runMediaMaintenance(t.s);
    expect(t.db.prepare('SELECT count(*) AS n FROM media_comments').get()).toEqual({ n: 0 });
    expect((await theo.post(`/api/media/comments/${c.id}/restore`)).status).toBe(404);
  });

  it('refuses actions on items still processing', async () => {
    const a = await addItem(t, mari, tripId);
    expect((await mari.post(`/api/media/items/${a.id}/comments`, { body: 'Hi' })).status).toBe(409);
    expect((await mari.put(`/api/media/items/${a.id}/favorite`, { on: true })).status).toBe(409);
    expect((await item(mari, a.id)).can).toMatchObject({
      tag: false,
      comment: false,
      react: false,
    });
  });
});

describe('the trash', () => {
  it('deletes to a 30-day trash only admins see and restore, then erases', async () => {
    const a = await readyItem(t, mari, tripId);
    const b = await readyItem(t, theo, tripId);
    await ok(owner.put(`/api/media/items/${a.id}/favorite`, { on: true }));
    const gone = await ok(mari.del<MediaItem>(`/api/media/items/${a.id}`));
    expect(gone.deletedAt).toBe(t.clock.now());
    expect(gone.can.manage).toBe(false);
    // Deleting again answers the same.
    expect((await mari.del(`/api/media/items/${a.id}`)).status).toBe(200);
    expect(ids(await timeline(theo))).toEqual([b.id]);
    // Recently deleted is for admins only, the uploader included.
    expect((await theo.get(`/api/media/items/${a.id}?trash=1`)).status).toBe(404);
    expect((await mari.get(`/api/media/items/${a.id}?trash=1`)).status).toBe(404);
    expect((await item(owner, a.id, '?trash=1')).deletedAt).not.toBeNull();
    const trash = async (c: Client) =>
      (await ok(c.get<{ items: MediaTile[] }>(`/api/media/trash?trip=${tripId}`))).items.map(
        (i) => i.id,
      );
    t.clock.advance(MIN);
    await ok(owner.del(`/api/media/items/${b.id}`));
    expect((await mari.get(`/api/media/trash?trip=${tripId}`)).status).toBe(403);
    expect((await theo.get(`/api/media/trash?trip=${tripId}`)).status).toBe(403);
    expect(await trash(owner)).toEqual([b.id, a.id]);
    expect((await timeline(mari)).trashCount).toBe(0);
    expect((await timeline(owner)).trashCount).toBe(2);
    // Restore: admins only.
    expect((await theo.post(`/api/media/items/${a.id}/restore`)).status).toBe(404);
    expect((await mari.post(`/api/media/items/${a.id}/restore`)).status).toBe(404);
    const back = await ok(owner.post<MediaItem>(`/api/media/items/${a.id}/restore`));
    expect(back.deletedAt).toBeNull();
    expect(back.favorites).toBe(1);
    expect(ids(await timeline(theo))).toEqual([a.id]);

    // Erased after 30 days, with its own files (the original and the copies).
    const files = (
      t.db.prepare('SELECT file_id FROM media_files WHERE media_id = ?').all(b.id) as {
        file_id: string;
      }[]
    ).map((f) => f.file_id);
    expect(files.length).toBe(3);
    t.clock.advance(30 * DAY - 2 * MIN);
    runMediaMaintenance(t.s);
    expect(await trash(owner)).toEqual([b.id]);
    t.clock.advance(3 * MIN);
    runMediaMaintenance(t.s);
    expect(await trash(owner)).toEqual([]);
    for (const f of files) expect(t.s.files.row(f)).toBeUndefined();
    expect(t.db.prepare('SELECT count(*) AS n FROM media_items WHERE id = ?').get(b.id)).toEqual({
      n: 0,
    });
  });

  it('lets admins erase items in the trash right away', async () => {
    const a = await readyItem(t, mari, tripId);
    const b = await readyItem(t, mari, tripId);
    const c = await readyItem(t, theo, tripId);
    const files = (id: string) =>
      (
        t.db.prepare('SELECT file_id FROM media_files WHERE media_id = ?').all(id) as {
          file_id: string;
        }[]
      ).map((f) => f.file_id);
    const aFiles = files(a.id);
    const count = (id: string) =>
      (t.db.prepare('SELECT count(*) AS n FROM media_items WHERE id = ?').get(id) as { n: number })
        .n;
    // Not before it's deleted, and not by anyone but an admin.
    expect((await owner.post(`/api/media/items/${a.id}/erase`)).status).toBe(409);
    await ok(mari.del(`/api/media/items/${a.id}`));
    await ok(mari.del(`/api/media/items/${b.id}`));
    await ok(theo.del(`/api/media/items/${c.id}`));
    expect((await mari.post(`/api/media/items/${a.id}/erase`)).status).toBe(403);
    expect((await mari.post(`/api/media/trash/erase?trip=${tripId}`)).status).toBe(403);
    expect(count(a.id)).toBe(1);
    // One.
    expect(await ok(owner.post(`/api/media/items/${a.id}/erase`))).toEqual({ erased: [a.id] });
    expect(count(a.id)).toBe(0);
    for (const f of aFiles) expect(t.s.files.row(f)).toBeUndefined();
    expect((await owner.get(`/api/media/items/${a.id}?trash=1`)).status).toBe(404);
    expect((await timeline(owner)).trashCount).toBe(2);
    // All of a trip's.
    const all = await ok(owner.post<{ erased: string[] }>(`/api/media/trash/erase?trip=${tripId}`));
    expect(all.erased.sort()).toEqual([b.id, c.id].sort());
    expect(count(b.id) + count(c.id)).toBe(0);
    expect((await timeline(owner)).trashCount).toBe(0);
  });

  it('won’t delete the trip cover', async () => {
    const a = await readyItem(t, mari, tripId);
    await ok(owner.put(`/api/trips/${tripId}/cover-media`, { mediaId: a.id }));
    expect((await item(mari, a.id)).inUse).toEqual(['Trip cover']);
    const res = await mari.del(`/api/media/items/${a.id}`);
    expect(res.status).toBe(409);
    expect(res.text).toContain('Used as the trip cover · change the cover before deleting');
  });
});

describe('take-down requests', () => {
  it('goes privately to the uploader and admins, and the requester hears the outcome', async () => {
    const a = await readyItem(t, mari, tripId);
    expect((await mari.post(`/api/media/items/${a.id}/takedown`, {})).status).toBe(403);
    const asked = await ok(
      theo.post<MediaItem>(`/api/media/items/${a.id}/takedown`, { reason: 'My eyes are closed' }),
    );
    expect(asked.takedowns.mine).toEqual({ requestedAt: t.clock.now() });
    expect(asked.takedowns.open).toEqual([]);
    expect(asked.can.requestTakedown).toBe(false);
    // Once while open.
    await ok(theo.post(`/api/media/items/${a.id}/takedown`, {}));
    expect(t.db.prepare('SELECT count(*) AS n FROM media_takedowns').get()).toEqual({ n: 1 });
    // The uploader and admins see it; other people don't.
    const forMari = await item(mari, a.id);
    expect(forMari.takedowns.open).toMatchObject([
      { requester: { id: g.id.theo }, reason: 'My eyes are closed' },
    ]);
    expect((await item(owner, a.id)).takedowns.open).toHaveLength(1);
    const jess = await guest(g);
    expect((await item(jess.client, a.id)).takedowns).toEqual({ mine: null, open: [] });
    const requestId = forMari.takedowns.open[0]!.id;
    expect(
      (await jess.client.post(`/api/media/takedowns/${requestId}/resolve`, { outcome: 'kept' }))
        .status,
    ).toBe(404);
    expect(
      (await theo.post(`/api/media/takedowns/${requestId}/resolve`, { outcome: 'kept' })).status,
    ).toBe(404);

    // Keep it.
    const kept = await ok(
      mari.post<MediaItem>(`/api/media/takedowns/${requestId}/resolve`, { outcome: 'kept' }),
    );
    expect(kept.takedowns.open).toEqual([]);
    expect((await item(theo, a.id)).takedowns.mine).toBeNull();

    // Ask again; hiding resolves every open request.
    await ok(theo.post(`/api/media/items/${a.id}/takedown`, { reason: 'Please' }));
    await ok(jess.client.post(`/api/media/items/${a.id}/takedown`, {}));
    await ok(owner.put(`/api/media/items/${a.id}/hidden`, { hidden: true }));
    const outcomes = t.db
      .prepare('SELECT requester_id, outcome FROM media_takedowns ORDER BY created_at, rowid')
      .all();
    expect(outcomes).toEqual([
      { requester_id: g.id.theo, outcome: 'kept' },
      { requester_id: g.id.theo, outcome: 'hidden' },
      { requester_id: jess.id, outcome: 'hidden' },
    ]);
  });
});

describe('opening Media and checking for duplicates', () => {
  it('opens on the current trip, or the guest’s own, and 404s with none', async () => {
    const past = await pastTrip(g);
    expect((await timeline(theo)).trip.id).toBe(tripId);
    expect((await timeline(theo, past.id)).trip).toMatchObject({
      id: past.id,
      name: 'Dust Devils',
      startDate: '2026-01-21',
      timeZone: 'America/Los_Angeles',
    });
    // A newer trip Jess isn't on: once Golden Hour ends, Spring Fling is current, while Jess's
    // Media still opens on Golden Hour (she went).
    const jess = await guest(g);
    t.clock.t = Date.UTC(2027, 1, 1, 20);
    await ok(
      owner.post('/api/trips', {
        name: 'Spring Fling',
        startDate: '2027-04-10',
        endDate: '2027-04-12',
        organizerIds: [g.id.owner],
      }),
    );
    expect((await timeline(jess.client)).trip.id).toBe(tripId);
    expect((await timeline(theo)).trip.name).toBe('Spring Fling');
    expect((await timeline(theo)).canUpload).toBe(true);
  });

  it('names items already in the trip by their SHA-256', async () => {
    const a = await readyItem(t, mari, tripId);
    const hash = 'a'.repeat(64);
    t.db.prepare('UPDATE media_items SET sha256 = ? WHERE id = ?').run(hash, a.id);
    const res = await ok(
      theo.post<{ duplicates: { sha256: string; mediaId: string; uploader: { id: string } }[] }>(
        '/api/media/check',
        { tripId, hashes: [hash, 'b'.repeat(64)] },
      ),
    );
    expect(res.duplicates).toMatchObject([
      { sha256: hash, mediaId: a.id, uploader: { id: g.id.mari } },
    ]);
    // Not in another trip, and not once deleted.
    const past = await pastTrip(g);
    expect(
      (
        await ok(
          theo.post<{ duplicates: unknown[] }>('/api/media/check', {
            tripId: past.id,
            hashes: [hash],
          }),
        )
      ).duplicates,
    ).toEqual([]);
    await ok(mari.del(`/api/media/items/${a.id}`));
    expect(
      (
        await ok(
          theo.post<{ duplicates: unknown[] }>('/api/media/check', { tripId, hashes: [hash] }),
        )
      ).duplicates,
    ).toEqual([]);
    expect((await theo.post('/api/media/check', { tripId, hashes: ['nothex'] })).status).toBe(400);
  });
});
