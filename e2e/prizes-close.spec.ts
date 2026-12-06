import { expect, test } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { Cast, setUpOwner, type Person } from './support/people';
import { toast } from './support/chatExtras';
import {
  ceremonyView,
  nominate,
  openOrganizerTools,
  openPrizes,
  prizesView,
  setupPrizeTrip,
} from './support/prizes';
import { addDays, callApi, campToday, myId, pick } from './support/trips';

// Voting closing: a trip whose voting closed with categories but no nominees has nothing to
// reveal, so no ceremony (requirements §12), and Home, Prizes, the follow-along screen and Past
// trip say so instead of promising one; and the real "Close voting now" button closes voting at
// the server's clock, even on a phone whose clock ran ahead after it loaded.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
let dusty: Person;
const today = campToday();

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  app = await startApp();
  cast = new Cast(browser, app);
  dusty = await setUpOwner(cast);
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

test('a trip that closed with no nominees says there’s no ceremony, everywhere', async () => {
  test.setTimeout(90_000);
  const { page } = dusty;
  const { tripId } = await setupPrizeTrip(page, {
    name: 'Quiet Year',
    organizerIds: [await myId(page)],
    going: [page],
    categories: [
      { name: 'Camp Chef', emoji: '🍳' },
      { name: 'Funniest', emoji: '😂' },
    ],
  });
  // It's over, and nobody added a nominee before the close (10 PM the night before it ended).
  await callApi(page, 'PATCH', `/api/trips/${tripId}`, {
    startDate: addDays(today, -4),
    endDate: addDays(today, -1),
  });
  const view = await prizesView(page, tripId);
  expect(view.phase).toBe('closed');
  expect(view.can.runCeremony).toBe(false);
  expect((await ceremonyView(page, tripId)).status).toBe('none');

  // Home after the trip.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'That’s a wrap' })).toBeVisible();
  await expect(
    page.getByRole('link', { name: /^No nominees this time, so no ceremony/ }),
  ).toBeVisible();
  await expect(page.getByText('Winners revealed at the ceremony')).toHaveCount(0);

  // Prizes: no promise of results, and no ceremony in the organizer tools; the close time can
  // still move (a later time opens voting again).
  await openPrizes(page, tripId);
  await expect(page.getByText('No nominees this time, so no ceremony.')).toBeVisible();
  await expect(
    page.getByText('Voting has closed. Nobody added a nominee, so there’s nothing to reveal.'),
  ).toBeVisible();
  await expect(page.getByText(/Results (stay secret until|at) the ceremony/)).toHaveCount(0);
  const tools = await openOrganizerTools(page);
  await expect(tools).toContainText('No nominees, so no ceremony');
  await expect(tools.getByRole('button', { name: /^Start ceremony/ })).toHaveCount(0);
  await expect(tools.getByRole('button', { name: /^Present on TV/ })).toHaveCount(0);
  await expect(tools.getByRole('button', { name: /^Move close time/ })).toBeEnabled();

  // The follow-along screen and presenter mode.
  await page.goto(`/prizes/live?trip=${tripId}`);
  await expect(
    page.getByRole('heading', { name: 'No nominees this time, so no ceremony' }),
  ).toBeVisible();
  await expect(page.getByText(/An organizer starts it once voting closes/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start ceremony' })).toHaveCount(0);
  await page.goto(`/prizes/present?trip=${tripId}`);
  await expect(
    page.getByRole('heading', { name: 'No nominees this time, so no ceremony' }),
  ).toBeVisible();
  await expect(page.getByText('The ceremony starts soon')).toHaveCount(0);

  // Past trip's Winners tab.
  await page.goto(`/trips/${tripId}`);
  await pick(page, 'Trip details', 'Winners');
  await expect(page.getByRole('link', { name: /^No nominees this time/ })).toBeVisible();
  await expect(page.getByText('Winners revealed at the ceremony')).toHaveCount(0);
});

test('“Close voting now” closes at the server’s clock, even with this phone’s clock ahead', async () => {
  const { page } = dusty;
  const { tripId, categories } = await setupPrizeTrip(page, {
    name: 'Closing Time',
    organizerIds: [await myId(page)],
    going: [page],
    categories: [{ name: 'Camp Chef', emoji: '🍳' }],
  });
  await nominate(page, categories['Camp Chef']!, { kind: 'writein', name: 'Pancake Pete' });
  await page.clock.install();
  await openPrizes(page, tripId);
  // The phone's clock jumps ten minutes ahead after the app measured the server's.
  await page.clock.setSystemTime(Date.now() + 10 * 60_000);
  const tools = await openOrganizerTools(page);
  await tools.getByRole('button', { name: /^Move close time/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Move close time' });
  const before = Date.now();
  await sheet.getByRole('button', { name: 'Close voting now' }).click();
  await expect(toast(page, 'Voting is closed')).toBeVisible();
  await expect(sheet).toHaveCount(0);
  const view = await prizesView(page, tripId);
  expect(view.phase).toBe('closed');
  expect(view.closesAt).toBeGreaterThanOrEqual(before - 1000);
  expect(view.closesAt).toBeLessThanOrEqual(Date.now());
  await expect(page.getByText('Results stay secret until the ceremony.')).toBeVisible();
});
