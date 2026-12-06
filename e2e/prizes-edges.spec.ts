import { expect, test, type Locator, type Page } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { Cast, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { nominate, openPrizes, prizesView, setupPrizeTrip } from './support/prizes';
import { addDays, campToday, makeTrip, myId } from './support/trips';
import type { CeremonyView, PrizeNominee } from '../shared/src/prizes';
import type { PersonLite } from '../shared/src/trips';

// Prizes' edge cases that need a trip of their own or a ceremony no real group would get to in
// a test: a one-day trip's close time in Trip setup, a trip that started with no categories, the
// desktop ballot's side panel staying put when you vote, and the TV with a big category (many
// nominees, a winner with many votes) and a first load that fails. The TV's answers are made
// up here (the browser's requests are answered by the test), so the layout is checked with as
// many people as it takes.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
let dusty: Person;
let tv: Person;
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

test('a one-day trip: Trip setup says voting closes that evening, and resets to 10 PM that day', async () => {
  const { page } = dusty;
  const day = addDays(today, 5);
  const tripId = await makeTrip(page, {
    name: 'One Night Only',
    startDate: day,
    endDate: day,
    organizerIds: [await myId(page)],
  });
  await page.goto(`/trips/${tripId}/setup`);
  const voting = page.getByRole('region', { name: 'Desert Olympics voting' });
  await expect(voting).toContainText('Opens on the start date; closes that evening.');
  await expect(voting).not.toContainText('night before');
  await expect(voting.getByText(/ · 10:00 PM$/)).toBeVisible();
  const opened = await prizesView(page, tripId);

  await voting.getByRole('button', { name: 'Close 30 minutes later' }).click();
  await expect(voting.getByText(/ · 10:30 PM$/)).toBeVisible();
  const reset = voting.getByRole('button', { name: 'Back to 10 PM that day' });
  await reset.click();
  await expect(voting.getByText(/ · 10:00 PM$/)).toBeVisible();
  await expect(reset).toHaveCount(0);
  // The same day's 10 PM, not the night before it.
  const back = await prizesView(page, tripId);
  expect(back.closeMoved).toBe(false);
  expect(back.closesAt).toBe(opened.closesAt);
});

test('a trip that started with no categories says so: no countdown, no organizer tools', async () => {
  const { page } = dusty;
  // In the past, so it doesn't overlap the trips the other tests make (the same screen shows
  // for a trip under way).
  const tripId = await makeTrip(page, {
    name: 'Nobody Set It Up',
    startDate: addDays(today, -10),
    endDate: addDays(today, -7),
    organizerIds: [await myId(page)],
  });
  expect((await prizesView(page, tripId)).phase).toBe('none');
  await openPrizes(page, tripId);
  await expect(page.getByText('No Desert Olympics this trip')).toBeVisible();
  await expect(page.getByText('No prizes were set up for this trip.')).toBeVisible();
  await expect(page.getByText(/Voting opens/)).toHaveCount(0);
  await expect(page.getByText(/The list locks when voting opens/)).toHaveCount(0);
  await expect(page.getByText('Plenty of time to start a rivalry.')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Organizer tools' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Suggest/ })).toHaveCount(0);
});

test('desktop: voting or skipping in the side panel keeps it on that category', async () => {
  const { page } = dusty;
  const sam = await joinWithInvite(cast, await createInvite(dusty), {
    first: 'Sam',
    last: 'Ortiz',
  });
  const { tripId, categories } = await setupPrizeTrip(page, {
    name: 'Side Panel',
    organizerIds: [await myId(page)],
    going: [page, sam.page],
    categories: [
      { name: 'Camp Chef', emoji: '🍳' },
      { name: 'Best Hat', emoji: '🤠' },
      { name: 'Early Bird', emoji: '🐦' },
    ],
  });
  await nominate(sam.page, categories['Camp Chef']!, { kind: 'writein', name: 'Pancake Pete' });
  await nominate(sam.page, categories['Best Hat']!, { kind: 'writein', name: 'Sombrero Sal' });

  await page.setViewportSize({ width: 1280, height: 900 });
  try {
    await openPrizes(page, tripId);
    const ballot = page.getByRole('listitem');
    const panel = (name: string) => page.getByRole('region', { name, exact: true });

    // The first category still waiting opens beside the ballot; saving keeps it there, with
    // the "Saved" line, once the ballot has caught up with the vote.
    await expect(panel('Camp Chef')).toBeVisible();
    await page.getByRole('radio', { name: /Pancake Pete/ }).check();
    await page.getByRole('button', { name: 'Save vote' }).click();
    await expect(ballot.filter({ hasText: 'Camp Chef' })).toContainText('Your pick: Pancake Pete');
    await expect(page.getByText('Saved: Pancake Pete')).toBeVisible();
    await expect(panel('Camp Chef')).toBeVisible();
    await expect(panel('Best Hat')).toHaveCount(0);

    // "Next category" is how you move on.
    await page.getByRole('link', { name: 'Next category' }).click();
    await expect(panel('Best Hat')).toBeVisible();

    // Skipping in the tab's panel keeps it put too.
    await openPrizes(page, tripId);
    await expect(panel('Best Hat')).toBeVisible();
    await page.getByRole('button', { name: 'Skip this category' }).click();
    await expect(ballot.filter({ hasText: 'Best Hat' })).toContainText('Skipped');
    await expect(page.getByText('Skipped this category')).toBeVisible();
    await expect(panel('Best Hat')).toBeVisible();
    await expect(panel('Early Bird')).toHaveCount(0);

    // Back on the tab, the panel opens on the first category still waiting.
    await openPrizes(page, tripId);
    await expect(panel('Early Bird')).toBeVisible();

    // A ballot row (by keyboard) swaps only the panel: the ballot stays the same page (not
    // rebuilt), and focus lands on the new category's title rather than the page's top.
    const column = page.locator('.pz-col').first();
    await column.evaluate((el) => el.setAttribute('data-kept', 'yes'));
    const row = ballot.filter({ hasText: 'Camp Chef' }).getByRole('link');
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/prizes/c/${categories['Camp Chef']}`));
    await expect(panel('Camp Chef')).toBeVisible();
    await expect(panel('Camp Chef').getByRole('heading', { name: 'Camp Chef' })).toBeFocused();
    await expect(column).toHaveAttribute('data-kept', 'yes');
    // And on to the next one from the panel.
    await page.getByRole('link', { name: 'Next category' }).click();
    await expect(panel('Best Hat').getByRole('heading', { name: 'Best Hat' })).toBeFocused();
    await expect(column).toHaveAttribute('data-kept', 'yes');
  } finally {
    await page.setViewportSize({ width: 390, height: 844 });
  }
});

// ---- The TV, with made-up answers ----

const NICKNAMES = [
  'Marisol',
  'Sandy',
  'Big Ray',
  'Jess',
  'Dusty',
  'Camp Mom',
  'Tumbleweed',
  'Sunburn Steve',
  'Lil Coyote',
  'The Professor',
  'Nacho',
  'Gravel Gertie',
  'Moonpie',
  'Captain Sand',
];

function person(i: number): PersonLite {
  return {
    id: `p${i}`,
    nickname: NICKNAMES[i % NICKNAMES.length]!,
    firstName: NICKNAMES[i % NICKNAMES.length]!,
    lastName: 'Desert',
    color: '#b85c38',
    avatarUrl: null,
    kind: 'member',
  };
}

function nominee(i: number): PrizeNominee {
  return {
    id: `n${i}`,
    categoryId: 'cat',
    kind: 'person',
    people: [person(i)],
    name: '',
    forText: i % 2 ? 'the 3 AM pancake run' : '',
    media: null,
    message: null,
    addedBy: person(0),
    addedAt: 0,
    evidence: [],
    mine: false,
    can: { vote: false, addEvidence: false, remove: false },
  };
}

/** A category with ten nominees and fourteen ballots: nine for the winner, five for the next. */
function bigView(stage: CeremonyView['stage']): CeremonyView {
  const nominees = Array.from({ length: 10 }, (_, i) => nominee(i));
  const voters = Array.from({ length: 14 }, (_, i) => person(i));
  const winner = nominees[0]!;
  return {
    trip: { id: 't', name: 'Golden Hour', year: 2026 },
    status: 'live',
    host: person(4),
    isHost: false,
    canHost: false,
    closesAt: 0,
    award: 1,
    awards: 3,
    stage,
    category: {
      id: 'cat',
      name: 'Camp Chef',
      description: 'Fed the camp best',
      emoji: '🍳',
      loser: false,
    },
    nominees,
    ballots: 14,
    winners: stage === 'drum' ? null : [winner],
    winnerVotes: stage === 'drum' ? null : 9,
    result:
      stage === 'ballots'
        ? {
            categoryId: 'cat',
            name: 'Camp Chef',
            emoji: '🍳',
            loser: false,
            kinds: 'any',
            crown: false,
            winners: [winner],
            rows: nominees.map((n, i) => ({
              nominee: n,
              votes: i === 0 ? 9 : i === 1 ? 5 : 0,
              voters: i === 0 ? voters.slice(0, 9) : i === 1 ? voters.slice(9) : [],
            })),
            skipped: [],
            ballots: 14,
            note: '',
          }
        : null,
    last: false,
  };
}

/** Every one of `items` sits whole inside `box` and on the screen: nothing cut off. */
async function allInside(page: Page, items: Locator, box: Locator, count: number) {
  await expect(items).toHaveCount(count);
  const outer = (await box.boundingBox())!;
  const screen = page.viewportSize()!;
  for (const item of await items.all()) {
    const b = (await item.boundingBox())!;
    const where = `${await item.textContent()} at ${JSON.stringify(b)} in ${JSON.stringify(outer)}`;
    expect(b.x, where).toBeGreaterThanOrEqual(outer.x - 1);
    expect(b.y, where).toBeGreaterThanOrEqual(outer.y - 1);
    expect(b.x + b.width, where).toBeLessThanOrEqual(outer.x + outer.width + 1);
    expect(b.y + b.height, where).toBeLessThanOrEqual(outer.y + outer.height + 1);
    expect(b.y + b.height, where).toBeLessThanOrEqual(screen.height);
  }
  // Nothing to scroll to, either.
  const scrolls = await box.evaluate((el) =>
    [el, ...el.querySelectorAll('*')].some((e) => e.scrollHeight > e.clientHeight + 1),
  );
  expect(scrolls, 'something in the band is cut off and scrolls').toBe(false);
}

test('the TV keeps asking after a failed first load', async () => {
  test.setTimeout(60_000);
  tv = await cast.add('tv', { viewport: { width: 1920, height: 1080 } });
  const { page } = tv;
  let failures = 3;
  await page.route('**/api/tv/ceremony', async (route) => {
    if (failures > 0) {
      failures--;
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'unavailable' }),
      });
      return;
    }
    await route.fulfill({ json: bigView('drum') });
  });
  await page.goto('/tv');
  await expect(page.getByRole('heading', { name: 'Can’t reach the app' })).toBeVisible();
  // It comes back by itself: nobody touches the TV.
  await expect(page.getByRole('heading', { name: 'Camp Chef' })).toBeVisible({ timeout: 20_000 });
  expect(failures).toBe(0);
  // The made-up 503s are the only server errors.
  const problems = cast
    .takeProblems()
    .filter((p) => !/HTTP 503 GET .*\/api\/tv\/ceremony$/.test(p));
  expect(problems).toEqual([]);
});

test('a TV opened while the whole server is down comes back by itself', async () => {
  test.setTimeout(60_000);
  // A browser that has never signed in (no saved start-up details), like the projector's.
  const fresh = await cast.add('tv-cold', { viewport: { width: 1920, height: 1080 } });
  const { page } = fresh;
  let down = true;
  let refused = 0;
  const unavailable = { status: 503, contentType: 'application/json', body: '{"error":"down"}' };
  await page.route('**/api/bootstrap', async (route) => {
    if (!down) return route.continue();
    refused++;
    return route.fulfill(unavailable);
  });
  await page.route('**/api/tv/ceremony', async (route) => {
    if (!down) return route.fulfill({ json: bigView('drum') });
    refused++;
    return route.fulfill(unavailable);
  });
  await page.goto('/tv');
  await expect(page.getByRole('heading', { name: 'Can’t reach the app' })).toBeVisible();
  // Nobody presses Try again: the TV keeps asking, and the server comes back.
  await expect.poll(() => refused, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
  down = false;
  await expect(page.getByRole('heading', { name: 'Camp Chef' })).toBeVisible({ timeout: 20_000 });
  const problems = cast
    .takeProblems()
    .filter((p) => !/HTTP 503 GET .*\/api\/(tv\/ceremony|bootstrap)$/.test(p));
  expect(problems).toEqual([]);
  await fresh.close();
});

test('a big category fits the TV: every nominee, then every ballot’s voters', async () => {
  const { page } = tv;
  let view = bigView('drum');
  await page.unroute('**/api/tv/ceremony');
  await page.route('**/api/tv/ceremony', (route) => route.fulfill({ json: view }));

  const band = page.locator('.cer-tv-band');
  await expect(page.getByRole('heading', { name: 'The nominees' })).toBeVisible();
  await allInside(page, page.locator('.cer-tv-nom'), band, 10);

  view = bigView('ballots');
  await expect(page.getByRole('heading', { name: 'Ballots revealed' })).toBeVisible();
  await expect(page.getByText('9 votes', { exact: true })).toBeVisible();
  // The winner's nine voters and the runner-up's five, every one of them on the screen.
  await allInside(page, page.locator('.cer-voter'), band, 14);
  await allInside(page, page.locator('.cer-ballot'), band, 10);
});
