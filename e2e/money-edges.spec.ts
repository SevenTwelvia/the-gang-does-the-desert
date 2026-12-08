import { expect, test, type Page } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { answer, dayLabel, guestInvite, moneyTab, newPool, payApi, rsvp } from './support/money';
import { Cast, at, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import {
  CAMP_TZ,
  OFF_RAMP,
  addDays,
  callApi,
  campToday,
  makeTrip,
  myId,
  pick,
} from './support/trips';

// The edges of paying and pledging, on one install ten days before the trip: a refund to someone
// who left the group, a paid pledge withdrawn (its refund kept, or sent and not received), the
// collector's own pledge, taking a guest off the trip while they collect a deleted pool, a
// collector removed from the group with a payment waiting for them, a refund that counted while
// someone was away, a hand-off after money came in, and "Not received" on a payment from someone
// who was removed.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
/** Dusty: the owner and an admin, organizes the trip and collects. */
let owner: Person;
let mari: Person;
/** Leaves the group before the trip. */
let ray: Person;
/** A guest on this trip only. */
let jess: Person;
let ownerId: string;
let mariId: string;
let rayId: string;
let jessId: string;
let tripId: string;
const today = campToday();
const start = addDays(today, 10);
const buyOn = addDays(today, 6);

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(owner), { first: 'Marisol', last: 'Vega' });
  ray = await joinWithInvite(cast, await createInvite(owner), { first: 'Ray', last: 'Ortiz' });
  ownerId = await myId(owner.page);
  mariId = await myId(mari.page);
  rayId = await myId(ray.page);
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
  jessId = await myId(jess.page);
  for (const person of [owner, mari, ray, jess]) await rsvp(person.page, tripId, 'going');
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

test('a refund to someone who left the group counts as soon as it’s sent', async () => {
  // Ray pledged $30 toward gas and paid it, then left the group before the trip: his pledge
  // stops counting, so Dusty owes it back. Ray can't open the trip to tap Received anymore.
  const gasId = await newPool(owner.page, tripId, {
    name: 'Gas money',
    mode: 'pledge',
    goalCents: 10_000,
  });
  await callApi(ray.page, 'PUT', `/api/pools/${gasId}/pledge`, { cents: 3000 });
  await answer(owner.page, await payApi(ray.page, { tripId, to: ownerId, cents: 3000 }), 'confirm');
  // His phone waits for a tap on the sign-in screen, as a real one would.
  await ray.approvePasskeyPrompts(false);
  await callApi(ray.page, 'POST', '/api/me/leave');
  await expect(ray.page).toHaveURL(at('/sign-in'));

  // The pool's People tab says so before anything is sent, as My to-do does below.
  const o = owner.page;
  await o.goto(`/money/pools/${gasId}`);
  await pick(o, 'Pool details', 'Pledges (0)');
  const rows = o.getByRole('region', { name: 'Pledges' });
  await expect(rows.getByRole('listitem').filter({ hasText: 'Ray' })).toContainText(
    'Owed a $30.00 refund',
  );
  await rows.getByRole('button', { name: 'Send Ray a $30.00 refund' }).click();
  const fromPool = o.getByRole('dialog', { name: 'Refund Ray' });
  await expect(fromPool).toContainText(
    'Ray can’t see this trip anymore, so it counts as soon as you tap I sent.',
  );
  await fromPool.getByRole('button', { name: 'Cancel' }).click();
  await expect(fromPool).toBeHidden();

  await o.goto('/money');
  await expect(moneyTab(o)).toHaveAccessibleName('Money, 1 to do');
  const owe = o.getByRole('region', { name: 'You owe' });
  await expect(owe).toContainText('Ray · refund');
  await owe.getByRole('button', { name: 'Send Ray a $30.00 refund' }).click();
  const fromToDo = o.getByRole('dialog', { name: 'Refund Ray' });
  await expect(fromToDo).toContainText(
    'Ray can’t see this trip anymore, so it counts as soon as you tap I sent.',
  );
  await expect(fromToDo).not.toContainText('It counts once Ray taps Received.');
  await fromToDo.getByRole('button', { name: 'Cancel' }).click();
  await expect(fromToDo).toBeHidden();

  // He sends it from Home on his laptop. It's the last thing open on the trip, so Home reloads
  // as all square behind the sheet; the sheet stays to say it counts now.
  const laptop = await cast.add('Dusty on a laptop', {
    viewport: { width: 1280, height: 800 },
    signedInLike: owner,
  });
  const d = laptop.page;
  await d.goto('/');
  const card = d.getByRole('region', { name: 'Money to-do' });
  await expect(card).toContainText('You owe Ray a refund');
  await card.getByRole('button', { name: 'Send Ray a $30.00 refund' }).click();
  const sheet = d.getByRole('dialog', { name: 'Refund Ray' });
  await expect(sheet).toContainText(
    'Ray can’t see this trip anymore, so it counts as soon as you tap I sent.',
  );
  await sheet.getByRole('button', { name: 'I sent $30.00' }).click();
  await expect(sheet.getByRole('status')).toContainText('Marked as sent · it counts now');
  await expect(d.getByText('You’re all square')).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(sheet.getByRole('status')).toContainText('Marked as sent · it counts now');
  await expect(sheet).toContainText(
    '$30.00 to Ray. Ray can’t see this trip anymore, so there’s nothing to confirm.',
  );
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toBeHidden();
  // The Send button went with the to-do, so focus goes to the card, not the top of the page.
  await expect(d.getByRole('link', { name: /^You’re all square/ })).toBeFocused();
  await laptop.close();

  // Off his to-do and the tab, with nothing left waiting: he's all square.
  await o.goto('/money');
  await expect(o.getByText('You’re all square')).toBeVisible();
  await expect(owe).toHaveCount(0);
  await expect(o.getByRole('region', { name: 'Your payments' })).toHaveCount(0);
  await expect(moneyTab(o)).toHaveAccessibleName('Money');

  // The history says why it counted without being confirmed. Nobody can take it back: the only Undo is
  // for Dusty's own Received on Ray's payment.
  await o.goto('/money/history');
  await expect(
    o.getByText(
      'Dusty’s $30 refund to Ray counts without being confirmed · Ray can’t see this trip anymore',
    ),
  ).toBeVisible();
  // It's marked as counted, not as a confirmation.
  const sentLine = o
    .getByRole('listitem')
    .filter({ hasText: 'Dusty says they sent Ray a $30 refund' });
  await expect(sentLine).toContainText('Counted');
  await expect(sentLine).not.toContainText('Received');
  await expect(o.getByRole('button', { name: /^Undo Received/ })).toHaveCount(1);
  await expect(o.getByRole('button', { name: 'Undo Received on Ray’s $30.00' })).toBeVisible();
});

test('a paid pledge withdrawn: its refund can be kept from the card; the collector’s own pledge', async () => {
  const firewoodId = await newPool(owner.page, tripId, {
    name: 'Firewood',
    mode: 'pledge',
    goalCents: 24_000,
    buyOn,
  });
  // Marisol pledged $40 and paid it, and Dusty got it.
  await callApi(mari.page, 'PUT', `/api/pools/${firewoodId}/pledge`, { cents: 4000 });
  await answer(
    owner.page,
    await payApi(mari.page, { tripId, to: ownerId, cents: 4000 }),
    'confirm',
  );

  const m = mari.page;
  await m.goto(`/money/pools/${firewoodId}`);
  const mine = m.getByRole('region', { name: 'Your pledge' });
  await expect(mine).toContainText('$40 · paid · confirmed');
  await mine.getByRole('button', { name: 'Withdraw' }).click();
  const sure = mine.getByRole('group', { name: 'Withdraw your pledge?' });
  await expect(sure).toContainText(
    `Withdraw your $40 pledge? You can pledge again until Dusty buys on ${dayLabel(buyOn)}.`,
  );
  await sure.getByRole('button', { name: 'Withdraw' }).click();
  // The note says what happened, and the $40 she paid is owed back to her: letting Dusty keep
  // it is right there on the card, as it is once she comes back to the page.
  const note = mine.getByText('You withdrew your pledge. It’s in the change history.');
  await expect(note).toBeVisible();
  await expect(mine).toContainText('Dusty owes you a $40.00 refund');
  await expect(mine.getByRole('button', { name: 'Pledge again' })).toBeVisible();
  const keep = mine.getByRole('button', { name: 'Let Dusty keep your $40.00 refund' });
  await expect(keep).toBeVisible();
  await expect(mine).toContainText(
    'Dusty sends it back, then you tap Received. Or let them keep it.',
  );
  // It asks first; Cancel goes back to the note, with the refund still owed.
  await keep.click();
  const keepIt = mine.getByRole('group', { name: 'Let Dusty keep your refund?' });
  await expect(keepIt).toContainText(
    'Let Dusty keep your $40.00 refund on Firewood? You can’t undo this.',
  );
  await keepIt.getByRole('button', { name: 'Cancel' }).click();
  await expect(keepIt).toHaveCount(0);
  await expect(note).toBeVisible();
  await expect(keep).toBeFocused();
  await keep.click();
  await keepIt.getByRole('button', { name: 'Let Dusty keep it' }).click();
  await expect(keepIt).toHaveCount(0);
  await expect(keep).toHaveCount(0);
  await expect(note).toBeVisible();
  await expect(mine).not.toContainText('owes you');
  await expect(m.getByRole('region', { name: 'Pool summary' })).toContainText('$0 pledged so far');

  // Dusty owes her nothing now. He collects, and pledges too: withdrawing his own pledge asks
  // about the day he buys it.
  const o = owner.page;
  await o.goto('/money');
  await expect(o.getByRole('heading', { name: 'Money', exact: true })).toBeVisible();
  await expect(o.getByText('You’re all square')).toBeVisible();
  await o.goto(`/money/pools/${firewoodId}`);
  const his = o.getByRole('region', { name: 'Your pledge' });
  await expect(his).toContainText('People pay you and you tap Received.');
  await his.getByLabel('Pledge amount').fill('20');
  await his.getByRole('button', { name: 'Pledge $20', exact: true }).click();
  await expect(his).toContainText('Your own share ($20.00) counts as paid.');
  await his.getByRole('button', { name: 'Withdraw' }).click();
  const hisSure = his.getByRole('group', { name: 'Withdraw your pledge?' });
  await expect(hisSure).toContainText(
    `Withdraw your $20 pledge? You can pledge again until you buy on ${dayLabel(buyOn)}.`,
  );
  await expect(hisSure).not.toContainText('Dusty');
  await hisSure.getByRole('button', { name: 'Keep it' }).click();
  await expect(hisSure).toHaveCount(0);
  await expect(his).toContainText(`Change or withdraw until ${dayLabel(buyOn)}`);
});

test('a refund that didn’t arrive says so on the pool, and is answered there', async () => {
  const iceId = await newPool(owner.page, tripId, {
    name: 'Ice',
    mode: 'pledge',
    goalCents: 6000,
  });
  // Marisol paid her $25 pledge, then withdrew it; Dusty says he sent the refund.
  await callApi(mari.page, 'PUT', `/api/pools/${iceId}/pledge`, { cents: 2500 });
  await answer(
    owner.page,
    await payApi(mari.page, { tripId, to: ownerId, cents: 2500 }),
    'confirm',
  );
  await callApi(mari.page, 'DELETE', `/api/pools/${iceId}/pledge`);
  await payApi(owner.page, { tripId, to: mariId, cents: 2500, kind: 'refund' });

  const m = mari.page;
  await m.goto(`/money/pools/${iceId}`);
  const mine = m.getByRole('region', { name: 'Your pledge' });
  await expect(mine).toContainText('your refund is waiting for you to confirm');
  const confirm = m.getByRole('region', { name: 'To confirm' });
  await confirm
    .getByRole('button', { name: 'Not received: ask Dusty to check the $25.00 payment' })
    .click();
  await expect(confirm.getByRole('status')).toContainText('Asked Dusty to check');
  // Her card no longer says it's waiting for her confirmation: she told Dusty it didn't arrive.
  await expect(mine).toContainText('you told Dusty the refund didn’t arrive');
  await expect(mine).not.toContainText('waiting for you to confirm');
  // Her row on the Pledges tab says so too, for her and for Dusty. To anyone else (Jess), it's
  // on its way.
  const herRow = (page: Page) =>
    page
      .getByRole('region', { name: 'Pledges' })
      .getByRole('listitem')
      .filter({ hasText: 'Marisol' });
  await pick(m, 'Pool details', 'Pledges (0)');
  await expect(herRow(m)).toContainText('Refund didn’t arrive · asked to check');
  const o = owner.page;
  await o.goto(`/money/pools/${iceId}`);
  await pick(o, 'Pool details', 'Pledges (0)');
  await expect(herRow(o)).toContainText('Refund didn’t arrive · asked to check');
  const j = jess.page;
  await j.goto(`/money/pools/${iceId}`);
  await pick(j, 'Pool details', 'Pledges (0)');
  await expect(herRow(j)).toContainText('Refund sent · waiting to be confirmed');
  await expect(herRow(j)).not.toContainText('didn’t arrive');
  // It turns up after all: she takes back "Not received", and taps Received.
  await confirm.getByRole('button', { name: 'Undo Not received on Dusty’s $25.00' }).click();
  await expect(mine).toContainText('your refund is waiting for you to confirm');
  await expect(herRow(m)).toContainText('Refund sent · waiting to be confirmed');
  await confirm.getByRole('button', { name: 'Received: Dusty sent you a $25.00 refund' }).click();
  await expect(confirm.getByRole('status')).toContainText('Confirmed');
  await expect(mine).not.toContainText('refund');
  await expect(mine).toContainText('Pledge any amount you like.');
});

test('a guest who collects a deleted pool comes off the trip once it’s handed off', async () => {
  const o = owner.page;
  // Jess collects the snacks; the pool is deleted, so it sits in the trash for 30 days and could
  // come back with her collecting.
  const snacksId = await newPool(o, tripId, {
    name: 'Snacks',
    mode: 'pledge',
    goalCents: 3000,
    collectorId: jessId,
  });
  await callApi(o, 'DELETE', `/api/pools/${snacksId}`);
  const { events } = await callApi<{
    events: { type: string; at: number; pool: { id: string } | null }[];
  }>(o, 'GET', `/api/money/history?trip=${tripId}`);
  const deletedAt = events.find((e) => e.type === 'pool_deleted' && e.pool?.id === snacksId)!.at;
  const erased = new Intl.DateTimeFormat('en-CA', { timeZone: CAMP_TZ }).format(
    new Date(deletedAt + 30 * 86_400_000),
  );

  // Taking her off the trip says what to do: restore it and hand it off, or wait.
  await o.goto(`/trips/${tripId}/setup`);
  const remove = o.getByRole('button', { name: 'Remove Jess from this trip' });
  await remove.click();
  await expect(
    o.getByText(
      `Jess collects Snacks, which is in the trash. Restore it from the change history and hand off collecting first, or wait until it’s erased on ${dayLabel(erased)}.`,
    ),
  ).toBeVisible();

  // Restored from the change history, it's an ordinary pool she collects.
  await o.goto('/money/history');
  await o.getByRole('button', { name: 'Restore Snacks' }).click();
  await expect(o.getByRole('status').filter({ hasText: 'Pool restored' })).toHaveCount(1);
  await o.goto(`/trips/${tripId}/setup`);
  await remove.click();
  await expect(
    o.getByText('Jess collects Snacks on this trip. Hand off collecting first.'),
  ).toBeVisible();

  // Dusty takes over collecting, and then she can come off the trip.
  await o.goto(`/money/pools/${snacksId}`);
  await expect(o.getByRole('region', { name: 'Pool summary' })).toContainText('Jess collects');
  await o.getByRole('button', { name: /^Collector tools/ }).click();
  await o.getByRole('button', { name: /^Hand off collecting/ }).click();
  const handOff = o.getByRole('dialog', { name: 'Hand off collecting' });
  await handOff
    .getByRole('group', { name: 'Hand collecting to' })
    .getByRole('button', { name: /^Dusty/ })
    .click();
  await expect(handOff).toBeHidden();
  await expect(o.getByRole('region', { name: 'Pool summary' })).toContainText('You collect');
  await o.goto(`/trips/${tripId}/setup`);
  // The People section (the guest chat window lists guests too).
  const people = o.getByRole('region', { name: 'People' });
  await expect(people.getByText('Jess · guest')).toBeVisible();
  await remove.click();
  await expect(people.getByText('Jess · guest')).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  await expect(o.getByText(/Jess collects/)).toHaveCount(0);
});

test('a collector who was removed: payments to them are cancelled, and debts wait for a hand-off', async () => {
  // Kai collects the water. Marisol pledged $20 and paid him, then he was removed from the group
  // before he tapped Received: he can't open the trip, so nobody can confirm her $20.
  const kai = await joinWithInvite(cast, await createInvite(owner), { first: 'Kai', last: 'Lund' });
  const kaiId = await myId(kai.page);
  await kai.close();
  const waterId = await newPool(owner.page, tripId, {
    name: 'Water',
    mode: 'pledge',
    goalCents: 6000,
    collectorId: kaiId,
  });
  await callApi(mari.page, 'PUT', `/api/pools/${waterId}/pledge`, { cents: 2000 });
  await payApi(mari.page, { tripId, to: kaiId, cents: 2000 });
  await callApi(owner.page, 'POST', `/api/admin/members/${kaiId}/remove`);

  // It's hers to cancel: her Home card says so, and the tab counts it.
  const m = mari.page;
  await m.goto('/');
  const card = m.getByRole('region', { name: 'Money to-do' });
  await expect(card).toContainText('A payment can’t be confirmed');
  await expect(card).not.toContainText('Nothing for you to do');
  await expect(moneyTab(m)).toHaveAccessibleName('Money, 1 to do');

  // On a laptop, the card has a row for it, which opens Money.
  const laptop = await cast.add('Marisol on a laptop', {
    viewport: { width: 1280, height: 800 },
    signedInLike: mari,
  });
  const l = laptop.page;
  await l.goto('/');
  const row = l
    .getByRole('region', { name: 'Money to-do' })
    .getByRole('link', { name: /^A payment can’t be confirmed/ });
  await expect(row).toContainText('Cancel it, then pay whoever collects now');
  await row.click();
  await expect(l).toHaveURL(at('/money'));
  await expect(l.getByText('Kai can’t confirm your $20.00')).toBeVisible();
  await laptop.close();

  // The pool says why on her card, with Cancel right there and no "I did send it".
  await m.goto(`/money/pools/${waterId}`);
  await expect(m.getByText('Kai can’t take payments anymore', { exact: true })).toBeVisible();
  await expect(
    m.getByText('Kai can’t see this trip anymore, so payments wait until someone else collects.'),
  ).toBeVisible();
  const mine = m.getByRole('region', { name: 'Your pledge' });
  await expect(mine).toContainText('$20 · Kai can’t confirm your payment');
  await expect(mine.getByText('Kai can’t confirm your $20.00')).toBeVisible();
  await expect(
    mine.getByRole('button', { name: 'Cancel your $20.00 payment to Kai' }),
  ).toBeVisible();
  await expect(mine.getByRole('button', { name: 'I did send it' })).toHaveCount(0);

  // She cancels it on My to-do, where it isn't listed as waiting for anyone's confirmation.
  await m.goto('/money');
  await expect(
    m.getByText(
      /Kai can’t see this trip anymore, so nobody can confirm it\. Cancel it, then pay whoever collects now\. If you sent it, ask Kai to send it back\./,
    ),
  ).toBeVisible();
  await expect(m.getByRole('region', { name: 'Your payments' })).toHaveCount(0);
  await m.getByRole('button', { name: 'Cancel your $20.00 payment to Kai' }).click();
  await expect(m.getByText('Kai can’t confirm your $20.00')).toHaveCount(0);
  // The banner went with its button: she's told, and focus goes to the summary, not the top.
  await expect(m.getByRole('status').filter({ hasText: 'Payment cancelled' })).toHaveCount(1);
  await expect(m.getByRole('region', { name: 'Summary' })).toBeFocused();
  // Her $20 is owed again, but nobody can pay Kai: it waits for a new collector, so there's no
  // Pay button and it isn't on her to-do count.
  const owe = m.getByRole('region', { name: 'You owe' });
  await expect(owe).toContainText('Can’t take payments anymore · waiting for a new collector');
  await expect(owe.getByRole('button', { name: /^Pay Kai/ })).toHaveCount(0);
  await expect(moneyTab(m)).toHaveAccessibleName('Money');

  // Dusty organizes the trip: the pool tells him to hand off collecting, and he takes it over.
  const o = owner.page;
  await o.goto(`/money/pools/${waterId}`);
  await expect(
    o.getByText(
      'Kai can’t see this trip anymore, so nobody can pay them. Hand off collecting in Collector tools so people can settle up.',
    ),
  ).toBeVisible();
  await o.getByRole('button', { name: /^Collector tools/ }).click();
  await o.getByRole('button', { name: /^Hand off collecting/ }).click();
  const handOff = o.getByRole('dialog', { name: 'Hand off collecting' });
  // It says what happens to what's waiting for Kai, who can't confirm.
  await expect(handOff).toContainText(
    'payments still waiting for Kai can’t be confirmed: whoever sent them cancels and pays the new collector',
  );
  await expect(handOff).not.toContainText('stay with Kai to confirm');
  await handOff
    .getByRole('group', { name: 'Hand collecting to' })
    .getByRole('button', { name: /^Dusty/ })
    .click();
  await expect(handOff).toBeHidden();
  await expect(o.getByRole('region', { name: 'Pool summary' })).toContainText('You collect');
  await expect(o.getByText('Kai can’t take payments anymore', { exact: true })).toHaveCount(0);

  // So Marisol pays Dusty, who collects now.
  await m.goto('/money');
  await owe.getByRole('button', { name: 'Pay Dusty $20.00' }).click();
  const sheet = m.getByRole('dialog', { name: 'Pay Dusty' });
  await sheet.getByRole('button', { name: 'I paid $20.00' }).click();
  await expect(sheet.getByRole('status')).toContainText('Marked as paid · waiting to be confirmed');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toBeHidden();
  await expect(m.getByRole('region', { name: 'Your payments' })).toContainText(
    'waiting for Dusty to confirm',
  );
  await expect(moneyTab(m)).toHaveAccessibleName('Money');
});

test('a refund that counted while they were away can be undone once they’re back', async () => {
  // Ray is back in the group. Dusty's $30 refund counted while he was away; it never arrived.
  const o = owner.page;
  await callApi(o, 'POST', `/api/admin/members/${rayId}/restore`);
  const r = ray.page;
  await ray.approvePasskeyPrompts(true);
  await r.goto('/sign-in');
  await expect(r).toHaveURL(at('/'));
  await r.goto('/money/history');
  await r.getByRole('button', { name: 'Undo: Dusty’s $30.00 refund didn’t arrive' }).click();
  await expect(
    r.getByRole('status').filter({ hasText: 'Back to waiting for you to confirm' }),
  ).toHaveCount(1);
  await expect(
    r.getByText('Ray undid Dusty’s $30 refund that counted without being confirmed'),
  ).toBeVisible();
  // It waits to be confirmed like any refund, and he says it didn't arrive.
  await r.goto('/money');
  const confirm = r.getByRole('region', { name: 'To confirm' });
  await confirm
    .getByRole('button', { name: 'Not received: ask Dusty to check the $30.00 payment' })
    .click();
  await expect(confirm.getByRole('status')).toContainText('Asked Dusty to check');
  await ray.approvePasskeyPrompts(false);
  await ray.close();

  // Ray is removed again. Dusty did send it: nobody can confirm now, so it counts at once.
  await callApi(o, 'POST', `/api/admin/members/${rayId}/remove`);
  await o.goto('/money');
  const asked = o.getByText('Ray didn’t get your $30.00', { exact: true });
  await expect(asked).toBeVisible();
  await expect(
    o.getByText(/Ray can’t see this trip anymore, so once you say it’s sent, it counts\./),
  ).toBeVisible();
  await o.getByRole('button', { name: 'I did send it' }).click();
  await expect(
    o.getByRole('status').filter({ hasText: 'Refund sent · it counts now' }),
  ).toHaveCount(1);
  await expect(asked).toHaveCount(0);
  // The banner went with its button: focus goes to the top of the to-do, not the page's.
  await expect
    .poll(() => o.evaluate(() => document.activeElement?.getAttribute('data-focus') ?? null))
    .toBe('summary');
});

test('after a hand-off the old collector’s debt says what they collected; a collector who left', async () => {
  const nico = await joinWithInvite(cast, await createInvite(owner), {
    first: 'Nico',
    last: 'Reyes',
  });
  const nicoId = await myId(nico.page);
  await rsvp(nico.page, tripId, 'going');
  const o = owner.page;
  const m = mari.page;

  // Nico collects the shade, $20 each, due in 3 days. Dusty pays Nico for Marisol, then Nico is
  // removed before tapping Received: her share is paid, but nobody can confirm it.
  const shadeId = await newPool(o, tripId, {
    name: 'Shade',
    mode: 'even',
    goalCents: 6000,
    payBy: addDays(today, 3),
    collectorId: nicoId,
  });
  await payApi(o, {
    tripId,
    to: nicoId,
    cents: 2000,
    forUserId: mariId,
    parts: [{ poolId: shadeId, cents: 2000 }],
  });
  await nico.close();
  await callApi(o, 'POST', `/api/admin/members/${nicoId}/remove`);
  await m.goto('/money');
  const yours = m.getByRole('region', { name: 'Your payments' });
  await expect(yours).toContainText('$20.00 paid for you');
  await expect(yours).toContainText(
    'Shade · Nico can’t confirm it · Dusty cancels it and pays whoever collects now',
  );
  await expect(yours).not.toContainText('waiting for Nico to confirm');
  // Nobody can pay Nico, so nothing's due to Nico under Coming up or on Home.
  await expect(m.getByText(/^Shade due/)).toHaveCount(0);
  await m.goto('/');
  await expect(m.getByRole('region', { name: 'Money to-do' })).toBeVisible();
  await expect(m.getByText('Shade is due', { exact: false })).toHaveCount(0);

  // Water: $20 each for Dusty and Marisol. She pays Dusty, then Marisol takes over collecting:
  // Dusty owes her his share and the $20 he took in.
  const waterId = await newPool(o, tripId, {
    name: 'Drinking water',
    mode: 'even',
    goalCents: 4000,
  });
  await answer(
    o,
    await payApi(m, {
      tripId,
      to: ownerId,
      cents: 2000,
      parts: [{ poolId: waterId, cents: 2000 }],
    }),
    'confirm',
  );
  await callApi(o, 'POST', `/api/pools/${waterId}/collector`, { userId: mariId });
  await o.goto('/money');
  await expect(o.getByRole('region', { name: 'You owe' })).toContainText(
    'Drinking water · your share + $20.00 you collected',
  );
  const laptop = await cast.add('Dusty on a laptop', {
    viewport: { width: 1280, height: 800 },
    signedInLike: owner,
  });
  await laptop.page.goto('/');
  await expect(laptop.page.getByRole('region', { name: 'Money to-do' })).toContainText(
    'Drinking water $40.00 (your share + $20.00 you collected)',
  );
  await laptop.close();

  // He passes it on; she says it didn't arrive, and he says it was sent. Her Home shows one
  // alert for that payment, the newest, and dismissing it clears both.
  const passed = await payApi(o, {
    tripId,
    to: mariId,
    cents: 4000,
    parts: [{ poolId: waterId, cents: 4000 }],
  });
  await answer(m, passed, 'dispute');
  await callApi(o, 'POST', `/api/payments/${passed}/resend`);
  await m.goto('/');
  const alerts = m.getByRole('region', { name: 'Money alerts' });
  const dismiss = alerts.getByRole('button', { name: 'Dismiss: Dusty says the $40 was sent' });
  await expect(dismiss).toBeVisible();
  await expect(alerts.getByText('Dusty says they paid you $40')).toHaveCount(0);
  const read = m.waitForResponse((r) => r.url().includes('/api/notifications/read'));
  await dismiss.click();
  expect((await read).ok()).toBe(true);
  await m.reload();
  await expect(m.getByRole('region', { name: 'Money to-do' })).toBeVisible();
  await expect(m.getByText('Dusty says the $40 was sent')).toHaveCount(0);
  await expect(m.getByText('Dusty says they paid you $40')).toHaveCount(0);
});

test('“Not received” on a payment from someone who was removed cancels it, and focus stays put', async () => {
  // Lena pledged $25 toward a tarp and paid Dusty in two goes, then was removed from the group
  // before he tapped Received. She can't answer a "Not received", so each is cancelled at once.
  const lena = await joinWithInvite(cast, await createInvite(owner), {
    first: 'Lena',
    last: 'Holt',
  });
  await rsvp(lena.page, tripId, 'going');
  const o = owner.page;
  const tarpId = await newPool(o, tripId, { name: 'Tarp', mode: 'pledge', goalCents: 5000 });
  await callApi(lena.page, 'PUT', `/api/pools/${tarpId}/pledge`, { cents: 2500 });
  for (const cents of [1500, 1000]) {
    await payApi(lena.page, { tripId, to: ownerId, cents, parts: [{ poolId: tarpId, cents }] });
  }
  const lenaId = await myId(lena.page);
  await lena.close();
  await callApi(o, 'POST', `/api/admin/members/${lenaId}/remove`);

  // On My to-do: the row goes with the button that had focus, so focus goes to the summary.
  await o.goto('/money');
  const confirm = o.getByRole('region', { name: 'To confirm' });
  await confirm
    .getByRole('button', { name: 'Not received: ask Lena to check the $15.00 payment' })
    .click();
  await expect(
    o.getByRole('status').filter({ hasText: 'Cancelled · Lena can’t see this trip anymore' }),
  ).toHaveCount(1);
  await expect(confirm.getByText('$15.00')).toHaveCount(0);
  await expect
    .poll(() => o.evaluate(() => document.activeElement?.getAttribute('data-focus') ?? null))
    .toBe('summary');

  // On the pool it's the last one to confirm, so the whole panel goes: focus goes to his part.
  await o.goto(`/money/pools/${tarpId}`);
  const onPool = o.getByRole('region', { name: 'To confirm' });
  await onPool
    .getByRole('button', { name: 'Not received: ask Lena to check the $10.00 payment' })
    .click();
  await expect(
    o.getByRole('status').filter({ hasText: 'Cancelled · Lena can’t see this trip anymore' }),
  ).toHaveCount(1);
  await expect(onPool).toHaveCount(0);
  await expect
    .poll(() => o.evaluate(() => document.activeElement?.getAttribute('data-focus') ?? null))
    .toBe('head');
});
