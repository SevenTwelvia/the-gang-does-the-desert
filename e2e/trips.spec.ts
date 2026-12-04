import { expect, test } from '@playwright/test';
import { nwsAlert } from '../server/test/fakeServices';
import { startApp, type TestApp } from './support/app';
import { Cast, at, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { OFF_RAMP, addDays, callApi, campToday, makeTrip, myId, pick } from './support/trips';

// One install through a trip's life: no trip, the countdown, a guest, the trip itself and the
// recap. Weather, warnings, routes and map tiles come from the fakes (server/test/fakeServices.ts).
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
let owner: Person;
let mari: Person;
let jess: Person;
let tripId: string;
let pastId: string;
const today = campToday();
const start = addDays(today, 10);

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(owner), { first: 'Marisol', last: 'Vega' });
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

test('with no trip yet, Home says so and only admins can create one', async () => {
  await mari.page.goto('/');
  await expect(mari.page.getByText('Next trip: not announced yet')).toBeVisible();
  await expect(mari.page.getByRole('link', { name: /Create the/ })).toHaveCount(0);

  await owner.page.goto('/');
  await expect(owner.page.getByText('Next trip: not announced yet')).toBeVisible();
  await expect(owner.page.getByRole('link', { name: /Create the \d{4} trip/ })).toBeVisible();
});

test('an admin creates the trip, with its off-ramp, and lands in Trip setup', async () => {
  // A wind advisory is already out for camp; checking the weather for the new trip finds it.
  app.fake.alerts = [nwsAlert('urn:nws:wind-1', 'Wind Advisory')];
  const { page } = owner;
  await page.getByRole('link', { name: /Create the \d{4} trip/ }).click();
  await expect(page).toHaveURL(at('/trips/new'));
  await page.getByRole('button', { name: 'Create trip' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();

  await page.getByLabel('Name or theme').fill('Golden Hour');
  await page.getByLabel('Starts').fill(start);
  await expect(page.getByLabel('Ends')).toHaveValue(addDays(start, 3));
  await page.getByLabel('Description').fill('Same spot, more firewood.');
  await page.getByLabel('Off-ramp name').fill(OFF_RAMP.name);
  await page.getByLabel('Coordinates').fill('34.8461° N, 116.3209° W');
  await expect(page.getByText('34.8461° N, 116.3209° W')).toBeVisible();
  // The owner is the organizer to start with.
  await expect(page.getByRole('checkbox', { name: /Dusty \(you\)/ })).toBeChecked();
  await page.getByRole('button', { name: 'Create trip' }).click();

  await expect(page).toHaveURL(/\/trips\/[^/]+\/setup$/);
  tripId = page.url().split('/').at(-2)!;
  await expect(page.getByRole('heading', { name: 'Golden Hour' })).toBeVisible();
  await expect(page.getByText(/Created Golden Hour, organized by Dusty/)).toBeVisible();
});

test('Home counts down, with the forecast, the way there and the warning', async () => {
  const { page } = owner;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Golden Hour' })).toBeVisible();
  await expect(page.getByText('10 days to go')).toBeVisible();
  await expect(page.getByText(/organized by Dusty/)).toBeVisible();
  const forecast = page.getByRole('link', { name: 'Trip forecast, open weather details' });
  await expect(forecast).toBeVisible();
  await expect(forecast.locator('.forecast-day')).toHaveCount(4);
  await expect(page.getByRole('link', { name: 'Getting there' })).toContainText(OFF_RAMP.name);

  // The warning shows once the weather check has run (a moment after the trip was created).
  await expect(async () => {
    await page.reload();
    await expect(page.getByText(/NWS Wind Advisory/)).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  expect(app.fake.count('nws')).toBeGreaterThan(0);
});

test('a member answers going, and an organizer can fix anyone’s answer', async () => {
  const { page } = mari;
  await page.goto('/');
  await expect(page.getByText('Are you going? Tap to answer.')).toBeVisible();
  await pick(page, 'Are you going?', 'Going');
  await expect(page.getByText('Are you going? Tap to answer.')).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Your RSVP' })).toContainText('1 going');

  // The owner (the organizer) sees it live and marks themselves going from the RSVP list.
  await owner.page.goto('/');
  await expect(owner.page.getByRole('group', { name: 'Your RSVP' })).toContainText('1 going');
  await owner.page.getByRole('button', { name: /1 going/ }).click();
  const sheet = owner.page.getByRole('dialog', { name: 'RSVP list' });
  await sheet.getByLabel('Dusty’s answer').selectOption('going');
  await expect(sheet.getByRole('heading', { name: 'Going · 2' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(owner.page.getByRole('group', { name: 'Your RSVP' })).toContainText('2 going');
});

test('each person can hide a warning, and undo that', async () => {
  const { page } = mari;
  await page.goto('/');
  await expect(page.getByText(/NWS Wind Advisory/)).toBeVisible();
  await page
    .getByRole('button', {
      name: 'Hide this warning for me. It comes back if the alert is upgraded.',
    })
    .click();
  await expect(page.getByText('Wind Advisory hidden for you')).toBeVisible();
  await expect(page.getByText(/NWS Wind Advisory/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText(/NWS Wind Advisory/)).toBeVisible();
  // Hidden for Mari only: the owner still sees it after Mari hides it again.
  await page
    .getByRole('button', {
      name: 'Hide this warning for me. It comes back if the alert is upgraded.',
    })
    .click();
  await expect(page.getByText(/NWS Wind Advisory/)).toHaveCount(0);
  await owner.page.reload();
  await expect(owner.page.getByText(/NWS Wind Advisory/)).toBeVisible();
});

test('Weather shows each day, typical weather and other dates', async () => {
  const { page } = owner;
  await page.goto('/');
  await page.getByRole('link', { name: 'Trip forecast, open weather details' }).click();
  await expect(page).toHaveURL(at(`/trips/${tripId}/weather`));
  await expect(page.getByRole('heading', { name: 'Weather' })).toBeVisible();
  const days = page.locator('.wx-day');
  await expect(days).toHaveCount(4);
  // Tap a day for its details.
  await days.first().getByRole('button').click();
  await expect(days.first().getByText('Sunrise', { exact: true })).toBeVisible();
  await expect(days.first().getByText('Moon', { exact: true })).toBeVisible();
  await expect(days.first().getByRole('button')).toHaveAttribute('aria-expanded', 'true');

  await pick(page, 'Forecast or typical weather', 'Typical weather');
  await expect(page.getByText(/Typical for .* last 10 years/)).toBeVisible();
  await pick(page, 'Forecast or typical weather', 'Forecast');

  // Other dates: a week from today.
  await page.getByRole('button', { name: 'Check other dates' }).click();
  const sheet = page.getByRole('dialog', { name: 'Check other dates' });
  await sheet.getByLabel('From').fill(addDays(today, 1));
  await sheet.getByLabel('To').fill(addDays(today, 30));
  await sheet.getByRole('button', { name: 'Show the weather' }).click();
  await expect(sheet.getByText('Check up to 14 days at a time.')).toBeVisible();
  await sheet.getByLabel('To').fill(addDays(today, 7));
  await sheet.getByRole('button', { name: 'Show the weather' }).click();
  await expect(days).toHaveCount(7);
  await page.getByRole('button', { name: 'Back to the trip’s dates' }).click();
  await expect(days).toHaveCount(4);
  await expect(page.getByText(/Open-Meteo \(CC BY 4.0\)/)).toBeVisible();
});

test('Directions: the route from you, the straight line and the maps apps', async () => {
  await owner.context.grantPermissions(['geolocation']);
  // Downtown Los Angeles.
  await owner.context.setGeolocation({ latitude: 34.0522, longitude: -118.2437 });
  const { page } = owner;
  await page.goto('/');
  await page.getByRole('link', { name: 'Getting there' }).click();
  await expect(page).toHaveURL(at(`/trips/${tripId}/directions`));
  await expect(page.getByRole('region', { name: 'Route preview' })).toBeVisible();
  await page.getByRole('button', { name: 'Use my location' }).click();
  const distance = page.getByRole('region', { name: 'Distance and destination' });
  await expect(distance).toContainText('287 mi');
  await expect(distance).toContainText('about 4 h 40 min');
  await expect(distance).toContainText(/12\d mi/);
  // Only a rough location went to the route service, with the server's key.
  const route = app.fake.calls.find((c) => c.startsWith('ors '))!;
  expect(route).toContain('start=-118.24,34.05');
  expect(app.fake.lastRouteKey).toBe('e2e-ors-key');

  await expect(page.getByRole('link', { name: 'Google Maps, opens the app' })).toHaveAttribute(
    'href',
    'https://www.google.com/maps/dir/?api=1&destination=34.8461,-116.3209&travelmode=driving',
  );
  await expect(page.getByRole('link', { name: 'Apple Maps, opens the app' })).toHaveAttribute(
    'href',
    /maps\.apple\.com\/\?daddr=34\.8461,-116\.3209/,
  );
  await expect(page.getByRole('link', { name: 'Waze, opens the app' })).toHaveAttribute(
    'href',
    /waze\.com\/ul\?ll=34\.8461,-116\.3209/,
  );
  await expect(page.getByText('34.8461° N, 116.3209° W')).toBeVisible();
  // The map's style and tiles came through our server.
  await expect.poll(() => app.fake.count('tiles')).toBeGreaterThan(0);

  // Home remembers the drive.
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Getting there' })).toContainText('287 mi');
});

test('organizers edit the trip; the cover photo colours the app; edits are logged', async () => {
  const { page } = owner;
  await page.goto('/');
  await page.getByRole('link', { name: 'Edit trip' }).click();
  await expect(page).toHaveURL(at(`/trips/${tripId}/setup`));
  await page.getByLabel('Name or theme').fill('Golden Hour 2');
  await page.getByRole('checkbox', { name: 'Marisol' }).check();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Saved and logged')).toBeVisible();
  await expect(page.getByText('Name: Golden Hour 2')).toBeVisible();
  await expect(page.getByText('Organizers: Dusty, Marisol')).toBeVisible();

  // A cover photo: a deep blue picture, made on the spot.
  const png = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 120;
    c.height = 80;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#1e3a8a';
    ctx.fillRect(0, 0, 120, 80);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return Array.from(bytes);
  });
  await page.getByLabel('Choose a cover photo').setInputFiles({
    name: 'cover.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png),
  });
  await expect(page.getByRole('img', { name: 'This trip’s cover photo' })).toBeVisible();
  await expect(page.getByText('Colour from this photo · easy to read')).toBeVisible();
  await expect(page.getByText('Cover: new photo')).toBeVisible();
  // The app takes its accent from the photo.
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--trip-accent').trim(),
      ),
    )
    .toMatch(/^#[0-9a-f]{6}$/);
  const accent = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--trip-accent').trim(),
  );
  // Bluer than it is red: it came from the photo, not the app's own orange.
  expect(parseInt(accent.slice(5, 7), 16)).toBeGreaterThan(parseInt(accent.slice(1, 3), 16));

  // Mari is an organizer now and sees "Edit trip" too.
  await mari.page.goto('/');
  await expect(mari.page.getByRole('heading', { name: 'Golden Hour 2' })).toBeVisible();
  await expect(mari.page.getByRole('link', { name: 'Edit trip' })).toBeVisible();
  await expect(mari.page.locator('.cover-photo')).toBeVisible();
});

test('a guest invite is for one trip; the guest sees only that trip', async () => {
  const ownerId = await myId(owner.page);
  // An earlier trip the guest wasn't on.
  pastId = await makeTrip(owner.page, {
    name: 'Mirage',
    startDate: addDays(today, -300),
    endDate: addDays(today, -297),
    offRamp: OFF_RAMP,
    organizerIds: [ownerId],
  });

  const { page } = owner;
  await page.goto('/admin/members');
  await pick(page, 'Who is this invite for?', 'Guest');
  await expect(page.getByLabel('Trip', { exact: true })).toHaveValue(tripId);
  await page.getByRole('button', { name: 'Create guest invite' }).click();
  const link = page.locator('.code-box span');
  await expect(link).toHaveText(/\/i\//);
  await expect(page.getByText(/a guest of Golden Hour 2: sees only that trip/)).toBeVisible();
  const url = (await link.textContent())!.trim();

  jess = await joinWithInvite(cast, url, { first: 'Jess', last: 'Park' });
  await jess.page.goto('/');
  await expect(jess.page.getByRole('heading', { name: 'Golden Hour 2' })).toBeVisible();
  await expect(jess.page.getByText('Past trips')).toHaveCount(0);
  await pick(jess.page, 'Are you going?', 'Going');
  await expect(jess.page.getByRole('group', { name: 'Your RSVP' })).toContainText('incl. 1 guest');
  // The earlier trip isn't there for a guest, even by its address.
  await jess.page.goto(`/trips/${pastId}`);
  await expect(jess.page.getByText('We couldn’t open that trip')).toBeVisible();
  // Guests can't create trips.
  await expect(
    (
      await jess.page.request.post('/api/trips', {
        headers: { 'x-requested-with': 'fetch' },
        data: {
          name: 'Nope',
          startDate: addDays(today, 60),
          endDate: addDays(today, 61),
          organizerIds: [ownerId],
        },
      })
    ).status(),
  ).toBe(403);
});

test('a past trip shows as a card, with what the weather actually did', async () => {
  const { page } = owner;
  await page.goto('/');
  await page.getByRole('link', { name: /Mirage/ }).click();
  await expect(page).toHaveURL(at(`/trips/${pastId}`));
  await expect(page.getByRole('heading', { name: 'Mirage' })).toBeVisible();
  await pick(page, 'Trip details', 'Weather');
  await expect(page.getByText('What actually happened, from the weather archive')).toBeVisible();
  await expect(page.locator('li.wx-row')).toHaveCount(4);
  await expect(page.getByText(/^Highs \d+/)).toBeVisible();
  expect(app.fake.count('archive')).toBeGreaterThan(0);
});

test('during the trip, Home leads with conditions at camp', async () => {
  // The organizers move the trip so it started yesterday.
  await callApi(owner.page, 'PATCH', `/api/trips/${tripId}`, {
    startDate: addDays(today, -1),
    endDate: addDays(today, 2),
  });
  const { page } = mari;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Day 2 of 4' })).toBeVisible();
  await expect(page.getByText('2 nights to go')).toBeVisible();
  await expect(page.getByText(/Right now at camp/)).toBeVisible();
  await expect(page.getByRole('link', { name: /Tonight/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Tomorrow/ })).toBeVisible();
});

test('the trip info, weather and directions stay readable with no signal', async () => {
  const { page, context } = mari;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Day 2 of 4' })).toBeVisible();
  await page.goto(`/trips/${tripId}/directions`);
  await expect(page.getByText('34.8461° N, 116.3209° W')).toBeVisible();
  await page.goto(`/trips/${tripId}/weather`);
  await expect(page.locator('.wx-day').first()).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Day 2 of 4' })).toBeVisible();

  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByText('Showing what was saved on this phone')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Day 2 of 4' })).toBeVisible();
    await page.getByRole('link', { name: 'Getting there' }).click();
    await expect(page.getByText(OFF_RAMP.name).first()).toBeVisible();
    await expect(page.getByText('The map needs signal.', { exact: false })).toBeVisible();
    await page.goto(`/trips/${tripId}/weather`);
    await expect(page.locator('.wx-day').first()).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
  // Offline pages log failed requests; those are expected here.
  cast.takeProblems();
});

test('after the trip, Home keeps the recap until the next trip exists', async () => {
  await callApi(owner.page, 'PATCH', `/api/trips/${tripId}`, {
    startDate: addDays(today, -6),
    endDate: addDays(today, -3),
  });
  const { page } = owner;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'That’s a wrap' })).toBeVisible();
  await expect(page.getByText('Next trip: not announced yet')).toBeVisible();
  const year = Number(addDays(today, -6).slice(0, 4)) + 1;
  await expect(page.getByRole('link', { name: `Create the ${year} trip` })).toBeVisible();
  // The guest who went keeps the trip.
  await jess.page.goto('/');
  await expect(jess.page.getByRole('heading', { name: 'That’s a wrap' })).toBeVisible();
  await expect(jess.page.getByRole('link', { name: /Create the/ })).toHaveCount(0);
});
