import fs from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { answer, apiStatus, moneyTab, newPool, payApi, rsvp } from './support/money';
import { Cast, at, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { OFF_RAMP, addDays, callApi, campToday, makeTrip, myId, pick } from './support/trips';

// A past trip's money, refunds, forgiving, the change history, a PayPal email, CSV export and
// Home's money card, on one install with two trips: last winter's (where Marisol still owes)
// and this year's.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
/** Dusty: the owner and an admin, organizes both trips and collects. */
let owner: Person;
let mari: Person;
let sandy: Person;
let ownerId: string;
let mariId: string;
let sandyId: string;
let tripId: string;
let pastId: string;
let pastIceId: string;
let iceRunId: string;
let gasId: string;
let snacksId: string;
const today = campToday();
const start = addDays(today, 10);
const pastStart = addDays(today, -300);
const pastYear = pastStart.slice(0, 4);

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(owner), { first: 'Marisol', last: 'Vega' });
  sandy = await joinWithInvite(cast, await createInvite(owner), { first: 'Sandy', last: 'Ruiz' });
  ownerId = await myId(owner.page);
  mariId = await myId(mari.page);
  sandyId = await myId(sandy.page);

  // Last winter's trip: Dusty and Marisol went, and Marisol still owes her half of the ice.
  pastId = await makeTrip(owner.page, {
    name: 'Mirage',
    startDate: pastStart,
    endDate: addDays(pastStart, 3),
    offRamp: OFF_RAMP,
    organizerIds: [ownerId],
  });
  for (const id of [ownerId, mariId]) await rsvp(owner.page, pastId, 'going', id);
  pastIceId = await newPool(owner.page, pastId, {
    name: 'Ice',
    mode: 'even',
    bought: true,
    goalCents: 4200,
  });

  // This year's trip, ten days out, and its pools.
  tripId = await makeTrip(owner.page, {
    name: 'Golden Hour',
    startDate: start,
    endDate: addDays(start, 3),
    offRamp: OFF_RAMP,
    organizerIds: [ownerId],
  });
  for (const person of [owner, mari, sandy]) await rsvp(person.page, tripId, 'going');
  // Ice for the coolers: $100 pledged and paid, before anyone knew what it would cost.
  iceRunId = await newPool(owner.page, tripId, {
    name: 'Ice run',
    mode: 'pledge',
    goalCents: 10_000,
  });
  for (const [person, cents] of [
    [mari, 4000],
    [sandy, 6000],
  ] as const) {
    await callApi(person.page, 'PUT', `/api/pools/${iceRunId}/pledge`, { cents });
    const paid = await payApi(person.page, {
      tripId,
      to: ownerId,
      cents,
      parts: [{ poolId: iceRunId, cents }],
    });
    await answer(owner.page, paid, 'confirm');
  }
  // Gas, bought straight away: $10 each.
  gasId = await newPool(owner.page, tripId, {
    name: 'Gas',
    mode: 'even',
    bought: true,
    goalCents: 3000,
  });
  // Dusty starts it; Marisol collects.
  snacksId = await newPool(owner.page, tripId, {
    name: 'Snacks',
    mode: 'pledge',
    goalCents: 2500,
    collectorId: mariId,
  });
  // A name a spreadsheet would run as a formula.
  await newPool(owner.page, tripId, { name: '+1 cooler', mode: 'pledge', goalCents: 1000 });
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

test('a past trip keeps its money: a debt on My to-do, and the trip page’s Money tab', async () => {
  const m = mari.page;
  await m.goto('/money');
  // The tab counts people owed on every trip: Dusty on this trip and on last winter's.
  await expect(moneyTab(m)).toHaveAccessibleName('Money, 2 to do');
  const history = m.getByRole('group', { name: 'Past trips and history' });
  const from = history.getByRole('link', { name: new RegExp(`^From ${pastYear} · Mirage`) });
  await expect(from).toContainText('You owe $21.00');
  await from.click();
  await expect(m).toHaveURL(`/money?trip=${pastId}`);
  await expect(m.getByText(`Showing ${pastYear} · Mirage.`)).toBeVisible();
  const owe = m.getByRole('region', { name: 'You owe' });
  await expect(owe).toContainText('Ice · your share');
  await owe.getByRole('button', { name: 'Pay Dusty $21.00', exact: true }).click();
  const sheet = m.getByRole('dialog', { name: 'Pay Dusty' });
  await sheet.getByRole('button', { name: 'I paid $21.00' }).click();
  await expect(sheet.getByRole('status')).toContainText('Marked as paid');
  await sheet.getByRole('button', { name: 'Done' }).click();

  // The past trip's page: what was pooled, whether it's settled, and its pools.
  const o = owner.page;
  await o.goto(`/trips/${pastId}`);
  await expect(o.getByRole('heading', { name: 'Mirage' })).toBeVisible();
  await expect(o.getByText('1 pool', { exact: true })).toBeVisible();
  await pick(o, 'Trip details', 'Money');
  await expect(o.getByRole('heading', { name: `Money for ${pastYear}` })).toBeVisible();
  await expect(o.getByText('pooled across 1 pool')).toBeVisible();
  await expect(o.getByText('Not settled yet')).toBeVisible();
  const pools = o.getByRole('region', { name: `Pools in ${pastYear}` });
  await expect(pools.getByRole('link')).toHaveCount(1);
  await expect(
    pools.getByRole('link', { name: /^Ice, even split, bought, you collect/ }),
  ).toBeVisible();
  // Dusty taps Received from there, and the trip is settled.
  await o.getByRole('link', { name: /1 payment to confirm/ }).click();
  await expect(o).toHaveURL(`/money?trip=${pastId}`);
  await o
    .getByRole('region', { name: 'To confirm' })
    .getByRole('button', { name: 'Received: Marisol paid you $21.00' })
    .click();
  await expect(o.getByRole('region', { name: 'To confirm' }).getByRole('status')).toContainText(
    'Confirmed',
  );
  await o.goto(`/trips/${pastId}`);
  await pick(o, 'Trip details', 'Money');
  await expect(o.getByText('All settled')).toBeVisible();
  await expect(o.getByText(`Nothing left from ${pastYear}`)).toBeVisible();
  await pools.getByRole('link', { name: /^Ice,/ }).click();
  await expect(o).toHaveURL(`/money/pools/${pastIceId}?trip=${pastId}`);
  await expect(o.getByRole('heading', { name: 'Ice', level: 1 })).toBeVisible();
  await expect(o.getByText(`${pastYear} · Mirage`)).toBeVisible();
  await m.goto('/money');
  await expect(moneyTab(m)).toHaveAccessibleName('Money, 1 to do');
});

test('pledges lowered after paying: overpayers get refunds or let it go', async () => {
  const o = owner.page;
  await o.goto(`/money/pools/${iceRunId}`);
  const summary = o.getByRole('region', { name: 'Pool summary' });
  await expect(summary).toContainText('$100 pledged so far');
  await expect(summary).toContainText('2 of 2 paid');
  // Ice came cheaper than hoped: Marisol and Sandy halve their pledges, to $50 in all.
  await callApi(mari.page, 'PUT', `/api/pools/${iceRunId}/pledge`, { cents: 2000 });
  await callApi(sandy.page, 'PUT', `/api/pools/${iceRunId}/pledge`, { cents: 3000 });
  await o.reload();
  await expect(summary).toContainText('$50 pledged so far');
  // Bought: pledges lock, and the pool's total is what was pledged (there's no cost to enter).
  await o.getByRole('button', { name: /^Collector tools/ }).click();
  await o.getByRole('button', { name: /^Mark as bought/ }).click();
  const bought = o.getByRole('dialog', { name: 'Mark as bought' });
  await expect(bought.getByLabel('Final cost')).toHaveCount(0);
  await expect(bought).toContainText('Pledges lock at $50.00 in all.');
  await bought.getByRole('button', { name: 'Mark as bought' }).click();
  await expect(bought).toBeHidden();
  await expect(summary).toContainText('Pledge any amount · bought');
  await pick(o, 'Pool details', 'Pledges (2)');
  const pledges = o.getByRole('region', { name: 'Pledges' });
  await expect(pledges.getByRole('listitem').filter({ hasText: 'Marisol' })).toContainText(
    'Owed a $20.00 refund',
  );
  await expect(pledges.getByRole('listitem').filter({ hasText: 'Sandy' })).toContainText(
    'Owed a $30.00 refund',
  );

  // Marisol paid $40 toward a $20 pledge: she's owed $20, and her pledge is locked.
  const m = mari.page;
  await m.goto(`/money/pools/${iceRunId}`);
  const mine = m.getByRole('region', { name: 'Your pledge' });
  await expect(mine).toContainText('$20 · Dusty owes you a $20.00 refund');
  await expect(mine.getByRole('button', { name: 'Change amount' })).toHaveCount(0);
  await expect(mine.getByRole('button', { name: 'Withdraw' })).toHaveCount(0);
  await m.goto('/money');
  await expect(m.getByRole('region', { name: 'Owed to you' })).toContainText(
    'Dusty owes you a refund',
  );

  // Dusty sends it ("I sent"), and Marisol taps Received.
  await o.goto('/money');
  const owe = o.getByRole('region', { name: 'You owe' });
  await expect(owe).toContainText('Marisol · refund');
  await expect(owe).toContainText('Sandy · refund');
  await owe.getByRole('button', { name: 'Send Marisol a $20.00 refund' }).click();
  const sheet = o.getByRole('dialog', { name: 'Refund Marisol' });
  await expect(sheet).toContainText('Marisol hasn’t added a payment app');
  await expect(sheet).toContainText('It counts once Marisol taps Received.');
  await sheet.getByRole('button', { name: 'I sent $20.00' }).click();
  await expect(sheet.getByRole('status')).toContainText('Marked as sent · waiting to be confirmed');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await m.goto('/money');
  const confirm = m.getByRole('region', { name: 'To confirm' });
  await expect(confirm).toContainText('Refund · Ice run · says sent');
  await confirm.getByRole('button', { name: 'Received: Dusty sent you a $20.00 refund' }).click();
  await expect(confirm.getByRole('status')).toContainText('Confirmed');
  await m.goto(`/money/pools/${iceRunId}`);
  await expect(mine).toContainText('$20 · paid · confirmed');

  // Sandy lets Dusty keep her $30 ("Keep it"), which settles it. That can't be undone, so it
  // asks first; Cancel leaves the refund owed.
  const s = sandy.page;
  await s.goto('/money');
  const owed = s.getByRole('region', { name: 'Owed to you' });
  await owed.getByRole('button', { name: /^Dusty owes you a refund/ }).click();
  const keep = owed.getByRole('button', { name: 'Let Dusty keep the $30.00 refund on Ice run' });
  await keep.click();
  const keepIt = owed.getByRole('group', { name: 'Let Dusty keep your refund?' });
  await expect(keepIt).toContainText(
    'Let Dusty keep your $30.00 refund on Ice run? You can’t undo this.',
  );
  await keepIt.getByRole('button', { name: 'Cancel' }).click();
  await expect(keepIt).toHaveCount(0);
  await expect(keep).toBeFocused();
  const logged = await callApi<{ events: { type: string }[] }>(
    s,
    'GET',
    `/api/money/history?trip=${tripId}`,
  );
  expect(logged.events.map((e) => e.type)).not.toContain('waived');
  await keep.click();
  await keepIt.getByRole('button', { name: 'Let Dusty keep it' }).click();
  await expect(owed).toHaveCount(0);
  await s.goto(`/money/pools/${iceRunId}`);
  await expect(s.getByRole('region', { name: 'Your pledge' })).toContainText(
    '$30 · paid · confirmed',
  );
  // Dusty owes nobody now, and it's all in the history.
  await o.goto('/money');
  await expect(o.getByRole('heading', { name: 'Money', exact: true })).toBeVisible();
  await expect(o.getByRole('region', { name: 'You owe' })).toHaveCount(0);
  await o.goto('/money/history');
  await expect(o.getByText('Sandy let Dusty keep a $30 refund')).toBeVisible();
  await expect(o.getByText('Dusty marked it bought for $50')).toBeVisible();
});

test('the collector forgives all or part of someone’s share; nobody else can', async () => {
  const o = owner.page;
  await o.goto(`/money/pools/${gasId}`);
  await o.getByRole('button', { name: /^Collector tools/ }).click();
  await o.getByRole('button', { name: /^Forgive a debt/ }).click();
  const forgive = o.getByRole('dialog', { name: 'Forgive a debt' });
  const who = forgive.getByRole('group', { name: 'Forgive someone' });
  await expect(who.getByRole('button')).toHaveCount(2);
  // Part of Marisol's $10.
  await who.getByRole('button', { name: /^Marisol/ }).click();
  await expect(forgive).toContainText('Marisol owes $10.00 on Gas.');
  const amount = forgive.getByLabel('Forgive', { exact: true });
  await expect(amount).toHaveValue('10');
  await amount.fill('12');
  await expect(forgive.getByText('That’s more than Marisol owes.')).toBeVisible();
  await amount.fill('4');
  await forgive.getByRole('button', { name: 'Forgive $4.00' }).click();
  await expect(forgive).toBeHidden();
  // All of Sandy's.
  await o.getByRole('button', { name: /^Forgive a debt/ }).click();
  await who.getByRole('button', { name: /^Sandy/ }).click();
  await forgive.getByRole('button', { name: 'Forgive $10.00' }).click();
  await expect(forgive).toBeHidden();
  await pick(o, 'Pool details', 'People (3)');
  await expect(
    o.getByRole('region', { name: 'Who has paid' }).getByRole('listitem').filter({
      hasText: 'Sandy',
    }),
  ).toContainText('Forgiven');

  // Marisol has $6 left to pay, and was told.
  const m = mari.page;
  await m.goto(`/money/pools/${gasId}`);
  await expect(
    m.getByRole('region', { name: 'Your share' }).getByRole('button', {
      name: 'Pay Dusty $6.00',
      exact: true,
    }),
  ).toBeVisible();
  const { notifications } = await callApi<{ notifications: { type: string }[] }>(
    m,
    'GET',
    '/api/notifications',
  );
  expect(notifications.map((n) => n.type)).toContain('money_forgiven');
  await sandy.page.goto(`/money/pools/${gasId}`);
  await expect(sandy.page.getByRole('region', { name: 'Your share' })).toContainText(
    'Dusty forgave it',
  );

  // Only the collector forgives. Dusty manages Snacks (he started it) but Marisol collects it.
  await o.goto(`/money/pools/${snacksId}`);
  await o.getByRole('button', { name: /^Collector tools/ }).click();
  const tools = o.getByRole('region', { name: 'Collector tools' });
  await expect(tools.getByRole('button', { name: /^Hand off collecting/ })).toBeVisible();
  await expect(tools.getByRole('button', { name: /^Forgive a debt/ })).toHaveCount(0);
  const forgiveSandy = { userId: sandyId, cents: 100 };
  expect(await apiStatus(o, 'POST', `/api/pools/${snacksId}/forgive`, forgiveSandy)).toBe(403);
  // Marisol doesn't collect Gas.
  await m.goto(`/money/pools/${gasId}`);
  await expect(m.getByRole('region', { name: 'Your share' })).toBeVisible();
  await expect(m.getByRole('region', { name: 'Collector tools' })).toHaveCount(0);
  expect(await apiStatus(m, 'POST', `/api/pools/${gasId}/forgive`, forgiveSandy)).toBe(403);
});

test('the change history: entries, the Show filter, and restoring a deleted pool', async () => {
  const o = owner.page;
  // A pool with confirmed payments can't be deleted.
  await o.goto(`/money/pools/${iceRunId}`);
  await o.getByRole('button', { name: /^Collector tools/ }).click();
  await o.getByRole('button', { name: /^Delete pool/ }).click();
  const remove = o.getByRole('dialog', { name: 'Delete this pool?' });
  await remove.getByRole('button', { name: 'Delete pool' }).click();
  await expect(
    remove.getByText('Payments are confirmed on this pool. Forgive or refund instead.'),
  ).toBeVisible();
  await remove.getByRole('button', { name: 'Cancel' }).click();
  await expect(remove).toBeHidden();

  // Snacks has none: it goes to the trash. Sandy has it open meanwhile.
  const s = sandy.page;
  await s.goto(`/money/pools/${snacksId}`);
  const sandyPledge = s.getByRole('region', { name: 'Your pledge' });
  await expect(sandyPledge.getByLabel('Pledge amount')).toBeVisible();
  await o.goto(`/money/pools/${snacksId}`);
  await o.getByRole('button', { name: /^Collector tools/ }).click();
  await o.getByRole('button', { name: /^Delete pool/ }).click();
  await remove.getByRole('button', { name: 'Delete pool' }).click();
  await expect(o).toHaveURL(at('/money/pools'));
  // Her screen hears of it at once: the pool is gone, and so are its buttons.
  await expect(s.getByText('That pool isn’t here')).toBeVisible();
  await expect(sandyPledge).toHaveCount(0);
  await expect(s.getByRole('heading', { name: 'Snacks' })).toHaveCount(0);
  await expect(o.getByRole('status').filter({ hasText: 'Pool deleted.' })).toHaveCount(1);
  await expect(o.getByRole('link', { name: /^Gas,/ })).toBeVisible();
  await expect(o.getByRole('link', { name: /^Snacks,/ })).toHaveCount(0);
  await o.goto(`/money/pools/${snacksId}`);
  await expect(o.getByText('That pool isn’t here')).toBeVisible();

  // Every pledge, payment and edit is in the history; the Show filter narrows it.
  await o.goto('/money/history');
  await expect(o.getByRole('heading', { name: 'Change history' })).toBeVisible();
  const entry = (text: string) => o.getByText(text, { exact: true });
  const pledge = entry('Marisol pledged $40');
  const payment = entry('Marisol says they paid you $40');
  const forgave = entry('Dusty forgave $4 of Marisol’s share');
  const edit = entry('Dusty marked it bought for $50');
  const deleted = entry('Dusty deleted the pool');
  for (const e of [pledge, payment, forgave, edit, deleted]) await expect(e).toBeVisible();
  await expect(entry('Sandy pledged $60')).toBeVisible();
  await expect(entry('Dusty marked it bought for $30')).toBeVisible();

  await pick(o, 'Show', 'Pledges');
  await expect(entry('Sandy pledged $60')).toBeVisible();
  await expect(pledge).toBeVisible();
  for (const e of [payment, forgave, edit, deleted]) await expect(e).toHaveCount(0);

  await pick(o, 'Show', 'Payments');
  await expect(payment).toBeVisible();
  await expect(forgave).toBeVisible();
  await expect(entry('Marisol confirmed a $20 refund from Dusty')).toBeVisible();
  for (const e of [pledge, edit, deleted]) await expect(e).toHaveCount(0);

  await pick(o, 'Show', 'Edits');
  await expect(edit).toBeVisible();
  await expect(deleted).toBeVisible();
  await expect(entry('Dusty marked it bought for $30')).toBeVisible();
  for (const e of [pledge, payment, forgave]) await expect(e).toHaveCount(0);

  // Sandy sees the deletion, but only the pool's managers can restore it.
  await s.goto('/money/history');
  await expect(s.getByText('Dusty deleted the pool', { exact: true })).toBeVisible();
  await expect(s.getByRole('button', { name: 'Restore Snacks' })).toHaveCount(0);

  await pick(o, 'Show', 'All');
  await o.getByRole('button', { name: 'Restore Snacks' }).click();
  await expect(o.getByRole('status').filter({ hasText: 'Pool restored' })).toHaveCount(1);
  await expect(entry('Dusty restored the pool')).toBeVisible();
  await o.goto('/money/pools');
  await expect(o.getByRole('link', { name: /^Snacks,/ })).toBeVisible();

  // One pool's history, from its page.
  await o.goto(`/money/pools/${iceRunId}`);
  await pick(o, 'Pool details', 'History');
  await expect(o.getByRole('list', { name: 'Recent changes' })).toContainText(
    'Sandy let Dusty keep a $30 refund',
  );
  await o.getByRole('link', { name: 'See all changes' }).click();
  await expect(o).toHaveURL(`/money/history?pool=${iceRunId}`);
  await expect(o.getByText('Ice run · visible to everyone')).toBeVisible();
  await expect(edit).toBeVisible();
  await expect(entry('Dusty marked it bought for $30')).toHaveCount(0);
  await o.getByRole('link', { name: 'Show all pools' }).click();
  await expect(entry('Dusty marked it bought for $30')).toBeVisible();
});

test('paying a collector whose PayPal is an email: Copy, not a link', async () => {
  // Marisol collects Snacks. Her PayPal is an email, and PayPal.me links need a name.
  await callApi(mari.page, 'PATCH', '/api/me', {
    payHandles: { venmo: '@marisol-vega', paypal: 'marisol.vega@example.com' },
  });
  const s = sandy.page;
  await s.goto(`/money/pools/${snacksId}`);
  const mine = s.getByRole('region', { name: 'Your pledge' });
  await mine.getByLabel('Pledge amount').fill('5');
  await mine.getByRole('button', { name: 'Pledge $5', exact: true }).click();
  await expect(mine).toContainText('$5 · not paid yet');
  await mine.getByRole('button', { name: 'Pay Marisol $5.00', exact: true }).click();
  const sheet = s.getByRole('dialog', { name: 'Pay Marisol' });
  const apps = sheet.getByRole('group', { name: 'Marisol’s payment apps' });
  await expect(apps.getByRole('link')).toHaveCount(1);
  await expect(apps.getByRole('link', { name: 'Open Venmo to pay $5.00' })).toHaveAttribute(
    'href',
    /^https:\/\/venmo\.com\/marisol-vega\?txn=pay&amount=5\.00&note=/,
  );
  await expect(apps).toContainText('m•••@example.com');
  await expect(apps).not.toContainText('marisol.vega@example.com');
  await expect(apps.getByRole('button', { name: 'Copy Marisol’s PayPal email' })).toBeVisible();
  await sheet.getByRole('button', { name: 'I paid $5.00' }).click();
  await expect(sheet.getByRole('status')).toContainText('Marked as paid');
  await sheet.getByRole('button', { name: 'Done' }).click();

  // Marisol didn't get it (which stays between the two of them).
  const m = mari.page;
  await m.goto('/money');
  const confirm = m.getByRole('region', { name: 'To confirm' });
  await confirm
    .getByRole('button', { name: 'Not received: ask Sandy to check the $5.00 payment' })
    .click();
  await expect(confirm.getByRole('status')).toContainText('Asked Sandy to check');
});

test('a payment that didn’t arrive is on Home: the alert, the card’s to-do and the tab', async () => {
  // Sandy has no push, so Home shows her the alert, newest first, as it was sent.
  const s = sandy.page;
  await s.goto('/');
  const alerts = s.getByRole('region', { name: 'Money alerts' });
  await expect(alerts.getByRole('button', { name: /^Dismiss: / }).first()).toHaveAccessibleName(
    'Dismiss: Marisol didn’t get your $5',
  );
  await expect(alerts).toContainText(
    'Check your payment app, then tell them it’s sent or cancel it.',
  );
  // It's hers to answer: the card says so, and the tab counts it.
  const card = s.getByRole('region', { name: 'Money to-do' });
  await expect(card).toContainText('A payment didn’t arrive');
  await expect(card).not.toContainText('Nothing for you to do');
  await expect(moneyTab(s)).toHaveAccessibleName('Money, 1 to do');

  // Opening the alert goes to her Money to-do, and marks it read.
  const read = s.waitForResponse((r) => r.url().includes('/api/notifications/read'));
  await alerts.getByRole('link', { name: 'Open: Marisol didn’t get your $5' }).click();
  expect((await read).ok()).toBe(true);
  await expect(s).toHaveURL(`/money?trip=${tripId}`);
  await expect(s.getByText('Marisol didn’t get your $5.00')).toBeVisible();
  await s.goto('/');
  await expect(card).toContainText('A payment didn’t arrive');
  await expect(alerts.getByText('Marisol didn’t get your $5', { exact: true })).toHaveCount(0);

  // On a desktop, the card has a row for it, which opens Money.
  const desk = await cast.add('Sandy on a desktop', {
    viewport: { width: 1280, height: 800 },
    signedInLike: sandy,
  });
  const d = desk.page;
  await d.goto('/');
  const row = d
    .getByRole('region', { name: 'Money to-do' })
    .getByRole('link', { name: /^A payment didn’t arrive/ });
  await expect(row).toContainText('Check your payment app, then say it’s sent or cancel it');
  await row.click();
  await expect(d).toHaveURL(at('/money'));
  await expect(d.getByRole('button', { name: 'I did send it' })).toBeVisible();
  await desk.close();
});

test('admins export the trip’s money as CSV; members can’t', async () => {
  const o = owner.page;
  await o.goto('/money/pools');
  const download = o.waitForEvent('download');
  await o.getByRole('link', { name: /^Export to CSV/ }).click();
  const file = await download;
  const year = start.slice(0, 4);
  expect(file.suggestedFilename()).toBe(`money-golden-hour-${year}.csv`);
  const text = await fs.readFile(await file.path(), 'utf8');
  // A byte-order mark for spreadsheet apps, then the header row.
  expect(text.charCodeAt(0)).toBe(0xfeff);
  const rows = text.slice(1).split('\r\n');
  expect(rows[0]).toBe('Date,Pool,Type,Who,Amount,Details');
  expect(rows.some((r) => r.includes(',Ice run,Pool,Dusty,50.00,'))).toBe(true);
  expect(rows.some((r) => r.includes(',Ice run,Payment,Marisol → Dusty,40.00,'))).toBe(true);
  expect(rows.some((r) => r.includes(',Ice run,Refund,Dusty → Marisol,20.00,'))).toBe(true);
  // A cell that starts like a formula gets an apostrophe, so spreadsheets don't run it. (Its
  // total is what's pledged: nothing yet.)
  expect(rows.some((r) => r.includes(",'+1 cooler,Pool,Dusty,0.00,"))).toBe(true);
  expect(rows.some((r) => /(^|,)\+1 cooler/.test(r))).toBe(false);
  // Someone else's "Not received" reads as waiting, as it does in the app.
  expect(rows.find((r) => r.includes(',Snacks,Payment,Sandy → Marisol,5.00,'))).toMatch(
    /,waiting$/,
  );
  expect(text).not.toMatch(/didn’t get|didn't get/i);

  // Straight from the API: the status, the type and the file name.
  const res = await o.request.get(`/api/money/export.csv?trip=${tripId}`);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('text/csv; charset=utf-8');
  expect(res.headers()['content-disposition']).toBe(
    `attachment; filename="money-golden-hour-${year}.csv"`,
  );

  // Members get no link, and the API refuses them.
  const m = mari.page;
  await m.goto('/money/pools');
  await expect(m.getByRole('link', { name: /^Ice run,/ })).toBeVisible();
  await expect(m.getByText('Export to CSV')).toHaveCount(0);
  expect(await apiStatus(m, 'GET', `/api/money/export.csv?trip=${tripId}`)).toBe(403);

  // Sandy did send it, and Marisol finds it.
  await sandy.page.goto('/money');
  await sandy.page.getByRole('button', { name: 'I did send it' }).click();
  await expect(sandy.page.getByRole('region', { name: 'Your payments' })).toContainText(
    'You paid Marisol $5.00',
  );
  await m.goto('/money');
  await m
    .getByRole('region', { name: 'To confirm' })
    .getByRole('button', { name: 'Received: Sandy paid you $5.00' })
    .click();
  await expect(m.getByRole('region', { name: 'To confirm' }).getByRole('status')).toContainText(
    'Confirmed',
  );
});

test('Home’s money card: before the trip and after it, not during; then all square', async () => {
  const m = mari.page;
  // Before the trip: on a phone, the card sums up what Marisol owes and opens Money.
  await m.goto('/');
  const card = m.getByRole('region', { name: 'Money to-do' });
  await expect(card).toContainText('$6.00');
  await expect(card).toContainText('you owe 1 person');
  await card.getByRole('link', { name: 'Open Money' }).click();
  await expect(m).toHaveURL(at('/money'));
  await expect(m.getByRole('button', { name: 'Pay Dusty $6.00', exact: true })).toBeVisible();
  // On a desktop it lists who she owes, each with a Pay button.
  const desk = await cast.add('Marisol on a desktop', {
    viewport: { width: 1280, height: 800 },
    signedInLike: mari,
  });
  const d = desk.page;
  await d.goto('/');
  const deskCard = d.getByRole('region', { name: 'Money to-do' });
  await expect(deskCard).toContainText('You owe Dusty');
  await expect(deskCard).toContainText('Gas $6.00');
  await expect(deskCard.getByRole('button', { name: 'Pay Dusty $6.00' })).toBeVisible();

  // During the trip, Home leads with camp; the card steps aside and the tab keeps count.
  await callApi(owner.page, 'PATCH', `/api/trips/${tripId}`, {
    startDate: addDays(today, -1),
    endDate: addDays(today, 2),
  });
  await m.goto('/');
  await expect(m.getByRole('heading', { name: 'Day 2 of 4' })).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(m.getByText('You’re all square')).toHaveCount(0);
  await expect(moneyTab(m)).toHaveAccessibleName('Money, 1 to do');
  await d.goto('/');
  await expect(d.getByRole('heading', { name: 'Day 2 of 4' })).toBeVisible();
  await expect(deskCard).toHaveCount(0);

  // After the trip it's back. Marisol pays from Home, and Dusty taps Received.
  await callApi(owner.page, 'PATCH', `/api/trips/${tripId}`, {
    startDate: addDays(today, -6),
    endDate: addDays(today, -3),
  });
  await m.goto('/');
  await expect(m.getByRole('heading', { name: 'That’s a wrap' })).toBeVisible();
  await expect(card).toContainText('you owe 1 person');
  await d.goto('/');
  await expect(d.getByRole('heading', { name: 'That’s a wrap' })).toBeVisible();
  const payDusty = deskCard.getByRole('button', { name: 'Pay Dusty $6.00' });
  await payDusty.click();
  const sheet = d.getByRole('dialog', { name: 'Pay Dusty' });
  await expect(sheet).toContainText('Gas $6.00');
  // Not yet: Escape puts her back on Pay, and Enter opens it again straight away.
  await d.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(payDusty).toBeFocused();
  await d.keyboard.press('Enter');
  await expect(sheet).toContainText('Gas $6.00');
  await sheet.getByRole('button', { name: 'I paid $6.00' }).click();
  await expect(sheet.getByRole('status')).toContainText('Marked as paid');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(deskCard).toContainText('Nothing for you to do');
  await desk.close();
  await m.goto('/');
  await expect(card).toContainText('Nothing for you to do');
  await expect(m.getByText('You’re all square')).toHaveCount(0);

  const o = owner.page;
  await o.goto('/');
  const ownerCard = o.getByRole('region', { name: 'Money to-do' });
  await expect(ownerCard).toContainText('1 payment to confirm');
  await ownerCard.getByRole('link', { name: 'Open Money' }).click();
  await expect(o).toHaveURL(at('/money'));
  await o
    .getByRole('region', { name: 'To confirm' })
    .getByRole('button', { name: 'Received: Marisol paid you $6.00' })
    .click();
  await expect(o.getByRole('region', { name: 'To confirm' }).getByRole('status')).toContainText(
    'Confirmed',
  );

  // Everything's settled: all square, for both of them, and nothing on the tab.
  for (const page of [m, o]) {
    await page.goto('/');
    const square = page.getByRole('link', { name: /You’re all square/ });
    await expect(square).toBeVisible();
    await expect(square).toContainText('across 4 pools · all settled');
    await expect(moneyTab(page)).toHaveAccessibleName('Money');
  }
});
