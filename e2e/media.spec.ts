import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { chatLog, chooseFiles, openChat, toast } from './support/chatExtras';
import {
  about,
  alertsOf,
  campHHMM,
  campInstant,
  daySection,
  formatBytes,
  fromMoreMenu,
  idsByName,
  makeMediaFiles,
  recordProcessingTiles,
  mediaItem,
  mediaTab,
  moreMenu,
  sha256,
  tileOf,
  tiles,
  timeline,
  uploadMediaApi,
  videoPlays,
  waitForAlert,
  waitReady,
  zipEntries,
  type MediaFiles,
} from './support/media';
import { uploadApi } from './support/mediaExtras';
import { apiStatus, dayLabel, imageSize, pngBytes, rsvp } from './support/money';
import { Cast, at, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { OFF_RAMP, addDays, callApi, campToday, makeTrip, myId } from './support/trips';

// Media on one install, during a trip: Dusty (the owner, an admin) uploads photos and a video on
// the Upload screen, which real libvips and ffmpeg process; Marisol and Sandy (members) look,
// favorite, tag, react and comment; then Best of, live updates and the badge, hiding, deleting
// and restoring, the trip cover, take-down requests, zips and sharing to the chat.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
let owner: Person;
let mari: Person;
let sandy: Person;
let files: MediaFiles;
let tripId: string;
let work: string;
const today = campToday();
const yesterday = addDays(today, -1);
const day1 = `Day 1 · ${dayLabel(yesterday)}`;
const day2 = `Day 2 · ${dayLabel(today)} · today`;
/** Item ids by their file's name. */
let ids: Record<string, string> = {};
const CAPTION = 'Golden hour from the ridge';

test.beforeAll(async ({ browser }) => {
  files = makeMediaFiles(yesterday, today);
  work = fs.mkdtempSync(path.join(files.dir, 'downloads-'));
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(owner), { first: 'Marisol', last: 'Vega' });
  sandy = await joinWithInvite(cast, await createInvite(owner), { first: 'Sandra', last: 'Reyes' });
  await callApi(sandy.page, 'PUT', `/api/people/${await myId(sandy.page)}/nickname`, {
    nickname: 'Sandy',
  });
  // The trip is on: it started yesterday (Day 1), today is Day 2.
  tripId = await makeTrip(owner.page, {
    name: 'Golden Hour',
    startDate: yesterday,
    endDate: addDays(today, 2),
    offRamp: OFF_RAMP,
    organizerIds: [await myId(owner.page)],
  });
  for (const p of [owner, mari, sandy]) await rsvp(p.page, tripId, 'going');
});

test.afterAll(async () => {
  await cast?.close();
  await app?.stop();
  files?.remove();
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) await cast.attachFailure(testInfo);
  expect(cast.takeProblems(), 'console errors, page errors or server errors').toEqual([]);
});

/** A toast that says exactly this (other notes on screen can have the same words in them). */
function said(page: Page, text: string) {
  return toast(page, new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
}

/** Opens an item in the viewer from its link, as someone would from a notification. */
async function openItem(page: Page, id: string): Promise<void> {
  await page.goto(`/media/item/${id}`);
  await expect(page.getByRole('button', { name: 'More options' })).toBeVisible();
}

test('Upload: photos go first with progress, RAW is refused, and only the uploader sees “Processing…”', async () => {
  test.setTimeout(120_000);
  // Marisol has Media open, and so does Dusty's other phone.
  const watch = await cast.add('owner-2', { signedInLike: owner });
  for (const p of [mari.page, watch.page]) {
    await p.goto('/media');
    await expect(p.getByRole('heading', { name: 'No photos or videos yet' })).toBeVisible();
  }
  const dustySaw = await recordProcessingTiles(watch.page);
  const mariSaw = await recordProcessingTiles(mari.page);

  const { page } = owner;
  await page.goto('/media');
  await page.getByRole('link', { name: 'Upload photos and videos' }).first().click();
  await expect(page).toHaveURL(`/media/upload?trip=${tripId}`);
  await expect(page.getByText(`Uploading to ${yesterday.slice(0, 4)} · Golden Hour`)).toBeVisible();
  await expect(page.getByText('Full quality · originals are kept')).toHaveCount(0);
  await expect(page.getByText('Nothing waiting to upload')).toHaveCount(0);

  // Which files start uploading, in order; and the video's second piece waits until we've seen
  // its progress.
  const started: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/uploads') {
      started.push((r.postDataJSON() as { name: string }).name);
    }
  });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const secondPiece = (url: URL) =>
    url.pathname.startsWith('/api/uploads/') && url.searchParams.get('offset') === '4194304';
  await page.route(secondPiece, async (route) => {
    await held;
    await route.continue();
  });

  // The video is picked among the photos, and a RAW file with them.
  await chooseFiles(page, page.getByRole('button', { name: 'Choose photos & videos' }), [
    files.video.path,
    files.jpeg.path,
    files.raw.path,
    files.heic.path,
    files.png.path,
  ]);
  await expect(
    said(page, 'RAW photos aren’t supported. Export them as JPEG or HEIC first.'),
  ).toBeVisible();
  // Staged first (nothing uploaded yet until Upload is clicked).
  await expect(page.getByRole('heading', { name: '4 ready to upload' })).toBeVisible();
  expect(started).toEqual([]);
  await page.getByRole('button', { name: 'Upload 4 photos & videos' }).click();
  const queue = page.getByRole('region', { name: /Waiting to upload|All uploaded/ });
  const row = (name: string) => queue.getByRole('listitem').filter({ hasText: name });
  await expect(row('IMG_0414.CR2')).toHaveCount(0);

  // The photos are all up while the video is a third of the way.
  const bar = page.getByRole('progressbar', { name: 'Upload progress for dust-devil.mp4' });
  await expect(bar).toBeVisible({ timeout: 30_000 });
  const part = (4 * 1024 * 1024) / fs.statSync(files.video.path).size;
  await expect(bar).toHaveAttribute('aria-valuenow', String(Math.round(part * 100)));
  await expect(row('dust-devil.mp4')).toContainText(`Uploading ${Math.floor(part * 100)}%`);
  for (const f of [files.jpeg, files.heic, files.png]) {
    await expect(row(f.name)).toContainText('Uploaded');
  }
  await expect(queue.getByRole('heading', { name: 'Waiting to upload' })).toBeVisible();
  release();
  await expect(queue.getByRole('heading', { name: 'All uploaded' })).toBeVisible({
    timeout: 30_000,
  });
  await page.unroute(secondPiece);
  expect(started).toEqual(['IMG_0412.JPG', 'IMG_0413.HEIC', 'sunset.png', 'dust-devil.mp4']);
  ids = await idsByName(page, tripId);
  expect(Object.keys(ids).sort()).toEqual(
    ['IMG_0412.JPG', 'IMG_0413.HEIC', 'dust-devil.mp4', 'sunset.png'].sort(),
  );

  // Dusty's other phone shows the video as it's processed; Marisol doesn't see it yet, but has
  // the photos without reloading.
  const videoHref = `/media/item/${ids['dust-devil.mp4']}`;
  await expect.poll(dustySaw).toContain(videoHref);
  const videoTile = tileOf(watch.page, ids['dust-devil.mp4']!);
  await expect(tiles(mari.page)).toHaveCount(3, { timeout: 30_000 });

  // Once it's ready, everyone has it.
  await waitReady(page, ids['dust-devil.mp4']!);
  await expect(videoTile).toHaveAccessibleName(/^Video, 0:10: Video, by Dusty, [^,]+$/);
  await expect(tiles(mari.page)).toHaveCount(4);
  // Marisol never saw anything still processing.
  expect(await mariSaw()).toEqual([]);
  await watch.close();

  // Camp days: the video (12:15) and the JPEG (18:41) yesterday, the HEIC and PNG today.
  const m = mari.page;
  await expect(daySection(m, day1)).toContainText('2 photos & videos');
  await expect(daySection(m, day1).locator('a.mtile')).toHaveCount(2);
  await expect(daySection(m, day1).locator('a.mtile').first()).toHaveAttribute(
    'href',
    `/media/item/${ids['dust-devil.mp4']}`,
  );
  await expect(daySection(m, day2)).toContainText('2 so far');
  await expect(daySection(m, day2).locator('a.mtile')).toHaveCount(2);
  await expect(m.getByText('Sorted by time taken · location is removed on upload')).toHaveCount(0);

  // Where each time came from: the photo's own EXIF, or the file's time for the PNG.
  const jpeg = await mediaItem(page, ids['IMG_0412.JPG']!);
  expect(jpeg.takenSource).toBe('camera');
  expect(jpeg.takenAt).toBe(files.jpeg.takenAt);
  expect((await mediaItem(page, ids['IMG_0413.HEIC']!)).takenSource).toBe('camera');
  const png = await mediaItem(page, ids['sunset.png']!);
  expect(png.takenSource).toBe('file');
  expect(png.takenAt).toBe(files.png.takenAt);
});

test('the same file again is skipped as a duplicate: “Already uploaded by Dusty”', async () => {
  const { page } = mari;
  await page.goto('/media');
  await page.getByRole('link', { name: 'Upload photos and videos' }).click();
  await expect(page).toHaveURL(`/media/upload?trip=${tripId}`);
  let uploads = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/uploads') uploads++;
  });
  await chooseFiles(page, page.getByRole('button', { name: 'Choose photos & videos' }), [
    files.jpeg.path,
  ]);
  await page.getByRole('button', { name: 'Upload 1 photo' }).click();
  const queue = page.getByRole('region', { name: /Waiting to upload|All uploaded/ });
  await expect(queue.getByText('Skipped 1 duplicate')).toBeVisible();
  await expect(queue.getByText('Already uploaded by Dusty')).toBeVisible();
  await expect(queue.getByRole('heading', { name: 'All uploaded' })).toBeVisible();
  expect(uploads).toBe(0);
  expect((await timeline(page, tripId)).items).toHaveLength(4);
  // Back to the trip's Media.
  await page.getByRole('link', { name: 'Back to Media' }).click();
  await expect(page).toHaveURL(`/media?trip=${tripId}`);
  await expect(tiles(page)).toHaveCount(4);
});

test('the viewer: the uploader edits the caption and hashtags; others can’t', async () => {
  const { page } = owner;
  const id = ids['IMG_0412.JPG']!;
  await page.goto('/media');
  await tileOf(page, id).click();
  await expect(page).toHaveURL(at(`/media/item/${id}`));
  await expect(page.getByText('Day 1 · 2 of 2', { exact: true })).toBeVisible();
  // The rotated JPEG (orientation 6) shows upright: 300 wide, 400 tall.
  const photo = page.getByRole('img', { name: 'Photo by Dusty' });
  await expect.poll(() => imageSize(photo)).toBe('300x400');

  await fromMoreMenu(page, 'Edit caption');
  const sheet = page.getByRole('dialog', { name: 'Edit caption' });
  await sheet.getByLabel('Caption').fill(CAPTION);
  await sheet.getByLabel('Hashtags').fill('#sunset ridge');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(said(page, 'Saved')).toBeVisible();
  await expect(sheet).toHaveCount(0);
  const details = about(page);
  await expect(details.getByRole('heading', { name: CAPTION })).toBeVisible();
  await expect(
    details.getByRole('link', { name: '#sunset: show everything with it' }),
  ).toBeVisible();
  await expect(
    details.getByRole('link', { name: '#ridge: show everything with it' }),
  ).toBeVisible();

  // Marisol sees them, but her ⋯ menu only offers a take-down request, and the server refuses
  // her edits.
  const m = mari.page;
  await openItem(m, id);
  await expect(about(m).getByRole('heading', { name: CAPTION })).toBeVisible();
  const menu = await moreMenu(m);
  await expect(menu.getByRole('button')).toHaveText(['Request take-down']);
  await m.keyboard.press('Escape');
  expect(
    await apiStatus(m, 'PATCH', `/api/media/items/${id}`, { caption: 'Mine now' }),
  ).toBeGreaterThanOrEqual(400);
  expect((await mediaItem(m, id)).caption).toBe(CAPTION);

  // A hashtag opens Media filtered to it.
  await about(m).getByRole('link', { name: '#ridge: show everything with it' }).click();
  await expect(m).toHaveURL(`/media?trip=${tripId}&tag=ridge`);
  await expect(tiles(m)).toHaveCount(1);
  await expect(daySection(m, day1)).toContainText('1 of 2');
});

test('tagging someone tells them, and the alert opens the photo', async () => {
  const { page } = mari;
  const id = ids['IMG_0412.JPG']!;
  await openItem(page, id);
  await about(page).getByRole('button', { name: 'Tag people' }).click();
  const sheet = page.getByRole('dialog', { name: 'People in it' });
  const pickSandy = sheet.getByRole('button', { name: /Sandy/ });
  await pickSandy.click();
  await expect(pickSandy).toHaveAttribute('aria-pressed', 'true');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(about(page).getByRole('group', { name: 'Tagged: Sandy' })).toBeVisible();
  // After a reload, the sheet still lists everyone on the trip, and the viewer its place.
  await page.reload();
  await expect(page.getByText('Day 1 · 2 of 2', { exact: true })).toBeVisible();
  await about(page).getByRole('button', { name: 'Tag or untag people' }).click();
  await expect(sheet.getByRole('button')).toHaveText(['Done', /Dusty$/, /You$/, /Sandy/]);
  // Only Sandy, Dusty (the uploader) or an admin may take Sandy's tag off again.
  await expect(sheet.getByRole('button', { name: /Sandy/ })).toBeDisabled();
  await expect(sheet.getByRole('button', { name: /Sandy/ })).toContainText(
    'Only Dusty, Sandy or an admin can remove this',
  );
  await sheet.getByRole('button', { name: 'Done' }).click();

  const alert = await waitForAlert(sandy.page, 'media_tagged');
  expect(alert).toEqual({
    title: 'Marisol tagged you in a photo',
    body: CAPTION,
    url: `/media/item/${id}`,
  });
  await openItem(sandy.page, alert.url.slice(alert.url.lastIndexOf('/') + 1));
  await expect(about(sandy.page).getByRole('heading', { name: CAPTION })).toBeVisible();
  await expect(about(sandy.page).getByRole('group', { name: 'Tagged: you' })).toBeVisible();
});

test('favorites, reactions and comments (delete with Undo); the uploader hears about comments', async () => {
  const { page } = mari;
  const id = ids['IMG_0412.JPG']!;
  await openItem(page, id);
  const details = about(page);
  await details.getByRole('button', { name: 'Favorite', exact: true }).click();
  await expect(details.getByRole('button', { name: 'Favorited' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // A reaction from the quick six; Sandy sees it live and adds hers.
  await details.getByRole('button', { name: 'Add a reaction' }).click();
  const picker = page.getByRole('dialog', { name: 'React' });
  await picker
    .getByRole('group', { name: 'Quick reactions' })
    .getByRole('button', { name: 'fire' })
    .click();
  await expect(picker).toHaveCount(0);
  await expect(
    details.getByRole('button', { name: 'Fire, 1 including you. Tap to remove yours' }),
  ).toBeVisible();
  await openItem(sandy.page, id);
  const hers = about(sandy.page).getByRole('button', {
    name: 'Fire, 1 reaction. Tap to add yours',
  });
  await hers.click();
  await expect(
    about(sandy.page).getByRole('button', { name: 'Fire, 2 including you. Tap to remove yours' }),
  ).toBeVisible();
  await expect(
    details.getByRole('button', { name: 'Fire, 2 including you. Tap to remove yours' }),
  ).toBeVisible();

  // A comment, deleted and brought back with Undo.
  await details.getByRole('button', { name: 'Comment', exact: true }).click();
  await details.getByRole('textbox', { name: 'Add a comment' }).fill('That light!');
  await details.getByRole('button', { name: 'Post' }).click();
  const comment = details.getByRole('listitem').filter({ hasText: 'That light!' });
  await expect(comment).toContainText('Marisol: That light!');
  await expect(details.getByRole('textbox', { name: 'Add a comment' })).toHaveValue('');
  await details.getByRole('button', { name: 'Delete your comment' }).click();
  await expect(comment).toHaveCount(0);
  await expect(details.getByText('Comment deleted')).toBeVisible();
  await details.getByRole('button', { name: 'Undo' }).click();
  await expect(comment).toBeVisible();
  await expect(details.getByText('Comment deleted')).toHaveCount(0);

  // Dusty, the uploader, was told (once), and may delete it too.
  const alert = await waitForAlert(owner.page, 'media_comment');
  expect(alert).toEqual({
    title: 'Marisol commented on your photo',
    body: 'That light!',
    url: `/media/item/${id}`,
  });
  expect(await alertsOf(owner.page, 'media_comment')).toHaveLength(1);
  await openItem(owner.page, id);
  await about(owner.page).getByRole('button', { name: '1 comment' }).first().click();
  await expect(
    about(owner.page).getByRole('button', { name: 'Delete Marisol’s comment' }),
  ).toBeVisible();
  // Sandy, who only reacted, can't.
  await about(sandy.page).getByRole('button', { name: '1 comment' }).first().click();
  await expect(about(sandy.page).getByText('That light!')).toBeVisible();
  await expect(about(sandy.page).getByRole('button', { name: /^Delete/ })).toHaveCount(0);

  // Marisol deletes it for good and, with a draft typed, steps on: neither "Comment deleted"
  // nor her draft follows her to the next photo.
  await details.getByRole('textbox', { name: 'Add a comment' }).fill('Half a thought');
  await details.getByRole('button', { name: 'Delete your comment' }).click();
  await expect(details.getByText('Comment deleted')).toBeVisible();
  await page.getByRole('button', { name: 'Next photo or video' }).click();
  await expect(page).toHaveURL(at(`/media/item/${ids['IMG_0413.HEIC']}`));
  await expect(details.getByText('Comment deleted')).toHaveCount(0);
  await expect(details.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await details.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(details.getByRole('textbox', { name: 'Add a comment' })).toHaveValue('');
  await expect.poll(async () => (await mediaItem(page, id)).comments).toBe(0);
});

test('the viewer steps through the timeline with the arrow keys and the next and previous buttons', async () => {
  const { page } = owner;
  await page.goto('/media');
  await tileOf(page, ids['dust-devil.mp4']!).click();
  const pos = (text: string) => page.getByText(text, { exact: true });
  await expect(pos('Day 1 · 1 of 2')).toBeVisible();
  // At the ends, the arrow that goes nowhere isn't shown.
  await expect(page.getByRole('button', { name: 'Previous photo or video' })).toBeHidden();
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(at(`/media/item/${ids['IMG_0412.JPG']}`));
  await expect(pos('Day 1 · 2 of 2')).toBeVisible();
  await expect(about(page).getByRole('heading', { name: CAPTION })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(at(`/media/item/${ids['IMG_0413.HEIC']}`));
  await expect(pos('Day 2 · 1 of 2')).toBeVisible();
  await page.getByRole('button', { name: 'Next photo or video' }).click();
  await expect(page).toHaveURL(at(`/media/item/${ids['sunset.png']}`));
  await expect(pos('Day 2 · 2 of 2')).toBeVisible();
  // The PNG had no date inside, so its file's time was used.
  await expect(about(page)).toContainText('Time from the file');
  // A landscape photo leaves room for the actions on the first screen.
  for (const name of ['Favorite', 'Download original', 'Share to chat']) {
    await expect(
      about(page).getByRole(name === 'Download original' ? 'link' : 'button', {
        name,
        exact: true,
      }),
    ).toBeInViewport({ ratio: 1 });
  }
  await expect(page.getByRole('button', { name: 'Next photo or video' })).toBeHidden();
  await page.keyboard.press('ArrowLeft');
  await expect(page).toHaveURL(at(`/media/item/${ids['IMG_0413.HEIC']}`));
  await page.getByRole('button', { name: 'Previous photo or video' }).click();
  await expect(page).toHaveURL(at(`/media/item/${ids['IMG_0412.JPG']}`));
  // Close goes back to Media.
  await page.getByRole('link', { name: 'Close' }).click();
  await expect(page).toHaveURL(at('/media'));
  await expect(tiles(page)).toHaveCount(4);
});

test('Download original gives back the original without its location; the copies shown have none either', async () => {
  const { page } = mari;
  const id = ids['IMG_0412.JPG']!;
  await openItem(page, id);
  const download = page.waitForEvent('download');
  await about(page).getByRole('link', { name: 'Download original' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('IMG_0412.JPG');
  const saved = path.join(work, 'original.jpg');
  await file.saveAs(saved);
  // The location is blanked in place: same size, but not the same bytes (the fixture has GPS).
  const got = fs.readFileSync(saved);
  const sent = fs.readFileSync(files.jpeg.path);
  expect(got.length).toBe(sent.length);
  expect(sha256(got)).not.toBe(sha256(sent));

  // The original keeps the rest of its EXIF (camera, time); the copy everyone sees has none.
  const exifIn = (bytes: Buffer) => {
    const text = bytes.toString('latin1');
    return { exif: text.includes('Exif'), camera: text.includes('TestCam') };
  };
  expect(exifIn(got)).toEqual({ exif: true, camera: true });
  const item = await mediaItem(page, id);
  const shown = await page.request.get(item.display!);
  expect(shown.status()).toBe(200);
  expect(exifIn(await shown.body())).toEqual({ exif: false, camera: false });
});

test('a video: its poster, then it plays (through hls.js in Chromium)', async () => {
  const { page } = mari;
  const id = ids['dust-devil.mp4']!;
  const asked: string[] = [];
  page.on('request', (r) => asked.push(new URL(r.url()).pathname));
  await openItem(page, id);
  const poster = page.getByRole('img', { name: 'Video by Dusty' });
  await expect.poll(() => imageSize(poster)).toBe('1280x720');
  await page.getByRole('button', { name: 'Play video, 0:10' }).click();
  const video = page.locator('video');
  await expect(video).toHaveAccessibleName('Video by Dusty');
  await videoPlays(video);
  // The player was loaded only now, from its own chunk, and played the HLS streams.
  expect(asked.some((p) => /^\/assets\/hls-[\w-]+\.js$/.test(p))).toBe(true);
  expect(asked).toContain(`/api/media/items/${id}/hls/master.m3u8`);
  expect(asked.some((p) => /\/hls\/(360|720)\.m3u8$/.test(p))).toBe(true);
  // The player isn't kept offline: the service worker never precaches it.
  const sw = await page.request.get('/sw.js');
  expect(await sw.text()).not.toMatch(/hls-[\w-]+\.js/);
  await expect(about(page, 'video')).toContainText('Dusty');

  // One favorite isn't enough for Best of.
  await about(page, 'video').getByRole('button', { name: 'Favorite', exact: true }).click();
  await expect(about(page, 'video').getByRole('button', { name: 'Favorited' })).toBeVisible();
});

test('Best of: a photo two people favorited, on the timeline’s card and in /media/best', async () => {
  // Nothing has two favorites yet.
  const { page } = owner;
  await page.goto('/media');
  await expect(tiles(page)).toHaveCount(4);
  await expect(page.getByRole('link', { name: /^Best of/ })).toHaveCount(0);

  await openItem(sandy.page, ids['IMG_0412.JPG']!);
  await about(sandy.page).getByRole('button', { name: 'Favorite', exact: true }).click();
  await expect(about(sandy.page).getByRole('button', { name: 'Favorited' })).toBeVisible();

  // Dusty's Media gets the card without reloading.
  const card = page.getByRole('link', {
    name: `Best of ${yesterday.slice(0, 4)}: 1 most-favorited. See all`,
  });
  await expect(card).toBeVisible();
  await card.click();
  await expect(page).toHaveURL(`/media/best?trip=${tripId}`);
  await expect(
    page.getByRole('heading', { name: `Best of ${yesterday.slice(0, 4)}` }),
  ).toBeVisible();
  await expect(page.getByText('1 photo or video', { exact: true })).toBeVisible();
  const best = page.locator('a.mtile');
  await expect(best).toHaveCount(1);
  await expect(best).toHaveAccessibleName(`${CAPTION}, by Dusty, 2 favorites`);
  // The video Marisol alone favorited isn't there.
  await expect(tileOf(page, ids['dust-devil.mp4']!)).toHaveCount(0);
  await best.click();
  await expect(page).toHaveURL(at(`/media/item/${ids['IMG_0412.JPG']}`));
  await expect(page.getByText('Best of · 1 of 1', { exact: true })).toBeVisible();
});

test('live and the badge: Media’s tab counts others’ new photos and clears when Media opens', async () => {
  test.setTimeout(90_000);
  const m = mari.page;
  // Marisol opens Media (the badge clears), then goes Home.
  await m.goto('/media');
  await expect(tiles(m)).toHaveCount(4);
  await m.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Home' }).click();
  await expect(m).toHaveURL(at('/'));
  await expect(mediaTab(m)).toHaveAccessibleName('Media');

  // Dusty has Media open.
  await owner.page.goto('/media');
  await expect(tiles(owner.page)).toHaveCount(4);

  // Her own upload doesn't count; Sandy's two (from the Upload screen) do.
  const mine = await uploadMediaApi(
    m,
    tripId,
    files.morePng('mari-tent.png', 'teal', campInstant(today, '00:20')),
  );
  await waitReady(m, mine.id);
  const s = sandy.page;
  await s.goto(`/media/upload?trip=${tripId}`);
  const shots = [
    files.morePng('sandy-1.png', 'purple', campInstant(today, '00:30')),
    files.morePng('sandy-2.png', 'navy', campInstant(today, '00:40')),
  ];
  await chooseFiles(
    s,
    s.getByRole('button', { name: 'Choose photos & videos' }),
    shots.map((f) => f.path),
  );
  await s.getByRole('button', { name: 'Upload 2 photos' }).click();
  const queue = s.getByRole('region', { name: /Waiting to upload|All uploaded/ });
  await expect(queue.getByRole('heading', { name: 'All uploaded' })).toBeVisible({
    timeout: 30_000,
  });
  Object.assign(ids, await idsByName(s, tripId));
  for (const f of shots) await waitReady(s, ids[f.name]!);

  await expect(mediaTab(m)).toHaveAccessibleName('Media, 2 new');
  // Dusty's open Media shows all three without reloading.
  await expect(tiles(owner.page)).toHaveCount(7);
  await mediaTab(m).click();
  await expect(m).toHaveURL(at('/media'));
  await expect(tiles(m)).toHaveCount(7);
  await expect(mediaTab(m)).toHaveAccessibleName('Media');
  await expect
    .poll(async () => (await callApi<{ count: number }>(m, 'GET', '/api/media/badge')).count)
    .toBe(0);
});

test('Hide: others no longer see it anywhere, the uploader sees “Hidden”; Unhide brings it back', async () => {
  const id = ids['IMG_0412.JPG']!;
  const { page } = owner;
  await openItem(page, id);
  await fromMoreMenu(page, 'Hide from the group');
  await expect(said(page, 'Hidden from the group')).toBeVisible();
  await expect(
    about(page).getByText('Hidden from the group · only Dusty and the admins see it.'),
  ).toBeVisible();
  await page.goto('/media');
  await expect(tileOf(page, id)).toHaveAccessibleName(/, hidden$/);
  await expect(tileOf(page, id).getByText('Hidden')).toBeVisible();

  // Marisol: not on the timeline, not in Best of, not in search, and its link is not found.
  const m = mari.page;
  await m.goto('/media');
  await expect(tiles(m)).toHaveCount(6);
  await expect(tileOf(m, id)).toHaveCount(0);
  await expect(m.getByRole('link', { name: /^Best of/ })).toHaveCount(0);
  await m.goto(`/media/best?trip=${tripId}`);
  await expect(m.getByRole('heading', { name: 'No favorites yet' })).toBeVisible();
  const found = async (p: Page) =>
    (
      await callApi<{ media: { item: { id: string } }[] }>(
        p,
        'GET',
        '/api/search?q=ridge&kind=media',
      )
    ).media.map((h) => h.item.id);
  expect(await found(m)).toEqual([]);
  await m.goto(`/media/item/${id}`);
  await expect(
    m.getByRole('heading', { name: 'We couldn’t find that photo or video' }),
  ).toBeVisible();

  // Nor its files, a zip of it, or the trip's cover (it was the most-favorited photo; the only
  // other favorite is a video, so there's no automatic cover now).
  const shown = await mediaItem(page, id);
  for (const url of [shown.display!, shown.thumb!, shown.original!.url]) {
    expect(await apiStatus(m, 'GET', url), url).toBe(404);
  }
  expect(await apiStatus(m, 'GET', `/api/media/zip?trip=${tripId}&ids=${id}`)).toBe(404);
  expect(await apiStatus(m, 'GET', `/api/media/zip?trip=${tripId}`)).toBe(403);
  // A zip of the items Marisol can see leaves the hidden one out.
  const visibleIds = (await timeline(m, tripId)).items.map((t) => t.id);
  const visibleZip = path.join(work, 'visible-without-hidden.zip');
  fs.writeFileSync(
    visibleZip,
    await (await m.request.get(`/api/media/zip?trip=${tripId}&ids=${visibleIds.join(',')}`)).body(),
  );
  expect(zipEntries(visibleZip).map((e) => e.name)).not.toContainEqual(
    expect.stringContaining('IMG_0412.JPG'),
  );
  expect(zipEntries(visibleZip)).toHaveLength(6);
  type TripCover = { cover: { source: string; mediaId: string | null } | null };
  const { trip } = await callApi<{ trip: TripCover }>(m, 'GET', `/api/trips/${tripId}`);
  expect(trip.cover).toBeNull();
  await m.goto('/');
  await expect(m.getByRole('heading', { name: 'Day 2 of 4', level: 1 })).toBeVisible();
  await expect(m.locator('.cover-photo')).toHaveCount(0);

  // A link to a trip she can't see (or that's gone) says so.
  await m.goto('/media?trip=AAAAAAAAAAAAAAAAAAAAAA');
  await expect(m.getByRole('heading', { name: 'We couldn’t find that trip' })).toBeVisible();
  await m.getByRole('link', { name: 'Show the current trip' }).click();
  await expect(tiles(m)).toHaveCount(6);

  // Unhide.
  await openItem(page, id);
  await fromMoreMenu(page, 'Show to the group');
  await expect(said(page, 'Shown to the group again')).toBeVisible();
  await expect(about(page).getByText(/Hidden from the group/)).toHaveCount(0);
  await m.goto('/media');
  await expect(tiles(m)).toHaveCount(7);
  await expect(tileOf(m, id)).toBeVisible();
  expect(await found(m)).toEqual([id]);
  await openItem(m, id);
  await expect(about(m).getByRole('heading', { name: CAPTION })).toBeVisible();
});

test('Delete → Recently deleted → Restore', async () => {
  const id = ids['sunset.png']!;
  // Marisol watches her Media.
  await mari.page.goto('/media');
  await expect(tileOf(mari.page, id)).toBeVisible();
  const { page } = owner;
  await page.goto('/media');
  await tileOf(page, id).click();
  await expect(page.getByText('Day 2 · 2 of 5', { exact: true })).toBeVisible();
  await fromMoreMenu(page, 'Delete · 30 days in Trash');
  await expect(said(page, 'Moved to Recently deleted')).toBeVisible();
  // The viewer moves on to the next one.
  await expect(page).toHaveURL(at(`/media/item/${ids['mari-tent.png']}`));
  await expect(page.getByText('Day 2 · 2 of 4', { exact: true })).toBeVisible();
  await expect(tileOf(mari.page, id)).toHaveCount(0);

  await page.goto('/media');
  await expect(tileOf(page, id)).toHaveCount(0);
  await page.getByRole('link', { name: /Recently deleted/ }).click();
  await expect(page).toHaveURL(`/media/trash?trip=${tripId}`);
  const trashed = page.locator('a.mtile');
  await expect(trashed).toHaveCount(1);
  await expect(trashed).toHaveAccessibleName(/, deleted, 30 days left$/);
  await expect(trashed).toContainText('30 days left');
  await trashed.click();
  await expect(page).toHaveURL(`/media/item/${id}?trash=1`);
  await expect(about(page)).toContainText('In Recently deleted · Erased in 30 days');
  await about(page).getByRole('button', { name: 'Restore' }).click();
  await expect(said(page, 'Restored')).toBeVisible();
  await expect(page).toHaveURL(`/media/item/${id}`);

  // Back for everyone; the trash is empty.
  await expect(tileOf(mari.page, id)).toHaveCount(1);
  await page.goto('/media');
  await expect(tileOf(page, id)).toBeVisible();
  await expect(page.getByRole('link', { name: /Recently deleted/ })).toHaveCount(0);

  // Admins can erase something now instead of after 30 days (a photo of its own: the later
  // steps still use the ones above).
  const extra = await uploadApi(page, tripId, {
    name: 'erase-me.png',
    mimeType: 'image/png',
    buffer: await pngBytes(page, { width: 640, height: 480, color: '#e63946' }),
  });
  const gone = extra.id;
  await openItem(page, gone);
  await fromMoreMenu(page, 'Delete · 30 days in Trash');
  await expect(said(page, 'Moved to Recently deleted')).toBeVisible();
  await page.goto(`/media/item/${gone}?trash=1`);
  await about(page).getByRole('button', { name: 'Erase now' }).click();
  const sheet = page.getByRole('dialog', { name: 'Erase this photo?' });
  await sheet.getByRole('button', { name: 'Erase for good' }).click();
  await expect(said(page, 'Erased for good')).toBeVisible();
  await expect(page).toHaveURL(`/media/trash?trip=${tripId}`);
  expect(await apiStatus(page, 'GET', `/api/media/items/${gone}?trash=1`)).toBe(404);
  await expect(page.locator('a.mtile')).toHaveCount(0);
  await expect(tileOf(mari.page, gone)).toHaveCount(0);
  await expect(tileOf(mari.page, id)).toHaveCount(1);
});

test('Recently deleted is for admins only', async () => {
  const { page } = mari;
  // Marisol (not an admin) has no Recently deleted, and can't open it by address.
  expect(await apiStatus(page, 'GET', `/api/media/trash?trip=${tripId}`)).toBe(403);
  await page.goto(`/media/trash?trip=${tripId}`);
  await expect(page).toHaveURL(`/media?trip=${tripId}`);
  await expect(page.getByRole('link', { name: /Recently deleted/ })).toHaveCount(0);
});

test('Set as trip cover changes the trip’s cover; deleting the cover is refused', async () => {
  const id = ids['IMG_0413.HEIC']!;
  const { page } = owner;
  // With no cover of its own, the trip shows its most-favorited photo.
  type TripCover = { cover: { url: string; source: string; mediaId: string | null } | null };
  const cover = async () =>
    (await callApi<{ trip: TripCover }>(page, 'GET', `/api/trips/${tripId}`)).trip.cover;
  expect(await cover()).toMatchObject({ source: 'favorite', mediaId: ids['IMG_0412.JPG'] });

  await openItem(page, id);
  await fromMoreMenu(page, 'Set as trip cover');
  await expect(said(page, 'Set as the trip cover')).toBeVisible();
  const now = await cover();
  expect(now).toMatchObject({ source: 'media', mediaId: id });

  // Home shows it, for Marisol too.
  for (const p of [page, mari.page]) {
    await p.goto('/');
    await expect(p.locator('.cover-photo')).toHaveAttribute('src', now!.url);
    await expect.poll(() => imageSize(p.locator('.cover-photo'))).not.toBe('not loaded');
  }
  await mari.page.goto(`/trips/${tripId}`);
  await expect(mari.page.locator('.cover-photo')).toHaveAttribute('src', now!.url);

  // It can't be deleted while it's the cover.
  await openItem(page, id);
  const menu = await moreMenu(page);
  const del = menu.getByRole('button', { name: /^Delete · 30 days in Trash/ });
  await expect(del).toBeDisabled();
  await expect(del).toContainText('Used as the trip cover · change the cover before deleting');
  await expect(menu.getByRole('button', { name: /^Set as trip cover/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  expect(await apiStatus(page, 'DELETE', `/api/media/items/${id}`)).toBe(409);
  expect((await mediaItem(page, id)).inUse).toEqual(['Trip cover']);

  // Hiding it takes it off the cover (everyone sees covers): back to the most-favorited photo.
  await fromMoreMenu(page, 'Hide from the group');
  await expect(said(page, 'Hidden from the group')).toBeVisible();
  expect(await cover()).toMatchObject({ source: 'favorite', mediaId: ids['IMG_0412.JPG'] });
  await mari.page.goto('/');
  await expect(mari.page.locator('.cover-photo')).toHaveAttribute('src', (await cover())!.url);
  await fromMoreMenu(page, 'Show to the group');
  await expect(said(page, 'Shown to the group again')).toBeVisible();
  expect((await mediaItem(page, id)).inUse).toEqual([]);
});

test('take-down: Marisol asks with a reason; Sandy (the uploader) is told and keeps it; Marisol hears', async () => {
  const id = ids['sandy-1.png']!;
  const m = mari.page;
  await openItem(m, id);
  await fromMoreMenu(m, 'Request take-down');
  const sheet = m.getByRole('dialog', { name: 'Request take-down' });
  await expect(sheet).toContainText('Only Sandy and the admins see who asked and why.');
  await sheet.getByLabel('Why? (optional)').fill('My eyes are closed');
  await sheet.getByRole('button', { name: 'Send request' }).click();
  await expect(said(m, 'Take-down requested')).toBeVisible();
  await expect(about(m)).toContainText('Take-down requested · Sandy and the admins will decide.');
  // Once is enough: that was the only thing in her ⋯ menu.
  await expect(m.getByRole('button', { name: 'More options' })).toHaveCount(0);

  // Sandy and Dusty (an admin) are told who asked and why.
  const alert = await waitForAlert(sandy.page, 'media_takedown');
  expect(alert).toEqual({
    title: 'Marisol asked to take down your photo',
    body: '“My eyes are closed”',
    url: `/media/item/${id}`,
  });
  expect((await waitForAlert(owner.page, 'media_takedown')).title).toBe(
    'Marisol asked to take down Sandy’s photo',
  );

  const s = sandy.page;
  await openItem(s, id);
  const requests = s.getByRole('region', { name: 'Take-down requests' });
  await expect(requests).toContainText('Marisol asked to take this down');
  await expect(requests).toContainText('“My eyes are closed”');
  await expect(requests.getByRole('button')).toHaveText(['Hide', 'Delete', 'Keep it']);
  await requests.getByRole('button', { name: 'Keep it' }).click();
  await expect(said(s, 'Kept it')).toBeVisible();
  await expect(requests).toHaveCount(0);

  const done = await waitForAlert(m, 'media_takedown_done');
  expect(done).toEqual({
    title: 'Sandy kept the photo you asked about',
    body: 'It stays in Media. Talk it over if it still bothers you.',
    url: `/media/item/${id}`,
  });
  // It stays for everyone.
  await m.goto('/media');
  await expect(tileOf(m, id)).toBeVisible();

  // Sandy asks about one of Dusty's (no reason); Dusty hides it from the request, which
  // settles it, and Sandy hears.
  const png = ids['sunset.png']!;
  await callApi(s, 'POST', `/api/media/items/${png}/takedown`, { reason: '' });
  const asked = await waitForAlert(owner.page, 'media_takedown', 'Sandy asked');
  expect(asked.title).toBe('Sandy asked to take down your photo');
  expect(asked.body).toBe('No reason given. Hide it, delete it or keep it.');
  const o = owner.page;
  await openItem(o, png);
  const open = o.getByRole('region', { name: 'Take-down requests' });
  await expect(open).toContainText('Sandy asked to take this down');
  await open.getByRole('button', { name: 'Hide' }).click();
  await expect(said(o, 'Hidden from the group')).toBeVisible();
  await expect(open).toHaveCount(0);
  expect((await waitForAlert(s, 'media_takedown_done')).title).toBe(
    'Dusty hid the photo you asked about',
  );
  await expect(tileOf(m, png)).toHaveCount(0);
  await fromMoreMenu(o, 'Show to the group');
  await expect(said(o, 'Shown to the group again')).toBeVisible();
  await expect(tileOf(m, png)).toBeVisible();
});

test('Select → Download as zip: the originals in day folders; and the whole trip', async () => {
  const { page } = owner;
  await page.goto('/media');
  await expect(tiles(page)).toHaveCount(7);
  await page.getByRole('button', { name: 'Select' }).click();
  const bar = page.getByRole('toolbar', { name: 'Download selected photos and videos' });
  await expect(bar).toContainText('0 selected');
  await page.getByRole('button', { name: /^Video, 0:10: .*, not selected$/ }).click();
  await page
    .getByRole('button', { name: new RegExp(`^${CAPTION}, by Dusty, .*, not selected$`) })
    .click();
  await expect(bar).toContainText('2 selected');
  await expect(
    page.getByRole('button', { name: new RegExp(`^${CAPTION}, .*, selected$`) }),
  ).toHaveAttribute('aria-pressed', 'true');

  const download = page.waitForEvent('download');
  await bar.getByRole('button', { name: 'Download as zip' }).click();
  const zip = path.join(work, 'picked.zip');
  await (await download).saveAs(zip);
  const folder = `Golden Hour/Day 1 - ${dayLabel(yesterday)}`;
  // The photo is the original without its location: the same bytes Download original gives.
  const original = await page.request.get(`/api/media/items/${ids['IMG_0412.JPG']}/original`);
  expect(original.status()).toBe(200);
  expect(zipEntries(zip)).toEqual([
    {
      name: `${folder}/${campHHMM(files.video.takenAt)} Dusty - dust-devil.mp4`,
      size: fs.statSync(files.video.path).size,
      sha256: sha256(fs.readFileSync(files.video.path)),
    },
    {
      name: `${folder}/${campHHMM(files.jpeg.takenAt)} Dusty - IMG_0412.JPG`,
      size: fs.statSync(files.jpeg.path).size,
      sha256: sha256(await original.body()),
    },
  ]);
  await bar.getByRole('button', { name: 'Stop selecting' }).click();
  await expect(bar).toHaveCount(0);

  // The whole trip: every item's original, and the size it says.
  const whole = page.getByRole('link', { name: /Download the whole trip/ });
  const tl = await timeline(page, tripId);
  const total = tl.totals.originalBytes;
  expect(total).toBe(
    [files.jpeg, files.heic, files.png, files.video].reduce(
      (n, f) => n + fs.statSync(f.path).size,
      0,
    ) +
      ['mari-tent.png', 'sandy-1.png', 'sandy-2.png'].reduce(
        (n, f) => n + fs.statSync(path.join(files.dir, f)).size,
        0,
      ),
  );
  await expect(whole).toContainText(`${formatBytes(total)} zip of the originals`);
  const res = await page.request.get((await whole.getAttribute('href'))!);
  expect(res.status()).toBe(200);
  const all = path.join(work, 'whole.zip');
  fs.writeFileSync(all, await res.body());
  const entries = zipEntries(all);
  expect(entries).toHaveLength(7);
  expect(entries.reduce((n, e) => n + e.size, 0)).toBe(total);
  expect(
    entries.filter((e) => e.name.startsWith(`Golden Hour/Day 2 - ${dayLabel(today)}/`)),
  ).toHaveLength(5);

  // Non-admins don't see Download the whole trip and are refused by the server.
  await mari.page.goto('/media');
  await expect(tiles(mari.page)).toHaveCount(7);
  await expect(mari.page.getByRole('link', { name: /Download the whole trip/ })).toHaveCount(0);
  const denied = await mari.page.request.get(`/api/media/zip?trip=${tripId}`);
  expect(denied.status()).toBe(403);
});

test('Share to chat: the card shows in the chat for others and opens the viewer', async () => {
  const id = ids['dust-devil.mp4']!;
  const { page } = owner;
  await openItem(page, id);
  await about(page, 'video').getByRole('button', { name: 'Share to chat' }).click();
  const sheet = page.getByRole('dialog', { name: 'Share to chat' });
  await sheet.getByLabel('Add a message (optional)').fill('Dust devil at noon');
  await sheet.getByRole('button', { name: 'Share to chat' }).click();
  await expect(sheet.getByText('Shared in the chat.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Open chat' }).click();
  await expect(page).toHaveURL(/\/chat\?m=/);

  const s = sandy.page;
  await openChat(s);
  const cardName = 'Open video in Media, 0:10: Video, Golden Hour';
  const card = chatLog(s).getByRole('link', { name: cardName });
  await expect(card).toBeVisible();
  // It's Dusty's message, with what he wrote.
  const shared = chatLog(s)
    .getByRole('article')
    .filter({ has: s.getByRole('link', { name: cardName }) });
  await expect(shared).toContainText('Dust devil at noon');
  await expect(shared).toHaveAccessibleName(/^Dusty, /);
  await card.click();
  await expect(s).toHaveURL(at(`/media/item/${id}`));
  await expect(s.getByRole('button', { name: 'Play video, 0:10' })).toBeVisible();
});
