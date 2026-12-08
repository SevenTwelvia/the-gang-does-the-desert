import { expect, test } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { newPool, payApi, rsvp } from './support/money';
import { Cast, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { OFF_RAMP, addDays, callApi, campToday, makeTrip, myId, pick } from './support/trips';

// Opt-in splits where people set their own amount, and an admin's tools on a pool: setting
// someone's amount, marking someone paid, and confirming a payment for whoever was paid.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
/** Dusty: the owner, so an admin. */
let owner: Person;
/** Marisol collects; Sandy chips in. */
let mari: Person;
let sandy: Person;
let mariId: string;
let tripId: string;
let gasId: string;
const start = addDays(campToday(), 10);

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(owner), { first: 'Marisol', last: 'Vega' });
  sandy = await joinWithInvite(cast, await createInvite(owner), { first: 'Sandy', last: 'Ruiz' });
  const ownerId = await myId(owner.page);
  mariId = await myId(mari.page);
  tripId = await makeTrip(owner.page, {
    name: 'Golden Hour',
    startDate: start,
    endDate: addDays(start, 3),
    offRamp: OFF_RAMP,
    organizerIds: [ownerId],
  });
  for (const person of [owner, mari, sandy]) await rsvp(person.page, tripId, 'going');
  gasId = await newPool(mari.page, tripId, { name: 'Gas', mode: 'optin', goalCents: 9000 });
  await callApi(mari.page, 'PUT', `/api/pools/${gasId}/optin`, { in: true });
});

test.afterAll(async () => {
  await cast?.close();
  await app?.stop();
});

test('someone who uses less sets their own amount; the rest is split among the others', async () => {
  const { page } = sandy;
  await page.goto(`/money/pools/${gasId}`);
  const share = page.getByRole('region', { name: 'Your share' });
  await share.getByRole('button', { name: 'Set my amount' }).click();
  await share.getByLabel('Your amount').fill('20');
  await share.getByRole('button', { name: 'I’m in for $20' }).click();
  await expect(share).toContainText('You’re in · $20.00 (your own amount)');
  const summary = page.getByRole('region', { name: 'Pool summary' });
  await expect(summary).toContainText('Split 2 ways · 1 person set their own amount');

  // Too much is refused, with how much is left.
  await share.getByRole('button', { name: 'Change amount' }).click();
  await share.getByLabel('Your amount').fill('95');
  await share.getByRole('button', { name: 'Save amount' }).click();
  await expect(share).toContainText('That’s more than is left: $90 of the $90 isn’t spoken for.');
  await share.getByRole('button', { name: 'Use an even part' }).click();
  await expect(share).toContainText('You’re in · $45.00');
  await expect(share).not.toContainText('own amount');
  await share.getByRole('button', { name: 'Change amount' }).click();
  await share.getByLabel('Your amount').fill('20');
  await share.getByRole('button', { name: 'Save amount' }).click();
  await expect(share).toContainText('You’re in · $20.00 (your own amount)');
  // Marisol, who collects, covers the other $70.
  await mari.page.goto(`/money/pools/${gasId}`);
  await expect(mari.page.getByRole('region', { name: 'Your share' })).toContainText(
    'You’re in · $70.00',
  );
});

test('only admins see the admin tools', async () => {
  await mari.page.goto(`/money/pools/${gasId}`);
  await expect(mari.page.getByRole('region', { name: 'Collector tools' })).toBeVisible();
  await expect(mari.page.getByRole('region', { name: 'Admin tools' })).toHaveCount(0);
});

test('an admin changes someone’s amount, even once it’s bought', async () => {
  await callApi(mari.page, 'POST', `/api/pools/${gasId}/bought`, { finalCents: 9000 });
  const { page } = owner;
  await page.goto(`/money/pools/${gasId}`);
  const tools = page.getByRole('region', { name: 'Admin tools' });
  await tools.getByRole('button', { name: /Admin tools/ }).click();
  await tools.getByRole('button', { name: /Set someone’s amount/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Set someone’s amount' });
  await sheet.getByRole('button', { name: /^Sandy/ }).click();
  await sheet.getByLabel('Sandy pays').fill('30');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toBeHidden();
  // Dusty isn't in it: he opts himself in for an even part.
  await tools.getByRole('button', { name: /Set someone’s amount/ }).click();
  await sheet.getByRole('button', { name: /^Dusty/ }).click();
  await pick(page, 'What Dusty pays', 'An even part');
  await sheet.getByRole('button', { name: 'Opt them in' }).click();
  await expect(sheet).toBeHidden();
  await pick(page, 'Pool details', 'People (3)');
  const people = page.getByRole('region', { name: 'Who has paid' });
  await expect(people).toContainText('Set their own amount');
  await expect(people.getByRole('listitem').filter({ hasText: 'Sandy' })).toContainText('$30.00');
  await expect(people.getByRole('listitem').filter({ hasText: 'Dusty' })).toContainText('$30.00');

  await sandy.page.goto(`/money/pools/${gasId}`);
  await expect(sandy.page.getByRole('region', { name: 'Your share' })).toContainText(
    'You’re in · $30.00',
  );
});

test('an admin marks someone paid: it counts at once, and can be undone', async () => {
  const { page } = owner;
  await page.goto(`/money/pools/${gasId}`);
  const tools = page.getByRole('region', { name: 'Admin tools' });
  await tools.getByRole('button', { name: /Admin tools/ }).click();
  await tools.getByRole('button', { name: /Mark someone paid/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Mark someone paid' });
  await sheet.getByRole('button', { name: /^Sandy/ }).click();
  await expect(sheet.getByLabel('They paid')).toHaveValue('30');
  await sheet.getByRole('button', { name: 'Mark $30.00 paid' }).click();
  await expect(sheet).toBeHidden();
  await pick(page, 'Pool details', 'History');
  const changes = page.getByRole('list', { name: 'Recent changes' });
  await expect(changes).toContainText('Dusty recorded Sandy’s $30 payment to Marisol');

  await sandy.page.goto(`/money/pools/${gasId}`);
  await expect(sandy.page.getByRole('region', { name: 'Your share' })).toContainText(
    'paid · confirmed',
  );

  // Undo takes it away.
  await changes.getByRole('button', { name: 'Undo the $30.00 payment recorded for Sandy' }).click();
  await expect(changes).toContainText('Dusty undid the $30 payment recorded for Sandy');
});

test('an admin confirms a payment for whoever was paid', async () => {
  await payApi(sandy.page, { tripId, to: mariId, cents: 3000 });
  const { page } = owner;
  await page.goto(`/money/pools/${gasId}`);
  const others = page.getByRole('region', { name: 'Waiting for others to confirm' });
  await expect(others).toContainText('Sandy → Marisol');
  await expect(others.getByRole('button', { name: /Not received/ })).toHaveCount(0);
  await others.getByRole('button', { name: 'Received for Marisol: Sandy paid $30.00' }).click();
  await expect(others.getByRole('status')).toContainText('Confirmed');
});
