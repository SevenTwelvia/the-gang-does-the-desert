import { expect, test, type Page } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { act, message, openActions, openChatAtLatest } from './support/chat';
import { chooseFiles, openAttachMenu } from './support/chatExtras';
import {
  dragFiles,
  dragLeave,
  dragText,
  exifJpeg,
  favorite,
  forgetKeptFiles,
  item,
  keptFiles,
  makeVideo,
  mediaTab,
  noisePng,
  openMedia,
  readyCaptions,
  strayDrop,
  swReady,
  tile,
  timeline,
  uploadApi,
  type FilePayload,
} from './support/mediaExtras';
import { apiStatus, guestInvite, pngBytes, rsvp } from './support/money';
import { Cast, at, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { OFF_RAMP, addDays, callApi, campToday, makeTrip, myId, pick } from './support/trips';

// Media beyond its own screens, on one install during a trip: chat photos and videos in Media,
// a guest's Media, dragging files onto a computer, the upload queue across reloads and lost
// signal, and the Media parts of Home, Past trip, Trip setup, Profile and Search.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
let owner: Person;
let mari: Person;
let jess: Person;
let ownerId: string;
let tripId: string;
let pastId: string;
const today = campToday();
/** Trips show with their year: "2028 · Golden Hour". */
const GOLDEN = `${addDays(today, -1).slice(0, 4)} · Golden Hour`;
const MIRAGE = `${addDays(today, -300).slice(0, 4)} · Mirage`;

/** A PNG with its own colour (so no two are duplicates), as a file to pick. */
async function png(page: Page, name: string, color: string): Promise<FilePayload> {
  return { name, mimeType: 'image/png', buffer: await pngBytes(page, { color }) };
}

/** Problems from going offline on purpose (failed requests) are expected; nothing else is. */
function offlineProblems(problems: string[]): string[] {
  return problems.filter(
    (p) =>
      !/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|net::ERR|WebSocket|Failed to fetch/.test(p),
  );
}

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(owner), { first: 'Marisol', last: 'Vega' });
  ownerId = await myId(owner.page);
  // The trip is on (it started yesterday); last year's trip is long over.
  tripId = await makeTrip(owner.page, {
    name: 'Golden Hour',
    startDate: addDays(today, -1),
    endDate: addDays(today, 2),
    offRamp: OFF_RAMP,
    organizerIds: [ownerId],
  });
  pastId = await makeTrip(owner.page, {
    name: 'Mirage',
    startDate: addDays(today, -300),
    endDate: addDays(today, -297),
    offRamp: OFF_RAMP,
    organizerIds: [ownerId],
  });
  for (const p of [owner, mari]) await rsvp(p.page, tripId, 'going');
  // Both went last year (organizers answer for people on past trips).
  for (const p of [owner, mari]) await rsvp(owner.page, pastId, 'going', await myId(p.page));
  // A guest on this trip only.
  jess = await joinWithInvite(cast, await guestInvite(owner.page, tripId), {
    first: 'Jess',
    last: 'Park',
  });
  await rsvp(jess.page, tripId, 'going');
});

test.afterAll(async () => {
  await cast?.close();
  await app?.stop();
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) await cast.attachFailure(testInfo);
  expect(cast.takeProblems(), 'console errors, page errors or server errors').toEqual([]);
});

test('chat photos and videos sent with “Also add to Media” show in Media, and follow their message', async () => {
  test.setTimeout(120_000);
  const { page } = owner;
  await openChatAtLatest(page);
  const menu = await openAttachMenu(page);
  // During the trip, the switch is on.
  await expect(menu.getByRole('switch', { name: /Also add to Media/ })).toBeChecked();
  const photo = await png(page, 'ridge.png', '#e9c46a');
  await chooseFiles(page, menu.getByRole('button', { name: 'Photo or video' }), [
    photo,
    makeVideo('dust-devil.mp4', { seconds: 3, color: 'tan' }),
  ]);
  const tray = page.getByRole('region', { name: 'Attached photos and videos' });
  await expect(tray).toContainText('Photos and videos also go to Media');
  await tray.getByLabel('Caption for photo 1 (optional)').fill('Ridge at dawn');
  await tray.getByLabel('Caption for video 2 (optional)').fill('Dust devil');
  await page.getByRole('combobox', { name: 'Message The Gang' }).fill('Look at this sky');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(tray).toHaveCount(0);

  // "Also in Media" on the message opens the first one in Media.
  const sent = message(page, 'Look at this sky');
  const also = sent.getByRole('link', { name: 'Also in Media: open these in Media' });
  await expect(also).toBeVisible({ timeout: 30_000 });

  // Marisol sees both in Media once ready (the video once the chat has converted it).
  await expect
    .poll(async () => (await readyCaptions(mari.page, tripId)).join(' | '), { timeout: 60_000 })
    .toBe('Dust devil | Ridge at dawn');
  await openMedia(mari.page);
  await expect(tile(mari.page, 'Ridge at dawn, by Dusty')).toBeVisible();
  await expect(tile(mari.page, /^Video, 0:0\d: Dust devil, by Dusty/)).toBeVisible();

  await also.click();
  await expect(page).toHaveURL(/\/media\/item\//);
  await expect(page.getByRole('img', { name: /Ridge at dawn/ }).first()).toBeVisible();
  const ridgeId = new URL(page.url()).pathname.split('/').pop()!;
  expect((await item(page, ridgeId)).fromChat).toBe(true);

  // A chat-only photo: its author adds it later from the message's actions.
  await openChatAtLatest(page);
  const menu2 = await openAttachMenu(page);
  await menu2.getByRole('switch', { name: /Also add to Media/ }).uncheck();
  await chooseFiles(page, menu2.getByRole('button', { name: 'Photo or video' }), [
    await png(page, 'stew.png', '#9c6644'),
  ]);
  await tray.getByLabel('Caption for photo 1 (optional)').fill('Camp stew');
  await page.getByRole('combobox', { name: 'Message The Gang' }).fill('Dinner is served');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const stew = message(page, 'Dinner is served');
  await expect(stew.getByRole('button', { name: /Open photo: camp stew/i })).toBeVisible();
  await expect(stew.getByRole('link', { name: /Also in Media/ })).toHaveCount(0);
  // Only its author is offered "Add to Media".
  await openChatAtLatest(mari.page);
  const theirs = await openActions(message(mari.page, 'Dinner is served'));
  await expect(theirs.getByRole('button', { name: /Add to Media/ })).toHaveCount(0);
  await theirs.getByRole('button', { name: 'Close' }).click();
  await act(stew, /^Add to Media/);
  await expect(
    stew.getByRole('link', { name: 'Also in Media: open this photo in Media' }),
  ).toBeVisible();
  // Added once: the action is gone now.
  const again = await openActions(stew);
  await expect(again.getByRole('button', { name: /Add to Media/ })).toHaveCount(0);
  await again.getByRole('button', { name: 'Close' }).click();
  await expect
    .poll(async () => (await readyCaptions(mari.page, tripId)).join(' | '), { timeout: 30_000 })
    .toBe('Camp stew | Dust devil | Ridge at dawn');
  await openMedia(mari.page);
  await expect(tile(mari.page, 'Camp stew, by Dusty')).toBeVisible();

  // Unsending the message takes its photo and video out of Media; restoring brings them back
  // (Marisol's open Media follows without a reload).
  await act(sent, /^Unsend/);
  const trace = message(page, 'Message deleted');
  await expect(trace).toBeVisible();
  await expect(tile(mari.page, 'Ridge at dawn, by Dusty')).toHaveCount(0);
  await expect(tile(mari.page, /^Video, 0:0\d: Dust devil/)).toHaveCount(0);
  await expect(tile(mari.page, 'Camp stew, by Dusty')).toBeVisible();
  expect(await apiStatus(mari.page, 'GET', `/api/media/items/${ridgeId}`)).toBe(404);
  await act(trace, /^Restore/);
  await expect(sent).toBeVisible();
  await expect(tile(mari.page, 'Ridge at dawn, by Dusty')).toBeVisible();
  await expect(tile(mari.page, /^Video, 0:0\d: Dust devil/)).toBeVisible();
  await expect(
    sent.getByRole('link', { name: 'Also in Media: open these in Media' }),
  ).toBeVisible();
});

test('a guest sees and uploads to their trip’s Media, and never another trip’s', async () => {
  test.setTimeout(90_000);
  const { page } = jess;
  // Something in last year's trip, which Jess wasn't on.
  const old = await uploadApi(owner.page, pastId, await png(owner.page, 'old.png', '#6d597a'), {
    caption: 'Last year’s sunset',
  });

  await page.goto('/');
  await mediaTab(page).click();
  await expect(page).toHaveURL(at('/media'));
  await expect(page.getByRole('heading', { name: 'Media', level: 1 })).toBeVisible();
  await expect(tile(page, 'Ridge at dawn, by Dusty')).toBeVisible();
  // The trip picker lists only Golden Hour.
  await page.getByRole('button', { name: /^Switch trip\. Showing / }).click();
  const trips = page.getByRole('dialog', { name: 'Switch trip' });
  await expect(trips.getByRole('radio')).toHaveCount(1);
  await expect(trips.getByRole('radio', { name: /Golden Hour/ })).toBeChecked();
  await expect(trips).not.toContainText('Mirage');
  await page.keyboard.press('Escape');

  // Jess uploads a photo.
  await page.getByRole('link', { name: 'Upload photos and videos' }).click();
  await expect(page).toHaveURL(new RegExp(`/media/upload\\?trip=${tripId}`));
  await expect(page.getByText('Uploading to')).toContainText(GOLDEN);
  await chooseFiles(page, page.getByRole('button', { name: 'Choose photos & videos' }), [
    await png(page, 'jess-camp.png', '#2a9d8f'),
  ]);
  await expect(page.getByRole('heading', { name: 'All uploaded' })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('link', { name: 'Media', exact: true }).first().click();
  await expect(tile(page, /^Photo, by Jess/)).toBeVisible({ timeout: 30_000 });
  // Everyone else sees it once it's processed.
  await expect
    .poll(
      async () =>
        (await timeline(owner.page, tripId)).items.filter(
          (t) => t.uploader.nickname === 'Jess' && t.status === 'ready',
        ).length,
      { timeout: 30_000 },
    )
    .toBe(1);

  // Last year's photo isn't there for Jess: its link and the trip answer the not-found pages.
  await page.goto(`/media/item/${old.id}`);
  await expect(
    page.getByRole('heading', { name: 'We couldn’t find that photo or video' }),
  ).toBeVisible();
  await page.goto(`/media?trip=${pastId}`);
  await expect(page.getByRole('heading', { name: 'We couldn’t find that trip' })).toBeVisible();
  expect(await apiStatus(page, 'GET', `/api/media/items/${old.id}/original`)).toBe(404);
  // Members see it.
  await mari.page.goto(`/media/item/${old.id}`);
  await expect(mari.page.getByRole('img', { name: /Last year’s sunset/ }).first()).toBeVisible();
});

/** The Upload screen's queue heading ("3 waiting to upload", "All uploaded"). */
function queueHeading(page: Page) {
  return page
    .getByRole('region')
    .filter({ hasText: 'Photos first, then videos' })
    .getByRole('heading');
}

/** How many ready items Dusty has in a trip, as Dusty sees them. */
async function readyOf(trip: string): Promise<number> {
  return (await timeline(owner.page, trip)).items.filter(
    (t) => t.status === 'ready' && t.uploader.id === ownerId,
  ).length;
}

test('the upload queue waits with no signal, survives a reload, and finishes when signal is back', async () => {
  test.setTimeout(150_000);
  const { page, context } = owner;
  const before = await readyOf(tripId);
  // Home during the trip: the Upload tile, with how many are in so far (everyone's)…
  const all = (await timeline(owner.page, tripId)).items.filter((t) => t.status === 'ready').length;
  await page.goto('/');
  const tiles = page.getByRole('region', { name: 'Quick actions' });
  const uploadTile = tiles.getByRole('link', { name: 'Upload photos and videos' });
  await expect(uploadTile).toContainText(all ? `${all} so far` : 'Photos & videos');
  // …which goes up as soon as someone else's upload is ready.
  await uploadApi(mari.page, tripId, await png(mari.page, 'mari-lunch.png', '#ffafcc'), {
    caption: 'Lunch in the shade',
  });
  await expect(uploadTile).toContainText(`${all + 1} so far`);
  await uploadTile.click();
  await expect(page).toHaveURL(new RegExp(`/media/upload\\?trip=${tripId}`));
  await expect(page.getByRole('button', { name: 'Choose photos & videos' })).toBeVisible();
  await swReady(page);

  const files = [
    makeVideo('creek.mp4', { seconds: 2, color: 'teal' }),
    await png(page, 'tent-row.png', '#f4a261'),
    await png(page, 'night-sky.png', '#264653'),
  ];
  await context.setOffline(true);
  try {
    await chooseFiles(page, page.getByRole('button', { name: 'Choose photos & videos' }), files);
    await expect(queueHeading(page)).toHaveText('3 waiting to upload');
    await expect(page.getByText('Waiting for signal')).toHaveCount(3);
    // The copies are kept on the phone, so they can go after the app is closed.
    await expect.poll(() => keptFiles(page)).toBe(3);

    // Home says how many are waiting.
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Home' })
      .click();
    const waiting = tiles.getByRole('link', { name: 'Upload · 3 waiting to upload' });
    await expect(waiting).toBeVisible();
    await expect(waiting).toContainText('3 waiting');

    // Closed and opened again with no signal: still there, still waiting.
    await page.reload();
    await expect(page.getByRole('link', { name: 'Upload · 3 waiting to upload' })).toBeVisible();
    await page.getByRole('link', { name: 'Upload · 3 waiting to upload' }).click();
    await expect(page.getByText('No signal right now', { exact: true })).toBeVisible();
    await expect(queueHeading(page)).toHaveText('3 waiting to upload');
    await page.reload();
    await expect(page.getByText('No signal right now', { exact: true })).toBeVisible();
    await expect(queueHeading(page)).toHaveText('3 waiting to upload');
    await expect(page.getByText('Waiting for signal')).toHaveCount(3);
  } finally {
    await context.setOffline(false);
  }
  // Signal's back: they go by themselves.
  await expect(queueHeading(page)).toHaveText('All uploaded', { timeout: 60_000 });
  await expect(page.getByText('Uploaded', { exact: true })).toHaveCount(3);
  await expect.poll(() => readyOf(tripId), { timeout: 60_000 }).toBe(before + 3);
  expect(await keptFiles(page)).toBe(0);
  await page.getByRole('button', { name: 'Clear finished' }).click();
  await expect(queueHeading(page)).toHaveText('Nothing waiting to upload');
  expect(offlineProblems(cast.takeProblems())).toEqual([]);
});

test('a reload in the middle of an upload carries on where it stopped', async () => {
  test.setTimeout(120_000);
  const { page, context } = owner;
  const before = await readyOf(tripId);
  await page.goto(`/media/upload?trip=${tripId}`);
  await expect(page.getByRole('button', { name: 'Choose photos & videos' })).toBeVisible();
  // A slow connection, so the reload lands mid-upload (the file goes up in 4 MB pieces).
  const cdp = await context.newCDPSession(page);
  const throttle = (bytesPerSecond: number) =>
    cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: bytesPerSecond,
    });
  await cdp.send('Network.enable');
  await throttle(600 * 1024);
  const big = noisePng('panorama.png');
  expect(big.buffer.length).toBeGreaterThan(8 * 1024 * 1024);
  await chooseFiles(page, page.getByRole('button', { name: 'Choose photos & videos' }), [big]);
  await expect(page.getByText(/^Uploading [1-9]\d%$/)).toBeVisible({ timeout: 40_000 });
  await expect.poll(() => keptFiles(page)).toBe(1);
  const started: string[] = [];
  const offsets: number[] = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (r.method() === 'POST' && url.pathname === '/api/uploads') started.push(r.url());
    if (r.method() === 'PUT' && url.pathname.startsWith('/api/uploads/')) {
      offsets.push(Number(url.searchParams.get('offset')));
    }
  });
  await page.reload();
  await throttle(-1);
  await cdp.detach();
  await expect(queueHeading(page)).toHaveText('All uploaded', { timeout: 60_000 });
  // It went on with the same upload from where the server had got to, rather than starting again.
  expect(started).toEqual([]);
  expect(offsets.length).toBeGreaterThan(0);
  expect(offsets[0]).toBeGreaterThan(0);
  await expect.poll(() => readyOf(tripId), { timeout: 60_000 }).toBe(before + 1);
  await page.getByRole('button', { name: 'Clear finished' }).click();
  // The upload in flight when the page went away shows as a failed request.
  expect(offlineProblems(cast.takeProblems())).toEqual([]);
});

test('a file the phone couldn’t keep asks to be picked again after a restart, then finishes', async () => {
  test.setTimeout(90_000);
  // (A file over 512 MB isn't kept on the phone. The app has no smaller limit to set, so the
  // test drops the kept copy instead, which is what the phone sees after a restart either way.)
  const { page, context } = owner;
  const before = await readyOf(tripId);
  await page.goto(`/media/upload?trip=${tripId}`);
  await expect(page.getByRole('button', { name: 'Choose photos & videos' })).toBeVisible();
  await swReady(page);
  const late = await png(page, 'late-arrival.png', '#e76f51');
  await context.setOffline(true);
  try {
    await chooseFiles(page, page.getByRole('button', { name: 'Choose photos & videos' }), [late]);
    await expect(queueHeading(page)).toHaveText('1 waiting to upload');
    await expect.poll(() => forgetKeptFiles(page)).toBe(1);
    await page.reload();
    await expect(page.getByText('Pick late-arrival.png again to finish')).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
  // Signal alone doesn't help: the file is needed.
  await page.reload();
  await expect(page.getByText('Pick late-arrival.png again to finish')).toBeVisible();
  await expect(queueHeading(page)).toHaveText('1 waiting to upload');
  // Another file is refused…
  await chooseFiles(page, page.getByRole('button', { name: 'Pick late-arrival.png again' }), [
    await png(page, 'something-else.png', '#000000'),
  ]);
  await expect(
    page.getByRole('status').filter({ hasText: 'That isn’t late-arrival.png' }),
  ).toBeVisible();
  // …the same one finishes.
  await chooseFiles(page, page.getByRole('button', { name: 'Pick late-arrival.png again' }), [
    late,
  ]);
  await expect(queueHeading(page)).toHaveText('All uploaded', { timeout: 30_000 });
  await expect.poll(() => readyOf(tripId), { timeout: 30_000 }).toBe(before + 1);
  await page.getByRole('button', { name: 'Clear finished' }).click();
  expect(offlineProblems(cast.takeProblems())).toEqual([]);
});

test('on a computer: drag files onto Media, change their trip, and use Home’s upload card', async () => {
  test.setTimeout(120_000);
  const desk = await cast.add('desk', {
    viewport: { width: 1440, height: 900 },
    signedInLike: owner,
  });
  const { page } = desk;
  const pastBefore = await readyOf(pastId);
  const tripBefore = await readyOf(tripId);
  await openMedia(page, tripId);
  // The desktop layout: the side panel shows the first item, and the drop hint is at the bottom.
  const panel = page.getByRole('complementary', { name: 'Selected photo or video' });
  await expect(panel.getByRole('link', { name: 'Open full screen' })).toBeVisible();
  await expect(page.getByLabel('Search media by caption, person or hashtag')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Upload', exact: true })).toBeVisible();
  await expect(
    page.getByText('Drag photos and videos here to upload · full quality · location removed'),
  ).toBeVisible();

  const target = page.getByRole('heading', { name: 'Media', level: 1 });
  const overlay = page.getByText(/^Drop to upload to/);
  // Dragging text doesn't offer to upload.
  await dragText(target);
  await expect(overlay).toHaveCount(0);
  // Dragging files does, until they leave.
  const dropped = [
    await png(page, 'drone-1.png', '#8ecae6'),
    await png(page, 'drone-2.png', '#219ebc'),
  ];
  await dragFiles(target, dropped, { drop: false });
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText(GOLDEN);
  await expect(
    page.getByText('Full quality · location removed · you can change the trip after dropping'),
  ).toBeVisible();
  await dragLeave(target);
  await expect(overlay).toHaveCount(0);
  // A RAW photo is refused.
  await dragFiles(target, [
    { name: 'IMG_7781.CR2', mimeType: 'image/x-canon-cr2', buffer: Buffer.from('not really raw') },
  ]);
  const note = page.locator('.drop-note');
  await expect(note).toHaveText('RAW photos aren’t supported. Export them as JPEG or HEIC first.');
  await expect(note.getByRole('button', { name: 'Change trip' })).toHaveCount(0);
  await note.getByRole('button', { name: 'Close' }).click();
  await expect(note).toHaveCount(0);
  // Dropped: they wait a few seconds, so Change trip can still send them elsewhere.
  await dragFiles(target, dropped);
  await expect(note).toContainText(`2 added to the upload queue for ${GOLDEN}`);
  await expect(
    page.getByRole('link', { name: '2 waiting to upload. Keeps going while the app is open' }),
  ).toBeVisible();
  await note.getByRole('button', { name: 'Change trip' }).click();
  const trips = page.getByRole('dialog', { name: 'Upload these to' });
  await trips.getByRole('button', { name: /^Mirage/ }).click();
  await expect(note).toContainText(`2 added to the upload queue for ${MIRAGE}`);
  await expect.poll(() => readyOf(pastId), { timeout: 60_000 }).toBe(pastBefore + 2);
  expect(await readyOf(tripId)).toBe(tripBefore);

  // Desktop Home: the drag-and-drop card, for another trip, then Choose files.
  await page.goto('/');
  const card = page.getByRole('region', {
    name: 'Drag photos and videos here to upload — great for camera and drone files',
  });
  await expect(card).toContainText(`They go to ${GOLDEN}`);
  await card.getByRole('button', { name: 'change trip' }).click();
  await page
    .getByRole('dialog', { name: 'Upload to' })
    .getByRole('button', { name: /^Mirage/ })
    .click();
  await expect(card).toContainText(`They go to ${MIRAGE}`);
  await dragFiles(card, [await png(page, 'card-drop.png', '#ffb703')]);
  await expect(note).toContainText(`1 added to the upload queue for ${MIRAGE}`);
  await chooseFiles(page, card.getByRole('button', { name: 'Choose files' }), [
    await png(page, 'card-pick.png', '#fb8500'),
  ]);
  await expect(page).toHaveURL(new RegExp(`/media/upload\\?trip=${pastId}`));
  await expect(page.getByText('Uploading to')).toContainText(MIRAGE);
  // More dropped on the Upload screen join the queue too.
  await dragFiles(page.getByRole('heading', { name: 'Upload', level: 1 }), [
    await png(page, 'upload-drop.png', '#023047'),
  ]);
  await expect(note).toContainText(`1 added to the upload queue for ${MIRAGE}`);
  // A file dropped beside the drop zones (on the sidebar) doesn't open in the tab.
  expect(await strayDrop(page.getByRole('navigation', { name: 'Main' }))).toBe(true);
  await expect(queueHeading(page)).toHaveText('All uploaded', { timeout: 60_000 });
  await expect.poll(() => readyOf(pastId), { timeout: 60_000 }).toBe(pastBefore + 5);
  await desk.close();
  cast.people.splice(cast.people.indexOf(desk), 1);
});

test('Media in the dark on a computer', async () => {
  const desk = await cast.add('dark desk', {
    viewport: { width: 1440, height: 900 },
    colorScheme: 'dark',
    signedInLike: owner,
  });
  const { page } = desk;
  const isDark = async (what: string, el: ReturnType<Page['locator']>) => {
    const bg = await el.evaluate((e) => getComputedStyle(e).backgroundColor);
    const [r = 255, g = 255, b = 255] = bg.match(/[\d.]+/g)?.map(Number) ?? [];
    expect((r + g + b) / 3, `${what} background ${bg}`).toBeLessThan(60);
  };
  await openMedia(page, tripId);
  await isDark('/media', page.locator('body'));
  const panel = page.getByRole('complementary', { name: 'Selected photo or video' });
  await expect(panel.getByRole('link', { name: 'Open full screen' })).toBeVisible();
  await panel.getByRole('link', { name: 'Open full screen' }).click();
  await expect(page).toHaveURL(/\/media\/item\//);
  await isDark('the viewer', page.locator('body'));
  await page.goto(`/media/upload?trip=${tripId}`);
  await expect(page.getByRole('button', { name: 'Choose photos & videos' })).toBeVisible();
  await isDark('/media/upload', page.locator('body'));
  await desk.close();
  cast.people.splice(cast.people.indexOf(desk), 1);
});

test('Search’s Media tab, Profile’s uploads, and Trip setup’s cover from Media', async () => {
  const { page } = owner;
  const parade = await uploadApi(page, tripId, exifJpeg('IMG_2001.JPG'), {
    caption: 'Tumbleweed parade',
    hashtags: ['wind'],
  });
  // Search: a Media tab with the count; a result opens the viewer.
  await page.goto('/search?q=tumbleweed');
  await pick(page, 'Show results from', 'Media 1');
  await expect(page).toHaveURL(/tab=media/);
  await page.getByRole('link', { name: /Tumbleweed parade/ }).click();
  await expect(page).toHaveURL(at(`/media/item/${parade.id}`));
  await expect(page.getByRole('img', { name: 'Photo: Tumbleweed parade' }).first()).toBeVisible();
  // A hashtag finds it too.
  await page.goto('/search?q=%23wind');
  await expect(page.getByRole('link', { name: /Tumbleweed parade/ })).toBeVisible();

  // Profile: Dusty's uploads, as Marisol sees them (every ready one she can see).
  let uploads = 0;
  for (const t of [tripId, pastId]) {
    uploads += (await timeline(mari.page, t)).items.filter(
      (i) => i.uploader.id === ownerId && i.status === 'ready',
    ).length;
  }
  await mari.page.goto(`/people/${ownerId}`);
  const stats = mari.page.getByLabel('Stats across all trips in the app');
  // The first stat is uploads (votes cast follows it).
  await expect(stats.getByRole('term').first()).toHaveText('uploads');
  await expect(stats.getByRole('definition').first()).toHaveText(String(uploads));

  // Trip setup: Pick from Media makes it the cover.
  await page.goto(`/trips/${tripId}/setup`);
  const state = page.locator('strong', { hasText: /^(No cover yet|Cover photo)$/ });
  await expect(state).toHaveText('No cover yet');
  await page.getByRole('button', { name: 'Pick from Media' }).click();
  const sheet = page.getByRole('dialog', { name: 'Pick a cover' });
  await sheet.getByRole('button', { name: /^Use as cover: Tumbleweed parade, by Dusty/ }).click();
  await expect(sheet).toHaveCount(0);
  await expect(state).toHaveText('Cover photo');
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
  const { trip } = await callApi<{ trip: { cover: { source: string; mediaId: string } | null } }>(
    page,
    'GET',
    `/api/trips/${tripId}`,
  );
  expect(trip.cover).toMatchObject({ source: 'media', mediaId: parade.id });
  // It's in use now, so it can't be deleted.
  expect((await item(page, parade.id)).inUse.length).toBeGreaterThan(0);
});

test('deleting a trip that hasn’t started says how many photos and videos go with it', async () => {
  test.setTimeout(90_000);
  const { page } = owner;
  const nextId = await makeTrip(page, {
    name: 'Next Year',
    startDate: addDays(today, 200),
    endDate: addDays(today, 203),
    organizerIds: [ownerId],
  });
  const a = await uploadApi(page, nextId, await png(page, 'scout-1.png', '#c9ada7'));
  const b = await uploadApi(page, nextId, await png(page, 'scout-2.png', '#9a8c98'));
  await page.goto(`/trips/${nextId}/setup`);
  await page.getByRole('button', { name: 'Delete this trip' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete this trip?' });
  await expect(confirm).toContainText(
    'Next Year goes away for good, with everyone’s RSVPs, its pools and payments, and its 2 photos and videos.',
  );
  await confirm.getByRole('button', { name: 'Delete Next Year' }).click();
  await expect(page).toHaveURL(at('/'));
  for (const id of [a.id, b.id]) {
    expect(await apiStatus(page, 'GET', `/api/media/items/${id}`)).toBe(404);
  }
});

test('after the trip: Home’s recap counts photos and videos with Best of; Past trip has its own', async () => {
  const parade = (await timeline(owner.page, tripId)).items.find(
    (t) => t.caption === 'Tumbleweed parade',
  )!;
  const sunset = (await timeline(owner.page, pastId)).items.find(
    (t) => t.caption === 'Last year’s sunset',
  )!;
  // Two favorites each put them in Best of.
  for (const p of [owner, mari]) {
    await favorite(p.page, parade.id);
    await favorite(p.page, sunset.id);
  }
  // Last year's trip page: its Best of strip.
  const { page } = mari;
  const pastYear = addDays(today, -300).slice(0, 4);
  await page.goto(`/trips/${pastId}`);
  const past = page.getByRole('region', { name: `Best of ${pastYear}` });
  await expect(
    past.getByRole('link', { name: 'Last year’s sunset, by Dusty, 2 favorites' }),
  ).toBeVisible();
  // A strip tile opens the viewer on Best of, and Close comes back to the trip page.
  await past.getByRole('link', { name: 'Last year’s sunset, by Dusty, 2 favorites' }).click();
  await expect(page.getByText('Best of · 1 of 1', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL(`/trips/${pastId}`);
  await past.getByRole('link', { name: 'Open in Media' }).click();
  await expect(page).toHaveURL(`/media?trip=${pastId}`);
  await expect(
    page.getByRole('button', { name: `Switch trip. Showing ${pastYear} · Mirage` }),
  ).toBeVisible();

  // The trip ends: Home shows the recap.
  await callApi(owner.page, 'PATCH', `/api/trips/${tripId}`, {
    startDate: addDays(today, -6),
    endDate: addDays(today, -3),
  });
  const count = (await timeline(page, tripId)).items.filter((t) => t.status === 'ready').length;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'That’s a wrap' })).toBeVisible();
  // Dusty, Marisol and Jess went.
  await expect(page.getByText(`3 went · ${count} photos & videos`)).toBeVisible();
  const tripYear = addDays(today, -6).slice(0, 4);
  const best = page.getByRole('region', { name: `Best of ${tripYear}` });
  await expect(
    best.getByRole('link', { name: 'Tumbleweed parade, by Dusty, 2 favorites' }),
  ).toBeVisible();
  await best.getByRole('link', { name: 'Tumbleweed parade, by Dusty, 2 favorites' }).click();
  await expect(page.getByText('Best of · 1 of 1', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL('/');
  await best.getByRole('link', { name: `See all of Best of ${tripYear}` }).click();
  await expect(page).toHaveURL(`/media/best?trip=${tripId}`);
  await expect(page.getByRole('link', { name: /^Tumbleweed parade, by Dusty/ })).toBeVisible();
});
