import { expect, test, type Page } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { Cast, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { OFF_RAMP, addDays, campToday, makeTrip, myId } from './support/trips';

// Layout checks on one install with an owner and one member.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
let owner: Person;
let memberId: string;
let tripId: string;
let pastId: string;

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  const member = await joinWithInvite(cast, await createInvite(owner), {
    first: 'Marisol',
    last: 'Vega',
  });
  memberId = await member.page.evaluate(async () => {
    const res = await fetch('/api/me');
    return ((await res.json()) as { me: { id: string } }).me.id;
  });
  await member.close();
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
});

/** The trip screens, checked at the largest text size and on a dark desktop. */
const tripScreens = () => [
  `/trips/${tripId}/weather`,
  `/trips/${tripId}/directions`,
  `/trips/${tripId}/setup`,
  `/trips/${pastId}`,
  '/trips/new',
];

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
  ]) {
    await open(owner.page, path);
    const overflow = await sidewaysOverflow(owner.page);
    if (overflow > 1) overflowing.push(`${path}: ${overflow}px too wide`);
  }
  // With a fresh invite open, too.
  await open(owner.page, '/admin/members');
  await owner.page.getByRole('button', { name: 'Create invite link' }).click();
  await expect(owner.page.getByRole('img', { name: 'QR code for the invite link' })).toBeVisible();
  const overflow = await sidewaysOverflow(owner.page);
  if (overflow > 1) overflowing.push(`/admin/members with an invite: ${overflow}px too wide`);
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
  for (const path of ['/', '/settings', ...tripScreens(), '/admin/members']) {
    await open(desk.page, path);
    expect(await sidewaysOverflow(desk.page), path).toBeLessThanOrEqual(1);
    // The page itself is dark.
    const background = await desk.page.evaluate(
      () => getComputedStyle(document.body).backgroundColor,
    );
    const [r = 255, g = 255, b = 255, alpha = 1] = background.match(/[\d.]+/g)?.map(Number) ?? [];
    expect(alpha, `${path} background ${background}`).toBe(1);
    expect((r + g + b) / 3, `${path} background ${background}`).toBeLessThan(60);
  }
  await expect(desk.page.getByRole('heading', { name: 'Members & invites' })).toBeVisible();
});
