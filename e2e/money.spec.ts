import { expect, test } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import {
  apiStatus,
  dayLabel,
  guestInvite,
  imageSize,
  moneyTab,
  newPool,
  payApi,
  pngBytes,
  rsvp,
  uploadReceipt,
  answer,
} from './support/money';
import { Cast, at, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { OFF_RAMP, addDays, callApi, campToday, makeTrip, myId, pick } from './support/trips';

// Pools and payments on one install, ten days before the trip: a member starts a pledge pool, an
// even split marked bought with its receipt, an opt-in split, paying (the pay sheet, in parts, for someone else),
// Received, Not received and Undo, and what a guest can and can't reach.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
/** Dusty: the owner and an admin, organizes the trip and collects. */
let owner: Person;
let mari: Person;
let sandy: Person;
/** A guest on this year's trip only. */
let jess: Person;
let ownerId: string;
let tripId: string;
let pastId: string;
let pastPoolId: string;
let pastReceiptId: string;
let firewoodId: string;
let kitchenId: string;
let canopyId: string;
const today = campToday();
const start = addDays(today, 10);
const payBy = addDays(today, 5);
const buyOn = addDays(today, 6);
const tripLabel = `${start.slice(0, 4)} · Golden Hour`;

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(owner), { first: 'Marisol', last: 'Vega' });
  sandy = await joinWithInvite(cast, await createInvite(owner), { first: 'Sandy', last: 'Ruiz' });
  ownerId = await myId(owner.page);

  // Last winter's trip, with an expense and its receipt. While it's the only trip it's the
  // current one, so it can still get a pool.
  pastId = await makeTrip(owner.page, {
    name: 'Mirage',
    startDate: addDays(today, -300),
    endDate: addDays(today, -297),
    offRamp: OFF_RAMP,
    organizerIds: [ownerId],
  });
  await rsvp(owner.page, pastId, 'going', ownerId);
  pastPoolId = await newPool(owner.page, pastId, {
    name: 'Ice',
    mode: 'even',
    bought: true,
    goalCents: 4200,
  });
  const past = await uploadReceipt(owner.page, pastPoolId, await pngBytes(owner.page));
  pastReceiptId = past.pool.receipt!.id;

  // This year's trip, with a guest on it. Everyone's going, in this order: the first to answer
  // pay any extra cent of an even split.
  tripId = await makeTrip(owner.page, {
    name: 'Golden Hour',
    startDate: start,
    endDate: addDays(start, 3),
    offRamp: OFF_RAMP,
    organizerIds: [ownerId],
  });
  jess = await joinWithInvite(cast, await guestInvite(owner.page, tripId), {
    first: 'Jess',
    last: 'Park',
  });
  for (const person of [owner, mari, sandy, jess]) await rsvp(person.page, tripId, 'going');
  await callApi(owner.page, 'PATCH', '/api/me', {
    payHandles: {
      venmo: 'dusty-hale',
      cashapp: 'DustyH',
      paypal: 'dustyhale',
      zelle: '(555) 010-0142',
      applecash: 'dusty@example.com',
    },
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

test('a member starts a pledge pool; someone pledges, changes it and withdraws it', async () => {
  const { page } = mari;
  await page.goto('/money');
  await expect(page.getByRole('heading', { name: 'Money', exact: true })).toBeVisible();
  await expect(page.getByText(tripLabel)).toBeVisible();
  await expect(page.getByText('No pools yet')).toBeVisible();
  await page.getByRole('link', { name: 'New pool' }).first().click();
  await expect(page).toHaveURL(at('/money/new'));
  await expect(page.getByRole('radio', { name: 'Pledge any amount' })).toBeChecked();

  // Nothing filled in yet: the form says what's missing.
  await page.getByRole('button', { name: 'Create pool' }).click();
  await expect(page.getByText('Enter a pool name.')).toBeVisible();
  // A pledge pool has no goal: its total is what people pledge.
  await expect(page.getByLabel('Goal', { exact: true })).toHaveCount(0);
  await page.getByLabel('Name', { exact: true }).fill('Firewood');
  await page.getByLabel('Pay by', { exact: true }).fill(payBy);
  await page.getByLabel('Buys on', { exact: true }).fill(buyOn);
  // Marisol collects by default; Dusty collects this one.
  await expect(page.getByText('You (Marisol)')).toBeVisible();
  await page.getByRole('button', { name: 'Change collector' }).click();
  const collectors = page.getByRole('dialog', { name: 'Who collects?' });
  await collectors.getByRole('radio', { name: 'Dusty', exact: true }).click();
  await expect(collectors).toBeHidden();
  await expect(page.getByText('Payments go to them')).toBeVisible();
  await page.getByRole('button', { name: 'Create pool' }).click();

  await expect(page).toHaveURL(/\/money\/pools\/[^/]+$/);
  firewoodId = new URL(page.url()).pathname.split('/').at(-1)!;
  await expect(page.getByRole('heading', { name: 'Firewood', level: 1 })).toBeVisible();
  const summary = page.getByRole('region', { name: 'Pool summary' });
  await expect(summary).toContainText('Dusty collects');
  await expect(summary).toContainText('Pledge any amount');
  await expect(summary).toContainText('$0 pledged so far');
  await expect(summary).toContainText(`Pay by ${dayLabel(payBy)} · in 5 days`);
  await expect(summary).toContainText(`Buys ${dayLabel(buyOn)}`);
  // She started it, so she has the collector tools too, and they say who else does.
  await expect(page.getByRole('region', { name: 'Collector tools' })).toContainText(
    'Only you, Dusty, organizers and admins see this',
  );

  // Sandy pledges $30, changes it to $45, withdraws it, then pledges $30 again.
  const s = sandy.page;
  await s.goto(`/money/pools/${firewoodId}`);
  const sandySummary = s.getByRole('region', { name: 'Pool summary' });
  const pledge = s.getByRole('region', { name: 'Your pledge' });
  await expect(pledge).toContainText(
    `Pledge any amount you like. You can change it until ${dayLabel(buyOn)}.`,
  );
  await pledge.getByLabel('Pledge amount').fill('30');
  await pledge.getByRole('button', { name: 'Pledge $30', exact: true }).click();
  await expect(sandySummary).toContainText('$30 pledged so far');
  await expect(pledge).toContainText('$30 · not paid yet');
  await expect(pledge).toContainText(`Change or withdraw until ${dayLabel(buyOn)}`);

  await pledge.getByRole('button', { name: 'Change amount' }).click();
  await expect(pledge.getByText('Change your pledge')).toBeVisible();
  await pledge.getByRole('button', { name: 'Pledge $5 more' }).click();
  await expect(pledge.getByLabel('Pledge amount')).toHaveValue('35');
  await pledge.getByLabel('Pledge amount').fill('45');
  await pledge.getByRole('button', { name: 'Save pledge' }).click();
  await expect(sandySummary).toContainText('$45 pledged so far');
  await expect(pledge).toContainText('$45 · not paid yet');

  await pledge.getByRole('button', { name: 'Withdraw' }).click();
  const sure = pledge.getByRole('group', { name: 'Withdraw your pledge?' });
  await expect(sure).toContainText(
    `Withdraw your $45 pledge? You can pledge again until Dusty buys on ${dayLabel(buyOn)}.`,
  );
  await sure.getByRole('button', { name: 'Withdraw' }).click();
  await expect(sandySummary).toContainText('$0 pledged so far');
  // The card says what happened, and pledging again is a tap away.
  await expect(pledge).toContainText('You withdrew your pledge. It’s in the change history.');
  await pledge.getByRole('button', { name: 'Pledge again' }).click();
  await expect(pledge.getByLabel('Pledge amount')).toHaveValue('45');
  await pledge.getByLabel('Pledge amount').fill('30');
  await pledge.getByRole('button', { name: 'Pledge $30', exact: true }).click();
  await expect(pledge).toContainText('$30 · not paid yet');

  // Marisol pledges too; her page shows the totals and the progress.
  await callApi(page, 'PUT', `/api/pools/${firewoodId}/pledge`, { cents: 4000 });
  await page.reload();
  await expect(summary).toContainText('$70 pledged so far');
  await expect(summary.getByRole('img', { name: 'Paid $0 of the $70 pledged' })).toBeVisible();
  await pick(page, 'Pool details', 'Pledges (2)');
  const pledges = page.getByRole('region', { name: 'Pledges' });
  await expect(pledges.getByRole('listitem').filter({ hasText: 'Sandy' })).toContainText('$30.00');
  await expect(pledges.getByRole('listitem').filter({ hasText: 'Marisol (you)' })).toContainText(
    '$40.00',
  );
  // Each change is in the pool's history.
  await pick(page, 'Pool details', 'History');
  const changes = page.getByRole('list', { name: 'Recent changes' });
  await expect(changes).toContainText('Sandy changed a pledge $30 → $45');
  await expect(changes).toContainText('Sandy withdrew a $45 pledge');
});

test('an even split, marked bought, with its receipt', async () => {
  const { page } = owner;
  await page.goto('/money/new');
  // The kinds are cards: tap one. "Already bought" is gone.
  await expect(page.getByRole('radio', { name: 'Already bought' })).toHaveCount(0);
  await page.getByText('Even split', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Even split' })).toBeChecked();
  await page.getByLabel('Name', { exact: true }).fill('Camp kitchen run');
  await page.getByLabel('Total to split', { exact: true }).fill('186.35');
  await expect(page.getByText('Split evenly among the 4 people going')).toBeVisible();
  await page.getByRole('button', { name: 'Create pool' }).click();

  await expect(page).toHaveURL(/\/money\/pools\/[^/]+$/);
  kitchenId = new URL(page.url()).pathname.split('/').at(-1)!;
  await expect(page.getByRole('heading', { name: 'Camp kitchen run', level: 1 })).toBeVisible();
  const summary = page.getByRole('region', { name: 'Pool summary' });
  await expect(summary).toContainText('Even split');
  await expect(summary).toContainText('$186.35');
  // Exact to the cent: the first three to answer going pay the extra cents.
  await expect(summary).toContainText('$46.58 each, split 4 ways · 3 pay $46.59 so it adds up');
  await expect(summary).toContainText('0 of 3 paid');

  // Dusty already bought it: Mark as bought, for what it cost.
  await page.getByRole('button', { name: /Collector tools/ }).click();
  await page.getByRole('button', { name: /Mark as bought/ }).click();
  const bought = page.getByRole('dialog', { name: 'Mark as bought' });
  await expect(bought.getByLabel('Final cost')).toHaveValue('186.35');
  await bought.getByRole('button', { name: 'Mark as bought' }).click();
  await expect(bought).toBeHidden();
  await expect(summary).toContainText('$186.35 final cost');

  // A big photo of the receipt, from Edit pool: the phone makes it 2,000 pixels wide first.
  await page.goto(`/money/pools/${kitchenId}/edit`);
  const photo = await pngBytes(page, { width: 3000, height: 1500 });
  await page.getByRole('button', { name: /More details/ }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach receipt photo' }).click();
  await (await chooser).setFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: photo });
  await expect(page.getByRole('img', { name: 'The receipt' })).toBeVisible();
  await page.goto(`/money/pools/${kitchenId}`);
  await page.getByRole('button', { name: /^Receipt/ }).click();
  const zoom = page.getByRole('dialog', { name: 'Camp kitchen run' });
  await expect.poll(() => imageSize(zoom.getByRole('img'))).toBe('2000x1000');
  await zoom.getByRole('button', { name: 'Close' }).click();
  await expect(zoom).toBeHidden();

  // Everyone going sees their share on My to-do.
  for (const [person, owes, lines] of [
    [mari, '$86.59', 'Firewood $40 + Camp kitchen run $46.59'],
    [sandy, '$76.59', 'Firewood $30 + Camp kitchen run $46.59'],
    [jess, '$46.58', 'Camp kitchen run · your share'],
  ] as const) {
    await person.page.goto('/money');
    const owe = person.page.getByRole('region', { name: 'You owe' });
    await expect(owe, person.name).toContainText(lines);
    await expect(owe.getByRole('button', { name: `Pay Dusty ${owes}`, exact: true })).toBeVisible();
  }
  // Tap the name for each pool.
  const owe = mari.page.getByRole('region', { name: 'You owe' });
  await owe.getByRole('button', { name: /^Dusty/ }).click();
  await expect(owe.getByRole('link', { name: /Camp kitchen run · your share/ })).toContainText(
    '$46.59',
  );
  await expect(owe.getByRole('link', { name: /Firewood · your pledge/ })).toContainText('$40.00');

  // The guest opens the receipt too.
  await jess.page.goto(`/money/pools/${kitchenId}`);
  await jess.page.getByRole('button', { name: /^Receipt/ }).click();
  await expect
    .poll(() =>
      imageSize(jess.page.getByRole('dialog', { name: 'Camp kitchen run' }).getByRole('img')),
    )
    .toBe('2000x1000');
});

test('an opt-in split: I’m in and Opt out change everyone’s share', async () => {
  canopyId = await newPool(owner.page, tripId, {
    name: 'Shade canopy',
    mode: 'optin',
    goalCents: 6000,
  });
  const { page } = mari;
  await page.goto(`/money/pools/${canopyId}`);
  const summary = page.getByRole('region', { name: 'Pool summary' });
  await expect(summary).toContainText('$60.00 to split');
  const share = page.getByRole('region', { name: 'Your share' });
  await expect(share).toContainText('Tap I’m in to share it.');
  await share.getByRole('button', { name: 'I’m in' }).click();
  await expect(share).toContainText('You’re in · $60.00');
  await expect(summary).toContainText('$60.00 · 1 person so far');

  // Sandy's in too: it's split two ways.
  const sandyShare = sandy.page.getByRole('region', { name: 'Your share' });
  await sandy.page.goto(`/money/pools/${canopyId}`);
  await expect(sandyShare).toContainText('Tap I’m in to share it (now $60.00 · 1 person so far).');
  await sandyShare.getByRole('button', { name: 'I’m in' }).click();
  await expect(sandyShare).toContainText('You’re in · $30.00');
  await page.reload();
  await expect(share).toContainText('You’re in · $30.00');
  await expect(summary).toContainText('$30.00 each, split 2 ways');
  await pick(page, 'Pool details', 'People (2)');
  const people = page.getByRole('region', { name: 'Who has paid' });
  await expect(people.getByRole('listitem').filter({ hasText: 'Marisol (you)' })).toContainText(
    '$30.00',
  );
  await expect(people.getByRole('listitem').filter({ hasText: 'Sandy' })).toContainText('$30.00');

  // Dusty collects it, and opts in like anyone going: his own share counts as paid, so he has
  // nothing to pay (and doesn't pay for anyone either: he'd be paying himself).
  const o = owner.page;
  await o.goto(`/money/pools/${canopyId}`);
  const his = o.getByRole('region', { name: 'Your share' });
  await expect(his).toContainText('People pay you and you tap Received.');
  await expect(his).toContainText(
    'Tap I’m in if you share it too (now $30.00 each, split 2 ways).',
  );
  await his.getByRole('button', { name: 'I’m in' }).click();
  await expect(his).toContainText('You’re in · $20.00');
  await expect(his).toContainText('Your own share ($20.00) counts as paid.');
  await expect(o.getByRole('region', { name: 'Pool summary' })).toContainText(
    '$20.00 each, split 3 ways',
  );
  await expect(his.getByRole('button', { name: /^Pay/ })).toHaveCount(0);
  await page.reload();
  await expect(share).toContainText('You’re in · $20.00');
  // He wasn't under it after all: back to two ways.
  await his.getByRole('button', { name: 'Opt out' }).click();
  await expect(his).toContainText(
    'Tap I’m in if you share it too (now $30.00 each, split 2 ways).',
  );
  await page.reload();
  await expect(share).toContainText('You’re in · $30.00');

  // Marisol opts out: it's all Sandy's again.
  await share.getByRole('button', { name: 'Opt out' }).click();
  await expect(share).toContainText('Tap I’m in to share it');
  await expect(share.getByRole('button', { name: 'I’m in' })).toBeVisible();
  await sandy.page.reload();
  await expect(sandyShare).toContainText('You’re in · $60.00');
});

test('paying: the pay sheet, in full or in parts, Received, Not received and Undo', async () => {
  const { page } = mari;
  await mari.context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/money');
  // Marisol owes one person.
  await expect(moneyTab(page)).toHaveAccessibleName('Money, 1 to do');
  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(summary).toContainText('$86.59');
  await expect(summary).toContainText('to 1 person');
  await page.getByRole('button', { name: 'Pay Dusty $86.59', exact: true }).click();

  const sheet = page.getByRole('dialog', { name: 'Pay Dusty' });
  await expect(sheet).toContainText('Firewood $40.00 + Camp kitchen run $46.59');
  // Venmo, Cash App and PayPal open with the amount filled in.
  const apps = sheet.getByRole('group', { name: 'Dusty’s payment apps' });
  await expect(apps.getByRole('link', { name: 'Open Venmo to pay $86.59' })).toHaveAttribute(
    'href',
    /^https:\/\/venmo\.com\/dusty-hale\?txn=pay&amount=86\.59&note=/,
  );
  await expect(apps.getByRole('link', { name: 'Open Cash App to pay $86.59' })).toHaveAttribute(
    'href',
    'https://cash.app/$DustyH/86.59',
  );
  await expect(apps.getByRole('link', { name: 'Open PayPal to pay $86.59' })).toHaveAttribute(
    'href',
    'https://paypal.me/dustyhale/86.59USD',
  );
  // Zelle and Apple Cash are copy-only, and partly hidden.
  await expect(apps.getByRole('link')).toHaveCount(3);
  await expect(apps).toContainText('(555) •••-0142');
  await expect(apps).toContainText('d•••@example.com');
  await expect(apps).not.toContainText('010-0142');
  await expect(apps.getByRole('button', { name: 'Copy Dusty’s Apple Cash email' })).toBeVisible();
  await apps.getByRole('button', { name: 'Copy Dusty’s Zelle phone number' }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('(555) 010-0142');
  await apps.getByRole('button', { name: 'Copy Venmo handle @dusty-hale' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('@dusty-hale');

  // Paying in parts: $50 now, spread over Dusty's pools by the earliest pay-by date.
  await pick(page, 'How much to pay', 'Pay in parts');
  const amount = sheet.getByLabel('Amount to pay');
  await expect(amount).toHaveValue('86.59');
  await sheet.getByRole('button', { name: 'Pay $5 less' }).click();
  await expect(amount).toHaveValue('81.59');
  await amount.fill('100');
  await expect(sheet.getByText('That’s more than you owe Dusty.')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'I paid $100.00' })).toBeDisabled();
  await amount.fill('50');
  await expect(sheet).toContainText('$36.59 stays on your to-do');
  await expect(apps.getByRole('link', { name: 'Open Venmo to pay $50.00' })).toHaveAttribute(
    'href',
    /amount=50\.00/,
  );
  await sheet.getByRole('button', { name: 'I paid $50.00' }).click();
  await expect(sheet.getByRole('status')).toContainText('Marked as paid · waiting to be confirmed');
  await expect(sheet).toContainText('$50.00 to Dusty. It counts once Dusty taps Received.');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toBeHidden();
  await expect(summary).toContainText('$36.59');
  const yours = page.getByRole('region', { name: 'Your payments' });
  await expect(yours).toContainText('You paid Dusty $50.00');
  await expect(yours).toContainText('Firewood + Camp kitchen run · waiting for Dusty to confirm');

  // Dusty sees it under To confirm, taps Received, undoes it and taps it again.
  const dusty = owner.page;
  await dusty.goto('/money');
  await expect(moneyTab(dusty)).toHaveAccessibleName('Money, 1 to do');
  const confirm = dusty.getByRole('region', { name: 'To confirm' });
  await expect(confirm).toContainText('Firewood + Camp kitchen run · says paid');
  await confirm.getByRole('button', { name: 'Received: Marisol paid you $50.00' }).click();
  await expect(confirm.getByRole('status')).toContainText('Confirmed');
  await expect(moneyTab(dusty)).toHaveAccessibleName('Money');
  await confirm.getByRole('button', { name: 'Undo Received on Marisol’s $50.00' }).click();
  await expect(moneyTab(dusty)).toHaveAccessibleName('Money, 1 to do');
  await confirm.getByRole('button', { name: 'Received: Marisol paid you $50.00' }).click();
  await expect(confirm.getByRole('status')).toContainText('Confirmed');
  await expect(moneyTab(dusty)).toHaveAccessibleName('Money');

  // Once he has left the screen, the change history keeps his Undo, for the whole payment. One
  // pool's history lists only its own $40.00 part, so it says the Undo covers the whole $50.00.
  const undoGotIt = dusty.getByRole('button', { name: 'Undo Received on Marisol’s $50.00' });
  const wholePaymentText =
    'The whole $50.00 payment goes back to waiting for you to confirm, on every pool it covers.';
  const wholePayment = dusty.getByText(wholePaymentText);
  await dusty.goto(`/money/pools/${firewoodId}`);
  await pick(dusty, 'Pool details', 'History');
  const recent = dusty.getByRole('list', { name: 'Recent changes' });
  await expect(recent).toContainText('Dusty confirmed Marisol’s $40');
  await expect(recent.getByRole('button', { name: /^Undo Received/ })).toHaveCount(1);
  await expect(
    recent.getByRole('button', { name: 'Undo Received on Marisol’s $50.00' }),
  ).toBeVisible();
  await expect(recent.getByText(wholePaymentText)).toBeVisible();
  await dusty.getByRole('link', { name: 'See all changes' }).click();
  await expect(dusty).toHaveURL(`/money/history?pool=${firewoodId}`);
  await expect(dusty.getByText('Firewood · visible to everyone')).toBeVisible();
  await expect(dusty.getByRole('button', { name: /^Undo Received/ })).toHaveCount(1);
  await expect(undoGotIt).toBeVisible();
  await expect(wholePayment).toBeVisible();
  await dusty.goto('/money/history');
  await expect(undoGotIt).toHaveCount(1);
  await expect(wholePayment).toBeVisible();
  await undoGotIt.click();
  await expect(dusty.getByRole('status').filter({ hasText: 'Received undone' })).toHaveCount(1);
  await expect(undoGotIt).toHaveCount(0);
  await expect(moneyTab(dusty)).toHaveAccessibleName('Money, 1 to do');
  // It waits for his answer again.
  await dusty.goto('/money');
  await expect(
    confirm.getByRole('button', { name: 'Not received: ask Marisol to check the $50.00 payment' }),
  ).toBeVisible();
  await confirm.getByRole('button', { name: 'Received: Marisol paid you $50.00' }).click();
  await expect(confirm.getByRole('status')).toContainText('Confirmed');
  await expect(moneyTab(dusty)).toHaveAccessibleName('Money');

  // Marisol's pledge is paid; $36.59 of the expense is left.
  await page.goto(`/money/pools/${firewoodId}`);
  await expect(page.getByRole('region', { name: 'Your pledge' })).toContainText(
    '$40 · paid · confirmed',
  );
  await expect(page.getByRole('img', { name: 'Paid $40 of the $70 pledged' })).toBeVisible();
  await page.goto(`/money/pools/${kitchenId}`);
  const share = page.getByRole('region', { name: 'Your share' });
  await expect(share).toContainText('$46.59 · $36.59 left to pay');

  // She pays the rest, and Dusty didn't get it.
  await share.getByRole('button', { name: 'Pay Dusty $36.59', exact: true }).click();
  await sheet.getByRole('button', { name: 'I paid $36.59' }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(share).toContainText('$36.59 waiting for Dusty to confirm');
  await dusty.goto('/money');
  await confirm
    .getByRole('button', { name: 'Not received: ask Marisol to check the $36.59 payment' })
    .click();
  await expect(confirm.getByRole('status')).toContainText(
    'Asked Marisol to check · only the two of you see this',
  );

  // Marisol is asked to check, privately.
  await page.goto('/money');
  const asked = page.getByText('Dusty didn’t get your $36.59');
  await expect(asked).toBeVisible();
  await expect(page.getByText(/Only the two of you see this\./)).toBeVisible();
  await page.goto('/money/history');
  await expect(
    page.getByText('Dusty didn’t get Marisol’s $36.59 · asked them to check'),
  ).toBeVisible();
  // Only the person paid can undo a confirmation.
  await expect(page.getByRole('button', { name: /^Undo Received/ })).toHaveCount(0);

  // Sandy doesn't see it: to everyone else the payment is still waiting.
  const s = sandy.page;
  await s.goto('/money/history');
  await expect(
    s.getByRole('listitem').filter({ hasText: 'Marisol says they paid Dusty $36.59' }),
  ).toContainText('Waiting');
  await expect(s.getByText(/didn’t get/)).toHaveCount(0);
  const seen = await callApi<{ events: { type: string; private: boolean }[] }>(
    s,
    'GET',
    `/api/money/history?trip=${tripId}`,
  );
  expect(seen.events.filter((e) => e.type === 'disputed' || e.private)).toEqual([]);
  await s.goto(`/money/pools/${kitchenId}`);
  await pick(s, 'Pool details', 'People (4)');
  await expect(
    s.getByRole('region', { name: 'Who has paid' }).getByRole('listitem').filter({
      hasText: 'Marisol',
    }),
  ).toContainText('Waiting to be confirmed');

  // Her share on the expense's page says so too (not "waiting for Dusty to confirm"), and she can
  // answer it there. "I did send it": it waits to be confirmed again, and Dusty confirms it.
  await page.goto(`/money/pools/${kitchenId}`);
  await expect(share).toContainText('$46.59 · Dusty didn’t get your payment');
  await expect(share).not.toContainText('waiting for Dusty to confirm');
  const askedHere = share.getByText('Dusty didn’t get your $36.59');
  await expect(askedHere).toBeVisible();
  await expect(share).toContainText('Only the two of you see this.');
  await expect(
    share.getByRole('button', { name: 'Cancel your $36.59 payment to Dusty' }),
  ).toBeVisible();
  await share.getByRole('button', { name: 'I did send it' }).click();
  await expect(askedHere).toBeHidden();
  await expect(share).toContainText('$46.59 · $36.59 waiting for Dusty to confirm');
  await page.goto('/money');
  await expect(page.getByRole('region', { name: 'Your payments' })).toContainText(
    'You paid Dusty $36.59',
  );
  await expect(asked).toBeHidden();
  await expect(page.getByRole('button', { name: 'I did send it' })).toHaveCount(0);
  await dusty.goto('/money');
  await confirm.getByRole('button', { name: 'Received: Marisol paid you $36.59' }).click();
  await expect(confirm.getByRole('status')).toContainText('Confirmed');

  // Marisol's all paid up.
  await page.goto(`/money/pools/${kitchenId}`);
  await expect(share).toContainText('$46.59 · paid · confirmed');
  await page.goto('/money');
  await expect(page.getByText('You’re all square')).toBeVisible();
  await expect(moneyTab(page)).toHaveAccessibleName('Money');

  // Sandy's $30 didn't arrive either; Sandy cancels it, and owes it again.
  const payment = await payApi(s, { tripId, to: ownerId, cents: 3000 });
  await answer(dusty, payment, 'dispute');
  await s.goto('/money');
  await expect(s.getByText('Dusty didn’t get your $30.00')).toBeVisible();
  await s.getByRole('button', { name: 'Cancel your $30.00 payment to Dusty' }).click();
  await expect(s.getByText('Dusty didn’t get your $30.00')).toBeHidden();
  await expect(s.getByRole('region', { name: 'Summary' })).toContainText('$136.59');
  await expect(s.getByRole('region', { name: 'Your payments' })).toHaveCount(0);
});

test('paying for someone else', async () => {
  const { page } = sandy;
  await page.goto('/money');
  await page.getByRole('button', { name: 'Pay Dusty $136.59', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Pay Dusty' });
  await sheet.getByRole('button', { name: 'Paying for someone else?' }).click();
  // Only Jess still owes Dusty (Marisol's paid up).
  const owing = sheet.getByRole('group', { name: 'People who owe Dusty' });
  await expect(owing.getByRole('button')).toHaveCount(1);
  await owing.getByRole('button', { name: /Jess/ }).click();
  await expect(sheet).toContainText('For Jess');
  await expect(sheet).toContainText('Camp kitchen run $46.58');
  // Second thoughts: paying her own share instead forgets Jess.
  await sheet.getByRole('button', { name: 'Pay for someone else instead' }).click();
  await sheet.getByRole('button', { name: 'Pay your own $136.59 instead' }).click();
  await expect(sheet).not.toContainText('For Jess');
  await expect(sheet.getByRole('button', { name: 'I paid $136.59' })).toBeVisible();
  // Third thoughts: Jess after all.
  await sheet.getByRole('button', { name: 'Paying for someone else?' }).click();
  await owing.getByRole('button', { name: /Jess/ }).click();
  await expect(sheet).toContainText('For Jess');
  await sheet.getByRole('button', { name: 'I paid $46.58' }).click();
  await expect(sheet.getByRole('status')).toContainText('$46.58 to Dusty for Jess.');
  await sheet.getByRole('button', { name: 'Done' }).click();

  // Jess is told, and sees it waiting.
  const j = jess.page;
  await j.goto('/money');
  await expect(j.getByRole('region', { name: 'Your payments' })).toContainText(
    '$46.58 paid for you',
  );
  const { notifications } = await callApi<{ notifications: { type: string }[] }>(
    j,
    'GET',
    '/api/notifications',
  );
  expect(notifications.map((n) => n.type)).toContain('money_paid_for_you');

  // Dusty taps Received, and Jess's share is paid.
  await owner.page.goto('/money');
  const confirm = owner.page.getByRole('region', { name: 'To confirm' });
  await expect(confirm).toContainText('Camp kitchen run · for Jess · says paid');
  await confirm.getByRole('button', { name: 'Received: Sandy paid you $46.58' }).click();
  await expect(confirm.getByRole('status')).toContainText('Confirmed');
  await j.goto(`/money/pools/${kitchenId}`);
  await expect(j.getByRole('region', { name: 'Your share' })).toContainText(
    '$46.58 · paid · confirmed',
  );
});

test('a guest sees this trip’s money, pledges and pays, but starts no pools and sees no other trip', async () => {
  const { page } = jess;
  await page.goto('/money');
  await expect(page.getByText(tripLabel)).toBeVisible();
  await expect(page.getByRole('link', { name: 'New pool' })).toHaveCount(0);
  await page.goto('/money/pools');
  await expect(page.getByRole('link', { name: /^Camp kitchen run,/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Shade canopy,/ })).toBeVisible();
  await expect(page.getByText('Export to CSV')).toHaveCount(0);

  // Guests pledge, pay and comment.
  await page.getByRole('link', { name: /^Firewood,/ }).click();
  const pledge = page.getByRole('region', { name: 'Your pledge' });
  await pledge.getByLabel('Pledge amount').fill('50');
  await pledge.getByRole('button', { name: 'Pledge $50', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Pool summary' })).toContainText(
    '$120 pledged so far',
  );
  await pledge.getByRole('button', { name: 'Pay Dusty $50.00', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Pay Dusty' });
  await sheet.getByRole('button', { name: 'I paid $50.00' }).click();
  await expect(sheet.getByRole('status')).toContainText('Marked as paid');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(pledge).toContainText('$50.00 waiting for Dusty to confirm');
  await pick(page, 'Pool details', 'Comments (0)');
  await page.getByLabel('Add a comment').fill('Sent mine on Venmo. Mesquite please!');
  await page.getByRole('button', { name: 'Send comment' }).click();
  const comments = page.getByRole('list', { name: 'Comments' });
  await expect(comments).toContainText('Sent mine on Venmo. Mesquite please!');
  // A mis-tap on the trash: Undo takes its place (and the focus) while the pool is open.
  await comments.getByRole('button', { name: 'Delete Jess’s comment' }).click();
  const undo = comments.getByRole('button', { name: 'Undo deleting Jess’s comment' });
  await expect(undo).toBeFocused();
  await expect(comments).toContainText('Comment deleted');
  await expect(comments).not.toContainText('Mesquite please!');
  // Nobody else sees it meanwhile, not even its placeholder.
  await sandy.page.goto(`/money/pools/${firewoodId}`);
  await pick(sandy.page, 'Pool details', 'Comments (0)');
  await expect(sandy.page.getByText('No comments yet.')).toBeVisible();
  await expect(sandy.page.getByText('Comment deleted')).toHaveCount(0);
  await undo.click();
  await expect(comments).toContainText('Sent mine on Venmo. Mesquite please!');
  await expect(comments).not.toContainText('Comment deleted');
  await expect(comments.getByRole('button', { name: 'Delete Jess’s comment' })).toBeFocused();

  // No new pools from guests.
  await page.goto('/money/new');
  await expect(page.getByText('You can’t start a pool here')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create pool' })).toHaveCount(0);
  const guestPool = { tripId, name: 'Guest pool', mode: 'pledge', goalCents: 1000 };
  expect(await apiStatus(page, 'POST', '/api/pools', guestPool)).toBe(403);

  // Another trip's money isn't there for a guest, in the app or through the API.
  await page.goto(`/money?trip=${pastId}`);
  await expect(page.getByRole('heading', { name: 'Money', exact: true })).toBeVisible();
  await expect(page.getByText('That trip isn’t here')).toBeVisible();
  await expect(page.getByText('Mirage')).toHaveCount(0);
  await page.getByRole('link', { name: 'Back to the current trip' }).click();
  await expect(page).toHaveURL(at('/money'));
  await expect(page.getByText(tripLabel)).toBeVisible();
  await page.goto(`/money/pools/${pastPoolId}`);
  await expect(page.getByText('That pool isn’t here')).toBeVisible();
  await expect(page.getByText('Ice', { exact: true })).toHaveCount(0);
  const refused: [string, string, unknown?][] = [
    ['GET', `/api/money?trip=${pastId}`],
    ['GET', `/api/pools/${pastPoolId}`],
    ['GET', `/api/money/history?trip=${pastId}`],
    ['GET', `/api/money/history?pool=${pastPoolId}`],
    ['GET', `/api/money/owing?trip=${pastId}&to=${ownerId}`],
    ['GET', `/api/files/${pastReceiptId}`],
    ['PUT', `/api/pools/${pastPoolId}/pledge`, { cents: 500 }],
    ['POST', `/api/pools/${pastPoolId}/comments`, { body: 'Hello?' }],
    ['POST', '/api/payments', { tripId: pastId, to: ownerId, cents: 500 }],
  ];
  for (const [method, path, body] of refused) {
    expect(await apiStatus(page, method, path, body), `${method} ${path}`).toBe(404);
  }
  expect(await apiStatus(page, 'GET', `/api/money/export.csv?trip=${tripId}`)).toBe(403);
});

test('the Money tab and the sidebar count what there is to do', async () => {
  // Jess's $50 waits for Dusty's confirmation; Sandy still owes Dusty; Jess owes nobody.
  await owner.page.goto('/');
  await expect(moneyTab(owner.page)).toHaveAccessibleName('Money, 1 to do');
  await sandy.page.goto('/');
  await expect(moneyTab(sandy.page)).toHaveAccessibleName('Money, 1 to do');
  await jess.page.goto('/');
  await expect(moneyTab(jess.page)).toHaveAccessibleName('Money');

  // On a desktop it's the sidebar link.
  const desk = await cast.add('owner on a desktop', {
    viewport: { width: 1280, height: 800 },
    signedInLike: owner,
  });
  await desk.page.goto('/money');
  const link = moneyTab(desk.page);
  await expect(link).toHaveAccessibleName('Money, 1 to do');
  await expect(desk.page.getByRole('complementary', { name: 'App' })).toContainText('Money');
  await desk.page
    .getByRole('region', { name: 'To confirm' })
    .getByRole('button', { name: 'Received: Jess paid you $50.00' })
    .click();
  await expect(link).toHaveAccessibleName('Money');
  await desk.close();
});
