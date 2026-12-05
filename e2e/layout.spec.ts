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
import { newPool, payApi, pngBytes, rsvp, uploadReceipt } from './support/money';
import { Cast, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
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
  // into (so Dusty has a Got it to tap), and an expense she paid for, which Dusty owes her for.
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
  // A new pool that's already bought asks for more.
  await open(owner.page, '/money/new');
  await owner.page.getByText('Already bought', { exact: true }).click();
  await expect(owner.page.getByLabel('What you paid')).toBeVisible();
  await check('/money/new, already bought');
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
