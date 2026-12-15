import { expect, test, type Locator, type Page } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import {
  FAKE_MEDIA_ARGS,
  chatLog,
  chatMessage,
  messageBox,
  openAttachMenu,
  say,
} from './support/chatExtras';
import { exifJpeg, makeVideo, uploadApi } from './support/mediaExtras';
import { newPool, payApi, pngBytes, rsvp, uploadReceipt } from './support/money';
import { openActions } from './support/chat';
import { Cast, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import {
  addCategory,
  addEvidence,
  categoryView,
  ceremonyStep,
  ceremonyView,
  closeVoting,
  nominate,
  openOrganizerTools,
  prizesView,
  startCeremony,
  tvCode,
  vote,
} from './support/prizes';
import { openSheet, suggestApi } from './support/prizesExtras';
import { OFF_RAMP, addDays, callApi, campToday, makeTrip, myId, pick } from './support/trips';

// Layout checks on one install with an owner and one member.
test.describe.configure({ mode: 'serial' });
// Chrome's stand-in microphone, for the voice note's review panel.
test.use({ launchOptions: { args: FAKE_MEDIA_ARGS } });

let app: TestApp;
let cast: Cast;
let owner: Person;
let memberId: string;
let tripId: string;
let pastId: string;
let firewoodId: string;
let kitchenId: string;
let threadId: string;
/** Media on the upcoming trip (see beforeAll). */
let photoId: string;
let videoId: string;
let theirPhotoId: string;

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  const member = await joinWithInvite(cast, await createInvite(owner), {
    first: 'Marisol',
    last: 'Vega',
  });
  memberId = await myId(member.page);
  // An upcoming trip (Home's countdown) and a past one, both with the off-ramp.
  const ownerId = await myId(owner.page);
  const today = campToday();
  tripId = await makeTrip(owner.page, {
    name: 'Golden Hour',
    startDate: addDays(today, 10),
    endDate: addDays(today, 13),
    description: 'Same spot, more firewood, and a ceremony worth staying up for.',
    offRamp: OFF_RAMP,
    organizerIds: [ownerId, memberId],
  });
  pastId = await makeTrip(owner.page, {
    name: 'Mirage',
    startDate: addDays(today, -300),
    endDate: addDays(today, -297),
    offRamp: OFF_RAMP,
    organizerIds: [ownerId],
  });

  // Money on the upcoming trip: a pledge pool with everything filled in, which Marisol has paid
  // into (so Dusty has a confirmation to tap), and an expense she paid for, which Dusty owes her for.
  for (const person of [owner, member]) await rsvp(person.page, tripId, 'going');
  await callApi(member.page, 'PATCH', '/api/me', {
    payHandles: {
      venmo: 'marisol-vega',
      cashapp: 'MarisolVega',
      paypal: 'marisolvega',
      zelle: 'marisol.vega@example.com',
      applecash: '(555) 010-0199',
    },
  });
  firewoodId = await newPool(owner.page, tripId, {
    name: 'Firewood',
    mode: 'pledge',
    goalCents: 24_000,
    payBy: addDays(today, 5),
    buyOn: addDays(today, 6),
    notes: 'Mesquite and oak from the yard on Route 62, enough for four nights. Bring gloves.',
    link: 'https://www.homedepot.com/p/firewood-bundle/100352361',
    items: [
      { name: 'Mesquite bundle', qty: 6, unitCents: 2500 },
      { name: 'Split oak, half cord, delivered to the trailhead', qty: 1, unitCents: 9000 },
    ],
  });
  await callApi(member.page, 'PUT', `/api/pools/${firewoodId}/pledge`, { cents: 4000 });
  await payApi(member.page, { tripId, to: ownerId, cents: 4000 });
  kitchenId = await newPool(member.page, tripId, {
    name: 'Camp kitchen run',
    mode: 'even',
    bought: true,
    goalCents: 18_635,
  });
  const receipt = await pngBytes(member.page, { width: 600, height: 900 });
  await uploadReceipt(member.page, kitchenId, receipt);
  await newPool(owner.page, tripId, { name: 'Shade canopy', mode: 'optin', goalCents: 6000 });

  // A varied conversation: long words and links (with a preview), formatting, a quote, a
  // reaction row, a poll, a thread, a pin, a bookmark, and the automatic posts above.
  await say(
    member.page,
    'Supercalifragilisticexpialidociouslylongwordwithnospacesatall_whatsoever_everrrrrrrrrrr ' +
      'https://example.com/a/really/long/path/that/goes/on/and/on/without/a/single/break?x=1',
  );
  const question = await say(owner.page, 'Who has the *big* tarp? _Asking for_ ||a friend||');
  const reply = await say(member.page, 'Me! Bringing it Friday with the stakes', {
    replyTo: question,
  });
  for (const emoji of ['👍', '😂', '🔥', '❤️', '😮', '🌵']) {
    await callApi(member.page, 'PUT', `/api/chat/messages/${question}/reactions`, {
      emoji,
      on: true,
    });
  }
  await callApi(owner.page, 'PUT', `/api/chat/messages/${question}/reactions`, {
    emoji: '👍',
    on: true,
  });
  await say(owner.page, '', {
    poll: {
      question: 'Ceremony start time on Saturday night at the big fire, after the potluck?',
      options: ['7 PM sharp, before the wind picks up', '8 PM-ish', 'When the moon is up'],
    },
  });
  threadId = await say(owner.page, 'Firewood plan: who drives to the yard on Route 62?');
  await say(member.page, 'I can grab mesquite on the way in', { threadId });
  await say(owner.page, 'Perfect, thanks!', { threadId, alsoInChat: true });
  await callApi(owner.page, 'PUT', `/api/chat/messages/${question}/pin`);
  await callApi(owner.page, 'PUT', `/api/chat/messages/${reply}/pin`);
  await callApi(owner.page, 'PUT', `/api/chat/messages/${threadId}/bookmark`);
  await say(owner.page, 'Last one from me tonight, see you all at the fire');
  // Marisol has read everything: "Seen by 1" under Dusty's newest message.
  const { messages } = await callApi<{ messages: { seq: number }[] }>(
    member.page,
    'GET',
    '/api/chat/messages',
  );
  await callApi(member.page, 'POST', '/api/chat/read', {
    seq: Math.max(...messages.map((m) => m.seq)),
  });

  // Media on the upcoming trip: a photo with a long caption, long hashtags, both people tagged,
  // comments and favorites (so it's in Best of); a video; Marisol's photo (Dusty can ask for its
  // take-down); and one in Recently deleted.
  const photo = await uploadApi(
    owner.page,
    tripId,
    exifJpeg('IMG_20280127_174112_HDR_PANORAMA.JPG'),
    {
      caption:
        'Golden hour from the ridge above camp, with the whole gang squinting into the sun and the dust',
      hashtags: ['goldenhour', 'supercalifragilistic_dustridge', 'camp'],
      tags: [ownerId, memberId],
    },
  );
  photoId = photo.id;
  for (const [person, body] of [
    [member, 'Supercalifragilisticexpialidociouslylongwordwithnospacesatall in a comment'],
    [owner, 'That light! Framing this one for the trailer, no question about it at all.'],
  ] as const) {
    await callApi(person.page, 'POST', `/api/media/items/${photoId}/comments`, { body });
  }
  for (const person of [owner, member]) {
    await callApi(person.page, 'PUT', `/api/media/items/${photoId}/favorite`, { on: true });
  }
  videoId = (
    await uploadApi(owner.page, tripId, makeVideo('ridge-walk.mp4', { seconds: 3 }), {
      caption: 'Walking the ridge at dusk',
    })
  ).id;
  theirPhotoId = (
    await uploadApi(
      member.page,
      tripId,
      {
        name: 'cactus.png',
        mimeType: 'image/png',
        buffer: await pngBytes(member.page, { width: 900, height: 1200, color: '#2a9d8f' }),
      },
      { caption: 'Marisol’s cactus' },
    )
  ).id;
  const blurry = await uploadApi(owner.page, tripId, {
    name: 'blurry.png',
    mimeType: 'image/png',
    buffer: await pngBytes(owner.page, { width: 1600, height: 900, color: '#bc6c25' }),
  });
  await callApi(owner.page, 'DELETE', `/api/media/items/${blurry.id}`);
  await member.close();
});

/** The trip screens, checked at the largest text size and on a dark desktop. */
const tripScreens = () => [
  `/trips/${tripId}/weather`,
  `/trips/${tripId}/directions`,
  `/trips/${tripId}/setup`,
  `/trips/${pastId}`,
  '/trips/new',
];

/** The Money screens, checked the same way. */
const moneyScreens = () => [
  '/money',
  '/money/pools',
  '/money/history',
  '/money/new',
  `/money/pools/${firewoodId}`,
  `/money/pools/${firewoodId}/edit`,
  `/money/pools/${kitchenId}`,
];

/** The Media screens, checked the same way. */
const mediaScreens = () => [
  `/media?trip=${tripId}`,
  `/media/best?trip=${tripId}`,
  `/media/trash?trip=${tripId}`,
  `/media/item/${photoId}`,
  `/media/item/${videoId}`,
  `/media/upload?trip=${tripId}`,
];

/** The chat screens, checked the same way. */
const chatScreens = () => ['/chat', `/chat/thread/${threadId}`, '/chat/pins', '/search?q=tarp'];

test.afterAll(async () => {
  await cast?.close();
  await app?.stop();
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) await cast.attachFailure(testInfo);
  expect(cast.takeProblems(), 'console errors, page errors or server errors').toEqual([]);
});

/**
 * The phone's largest text setting: twice the app's base size of 106.25%. It also uses DejaVu
 * Sans where it's installed (it is on GitHub's runners): a wide font, so layouts that only just
 * fit with the phone's own font are caught, and every machine measures the same.
 */
function largestText() {
  const apply = () => {
    const root = document.documentElement;
    if (!root) return;
    root.style.fontSize = '212.5%';
    root.style.setProperty('--font', '"DejaVu Sans", system-ui, sans-serif');
  };
  apply();
  document.addEventListener('readystatechange', apply);
}

/** Opens a screen and waits for it to finish loading. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.locator('.spinner')).toHaveCount(0);
}

/** How far the screen scrolls sideways (0 when everything fits). */
function sidewaysOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

/**
 * How far an open sheet's content is too wide: cut off at its edge, scrolling sideways inside
 * it, or the sheet sticking out past the screen. (A sheet sits above the page, so the page's own
 * width doesn't show it.)
 */
function sheetOverflow(sheet: Locator): Promise<number> {
  return sheet.evaluate((dialog) => {
    const box = dialog.getBoundingClientRect();
    let worst = Math.max(
      dialog.scrollWidth - dialog.clientWidth,
      box.right - document.documentElement.clientWidth,
      -box.left,
    );
    for (const el of dialog.querySelectorAll('*')) {
      if (!['auto', 'scroll'].includes(getComputedStyle(el).overflowX)) continue;
      worst = Math.max(worst, el.scrollWidth - el.clientWidth);
    }
    return worst;
  });
}

/** Opens the pay sheet from the expense Dusty owes Marisol for. */
async function openPaySheet(page: Page): Promise<Locator> {
  await open(page, `/money/pools/${kitchenId}`);
  await page
    .getByRole('region', { name: 'Your share' })
    .getByRole('button', { name: /^Pay Marisol/ })
    .click();
  const sheet = page.getByRole('dialog', { name: 'Pay Marisol' });
  await expect(sheet.getByRole('button', { name: /^I paid/ })).toBeVisible();
  return sheet;
}

test('signed-in screens fit a phone at the largest text size', async () => {
  await owner.context.addInitScript(largestText);
  const overflowing: string[] = [];
  for (const path of [
    '/',
    '/settings',
    '/settings/notifications',
    '/settings/account',
    '/settings/trips',
    '/settings/admin',
    '/settings/passkeys',
    '/settings/password',
    '/settings/install',
    '/settings/recovery-sheet',
    '/admin/members',
    `/people/${memberId}`,
    ...tripScreens(),
    ...moneyScreens(),
  ]) {
    await open(owner.page, path);
    const overflow = await sidewaysOverflow(owner.page);
    if (overflow > 1) overflowing.push(`${path}: ${overflow}px too wide`);
  }
  const check = async (what: string, sheet?: Locator) => {
    const overflow = Math.max(
      await sidewaysOverflow(owner.page),
      sheet ? await sheetOverflow(sheet) : 0,
    );
    if (overflow > 1) overflowing.push(`${what}: ${overflow}px too wide`);
  };
  // With a fresh invite open, too.
  await open(owner.page, '/admin/members');
  await owner.page.getByRole('button', { name: 'Create invite link' }).click();
  await expect(owner.page.getByRole('img', { name: 'QR code for the invite link' })).toBeVisible();
  await check('/admin/members with an invite');
  // A new opt-in split.
  await open(owner.page, '/money/new');
  await owner.page.getByText('Opt-in split', { exact: true }).click();
  await expect(owner.page.getByLabel('Total to split')).toBeVisible();
  await check('/money/new, opt-in split');
  // The pay sheet, paying in full and in parts.
  const sheet = await openPaySheet(owner.page);
  await check('the pay sheet', sheet);
  await pick(owner.page, 'How much to pay', 'Pay in parts');
  await expect(sheet.getByLabel('Amount to pay')).toBeVisible();
  await check('the pay sheet, paying in parts', sheet);
  expect(overflowing).toEqual([]);
});

test('chat screens and every chat sheet fit a phone at the largest text size', async () => {
  await owner.context.addInitScript(largestText);
  await owner.context.grantPermissions(['microphone']);
  const { page } = owner;
  const overflowing: string[] = [];
  const check = async (what: string, sheet?: Locator) => {
    const overflow = Math.max(await sidewaysOverflow(page), sheet ? await sheetOverflow(sheet) : 0);
    if (overflow > 1) overflowing.push(`${what}: ${overflow}px too wide`);
  };
  for (const path of chatScreens()) {
    await open(page, path);
    await check(path);
  }
  await expect(page.getByRole('region', { name: /^Chat/ }).getByRole('link')).not.toHaveCount(0);

  await open(page, '/chat');
  await expect(
    chatMessage(page, 'Supercalifragilistic').getByRole('link', { name: /Open link/ }),
  ).toBeVisible();
  await expect(chatMessage(page, 'Ceremony start time')).toBeVisible();
  await check('/chat with the preview loaded');
  /** Opens a sheet, measures it, and closes it with Escape. */
  const sheet = async (what: string, name: string, opener: () => Promise<void>) => {
    await opener();
    const dialog = page.getByRole('dialog', { name });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.spinner')).toHaveCount(0);
    await check(what, dialog);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  };
  const reply = chatMessage(page, 'Me! Bringing it Friday');
  await sheet('the actions sheet', 'Message', () =>
    reply.getByRole('button', { name: /Options for this message$/ }).click(),
  );
  await sheet('the emoji picker', 'Emoji', () =>
    page.getByRole('button', { name: 'Emoji and stickers' }).click(),
  );
  await sheet('the reaction picker', 'React', () =>
    chatLog(page)
      .getByRole('article', { name: /^You,/ })
      .filter({ hasText: 'Who has the' })
      .getByRole('button', { name: 'Add a reaction' })
      .click(),
  );
  await sheet('the GIF picker', 'Send a GIF', async () => {
    await page.getByRole('button', { name: 'Send a GIF' }).click();
    await expect(page.getByRole('group', { name: 'Trending GIFs' })).toBeVisible();
  });
  await sheet('the mute sheet', 'Chat notifications', () =>
    page.getByRole('button', { name: 'Mute and notifications' }).click(),
  );
  await sheet('the poll sheet', 'New poll', async () => {
    await (await openAttachMenu(page)).getByRole('button', { name: 'Poll' }).click();
  });
  await sheet('the live location sheet', 'Share live location', async () => {
    await (await openAttachMenu(page)).getByRole('button', { name: 'Live location' }).click();
  });
  await sheet('who has seen it', 'Seen by 1', async () => {
    await chatLog(page)
      .getByRole('button', { name: /Seen by 1/ })
      .click();
    await expect(page.getByRole('dialog', { name: 'Seen by 1' })).toContainText('Marisol');
  });
  // The + menu itself, and a reply being written.
  await openAttachMenu(page);
  await check('the + menu');
  await page.getByRole('button', { name: 'Close attachments' }).click();
  await reply.getByRole('button', { name: /Options for this message$/ }).click();
  await page
    .getByRole('dialog', { name: 'Message' })
    .getByRole('button', { name: 'Reply', exact: true })
    .click();
  await messageBox(page).fill('Thank you!!');
  await check('a reply being written');
  await page.getByRole('button', { name: 'Cancel the reply' }).click();
  await messageBox(page).fill('');
  // A voice note waiting to be listened to.
  await page.getByRole('button', { name: 'Record a voice note' }).click();
  const recording = page.getByRole('region', { name: 'Recording a voice note' });
  await expect(recording.getByRole('timer')).toHaveText('0:01 of 5:00');
  await check('recording a voice note');
  await recording.getByRole('button', { name: 'Stop recording' }).click();
  const review = page.getByRole('region', { name: 'Review your voice note' });
  await expect(review).toContainText('Listen before sending');
  await check('reviewing a voice note');
  await review.getByRole('button', { name: 'Delete this voice note' }).click();
  await expect(review).toHaveCount(0);
  expect(overflowing).toEqual([]);
});

test('Media screens and every Media sheet fit a phone at the largest text size', async () => {
  test.setTimeout(120_000);
  await owner.context.addInitScript(largestText);
  const { page, context } = owner;
  const overflowing: string[] = [];
  const check = async (what: string, sheet?: Locator) => {
    const overflow = Math.max(await sidewaysOverflow(page), sheet ? await sheetOverflow(sheet) : 0);
    if (overflow > 1) overflowing.push(`${what}: ${overflow}px too wide`);
  };
  /** Opens a sheet, measures it, and closes it with Escape. */
  const sheet = async (what: string, name: string, opener: () => Promise<void>) => {
    await opener();
    const dialog = page.getByRole('dialog', { name });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.spinner')).toHaveCount(0);
    await check(what, dialog);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  };
  for (const path of mediaScreens()) {
    await open(page, path);
    await check(path);
  }

  // The timeline: Best of, the trip picker and the people filters.
  await open(page, `/media?trip=${tripId}`);
  await expect(page.getByRole('link', { name: /most-favorited\. See all$/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Recently deleted 1' })).toBeVisible();
  await check('/media with Best of');
  await sheet('the trip picker', 'Switch trip', () =>
    page.getByRole('button', { name: /^Switch trip\. Showing / }).click(),
  );
  // Select mode: its bar at the bottom, with one picked.
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('button', { name: /^Golden hour from the ridge.*, not selected$/ }).click();
  const bar = page.getByRole('toolbar', { name: 'Download selected photos and videos' });
  await expect(bar).toContainText('1 selected');
  await check('select mode', bar);
  await bar.getByRole('button', { name: 'Stop selecting' }).click();
  await expect(bar).toHaveCount(0);

  // The photo's viewer, with its comments open, and its sheets.
  await open(page, `/media/item/${photoId}`);
  await page.getByRole('button', { name: '2 comments' }).click();
  await expect(page.getByRole('button', { name: 'Add a reaction' })).toBeVisible();
  await expect(page.getByText(/^Supercalifragilistic/)).toBeVisible();
  await check('the viewer with comments open');
  await sheet('the tag sheet', 'People in it', () =>
    page.getByRole('button', { name: 'Tag or untag people' }).click(),
  );
  await sheet('the share sheet', 'Share to chat', () =>
    page.getByRole('button', { name: 'Share to chat' }).click(),
  );
  await page.getByRole('button', { name: 'More options' }).click();
  await expect(page.getByRole('group', { name: 'More options' })).toBeVisible();
  await check('the viewer’s menu', page.getByRole('group', { name: 'More options' }));
  await page.keyboard.press('Escape');
  await sheet('the caption sheet', 'Edit caption', async () => {
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('button', { name: 'Edit caption' }).click();
  });
  // The video, playing.
  await open(page, `/media/item/${videoId}`);
  await page.getByRole('button', { name: /^Play video/ }).click();
  const video = page.locator('video');
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 20_000 })
    .toBeGreaterThanOrEqual(2);
  await check('the video viewer');
  // Someone else's photo: asking for a take-down.
  await open(page, `/media/item/${theirPhotoId}`);
  await sheet('the take-down sheet', 'Request take-down', async () => {
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('button', { name: 'Request take-down' }).click();
  });

  // The Upload screen with files in its queue: done, a duplicate, and two waiting for signal.
  await open(page, `/media/upload?trip=${tripId}`);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  const choose = page.getByRole('button', { name: 'Choose photos & videos' });
  const pickFiles = async (files: { name: string; mimeType: string; buffer: Buffer }[]) => {
    const chooser = page.waitForEvent('filechooser');
    await choose.click();
    await (await chooser).setFiles(files);
  };
  await pickFiles([
    exifJpeg('IMG_20280127_174112_HDR_PANORAMA_COPY.JPG'),
    {
      name: 'sunset-over-the-dry-lake-bed-from-the-north-ridge.png',
      mimeType: 'image/png',
      buffer: await pngBytes(page, { width: 1200, height: 800, color: '#e76f51' }),
    },
  ]);
  await page.getByRole('button', { name: 'Upload 2 photos' }).click();
  const heading = page.getByRole('heading', { name: 'All uploaded' });
  await expect(heading).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Skipped 1 duplicate')).toBeVisible();
  await context.setOffline(true);
  try {
    await pickFiles([
      makeVideo('long-drive-home-with-the-windows-down.mp4', { seconds: 2, color: 'navy' }),
      {
        name: 'stars.png',
        mimeType: 'image/png',
        buffer: await pngBytes(page, { width: 800, height: 1200, color: '#03045e' }),
      },
    ]);
    await page.getByRole('button', { name: /^Add details to all/ }).click();
    await expect(page.getByLabel('Caption for all 2')).toBeVisible();
    await check('the Upload screen with details open');
    await sheet('the batch tag sheet', 'Tag people', () =>
      page.getByRole('button', { name: 'Tag people', exact: true }).click(),
    );
    await page.getByRole('button', { name: 'Upload 2 photos & videos' }).click();
    await expect(page.getByText('Waiting for signal')).toHaveCount(2);
    await check('the Upload screen with its queue');
  } finally {
    await context.setOffline(false);
  }
  await expect(heading).toBeVisible({ timeout: 60_000 });
  // (Requests that failed while offline are expected.)
  cast.takeProblems();
  await sheet('the upload trip sheet', 'Upload to', () =>
    page.getByRole('button', { name: 'Change trip' }).click(),
  );

  // Trip setup's cover picker.
  await open(page, `/trips/${tripId}/setup`);
  await sheet('the cover picker', 'Pick a cover', () =>
    page.getByRole('button', { name: 'Pick from Media' }).click(),
  );
  expect(overflowing).toEqual([]);
});

test('Media on a desktop', async () => {
  const desk = await cast.add('desktop light', {
    viewport: { width: 1440, height: 900 },
    signedInLike: owner,
  });
  const { page } = desk;
  for (const path of mediaScreens()) {
    await open(page, path);
    expect(await sidewaysOverflow(page), path).toBeLessThanOrEqual(1);
  }
  await open(page, `/media?trip=${tripId}`);
  const panel = page.getByRole('complementary', { name: 'Selected photo or video' });
  await expect(panel.getByRole('link', { name: 'Open full screen' })).toBeVisible();
  // The panel fits beside the grid, and the grid shows several tiles in a row.
  const box = (await panel.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(1440);
  expect(await sheetOverflow(panel), 'the side panel').toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('button', { name: /^Golden hour from the ridge.*, not selected$/ }).click();
  const bar = page.getByRole('toolbar', { name: 'Download selected photos and videos' });
  await expect(bar).toContainText('1 selected');
  expect(await sheetOverflow(bar), 'the select bar').toBeLessThanOrEqual(1);
  await desk.close();
});

test('signed-out screens fit a phone at the largest text size', async () => {
  const invite = await createInvite(owner);
  const newcomer = await cast.add('newcomer');
  await newcomer.context.addInitScript(largestText);
  const overflowing: string[] = [];
  for (const path of [
    new URL(invite).pathname,
    `${new URL(invite).pathname}/account`,
    '/sign-in',
  ]) {
    await open(newcomer.page, path);
    const overflow = await sidewaysOverflow(newcomer.page);
    if (overflow > 1) overflowing.push(`${path}: ${overflow}px too wide`);
  }
  expect(overflowing).toEqual([]);
});

test('dark mode on a desktop screen', async () => {
  const desk = await cast.add('desktop', {
    viewport: { width: 1280, height: 800 },
    colorScheme: 'dark',
    signedInLike: owner,
  });
  /** Checks that something is dark: the page, or a sheet. */
  const isDark = async (what: string, element: Locator) => {
    const background = await element.evaluate((el) => getComputedStyle(el).backgroundColor);
    const [r = 255, g = 255, b = 255, alpha = 1] = background.match(/[\d.]+/g)?.map(Number) ?? [];
    expect(alpha, `${what} background ${background}`).toBe(1);
    expect((r + g + b) / 3, `${what} background ${background}`).toBeLessThan(60);
  };
  for (const path of [
    '/',
    '/settings',
    ...tripScreens(),
    ...moneyScreens(),
    ...chatScreens(),
    ...mediaScreens(),
    '/admin/members',
  ]) {
    await open(desk.page, path);
    expect(await sidewaysOverflow(desk.page), path).toBeLessThanOrEqual(1);
    // The page itself is dark.
    await isDark(path, desk.page.locator('body'));
  }
  await expect(desk.page.getByRole('heading', { name: 'Members & invites' })).toBeVisible();
  // The pay sheet is dark too, and fits.
  const sheet = await openPaySheet(desk.page);
  expect(await sidewaysOverflow(desk.page), 'the pay sheet').toBeLessThanOrEqual(1);
  expect(await sheetOverflow(sheet), 'the pay sheet').toBeLessThanOrEqual(1);
  await isDark('the pay sheet', sheet);

  // The chat (design/mockups/Dark-Chat): dark, with its side panel, and its sheets dark too.
  await open(desk.page, '/chat');
  const question = chatLog(desk.page).getByRole('article', { name: /^You,/ }).filter({
    hasText: 'Who has the',
  });
  await expect(question).toBeVisible();
  await expect(desk.page.getByRole('button', { name: 'Hide panel' })).toBeVisible();
  expect(await sidewaysOverflow(desk.page), '/chat').toBeLessThanOrEqual(1);
  await isDark('/chat', desk.page.locator('body'));
  await question.hover();
  await question.getByRole('button', { name: 'More actions' }).click();
  const actions = desk.page.getByRole('dialog', { name: 'Message' });
  await expect(actions).toBeVisible();
  expect(await sheetOverflow(actions), 'the actions sheet').toBeLessThanOrEqual(1);
  await isDark('the actions sheet', actions);
  await desk.page.keyboard.press('Escape');
  await desk.page.getByRole('button', { name: 'Send a GIF' }).click();
  const gifs = desk.page.getByRole('dialog', { name: 'Send a GIF' });
  await expect(gifs.getByRole('group', { name: 'Trending GIFs' })).toBeVisible();
  expect(await sheetOverflow(gifs), 'the GIF picker').toBeLessThanOrEqual(1);
  await isDark('the GIF picker', gifs);
});

// ---- Prizes (design/briefs/PRIZES-BUILD.md): every screen and sheet, on a phone at the largest
// text size, on a desktop, and on a dark desktop. They run last: they move Golden Hour from
// before voting, through voting, to the ceremony and the Hall of Fame. ----

interface Viewer {
  name: string;
  page: Page;
  dark: boolean;
}

let prizeViewers: Viewer[] | null = null;
const prizeCats: Record<string, string> = {};
let writeInId: string;

/** The owner's phone at the largest text, a desktop and a dark desktop (made once). */
async function viewers(): Promise<Viewer[]> {
  if (prizeViewers) return prizeViewers;
  await owner.context.addInitScript(largestText);
  const desk = await cast.add('prizes desktop', {
    viewport: { width: 1440, height: 900 },
    signedInLike: owner,
  });
  const dark = await cast.add('prizes dark desktop', {
    viewport: { width: 1280, height: 800 },
    colorScheme: 'dark',
    signedInLike: owner,
  });
  prizeViewers = [
    { name: 'phone', page: owner.page, dark: false },
    { name: 'desktop', page: desk.page, dark: false },
    { name: 'dark desktop', page: dark.page, dark: true },
  ];
  return prizeViewers;
}

/** Background darkness problems: what's not opaque and dark (average channel under 60). */
async function notDark(what: string, element: Locator): Promise<string[]> {
  const background = await element.evaluate((el) => getComputedStyle(el).backgroundColor);
  const [r = 255, g = 255, b = 255, alpha = 1] = background.match(/[\d.]+/g)?.map(Number) ?? [];
  return alpha === 1 && (r + g + b) / 3 < 60 ? [] : [`${what}: background ${background}`];
}

/** Checks one Prizes screen or sheet for a viewer; answers what's wrong. */
async function prizeProblems(v: Viewer, what: string, sheet?: Locator): Promise<string[]> {
  const found: string[] = [];
  const overflow = Math.max(await sidewaysOverflow(v.page), sheet ? await sheetOverflow(sheet) : 0);
  if (overflow > 1) found.push(`${v.name}, ${what}: ${overflow}px too wide`);
  if (v.dark) {
    found.push(...(await notDark(`${v.name}, ${what}`, v.page.locator('body'))));
    if (sheet) found.push(...(await notDark(`${v.name}, ${what} (sheet)`, sheet)));
  }
  return found;
}

/** Opens a sheet with `opener`, checks it, and closes it with Escape. */
async function prizeSheet(
  v: Viewer,
  what: string,
  opener: () => Promise<void>,
  ready?: (sheet: Locator) => Promise<void>,
): Promise<string[]> {
  await opener();
  const sheet = openSheet(v.page);
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('.spinner')).toHaveCount(0);
  if (ready) await ready(sheet);
  const found = await prizeProblems(v, what, sheet);
  await v.page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  return found;
}

test('Prizes before voting: the category list, suggestions and organizer tools fit', async () => {
  test.setTimeout(120_000);
  const { page } = owner;
  for (const c of [
    {
      name: 'Best Camp Addition',
      emoji: '🏕️',
      description: 'The thing that made camp better: a build, a gadget, a hammock tower, a hot tub',
    },
    { name: 'Photo of the Trip', emoji: '📸' },
    { name: 'Quote of the Trip', emoji: '💬' },
    { name: 'Drunk King', emoji: '👑', crown: true },
    {
      name: 'Most Likely to Get Lost on the Way Back',
      emoji: '🧭',
      loser: true,
    },
  ]) {
    prizeCats[c.name] = await addCategory(page, tripId, c);
  }
  await suggestApi(page, tripId, {
    name: 'Supercalifragilistic sunset photographer',
    emoji: '🌅',
    description: 'Whoever caught the best light of the trip, from the ridge or the dry lake bed',
  });
  await suggestApi(page, tripId, { name: 'Best Dressed', emoji: '🕶️' });

  const problems: string[] = [];
  for (const v of await viewers()) {
    await open(v.page, `/games?trip=${tripId}`);
    await expect(v.page.getByText('Supercalifragilistic sunset photographer')).toBeVisible();
    problems.push(...(await prizeProblems(v, 'the category list')));
    await openOrganizerTools(v.page);
    await expect(v.page.getByRole('button', { name: /^Add a category/ })).toBeVisible();
    problems.push(...(await prizeProblems(v, 'the category list with organizer tools')));
    problems.push(
      ...(await prizeSheet(v, 'the add-a-category sheet', () =>
        v.page.getByRole('button', { name: /^Add a category/ }).click(),
      )),
      ...(await prizeSheet(v, 'the suggest sheet', () =>
        v.page.getByRole('button', { name: 'Suggest a category' }).first().click(),
      )),
      ...(await prizeSheet(v, 'the close-time sheet (before voting)', () =>
        v.page.getByRole('button', { name: /^Move close time/ }).click(),
      )),
    );
    await open(v.page, `/games/categories?trip=${tripId}`);
    problems.push(...(await prizeProblems(v, '/games/categories')));
  }
  expect(problems).toEqual([]);
});

test('Prizes during voting: the ballot, each category and every sheet fit', async () => {
  test.setTimeout(240_000);
  const { page } = owner;
  // Voting opens: Golden Hour starts today.
  const today = campToday();
  await callApi(page, 'PATCH', `/api/trips/${tripId}`, {
    startDate: today,
    endDate: addDays(today, 3),
  });
  expect((await prizesView(page, tripId)).phase).toBe('voting');
  // Marisol's messages from today, and the nominees.
  const { messages } = await callApi<{ messages: { id: string; text: string }[] }>(
    page,
    'GET',
    '/api/chat/messages',
  );
  const byText = (start: string) => messages.find((m) => m.text.startsWith(start))!.id;
  writeInId = await nominate(page, prizeCats['Best Camp Addition']!, {
    kind: 'writein',
    name: 'The hot tub made of a stock tank and a very long garden hose',
    forText: 'filling it one bucket at a time from the water jugs, all afternoon',
  });
  await addEvidence(page, writeInId, {
    reason:
      'Supercalifragilisticexpialidociouslylongwordwithnospacesatall: it held six people and a cooler',
  });
  await addEvidence(page, writeInId, { mediaIds: [photoId] });
  await addEvidence(page, writeInId, { messageIds: [byText('Me! Bringing it')] });
  await nominate(page, prizeCats['Drunk King']!, {
    kind: 'person',
    userIds: [memberId],
    forText: 'the margarita machine that ran on a car battery',
  });
  await nominate(page, prizeCats['Most Likely to Get Lost on the Way Back']!, {
    kind: 'person',
    userIds: [memberId],
  });
  await nominate(page, prizeCats['Quote of the Trip']!, {
    kind: 'message',
    messageId: byText('Supercalifragilistic'),
  });
  await vote(page, prizeCats['Best Camp Addition']!, writeInId);
  await vote(page, prizeCats['Most Likely to Get Lost on the Way Back']!, 'skip');

  const problems: string[] = [];
  for (const v of await viewers()) {
    const p = v.page;
    // Media's and the chat's ways in, before Marisol's photo is nominated.
    await open(p, `/media/item/${theirPhotoId}`);
    problems.push(
      ...(await prizeSheet(v, 'Media’s nominate sheet', () =>
        p.getByRole('button', { name: 'Nominate for a prize' }).click(),
      )),
      ...(await prizeSheet(v, 'Media’s evidence sheet', () =>
        p.getByRole('button', { name: 'Use as prize evidence' }).click(),
      )),
    );
    await open(p, `/media?trip=${tripId}`);
    await p.getByRole('button', { name: 'Select', exact: true }).click();
    await p.getByRole('button', { name: /^Golden hour from the ridge.*, not selected$/ }).click();
    const bar = p.getByRole('toolbar', { name: 'Download selected photos and videos' });
    await expect(bar.getByRole('button', { name: 'Use as prize evidence' })).toBeVisible();
    problems.push(...(await prizeProblems(v, 'select mode with prize evidence', bar)));
    problems.push(
      ...(await prizeSheet(v, 'select mode’s evidence sheet', () =>
        bar.getByRole('button', { name: 'Use as prize evidence' }).click(),
      )),
    );
    await open(p, '/chat');
    await expect(chatMessage(p, 'Me! Bringing it Friday')).toBeVisible();
    for (const [what, action] of [
      ['the chat’s nominate sheet', /^Nominate for a prize/],
      ['the chat’s evidence sheet', /^Use as prize evidence/],
    ] as const) {
      problems.push(
        ...(await prizeSheet(v, what, async () => {
          const actions = await openActions(chatMessage(p, 'Me! Bringing it Friday'));
          await actions.getByRole('button', { name: action }).click();
        })),
      );
    }

    // The ballot, and each category.
    await open(p, `/games?trip=${tripId}`);
    await expect(p.getByRole('link', { name: /^Best Camp Addition/ }).first()).toBeVisible();
    problems.push(...(await prizeProblems(v, 'the ballot')));
    await openOrganizerTools(p);
    problems.push(...(await prizeProblems(v, 'the ballot with organizer tools')));
    problems.push(
      ...(await prizeSheet(v, 'the close-time sheet', () =>
        p.getByRole('button', { name: /^Move close time/ }).click(),
      )),
    );
    for (const [name, id] of Object.entries(prizeCats)) {
      await open(p, `/games/c/${id}?trip=${tripId}`);
      problems.push(...(await prizeProblems(v, `the category ${name}`)));
    }
    // The nominate sheet in each kind, and the evidence sheet in each kind.
    await open(p, `/games/c/${prizeCats['Best Camp Addition']}?trip=${tripId}`);
    await p
      .getByRole('button', { name: /^Add a nominee/ })
      .first()
      .click();
    const nominateSheet = openSheet(p);
    for (const kind of ['Person', 'Team', 'Write-in', 'Photo or video', 'Chat message']) {
      await nominateSheet.getByRole('radio', { name: kind }).click();
      await expect(nominateSheet.locator('.spinner')).toHaveCount(0);
      problems.push(...(await prizeProblems(v, `the nominate sheet: ${kind}`, nominateSheet)));
    }
    await p.keyboard.press('Escape');
    await expect(nominateSheet).toHaveCount(0);
    await p
      .getByRole('button', { name: /^Add evidence for The hot tub/ })
      .first()
      .click();
    const evidence = openSheet(p);
    for (const kind of ['Reason', 'From Media', 'From chat']) {
      await evidence
        .getByRole('group', { name: 'Kind of evidence' })
        .locator('label')
        .filter({ hasText: new RegExp(`^${kind}$`) })
        .click();
      await expect(evidence.locator('.spinner')).toHaveCount(0);
      problems.push(...(await prizeProblems(v, `the evidence sheet: ${kind}`, evidence)));
    }
    await p.keyboard.press('Escape');
    await expect(evidence).toHaveCount(0);
  }
  // Marisol's photo goes on the ballot (from the viewer), for the ceremony.
  await open(page, `/media/item/${theirPhotoId}`);
  // (Best Camp Addition takes anything, so it's "Nominate for a prize", with a choice.)
  await page.getByRole('button', { name: 'Nominate for a prize' }).click();
  await openSheet(page)
    .getByRole('button', { name: /^Photo of the Trip/ })
    .click();
  await expect(openSheet(page)).toHaveCount(0);
  const photoCat = await categoryView(page, prizeCats['Photo of the Trip']!);
  await vote(page, prizeCats['Photo of the Trip']!, photoCat.nominees[0]!.id);
  expect(problems).toEqual([]);
});

test('the ceremony, presenter mode, the TV and the Hall of Fame fit', async () => {
  test.setTimeout(240_000);
  const { page } = owner;
  await closeVoting(page, tripId);
  const problems: string[] = [];
  for (const v of await viewers()) {
    await open(v.page, `/games?trip=${tripId}`);
    await openOrganizerTools(v.page);
    problems.push(
      ...(await prizeSheet(
        v,
        'the TV code sheet',
        () => v.page.getByRole('button', { name: /^Present on TV/ }).click(),
        async (sheet) => {
          await sheet.getByRole('button', { name: 'Get a TV code' }).click();
          await expect(sheet.getByLabel(/^Code: /)).toBeVisible();
        },
      )),
    );
  }

  // /tv's code form, signed out, on a phone at the largest text and on a dark screen.
  const tvPhone = await cast.add('tv phone');
  await tvPhone.context.addInitScript(largestText);
  const tvDark = await cast.add('tv dark', {
    viewport: { width: 1280, height: 720 },
    colorScheme: 'dark',
  });
  for (const v of [
    { name: 'tv phone', page: tvPhone.page, dark: false },
    { name: 'tv dark', page: tvDark.page, dark: true },
  ]) {
    await open(v.page, '/tv');
    await expect(v.page.getByLabel('Enter the code from the host’s phone')).toBeVisible();
    problems.push(...(await prizeProblems(v, '/tv’s code form')));
    await v.page.getByRole('button', { name: 'Show the ceremony' }).click();
    await expect(v.page.getByRole('alert')).toBeVisible();
    problems.push(...(await prizeProblems(v, '/tv’s code form with an error')));
  }
  const code = await tvCode(page, tripId);

  // The follow-along screen and presenter mode at each step of the first award, and the TV.
  await startCeremony(page, tripId);
  await tvDark.page.getByLabel('Enter the code from the host’s phone').fill(code);
  await tvDark.page.getByRole('button', { name: 'Show the ceremony' }).click();
  for (const stage of ['drum', 'winner', 'ballots']) {
    expect((await ceremonyView(page, tripId)).stage).toBe(stage);
    for (const v of await viewers()) {
      await open(v.page, `/games/live?trip=${tripId}`);
      problems.push(...(await prizeProblems(v, `the follow-along screen (${stage})`)));
      await open(v.page, `/games/present?trip=${tripId}`);
      problems.push(...(await prizeProblems(v, `presenter mode (${stage})`)));
    }
    await expect(tvDark.page.getByRole('heading', { level: 1 })).toBeVisible();
    problems.push(
      ...(await prizeProblems({ name: 'tv', page: tvDark.page, dark: true }, `the TV (${stage})`)),
    );
    if (stage !== 'ballots') await ceremonyStep(page, tripId, 'next');
  }
  // On the phone, the follow-along screen's own TV sheet.
  const phone = (await viewers())[0]!;
  await open(phone.page, `/games/live?trip=${tripId}`);
  const tvButton = phone.page.getByRole('button', { name: /Present on TV/ });
  if (await tvButton.count()) {
    problems.push(
      ...(await prizeSheet(phone, 'the follow-along screen’s TV sheet', () => tvButton.click())),
    );
  }

  // Done: the Hall of Fame, with a year opened up.
  await ceremonyStep(page, tripId, 'finish');
  expect((await prizesView(page, tripId)).phase).toBe('done');
  for (const v of await viewers()) {
    await open(v.page, `/games/live?trip=${tripId}`);
    problems.push(...(await prizeProblems(v, 'the follow-along screen (done)')));
    await open(v.page, `/games?trip=${tripId}`);
    problems.push(...(await prizeProblems(v, 'Prizes with the winners')));
    await open(v.page, `/games/hall?trip=${tripId}`);
    problems.push(...(await prizeProblems(v, 'the Hall of Fame')));
    const rows = v.page.locator('button.cer-hall-toggle[aria-expanded="false"]');
    for (let i = await rows.count(); i > 0; i--) await rows.first().click();
    problems.push(...(await prizeProblems(v, 'the Hall of Fame with every row open')));
  }
  expect(problems).toEqual([]);
});
