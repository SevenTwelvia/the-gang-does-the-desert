import { expect, test, type Locator, type Page } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { Cast, setUpOwner, type Person } from './support/people';
import { OFF_RAMP, addDays, callApi, campToday, makeTrip, myId } from './support/trips';

// Home's cards: the cover, the trip's description, who's going, the weather and getting there,
// in that order; and "Turn on notifications?" can be closed for good (Settings keeps the switch).
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
let dusty: Person;
let tripId: string;
const today = campToday();

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  app = await startApp();
  cast = new Cast(browser, app);
  dusty = await setUpOwner(cast);
  tripId = await makeTrip(dusty.page, {
    name: 'Golden Hour',
    startDate: addDays(today, 10),
    endDate: addDays(today, 13),
    description: 'Same spot, more firewood.',
    offRamp: OFF_RAMP,
    organizerIds: [await myId(dusty.page)],
  });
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

/** Each locator's top edge on the page, to check they come in order. */
async function tops(items: Locator[]): Promise<number[]> {
  const out: number[] = [];
  for (const l of items) {
    await expect(l).toBeVisible();
    out.push((await l.boundingBox())!.y);
  }
  return out;
}

async function expectOrder(page: Page) {
  const ys = await tops([
    page.getByRole('heading', { name: 'Golden Hour', level: 1 }),
    page.getByLabel('About this trip'),
    page.getByRole('group', { name: 'Your RSVP' }),
    page.getByRole('link', { name: /^Trip forecast|Right now at camp/ }).first(),
    page.getByRole('link', { name: 'Getting there' }),
  ]);
  expect(ys).toEqual([...ys].sort((a, b) => a - b));
}

test('Home goes cover, description, who’s going, weather, getting there (and weather-first during)', async () => {
  const { page } = dusty;
  await page.goto('/');
  await expectOrder(page);
  // During the trip, live camp weather leads ahead of RSVP.
  await callApi(page, 'PATCH', `/api/trips/${tripId}`, {
    startDate: addDays(today, -1),
    endDate: addDays(today, 2),
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Day 2 of 4' })).toBeVisible();
  const ys = await tops([
    page.getByRole('heading', { name: 'Day 2 of 4' }),
    page.getByLabel('About this trip'),
    page.getByRole('link', { name: /Right now at camp/ }),
    page.getByRole('group', { name: 'Your RSVP' }),
    page.getByRole('link', { name: 'Getting there' }),
  ]);
  expect(ys).toEqual([...ys].sort((a, b) => a - b));
});

test('“Turn on notifications?” closes for good; Settings still offers the switch', async () => {
  const { page, context } = dusty;
  // Headless Chromium always answers "denied"; a real browser that hasn't asked yet says "default".
  await context.addInitScript(() =>
    Object.defineProperty(Notification, 'permission', { get: () => 'default' }),
  );
  await page.goto('/');
  const prompt = page.getByText('Turn on notifications?');
  await expect(prompt).toBeVisible();
  await page.getByRole('button', { name: 'Hide this reminder' }).click();
  await expect(prompt).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'The gang' })).toBeVisible();
  await expect(prompt).toHaveCount(0);
  await page.goto('/settings');
  await page.getByRole('link', { name: /^Notifications/ }).click();
  await expect(page.getByRole('switch', { name: /^On for / })).toBeVisible();
});
