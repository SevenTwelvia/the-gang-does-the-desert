import { expect, test } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { Cast, setUpOwner, type Person } from './support/people';
import {
  closeVoting,
  nominate,
  prizesView,
  revealAll,
  setupPrizeTrip,
  startCeremony,
} from './support/prizes';
import { addDays, callApi, campToday, makeTrip, myId } from './support/trips';

// Home counting down to the next trip while the last trip's Desert Olympics haven't finished
// (its close was moved later, or the ceremony hasn't happened yet): the Vote tile, "Winners
// revealed at the ceremony" and "The ceremony is live" are still there for the last trip, as
// they are on the recap before the next trip exists. Trip
// setup's close-time stepper on the last trip follows along (it reopens voting after the close,
// and goes when the ceremony starts, without a reload).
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

test('Home keeps the last trip’s prizes while counting down to the next one', async () => {
  test.setTimeout(90_000);
  const { page } = dusty;
  const { tripId: last, categories } = await setupPrizeTrip(page, {
    name: 'Golden Hour',
    organizerIds: [await myId(page)],
    going: [page],
    categories: [{ name: 'Camp Chef', emoji: '🍳' }],
  });
  // It's over; the close was moved two days from now, so voting is still open.
  await callApi(page, 'PATCH', `/api/trips/${last}`, {
    startDate: addDays(today, -3),
    endDate: addDays(today, -1),
  });
  await closeVoting(page, last, Date.now() + 2 * 86_400_000);
  await nominate(page, categories['Camp Chef']!, { kind: 'writein', name: 'Pancake Pete' });
  expect((await prizesView(page, last)).phase).toBe('voting');

  // Before the next trip exists, Home's recap offers the vote too, beside the wait.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'That’s a wrap' })).toBeVisible();
  const recapVote = page.getByRole('link', { name: /^Vote · 1 left · closes / });
  await expect(recapVote).toHaveAttribute('href', `/prizes?trip=${last}`);
  await expect(page.getByRole('link', { name: /^Winners revealed at the ceremony/ })).toContainText(
    'Voting closes',
  );

  // The next trip is created: Home counts down to it, and still offers the vote.
  await makeTrip(page, {
    name: 'Starfall',
    startDate: addDays(today, 20),
    endDate: addDays(today, 23),
    organizerIds: [await myId(page)],
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Starfall' })).toBeVisible();
  await expect(page.getByText('20 days to go')).toBeVisible();
  const voteTile = page.getByRole('link', { name: /^Vote · 1 left · closes / });
  await expect(voteTile).toHaveAttribute('href', `/prizes?trip=${last}`);
  const wait = page.getByRole('link', { name: /^Winners revealed at the ceremony/ });
  await expect(wait).toContainText('Voting closes');
  await expect(wait).toHaveAttribute('href', `/prizes?trip=${last}`);

  // Closed: no Vote tile, the results are a secret until the ceremony.
  await closeVoting(page, last);
  await page.goto('/');
  await expect(wait).toContainText('Voting has closed. Results stay secret until then.');
  await expect(voteTile).toHaveCount(0);

  // Trip setup: the last trip's "+" opens voting again for half an hour from now (not a time
  // that's already past)…
  await page.goto(`/trips/${last}/setup`);
  const voting = page.getByRole('region', { name: 'Desert Olympics voting' });
  const later = voting.getByRole('button', { name: 'Close 30 minutes later' });
  const tapped = Date.now();
  await later.click();
  await expect
    .poll(async () => (await prizesView(page, last)).phase, { timeout: 5_000 })
    .toBe('voting');
  expect((await prizesView(page, last)).closesAt).toBeGreaterThanOrEqual(tapped + 29 * 60_000);
  await closeVoting(page, last);
  // …and the stepper goes as soon as the ceremony starts, without a reload.
  await expect(later).toBeEnabled();
  await startCeremony(page, last);
  await expect(later).toHaveCount(0);
  await expect(voting.getByRole('button', { name: 'Close 30 minutes earlier' })).toHaveCount(0);

  // Live: Home's banner opens the follow-along screen.
  await page.goto('/');
  const live = page.getByRole('link', { name: /The ceremony is live/ });
  await expect(live).toContainText('Follow along');
  await expect(live).toHaveAttribute('href', `/prizes/live?trip=${last}`);
  await expect(page.getByText('20 days to go')).toBeVisible();

  // Revealed: Home is all about the next trip again.
  await revealAll(page, last);
  await page.goto('/');
  await expect(page.getByText('20 days to go')).toBeVisible();
  await expect(live).toHaveCount(0);
  await expect(wait).toHaveCount(0);
  await expect(voteTile).toHaveCount(0);
});
