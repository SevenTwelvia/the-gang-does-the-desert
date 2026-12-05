import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ChatMessage, MessagePage } from '../shared/src/chat';
import { startApp, type TestApp } from './support/app';
import {
  FAKE_MEDIA_ARGS,
  VIDEO_LOCATION,
  chatLog,
  chatMessage,
  chooseFiles,
  download,
  makeChatFiles,
  messageBox,
  mediaTags,
  openActions,
  openAttachMenu,
  openChat,
  say,
  toast,
  type ChatFiles,
} from './support/chatExtras';
import { answer, dayLabel, guestInvite, monthDay, payApi, pngBytes, rsvp } from './support/money';
import { Cast, at, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { OFF_RAMP, addDays, callApi, campToday, makeTrip, myId, pick } from './support/trips';

// Chat's second wave on one install, during a trip: photos and videos, voice notes, GIFs,
// custom emoji and stickers, polls, live location, link previews, Search, the automatic money
// posts, the guest chat window in Trip setup, and Chat on Home. The browsers have Chrome's
// stand-in camera and microphone, so voice notes record a beep.
test.describe.configure({ mode: 'serial' });
test.use({ launchOptions: { args: FAKE_MEDIA_ARGS } });

let app: TestApp;
let cast: Cast;
let owner: Person;
let mari: Person;
let jess: Person;
let files: ChatFiles;
let ownerId: string;
let jessId: string;
let tripId: string;
const today = campToday();

/** The newest messages through the API, as this person sees them. */
async function latest(page: Person['page']): Promise<ChatMessage[]> {
  return (await callApi<MessagePage>(page, 'GET', '/api/chat/messages')).messages;
}

test.beforeAll(async ({ browser }) => {
  files = makeChatFiles();
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(owner), { first: 'Marisol', last: 'Vega' });
  ownerId = await myId(owner.page);
  // The trip is on: it started yesterday, with the off-ramp.
  tripId = await makeTrip(owner.page, {
    name: 'Golden Hour',
    startDate: addDays(today, -1),
    endDate: addDays(today, 2),
    offRamp: OFF_RAMP,
    organizerIds: [ownerId],
  });
  for (const p of [owner, mari]) await rsvp(p.page, tripId, 'going');
  // A guest on this trip, going, so their chat window is open.
  jess = await joinWithInvite(cast, await guestInvite(owner.page, tripId), {
    first: 'Jess',
    last: 'Park',
  });
  jessId = await myId(jess.page);
  await rsvp(jess.page, tripId, 'going');
  // Jess goes by a nickname Search finds later.
  await callApi(jess.page, 'PUT', `/api/people/${jessId}/nickname`, { nickname: 'Mesquite' });
  for (const p of [owner, mari, jess]) {
    await p.context.grantPermissions(['microphone', 'geolocation']);
  }
});

test.afterAll(async () => {
  await cast?.close();
  await app?.stop();
  files?.remove();
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) await cast.attachFailure(testInfo);
  if (testInfo.status !== testInfo.expectedStatus) console.log(app.logs().slice(-3000));
  expect(cast.takeProblems(), 'console errors, page errors or server errors').toEqual([]);
});

test('during the trip, Home’s Chat tile counts unread messages; computers get a Chat card', async () => {
  await say(mari.page, 'Ice is in the blue cooler');
  await say(mari.page, 'Sunset hike at 5?');
  const { unread } = await callApi<{ unread: number }>(owner.page, 'GET', '/api/chat/badge');
  // Mari's two, and the automatic posts: Dusty's nickname (picked while signing up), the trip
  // being on, and Jess's new nickname.
  expect(unread).toBe(5);

  const { page } = owner;
  await page.goto('/');
  const tile = page
    .getByRole('region', { name: 'Quick actions' })
    .getByRole('link', { name: 'Chat · 5 unread' });
  await expect(tile).toBeVisible();
  await expect(tile).toContainText('5 unread');
  // A message arriving now updates it live.
  await say(mari.page, 'Bring a headlamp');
  await expect(
    page
      .getByRole('region', { name: 'Quick actions' })
      .getByRole('link', { name: 'Chat · 6 unread' }),
  ).toBeVisible();

  // On a computer: a Chat card with the newest three and Open.
  const desk = await cast.add('desk', {
    viewport: { width: 1280, height: 800 },
    signedInLike: owner,
  });
  await desk.page.goto('/');
  const card = desk.page.getByRole('region', { name: 'Chat' });
  await expect(card).toBeVisible();
  await expect(card).toContainText('6 unread');
  const items = card.getByRole('listitem');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('Ice is in the blue cooler');
  await expect(items.nth(2)).toContainText('Bring a headlamp');
  await expect(items.nth(2)).toContainText('Marisol');
  await expect(card).toContainText('Mesquite (guest) can see the chat');
  await card.getByRole('link', { name: 'Open the chat' }).click();
  await expect(desk.page).toHaveURL(at('/chat'));
  await expect(chatMessage(desk.page, 'Bring a headlamp')).toBeVisible();
  // Open on screen, the chat is marked read.
  await expect
    .poll(
      async () => (await callApi<{ unread: number }>(desk.page, 'GET', '/api/chat/badge')).unread,
    )
    .toBe(0);
  await desk.close();

  // Read on the computer: the phone's tile catches up.
  await page.goto('/');
  await expect(
    page
      .getByRole('region', { name: 'Quick actions' })
      .getByRole('link', { name: 'Chat', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'Quick actions' })).toContainText('All caught up');
});

test('two photos with captions go from the + menu; another person opens one full screen', async () => {
  const { page } = owner;
  await openChat(page);
  const menu = await openAttachMenu(page);
  // During the trip, photos and videos also go to Media unless switched off here.
  const media = menu.getByRole('switch', { name: /Also add to Media/ });
  await expect(media).toBeChecked();
  await media.uncheck();
  await expect(media).not.toBeChecked();
  const sunrise = await pngBytes(page, { width: 2400, height: 1600, color: '#f4a261' });
  const camp = await pngBytes(page, { width: 900, height: 1200, color: '#2a9d8f' });
  await chooseFiles(page, menu.getByRole('button', { name: 'Photo or video' }), [
    { name: 'sunrise.png', mimeType: 'image/png', buffer: sunrise },
    { name: 'camp.png', mimeType: 'image/png', buffer: camp },
  ]);
  const tray = page.getByRole('region', { name: 'Attached photos and videos' });
  await expect(tray).toContainText('2 files ready to send');
  await expect(tray).toContainText('Chat only · not added to Media');
  await tray.getByLabel('Caption for photo 1 (optional)').fill('Sunrise over the playa');
  await tray.getByLabel('Caption for photo 2 (optional)').fill('Camp from the ridge');
  await messageBox(page).fill('Morning, gang');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(tray).toHaveCount(0);

  const mine = chatMessage(page, 'Morning, gang');
  await expect(
    mine.getByRole('button', { name: 'Open photo: sunrise over the playa' }),
  ).toBeVisible();
  await expect(mine.getByText('Sending…')).toHaveCount(0);
  const sent = (await latest(page)).find((m) => m.text === 'Morning, gang')!;
  expect(sent.attachments.map((a) => [a.type, a.caption, a.addToMedia])).toEqual([
    ['photo', 'Sunrise over the playa', false],
    ['photo', 'Camp from the ridge', false],
  ]);
  // Resized on the phone to 2,000 px on the long side.
  expect([sent.attachments[0]!.width, sent.attachments[0]!.height]).toEqual([2000, 1333]);

  await openChat(mari.page);
  const theirs = chatMessage(mari.page, 'Morning, gang');
  await expect(theirs).toBeVisible();
  const photos = theirs.getByRole('img');
  await expect(photos).toHaveCount(2);
  await expect(theirs.getByRole('img', { name: 'Camp from the ridge' })).toBeVisible();
  await theirs.getByRole('button', { name: 'Open photo: camp from the ridge' }).click();
  const viewer = mari.page.getByRole('dialog', { name: 'Photo: Camp from the ridge' });
  await expect(viewer).toBeVisible();
  const big = viewer.getByRole('img', { name: 'Camp from the ridge' });
  await expect
    .poll(() => big.evaluate((img: HTMLImageElement) => `${img.naturalWidth}x${img.naturalHeight}`))
    .toBe('900x1200');
  await viewer.getByRole('button', { name: 'Close' }).click();
  await expect(viewer).toHaveCount(0);
});

test('a video is converted on the server, plays with a poster, and loses its location', async () => {
  const { page } = owner;
  await openChat(page);
  const menu = await openAttachMenu(page);
  await expect(menu.getByRole('switch', { name: /Also add to Media/ })).toBeChecked();
  await chooseFiles(page, menu.getByRole('button', { name: 'Photo or video' }), files.video);
  const tray = page.getByRole('region', { name: 'Attached photos and videos' });
  await expect(tray).toContainText('1 file ready to send');
  await expect(tray).toContainText('Photos and videos also go to Media');
  await tray.getByLabel('Caption for video 1 (optional)').fill('Dust wall incoming');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  // Converting takes a moment: the bubble says so, then shows the video.
  const bubble = chatLog(page).getByRole('article').last();
  await expect(bubble.getByText('Processing…')).toBeVisible();
  const play = bubble.getByRole('button', { name: 'Play video: dust wall incoming, 0:06' });
  await expect(play).toBeVisible({ timeout: 60_000 });
  await expect(bubble.getByRole('img', { name: 'Dust wall incoming' })).toBeVisible();

  const sent = (await latest(page)).find((m) => m.attachments[0]?.type === 'video')!;
  const video = sent.attachments[0]!;
  expect(video.status).toBe('ready');
  expect(video.addToMedia).toBe(true);
  expect(video.poster).not.toBeNull();

  // Mari plays it.
  await openChat(mari.page);
  await chatLog(mari.page)
    .getByRole('button', { name: 'Play video: dust wall incoming, 0:06' })
    .click();
  const viewer = mari.page.getByRole('dialog', { name: 'Video: Dust wall incoming' });
  const player = viewer.locator('video');
  await expect(player).toHaveAttribute('src', video.file!.url);
  await expect(player).toHaveAttribute('poster', video.poster!.url);
  await expect
    .poll(() => player.evaluate((v: HTMLVideoElement) => v.readyState))
    .toBeGreaterThan(0);
  expect(await player.evaluate((v: HTMLVideoElement) => v.error)).toBeNull();
  await viewer.getByRole('button', { name: 'Close' }).click();

  // The phone's file had a location; the one the chat serves has no tags at all from it.
  expect(mediaTags(files.video).location).toBe(VIDEO_LOCATION);
  const served = await download(mari.page, video.file!.url, path.join(files.dir, 'served.mp4'));
  const tags = mediaTags(served);
  expect(Object.keys(tags).filter((k) => /location|xyz|gps|title/.test(k))).toEqual([]);
  expect(fs.statSync(served).size).toBeGreaterThan(1000);
});

test('a voice note: record, listen before sending, send; the transcript shows and can go', async () => {
  const { page } = owner;
  await openChat(page);
  // On a computer (or with a mouse) a click starts a recording that keeps going by itself.
  await page.getByRole('button', { name: 'Record a voice note' }).click();
  const recording = page.getByRole('region', { name: 'Recording a voice note' });
  await expect(recording).toContainText('Recording');
  await expect(recording.getByRole('timer')).toHaveText('0:02 of 5:00', { timeout: 10_000 });
  await recording.getByRole('button', { name: 'Stop recording' }).click();

  const review = page.getByRole('region', { name: 'Review your voice note' });
  await expect(review).toContainText('Listen before sending');
  await expect(review).toContainText('0:02');
  await expect(review).toContainText('Transcript will be made privately on our server');
  await review.getByRole('button', { name: 'Play your voice note' }).click();
  await expect(review.getByRole('button', { name: 'Pause your voice note' })).toBeVisible();
  await review.getByRole('button', { name: 'Send' }).click();
  await expect(review).toHaveCount(0);

  // Mari sees it with its length; once it's converted, its transcript.
  await openChat(mari.page);
  const note = chatLog(mari.page)
    .getByRole('article')
    .filter({ has: mari.page.getByRole('button', { name: /Dusty’s voice note, 0:02/ }) });
  await expect(note).toBeVisible();
  await expect(note.getByRole('button', { name: 'Play Dusty’s voice note, 0:02' })).toBeEnabled({
    timeout: 60_000,
  });
  const show = note.getByRole('button', { name: 'Show transcript' });
  await expect(show).toBeVisible({ timeout: 60_000 });
  await show.click();
  await expect(note).toContainText('Who moved the ice chest');
  await expect(note).toContainText('Transcript · made privately on our server');

  // The sender deletes it.
  const mine = chatLog(page)
    .getByRole('article')
    .filter({ has: page.getByRole('button', { name: /your voice note, 0:02/ }) });
  await expect(mine.getByRole('button', { name: 'Show transcript' })).toBeVisible();
  const sheet = await openActions(mine);
  await sheet.getByRole('button', { name: 'Delete transcript' }).click();
  await expect(toast(page, 'Transcript deleted')).toBeVisible();
  await expect(mine.getByRole('button', { name: 'Show transcript' })).toHaveCount(0);
  await expect(note.getByRole('button', { name: /transcript/ })).toHaveCount(0);
  await expect(note).not.toContainText('Who moved the ice chest');
});

test('a link gets a preview fetched by our server, which shows up without a reload', async () => {
  // Dusty is looking at the chat when Mari posts.
  await openChat(owner.page);
  const { page } = mari;
  await openChat(page);
  await messageBox(page).fill('Wind tonight, stake the tents https://example.com/wind');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  for (const p of [page, owner.page]) {
    const m = chatMessage(p, 'Wind tonight, stake the tents');
    const card = m.getByRole('link', {
      name: 'Open link: Wind advisory for the Mojave & Joshua Tree, on Desert Times',
    });
    await expect(card).toBeVisible();
    await expect(card).toContainText('Desert Times · fetched by our server');
    await expect(card).toContainText('Gusts to 45 mph Friday afternoon. Secure your tents.');
    await expect(card).toHaveAttribute('href', 'https://example.com/wind');
    await expect(card).toHaveAttribute('target', '_blank');
    // Its picture came through our server too.
    await expect(card.locator('img')).toHaveAttribute('src', /^\/api\/files\//);
  }
  // The page was fetched once, through the fake, by the server.
  expect(app.fake.calls.filter((c) => c.includes('example.com%2Fwind'))).toHaveLength(1);
});

test('GIFs: GIPHY’s trending and search; House GIFs when the limit is hit; removing one', async () => {
  const { page } = owner;
  await openChat(page);
  await page.getByRole('button', { name: 'Send a GIF' }).click();
  const sheet = page.getByRole('dialog', { name: 'Send a GIF' });
  await expect(sheet.getByRole('group', { name: 'Trending GIFs' }).getByRole('button')).toHaveCount(
    4,
  );
  await expect(sheet).toContainText('Powered by GIPHY');
  await sheet.getByRole('searchbox', { name: 'Search GIPHY' }).fill('cactus');
  const found = sheet.getByRole('group', { name: 'GIFs for “cactus”' });
  await expect(found.getByRole('button')).toHaveCount(1);
  await found.getByRole('button', { name: 'Send GIF: Dancing cactus' }).click();
  await expect(sheet).toHaveCount(0);
  const gif = chatLog(page).getByRole('article').last();
  await expect(gif.getByLabel('GIF: Dancing cactus')).toBeVisible();
  await expect(gif).toContainText('GIF · via GIPHY');
  await expect(gif).not.toContainText('GIF no longer available');
  // The search went from the phone to GIPHY with the key, rated up to R.
  const search = app.fake.calls.find((c) => c.startsWith('giphy /v1/gifs/search'))!;
  expect(search).toContain('api_key=e2e-giphy-key');
  expect(search).toContain('rating=r');

  // GIPHY's hourly searches run out: Mari's picker shows House GIFs instead.
  app.fake.giphyLimited = true;
  await openChat(mari.page);
  await mari.page.getByRole('button', { name: 'Send a GIF' }).click();
  const hers = mari.page.getByRole('dialog', { name: 'Send a GIF' });
  await expect(hers.getByRole('status')).toContainText('Search limit reached — showing House GIFs');
  await expect(hers.getByRole('radio', { name: 'House' })).toBeChecked();
  await expect(hers).toContainText('No House GIFs yet.');
  // Mari adds one.
  await chooseFiles(
    mari.page,
    hers.getByRole('button', { name: 'Add to House', exact: true }),
    files.gif,
  );
  const form = hers.getByRole('form', { name: 'Add a House GIF' });
  await expect(form.getByRole('img', { name: 'Preview' })).toBeVisible();
  await form.getByLabel('Name this GIF').fill('Dust devil');
  await form.getByRole('button', { name: 'Add' }).click();
  await expect(toast(mari.page, 'Added to House GIFs')).toBeVisible();
  await hers.getByRole('button', { name: 'Send House GIF: Dust devil' }).click();
  await expect(hers).toHaveCount(0);
  const house = chatLog(mari.page).getByRole('article').last();
  await expect(house.getByRole('img', { name: 'GIF: Dust devil' })).toBeVisible();
  await expect(house).not.toContainText('via GIPHY');
  app.fake.giphyLimited = false;

  // Dusty, an admin, removes it from House; the message keeps showing it.
  await page.getByRole('button', { name: 'Send a GIF' }).click();
  await pick(page, 'Where the GIFs come from', 'House');
  await sheet.getByRole('button', { name: 'More for Dust devil' }).click();
  await sheet
    .getByRole('group', { name: 'Dust devil' })
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(toast(page, 'Removed Dust devil')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Send House GIF: Dust devil' })).toHaveCount(0);
  await expect(sheet).toContainText('No House GIFs yet.');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await page.reload();
  const kept = chatMessage(page, 'GIF').filter({
    has: page.getByRole('img', { name: 'GIF: Dust devil' }),
  });
  await expect(kept).toBeVisible();
  await expect(kept.getByRole('img', { name: 'GIF: Dust devil' })).toHaveJSProperty(
    'complete',
    true,
  );
  expect(
    await kept
      .getByRole('img', { name: 'GIF: Dust devil' })
      .evaluate((i: HTMLImageElement) => i.naturalWidth),
  ).toBe(96);
});

test('custom emoji in a message and as a reaction, stickers, and guests can’t add either', async () => {
  const { page } = owner;
  await openChat(page);
  await page.getByRole('button', { name: 'Emoji and stickers' }).click();
  const picker = page.getByRole('dialog', { name: 'Emoji' });
  const icon = await pngBytes(page, { width: 300, height: 300, color: '#c2a878' });
  await chooseFiles(page, picker.getByRole('button', { name: 'Add custom emoji' }), {
    name: 'Tumbleweed.png',
    mimeType: 'image/png',
    buffer: icon,
  });
  const form = picker.getByRole('form', { name: 'Add a custom emoji' });
  await expect(form.getByLabel('Emoji name')).toHaveValue('tumbleweed');
  await expect(form).toContainText('Use it as :tumbleweed: in messages and reactions');
  await form.getByRole('button', { name: 'Add' }).click();
  await expect(toast(page, 'Added :tumbleweed:')).toBeVisible();
  // Picking it puts its shortcode in the message box.
  await picker.getByRole('button', { name: 'tumbleweed', exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(messageBox(page)).toHaveValue(':tumbleweed:');
  await messageBox(page).press('Home');
  await messageBox(page).pressSequentially('Nothing out here but ');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const m = chatMessage(page, 'Nothing out here but');
  const custom = m.getByRole('img', { name: ':tumbleweed:' });
  await expect(custom).toBeVisible();
  // Resized on the phone to 128 px.
  await expect.poll(() => custom.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(128);

  // Mari reacts with it.
  await openChat(mari.page);
  const theirs = chatMessage(mari.page, 'Nothing out here but');
  await expect(theirs.getByRole('img', { name: ':tumbleweed:' })).toBeVisible();
  const actions = await openActions(theirs);
  await actions.getByRole('button', { name: 'More emoji, including our custom ones' }).click();
  const react = mari.page.getByRole('dialog', { name: 'React' });
  // Adding custom emoji happens in the message box's picker, not when reacting.
  await expect(react.getByRole('button', { name: 'Add custom emoji' })).toHaveCount(0);
  await react.getByRole('button', { name: 'tumbleweed', exact: true }).click();
  const chip = theirs.getByRole('button', { name: 'tumbleweed, 1 reaction including yours' });
  await expect(chip).toBeVisible();
  await expect(chip.locator('img')).toHaveAttribute('src', /^\/api\/files\//);
  await expect(m.getByRole('button', { name: 'tumbleweed, 1 reaction' })).toBeVisible();

  // A sticker.
  await page.getByRole('button', { name: 'Emoji and stickers' }).click();
  await pick(page, 'Emoji or stickers', 'Stickers');
  await expect(picker).toContainText('No stickers yet.');
  const art = await pngBytes(page, { width: 1024, height: 768, color: '#e76f51' });
  await chooseFiles(page, picker.getByRole('button', { name: 'Add a sticker' }), {
    name: 'cactus.png',
    mimeType: 'image/png',
    buffer: art,
  });
  const stickerForm = picker.getByRole('form', { name: 'Add a sticker' });
  await stickerForm.getByLabel('Name this sticker').fill('Cactus hug');
  await stickerForm.getByRole('button', { name: 'Add' }).click();
  await expect(toast(page, 'Added to stickers')).toBeVisible();
  await picker.getByRole('button', { name: 'Send sticker: Cactus hug' }).click();
  await expect(picker).toHaveCount(0);
  const sticker = chatLog(page)
    .getByRole('article')
    .last()
    .getByRole('img', { name: 'Sticker: Cactus hug' });
  await expect(sticker).toBeVisible();
  // Resized on the phone to 512 px.
  await expect.poll(() => sticker.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(512);
  await expect(chatLog(mari.page).getByRole('img', { name: 'Sticker: Cactus hug' })).toBeVisible();

  // Jess, a guest, uses them but has no Add buttons.
  const j = jess.page;
  await openChat(j);
  await expect(chatLog(j).getByRole('img', { name: ':tumbleweed:' })).toBeVisible();
  await j.getByRole('button', { name: 'Emoji and stickers' }).click();
  const jPicker = j.getByRole('dialog', { name: 'Emoji' });
  await expect(jPicker.getByRole('button', { name: 'tumbleweed', exact: true })).toBeVisible();
  await expect(jPicker.getByRole('button', { name: 'Add custom emoji' })).toHaveCount(0);
  await pick(j, 'Emoji or stickers', 'Stickers');
  await expect(jPicker.getByRole('button', { name: 'Send sticker: Cactus hug' })).toBeVisible();
  await expect(jPicker.getByRole('button', { name: 'Add a sticker' })).toHaveCount(0);
  await expect(jPicker.getByRole('button', { name: /^More for/ })).toHaveCount(0);
  await jPicker.getByRole('button', { name: 'Close' }).click();
  await j.getByRole('button', { name: 'Send a GIF' }).click();
  const jGifs = j.getByRole('dialog', { name: 'Send a GIF' });
  await pick(j, 'Where the GIFs come from', 'House');
  await expect(jGifs).toContainText('House GIFs live on our server');
  await expect(jGifs.getByRole('button', { name: 'Add to House' })).toHaveCount(0);
  await jGifs.getByRole('button', { name: 'Cancel' }).click();
  // The server says no too.
  const refused = await j.request.post('/api/chat/assets?kind=sticker&name=x&width=10&height=10', {
    headers: { 'x-requested-with': 'fetch', 'content-type': 'image/png' },
    data: art,
  });
  expect(refused.status()).toBe(403);
});

test('a poll: two people vote, one changes, counts update; the creator closes it', async () => {
  const { page } = mari;
  await openChat(page);
  const menu = await openAttachMenu(page);
  await menu.getByRole('button', { name: 'Poll' }).click();
  const sheet = page.getByRole('dialog', { name: 'New poll' });
  await sheet.getByLabel('Question').fill('Ceremony start time Sat?');
  await sheet.getByLabel('Option 1', { exact: true }).fill('7 PM');
  await sheet.getByLabel('Option 2', { exact: true }).fill('8 PM');
  await sheet.getByRole('button', { name: 'Add an option' }).click();
  await sheet.getByLabel('Option 3', { exact: true }).fill('9 PM');
  await sheet.getByRole('button', { name: 'Send poll' }).click();
  await expect(sheet).toHaveCount(0);

  const option = (p: Person['page'], text: string) =>
    chatMessage(p, 'Ceremony start time Sat?')
      .getByRole('button')
      .filter({ hasText: new RegExp(`^${text}`) });
  const poll = chatMessage(page, 'Ceremony start time Sat?');
  await expect(poll).toContainText('Poll · 0 votes · tap to vote');

  await openChat(owner.page);
  const dusty = chatMessage(owner.page, 'Ceremony start time Sat?');
  await option(owner.page, '7 PM').click();
  await expect(option(owner.page, '7 PM')).toHaveAttribute('aria-pressed', 'true');
  await expect(option(owner.page, '7 PM')).toContainText('1 vote');
  await expect(dusty).toContainText('Poll · 1 vote · you can change yours');
  // Only the creator can close it.
  await expect(dusty.getByRole('button', { name: 'Close poll' })).toHaveCount(0);

  await option(page, '8 PM').click();
  await expect(option(page, '8 PM')).toContainText('1 vote');
  await expect(option(page, '7 PM')).toContainText('1 vote');
  await expect(poll).toContainText('Poll · 2 votes');
  // Dusty changes to 8 PM; both see it live.
  await expect(option(owner.page, '8 PM')).toContainText('1 vote');
  await option(owner.page, '8 PM').click();
  await expect(option(owner.page, '8 PM')).toHaveAttribute('aria-pressed', 'true');
  await expect(option(owner.page, '7 PM')).toHaveAttribute('aria-pressed', 'false');
  for (const p of [page, owner.page]) {
    await expect(option(p, '8 PM')).toContainText('2 votes');
    await expect(option(p, '7 PM')).toContainText('0 votes');
    await expect(option(p, '9 PM')).toContainText('0 votes');
  }

  await poll.getByRole('button', { name: 'Close poll' }).click();
  await expect(toast(page, 'Poll closed')).toBeVisible();
  for (const p of [page, owner.page]) {
    await expect(chatMessage(p, 'Ceremony start time Sat?')).toContainText(
      'Poll · closed · 2 votes',
    );
    await expect(option(p, '7 PM')).toBeDisabled();
  }
  await expect(poll.getByRole('button', { name: 'Close poll' })).toHaveCount(0);
  // Voting has stopped on the server too.
  const id = (await latest(page)).find((m) => m.poll?.question === 'Ceremony start time Sat?')!;
  const res = await owner.page.request.put(`/api/chat/messages/${id.id}/vote`, {
    headers: { 'x-requested-with': 'fetch' },
    data: { optionId: id.poll!.options[0]!.id },
  });
  expect(res.status()).toBeGreaterThanOrEqual(400);
  expect(res.status()).toBeLessThan(500);
});

test('live location: shared for 15 minutes near the off-ramp, on Home, then stopped', async () => {
  const { page, context } = owner;
  // About 7 miles north of the off-ramp.
  await context.setGeolocation({ latitude: 34.95, longitude: -116.3209 });
  await openChat(page);
  const menu = await openAttachMenu(page);
  await menu.getByRole('button', { name: 'Live location' }).click();
  const sheet = page.getByRole('dialog', { name: 'Share live location' });
  await expect(sheet).toContainText('Updates while your app is open');
  await pick(page, 'How long to share', '15 minutes');
  await sheet.getByRole('button', { name: 'Share' }).click();
  await expect(sheet).toHaveCount(0);

  const share = chatLog(page).getByRole('article').last();
  await expect(share).toContainText('Live');
  await expect(share).toContainText('7 mi out · updated just now');
  await expect(share).toContainText('Updates while Dusty’s app is open');
  await expect(
    share.getByRole('img', { name: /^Map: Dusty, 7 miles from the Exit 42/ }),
  ).toBeVisible();

  // Mari sees it in the chat and on Home.
  await openChat(mari.page);
  const hers = chatMessage(mari.page, 'Sharing live location');
  await expect(hers).toContainText('7 mi out');
  await expect(hers.getByRole('button', { name: 'Stop sharing' })).toHaveCount(0);
  await mari.page.goto('/');
  const chip = mari.page.getByRole('list', { name: 'Live locations' }).getByRole('link', {
    name: 'Dusty · Live · 7 mi out · just now. Dusty’s live location in chat',
  });
  await expect(chip).toBeVisible();

  await share.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(share).toContainText('Shared live location · ended');
  await expect(share).not.toContainText('Live');
  await expect(mari.page.getByRole('list', { name: 'Live locations' })).toHaveCount(0);
  // The position is gone.
  const ended = (await latest(page)).find((m) => m.kind === 'location')!;
  expect(ended.location).toMatchObject({ active: false, lat: null, lon: null });
});

test('automatic money posts: a new pool when “Post in chat” is on, and a Got it', async () => {
  const { page } = owner;
  /** Starts an already-bought expense on the New pool screen. */
  const newExpense = async (name: string, paid: string, post: boolean) => {
    await page.goto('/money/new');
    await page.getByText('Already bought', { exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('What you paid', { exact: true }).fill(paid);
    const share = page.getByRole('switch', { name: /Post in chat when created/ });
    await expect(share).toBeChecked();
    if (!post) await share.uncheck();
    await page.getByRole('button', { name: 'Create pool' }).click();
    await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
    return new URL(page.url()).pathname.split('/').at(-1)!;
  };
  const firewood = await newExpense('Mesquite firewood', '45', true);
  await newExpense('Shade canopy', '60', false);

  await openChat(page);
  const post = chatLog(page).getByRole('link', {
    name: 'Dusty added Mesquite firewood (already bought, $45)',
  });
  await expect(post).toBeVisible();
  await expect(chatLog(page)).not.toContainText('Shade canopy');
  // The post opens the pool.
  await post.click();
  await expect(page).toHaveURL(at(`/money/pools/${firewood}`));

  // Mari pays her share and Dusty taps Got it: the chat says so ("your" for Mari).
  await payApi(mari.page, { tripId, to: ownerId, cents: 1500 });
  await openChat(mari.page);
  await page.goto('/money');
  const confirm = page.getByRole('region', { name: 'To confirm' });
  await confirm.getByRole('button', { name: 'Got it: Marisol paid you $15.00' }).click();
  await expect(confirm.getByRole('status')).toContainText('Confirmed');
  await expect(
    chatLog(mari.page).getByRole('link', { name: 'Dusty confirmed your $15 payment' }),
  ).toBeVisible();
  await openChat(page);
  await expect(
    chatLog(page).getByRole('link', { name: 'You confirmed Marisol’s $15 payment' }),
  ).toBeVisible();
  await openChat(jess.page);
  await expect(
    chatLog(jess.page).getByRole('link', { name: 'Dusty confirmed Marisol’s $15 payment' }),
  ).toBeVisible();
  // Not posted: a payment nobody has confirmed yet.
  const waiting = await payApi(mari.page, { tripId, to: ownerId, cents: 100 });
  await expect(chatLog(jess.page)).not.toContainText('$1 payment');
  await answer(owner.page, waiting, 'dispute');
  await expect(chatLog(jess.page)).not.toContainText('$1 payment');
});

test('Search finds chat, pools and people; tabs filter; a chat result opens at the message', async () => {
  await say(owner.page, 'Mesquite smoke smells great tonight');
  const { page } = owner;
  await openChat(page);
  await page.getByRole('link', { name: 'Search' }).click();
  await expect(page).toHaveURL(at('/search'));
  await expect(page.getByText('Searches chat (including voice-note transcripts')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search the whole app' }).fill('mesquite');

  const chat = page.getByRole('region', { name: /^Chat/ });
  const money = page.getByRole('region', { name: /^Money/ });
  const people = page.getByRole('region', { name: /^People/ });
  await expect(chat.getByRole('link')).toHaveCount(3);
  await expect(chat).toContainText('Mesquite smoke smells great tonight');
  await expect(chat).toContainText('Dusty added Mesquite firewood');
  // Long lines show an excerpt around the words found.
  await expect(chat).toContainText('…changed their nickname to Mesquite');
  await expect(money.getByRole('link')).toHaveCount(1);
  await expect(money).toContainText('Mesquite firewood');
  await expect(people.getByRole('link')).toHaveCount(1);
  await expect(people).toContainText('Mesquite');
  // The words found are marked.
  await expect(chat.locator('mark').first()).toHaveText(/mesquite/i);

  const tabs = page.getByRole('group', { name: 'Show results from' });
  for (const label of ['All 5', 'Chat 3', 'Money 1', 'People 1']) {
    await expect(tabs.getByRole('radio', { name: label })).toBeVisible();
  }
  await pick(page, 'Show results from', 'People 1');
  await expect(people).toBeVisible();
  await expect(chat).toHaveCount(0);
  await expect(money).toHaveCount(0);
  await pick(page, 'Show results from', 'Money 1');
  await expect(money).toBeVisible();
  await expect(people).toHaveCount(0);
  await pick(page, 'Show results from', 'Chat 3');
  await expect(chat.getByRole('link')).toHaveCount(3);
  await expect(money).toHaveCount(0);

  // A chat result opens the chat at that message.
  await chat.getByRole('link', { name: /Mesquite smoke smells great tonight/ }).click();
  await expect(page).toHaveURL(at('/chat'));
  const found = chatMessage(page, 'Mesquite smoke smells great tonight');
  await expect(found).toBeInViewport();

  // The search is remembered on this phone, until cleared.
  await page.goto('/search');
  const recent = page.getByRole('group', { name: 'Recent searches' });
  await expect(recent.getByRole('button', { name: 'mesquite' })).toBeVisible();
  await recent.getByRole('button', { name: 'mesquite' }).click();
  await expect(page.getByRole('searchbox', { name: 'Search the whole app' })).toHaveValue(
    'mesquite',
  );
  await expect(chat).toBeVisible();
  await page.getByRole('button', { name: 'Clear recent searches' }).click();
  await expect(recent).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('searchbox', { name: 'Search the whole app' })).toHaveValue(
    'mesquite',
  );
  await expect(page.getByRole('group', { name: 'Recent searches' })).toHaveCount(0);

  // A guest searches what's in their window too.
  await jess.page.goto('/search?q=mesquite');
  await expect(jess.page.getByRole('region', { name: /^Chat/ })).toContainText(
    'Mesquite smoke smells great tonight',
  );
});

test('Trip setup: an admin moves the guest chat window’s end; guests and Members show it', async () => {
  const end = addDays(today, 2);
  const { page } = owner;
  await page.goto(`/trips/${tripId}/setup`);
  const section = page.getByRole('region', { name: 'Guest chat window' });
  await expect(section).toContainText('From each guest’s RSVP to a week after the trip');
  await expect(section).toContainText('Ends · 1 week after the trip');
  await expect(section).toContainText(dayLabel(addDays(end, 7)));
  const line = new RegExp(`Sees the chat \\w{3} \\d{1,2} – ${monthDay(addDays(end, 7))}`);
  await expect(section.getByText(line)).toBeVisible();
  await expect(section).toContainText('Mesquite · guest');

  await section.getByRole('button', { name: 'End one day later' }).click();
  await expect(section).toContainText('Ends · 8 days after the trip');
  await expect(section).toContainText(dayLabel(addDays(end, 8)));
  const later = new RegExp(`Sees the chat \\w{3} \\d{1,2} – ${monthDay(addDays(end, 8))}`);
  await expect(section.getByText(later)).toBeVisible();
  await expect(section.getByRole('button', { name: 'Back to a week after' })).toBeVisible();

  // The guest's banner and the members' banner follow.
  await openChat(jess.page);
  await expect(jess.page.getByText(/^You can see the chat/)).toContainText(
    `– ${monthDay(addDays(end, 8))}`,
  );
  await openChat(mari.page);
  await expect(mari.page.getByText(/can see the chat/)).toContainText(
    `Mesquite (guest) can see the chat`,
  );
  await expect(mari.page.getByText(/can see the chat/)).toContainText(
    `– ${monthDay(addDays(end, 8))}`,
  );

  // Members (admins) shows each guest's chat dates.
  await page.goto('/admin/members');
  const row = page.getByRole('button', { name: /^Mesquite/ });
  await expect(row).toContainText(
    new RegExp(`Guest.*chat \\w{3} \\d{1,2} – ${monthDay(addDays(end, 8))}`),
  );

  // Back to a week after.
  await page.goto(`/trips/${tripId}/setup`);
  await section.getByRole('button', { name: 'Back to a week after' }).click();
  await expect(section).toContainText('Ends · 1 week after the trip');
  await expect(section.getByText(line)).toBeVisible();
  await expect(section.getByRole('button', { name: 'Back to a week after' })).toHaveCount(0);
});

// Bug: the group's custom emoji are loaded once per screen (useChatAssets, kept for 5 minutes)
// and nothing tells an open app that one was added, so a message using a new :shortcode: shows
// as text for everyone who already had the chat open. The fix needs a live event for asset
// changes (server/src/chat/assets.ts sending it, web/src/lib/live.ts invalidating
// chatKeys.assets), or loading the assets again when a message names an unknown shortcode.
test.fixme('a custom emoji added while someone has the chat open shows as a picture', async () => {
  await openChat(mari.page);
  const png = await pngBytes(owner.page, { width: 64, height: 64, color: '#588157' });
  const added = await owner.page.evaluate(async (bytes) => {
    const res = await fetch('/api/chat/assets?kind=emoji&name=saguaro&width=64&height=64', {
      method: 'POST',
      headers: { 'x-requested-with': 'fetch', 'content-type': 'image/png' },
      body: new Uint8Array(bytes),
    });
    return res.status;
  }, Array.from(png));
  expect(added).toBeLessThan(300);
  await say(owner.page, 'Saguaro season :saguaro:');
  const m = chatMessage(mari.page, 'Saguaro season');
  await expect(m).toBeVisible();
  await expect(m.getByRole('img', { name: ':saguaro:' })).toBeVisible();
});
