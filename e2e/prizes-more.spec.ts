import { expect, test } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { openActions } from './support/chat';
import { chatLog, chatMessage, openChat, say, toast } from './support/chatExtras';
import { favorite, makeVideo, uploadApi } from './support/mediaExtras';
import { apiStatus, rsvp } from './support/money';
import { Cast, at, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import {
  addCategory,
  addEvidence,
  categoryView,
  closeVoting,
  nominate,
  openCategory,
  openOrganizerTools,
  openPrizes,
  prizesTab,
  prizesView,
  vote,
} from './support/prizes';
import { prizeAlerts } from './support/prizesExtras';
import { OFF_RAMP, addDays, callApi, campToday, makeTrip, myId, pick } from './support/trips';
import type { MediaItem } from '../shared/src/media';

// Prizes across the rest of the app (design/briefs/PRIZES-BUILD.md, "Other screens"): the
// alerts at the top of Prizes, Home during and after the trip, Trip setup's close time, the chat
// (nominating a quote, the lock on it, the automatic posts), Media (nominating a video, using
// photos and videos as evidence, the lock on deleting), Search, Past trip's Winners tab, the
// profile's trophies, and revealing every winner without a ceremony.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
let dusty: Person;
let mari: Person;
let sam: Person;
let ids: { dusty: string; mari: string; sam: string };
let tripId: string;
let cat: { funniest: string; photo: string; quote: string; king: string };
/** Nominees added through the API. */
let nom: { mariFunniest: string; samFunniest: string; dustyKing: string };
const today = campToday();
const year = Number(today.slice(0, 4));

test.beforeAll(async ({ browser }) => {
  // A big cast to set up (every phone onboards), slower when the suite runs files side by side.
  test.setTimeout(180_000);
  app = await startApp();
  cast = new Cast(browser, app);
  dusty = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(dusty), { first: 'Marisol', last: 'Vega' });
  sam = await joinWithInvite(cast, await createInvite(dusty), { first: 'Sam', last: 'Ortiz' });
  ids = { dusty: await myId(dusty.page), mari: await myId(mari.page), sam: await myId(sam.page) };

  // The list is made before voting opens; then the trip moves so it starts today (voting opens
  // at midnight camp time on the first day).
  tripId = await makeTrip(dusty.page, {
    name: 'Golden Hour',
    startDate: addDays(today, 10),
    endDate: addDays(today, 13),
    offRamp: OFF_RAMP,
    organizerIds: [ids.dusty],
  });
  cat = {
    funniest: await addCategory(dusty.page, tripId, {
      name: 'Funniest',
      emoji: '😂',
    }),
    photo: await addCategory(dusty.page, tripId, {
      name: 'Photo of the Trip',
      emoji: '📸',
    }),
    quote: await addCategory(dusty.page, tripId, {
      name: 'Quote of the Trip',
      emoji: '💬',
    }),
    king: await addCategory(dusty.page, tripId, {
      name: 'Drunk King',
      emoji: '👑',
      crown: true,
    }),
  };
  await callApi(dusty.page, 'PATCH', `/api/trips/${tripId}`, {
    startDate: today,
    endDate: addDays(today, 3),
  });
  for (const p of [dusty, mari, sam]) await rsvp(p.page, tripId, 'going');
  expect((await prizesView(dusty.page, tripId)).phase).toBe('voting');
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

test('a nomination alerts the nominee at the top of Prizes, and nobody else', async () => {
  nom = {
    mariFunniest: await nominate(sam.page, cat.funniest, {
      kind: 'person',
      userIds: [ids.mari],
      forText: 'the sock puppet show',
    }),
    samFunniest: await nominate(dusty.page, cat.funniest, { kind: 'person', userIds: [ids.sam] }),
    dustyKing: await nominate(sam.page, cat.king, { kind: 'person', userIds: [ids.dusty] }),
  };

  const { page } = mari;
  await page.goto('/games');
  const alerts = prizeAlerts(page);
  await expect(alerts.getByText('Sam nominated you for Funniest')).toBeVisible();
  await expect(alerts.getByText('For the sock puppet show')).toBeVisible();
  // Only the people a nominee is about hear of it.
  await expect(alerts).not.toContainText('Drunk King');
  await dusty.page.goto('/games');
  await expect(prizeAlerts(dusty.page).getByText('Sam nominated you for Drunk King')).toBeVisible();
  await expect(prizeAlerts(dusty.page)).not.toContainText('Funniest');
  await sam.page.goto('/games');
  await expect(prizeAlerts(sam.page).getByText('Dusty nominated you for Funniest')).toBeVisible();

  // Opening it marks it read: it's gone next time.
  await alerts.getByRole('link', { name: 'Open: Sam nominated you for Funniest' }).click();
  await expect(page).toHaveURL(/\/games\?trip=/);
  await expect(prizeAlerts(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Categories' })).toBeVisible();
  await expect(prizeAlerts(page)).toHaveCount(0);
  // Dismissing works too.
  await sam.page.getByRole('button', { name: 'Dismiss: Dusty nominated you for Funniest' }).click();
  await expect(prizeAlerts(sam.page)).toHaveCount(0);
  await sam.page.reload();
  await expect(sam.page.getByRole('heading', { name: 'Categories' })).toBeVisible();
  await expect(prizeAlerts(sam.page)).toHaveCount(0);
});

test('during the trip, Home’s Vote quick action counts what’s left', async () => {
  const { page } = mari;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Day 1 of 4' })).toBeVisible();
  // Two categories have nominees; Marisol hasn't voted in either.
  const tile = page.getByRole('link', { name: /^Vote · / });
  await expect(tile).toHaveAccessibleName(/^Vote · 2 left · closes \w{3} 10 PM$/);
  await expect(tile).toContainText('2 left');

  await vote(page, cat.funniest, nom.samFunniest);
  await vote(page, cat.king, 'skip');
  await page.reload();
  await expect(tile).toHaveAccessibleName(/^Vote · All done · 1 skipped · closes \w{3} 10 PM$/);
  // A new nominee somewhere new adds one to vote in.
  const message = await say(sam.page, 'Whoever packed the piñata owes us an explanation');
  await nominate(dusty.page, cat.quote, { kind: 'message', messageId: message });
  await page.reload();
  await expect(tile).toHaveAccessibleName(/^Vote · 1 left · 1 skipped · closes \w{3} 10 PM$/);
  await tile.click();
  await expect(page).toHaveURL(at('/games'));
  await expect(page.getByRole('heading', { name: 'Categories' })).toBeVisible();

  // Someone not going sees no Vote action.
  await rsvp(sam.page, tripId, 'not_going');
  await sam.page.goto('/');
  await expect(sam.page.getByRole('heading', { name: 'Day 1 of 4' })).toBeVisible();
  await expect(sam.page.getByRole('link', { name: /^Vote · / })).toHaveCount(0);

  // With Prizes open, Sam is put back down as going: he can vote right away, no reload.
  await openPrizes(sam.page);
  const cheer = sam.page.getByText('Only people going vote. You can still cheer.');
  await expect(cheer).toBeVisible();
  await expect(prizesTab(sam.page)).toHaveAccessibleName('Games');
  await rsvp(dusty.page, tripId, 'going', ids.sam);
  await expect(cheer).toHaveCount(0);
  await expect(prizesTab(sam.page)).toHaveAccessibleName('Games, vote waiting');
  await expect(sam.page.locator('.pz-progress')).toBeVisible();
});

test('Trip setup moves the close time half an hour at a time, and back to the default', async () => {
  const { page } = dusty;
  await page.goto(`/trips/${tripId}/setup`);
  const voting = page.getByRole('region', { name: 'Desert Olympics voting' });
  await expect(voting).toContainText('Opens on the start date; closes the night before the end.');
  await expect(voting.getByText(/ · 10:00 PM$/)).toBeVisible();
  await expect(voting.getByRole('button', { name: 'Back to 10 PM the night before' })).toHaveCount(
    0,
  );

  await voting.getByRole('button', { name: 'Close 30 minutes later' }).click();
  await expect(voting.getByText(/ · 10:30 PM$/)).toBeVisible();
  await voting.getByRole('button', { name: 'Close 30 minutes later' }).click();
  await expect(voting.getByText(/ · 11:00 PM$/)).toBeVisible();
  await voting.getByRole('button', { name: 'Close 30 minutes earlier' }).click();
  await expect(voting.getByText(/ · 10:30 PM$/)).toBeVisible();
  const view = await prizesView(page, tripId);
  expect(view.closeMoved).toBe(true);
  // The change log has each move.
  const log = page.getByRole('region', { name: 'Change log' });
  await expect(log.getByText(/^Voting closes: .* at 10:30 PM$/).first()).toBeVisible();

  // Prizes shows the new time too.
  await mari.page.goto('/games');
  await expect(mari.page.getByText(/^Voting closes \w{3} 10:30 PM · /)).toBeVisible();

  await voting.getByRole('button', { name: 'Back to 10 PM the night before' }).click();
  await expect(voting.getByText(/ · 10:00 PM$/)).toBeVisible();
  await expect(voting.getByRole('button', { name: 'Back to 10 PM the night before' })).toHaveCount(
    0,
  );
  expect((await prizesView(page, tripId)).closeMoved).toBe(false);
  await expect(log.getByText(/^Voting closes: .* at 10 PM$/).first()).toBeVisible();
});

test('a chat message nominated for Quote of the Trip can’t be edited or unsent', async () => {
  const text = 'The cactus is judging us and honestly it has a point';
  const id = await say(sam.page, text);

  // Before: Sam can edit and unsend it, and isn't offered a nomination for it.
  await openChat(sam.page);
  let sheet = await openActions(chatMessage(sam.page, text));
  await expect(sheet.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^Unsend/ })).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^Nominate/ })).toHaveCount(0);
  await sam.page.keyboard.press('Escape');

  // Dusty nominates it from the message's actions.
  await openChat(dusty.page);
  sheet = await openActions(chatMessage(dusty.page, text));
  // Every category takes chat messages, so it's a choice of categories.
  const nominate = sheet.getByRole('button', { name: /^Nominate for a prize/ });
  await expect(nominate).toContainText('Sends it to Games');
  await nominate.click();
  const target = dusty.page.getByRole('dialog', { name: 'Nominate for a prize' });
  await target
    .getByRole('group', { name: 'Categories' })
    .getByRole('button', { name: /^Quote of the Trip/ })
    .click();
  await expect(toast(dusty.page, 'Nominated for Quote of the Trip')).toBeVisible();
  await expect(target).toHaveCount(0);
  const quote = await categoryView(dusty.page, cat.quote);
  const nominee = quote.nominees.find((n) => n.message?.id === id);
  expect(nominee?.message?.text).toBe(text);
  expect(nominee?.people.map((p) => p.id)).toEqual([ids.sam]);

  // Already nominated there: that category is marked, the others are still offered.
  sheet = await openActions(chatMessage(dusty.page, text));
  await sheet.getByRole('button', { name: /^Nominate for a prize/ }).click();
  await expect(
    target
      .getByRole('group', { name: 'Categories' })
      .getByRole('button', { name: /^Quote of the Trip/ }),
  ).toBeDisabled();
  await expect(target.getByText('Already nominated there')).toBeVisible();
  await dusty.page.keyboard.press('Escape');
  await expect(target).toHaveCount(0);

  // Sam's message is locked now: no Edit or Unsend, and the API refuses both.
  await sam.page.reload();
  await expect(chatLog(sam.page)).toBeVisible();
  sheet = await openActions(chatMessage(sam.page, text));
  await expect(sheet.getByRole('button', { name: 'Reply', exact: true })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: /^Unsend/ })).toHaveCount(0);
  await sam.page.keyboard.press('Escape');
  expect(
    await apiStatus(sam.page, 'PATCH', `/api/chat/messages/${id}`, { text: 'never mind' }),
  ).toBe(409);
  expect(await apiStatus(sam.page, 'DELETE', `/api/chat/messages/${id}`)).toBe(409);
  await openChat(mari.page);
  await expect(chatMessage(mari.page, text)).toBeVisible();
});

test('a nominated quote keeps its spoiler hidden and drops the chat’s formatting marks', async () => {
  const spoiler = await say(mari.page, 'Who ate the cake? ||it was Sam|| *obviously*');
  await nominate(dusty.page, cat.quote, { kind: 'message', messageId: spoiler });
  await openCategory(sam.page, cat.quote, 'Quote of the Trip');
  await expect(sam.page.getByText('“Who ate the cake? ▒▒▒ obviously”')).toBeVisible();
  await expect(sam.page.getByText(/it was Sam|\|\||\*obviously/)).toHaveCount(0);
});

test('Media: nominate someone else’s video, use it as evidence, and it can’t be deleted', async () => {
  test.setTimeout(120_000);
  const theirs = await uploadApi(mari.page, tripId, makeVideo('dust-devil.mp4', { seconds: 1 }), {
    caption: 'Dust devil at dusk',
  });

  // Dusty sees "Nominate for a prize" under Marisol's video (every category takes photos).
  const { page } = dusty;
  await page.goto(`/media/item/${theirs.id}`);
  const nominate = page.getByRole('button', { name: 'Nominate for a prize' });
  await nominate.click();
  const sheet = page.getByRole('dialog', { name: 'Nominate for a prize' });
  await sheet.getByRole('button', { name: /^Photo of the Trip/ }).click();
  await expect(toast(page, 'Nominated for Photo of the Trip')).toBeVisible();
  // Still offered for the other categories.
  await expect(nominate).toBeVisible();
  const photo = await categoryView(page, cat.photo);
  expect(photo.nominees.map((n) => n.media?.id)).toEqual([theirs.id]);

  // Marisol uploaded it: no Nominate on her own video, but she can use it as evidence for a
  // nominee she isn't part of (Dusty, for Drunk King).
  await mari.page.goto(`/media/item/${theirs.id}`);
  const evidence = mari.page.getByRole('button', { name: 'Use as prize evidence' });
  await expect(evidence).toBeVisible();
  await expect(mari.page.getByRole('button', { name: /^Nominate for/ })).toHaveCount(0);
  await evidence.click();
  const use = mari.page.getByRole('dialog', { name: 'Use as prize evidence' });
  await expect(use).toContainText('This photo or video, as evidence for a nominee.');
  // Not offered: nominees she's part of (herself in Funniest, and the video itself).
  await expect(use.getByRole('button', { name: /^Photo of the Trip/ })).toHaveCount(0);
  await use.getByRole('button', { name: /^Funniest/ }).click();
  const funniest = use.getByRole('group', { name: 'Nominees in Funniest' });
  await expect(funniest.getByRole('button')).toHaveCount(1);
  await expect(funniest.getByRole('button', { name: /^Sam/ })).toBeVisible();
  await use.getByRole('button', { name: 'Change category' }).click();
  await use.getByRole('button', { name: /^Drunk King/ }).click();
  await use
    .getByRole('group', { name: 'Nominees in Drunk King' })
    .getByRole('button', { name: /^Dusty/ })
    .click();
  await expect(toast(mari.page, 'Added as evidence for Dusty')).toBeVisible();
  const kingView = await categoryView(mari.page, cat.king);
  const dustyNominee = kingView.nominees.find((n) => n.id === nom.dustyKing)!;
  expect(dustyNominee.evidence.map((e) => e.media?.id)).toEqual([theirs.id]);

  // It's in use now, so it can't be deleted.
  await mari.page.reload();
  await mari.page.getByRole('button', { name: 'More options' }).click();
  const menu = mari.page.getByRole('group', { name: 'More options' });
  // Marisol isn't an admin: no Recently deleted for her, so it's a plain Delete.
  const del = menu.getByRole('button', { name: /^Delete/ });
  await expect(del).toBeDisabled();
  await expect(del).toContainText('Nominated for a prize · remove it there before deleting');
  await mari.page.keyboard.press('Escape');
  expect(await apiStatus(mari.page, 'DELETE', `/api/media/items/${theirs.id}`)).toBe(409);
  expect(
    (await callApi<MediaItem>(mari.page, 'GET', `/api/media/items/${theirs.id}`)).inUse,
  ).toEqual(expect.arrayContaining(['Prize nominee', 'Prize evidence']));
});

test('select mode uses several videos as evidence at once', async () => {
  test.setTimeout(120_000);
  const { page } = dusty;
  const mine: string[] = [];
  // The campfire goes up between the other two, so wherever the grid starts, the first one
  // picked later is already evidence.
  let campfire = '';
  for (const [name, caption, color] of [
    ['ridge.mp4', 'Ridge walk', 'navy'],
    ['campfire.mp4', 'Campfire', 'maroon'],
    ['stars.mp4', 'Night sky', 'black'],
  ] as const) {
    const id = (await uploadApi(page, tripId, makeVideo(name, { seconds: 1, color }), { caption }))
      .id;
    if (name === 'campfire.mp4') campfire = id;
    else mine.push(id);
  }
  await page.goto(`/media?trip=${tripId}`);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('button', { name: /^Video\b.*: Ridge walk.*, not selected$/ }).click();
  await page.getByRole('button', { name: /^Video\b.*: Night sky.*, not selected$/ }).click();
  const bar = page.getByRole('toolbar', { name: 'Download selected photos and videos' });
  await expect(bar).toContainText('2 selected');
  await bar.getByRole('button', { name: 'Use as prize evidence' }).click();
  const sheet = page.getByRole('dialog', { name: 'Use as prize evidence' });
  await expect(sheet).toContainText('2 photos and videos, as evidence for one nominee.');
  // Dusty is the Drunk King nominee, so that category isn't offered.
  await expect(sheet.getByRole('button', { name: /^Drunk King/ })).toHaveCount(0);
  await sheet.getByRole('button', { name: /^Funniest/ }).click();
  await sheet
    .getByRole('group', { name: 'Nominees in Funniest' })
    .getByRole('button', { name: /^Marisol/ })
    .click();
  await expect(toast(page, 'Added as evidence for Marisol')).toBeVisible();
  // Select mode ends.
  await expect(bar).toHaveCount(0);

  const funniest = await categoryView(page, cat.funniest);
  const mariNominee = funniest.nominees.find((n) => n.id === nom.mariFunniest)!;
  expect(mariNominee.evidence.map((e) => e.media?.id).sort()).toEqual([...mine].sort());
  for (const id of mine) {
    expect((await callApi<MediaItem>(page, 'GET', `/api/media/items/${id}`)).inUse).toEqual([
      'Prize evidence',
    ]);
  }

  // Both again: every one is already Marisol's evidence, so she's greyed out.
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('button', { name: /^Video\b.*: Ridge walk.*, not selected$/ }).click();
  await page.getByRole('button', { name: /^Video\b.*: Night sky.*, not selected$/ }).click();
  await bar.getByRole('button', { name: 'Use as prize evidence' }).click();
  await sheet.getByRole('button', { name: /^Funniest/ }).click();
  const marisol = sheet
    .getByRole('group', { name: 'Nominees in Funniest' })
    .getByRole('button', { name: /^Marisol/ });
  await expect(marisol).toBeDisabled();
  await expect(marisol).toContainText('Already evidence here');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  // With the campfire too, she takes the new one (the other two are skipped).
  await page.getByRole('button', { name: /^Video\b.*: Campfire.*, not selected$/ }).click();
  await expect(bar).toContainText('3 selected');
  await bar.getByRole('button', { name: 'Use as prize evidence' }).click();
  await expect(sheet).toContainText('3 photos and videos, as evidence for one nominee.');
  await sheet.getByRole('button', { name: /^Funniest/ }).click();
  await expect(marisol).toBeEnabled();
  await expect(marisol).not.toContainText('Already evidence here');
  await marisol.click();
  await expect(toast(page, 'Added as evidence for Marisol')).toBeVisible();
  await expect(bar).toHaveCount(0);
  const after = (await categoryView(page, cat.funniest)).nominees.find(
    (n) => n.id === nom.mariFunniest,
  )!;
  expect(after.evidence.map((e) => e.media?.id).sort()).toEqual([...mine, campfire].sort());
});

test('Search finds a prize reason and opens its category', async () => {
  await addEvidence(sam.page, nom.dustyKing, {
    reason: 'Built the hot tub out of a stock tank at 2 AM',
  });
  const { page } = mari;
  await page.goto('/search?q=stock%20tank');
  const hit = page.getByRole('link', { name: /hot tub out of a stock tank/ });
  await expect(hit).toBeVisible();
  await expect(hit).toContainText('Drunk King');
  await hit.click();
  await expect(page).toHaveURL(new RegExp(`/games/c/${cat.king}`));
  await expect(page.getByText('Built the hot tub out of a stock tank at 2 AM')).toBeVisible();
});

test('an organizer reveals every winner without a ceremony', async () => {
  test.setTimeout(120_000);
  // The rest of the ballots.
  const photo = (await categoryView(dusty.page, cat.photo)).nominees[0]!.id;
  const quote = (await categoryView(dusty.page, cat.quote)).nominees;
  const samQuote = quote.find((n) => n.people[0]?.id === ids.sam)!.id;
  await vote(dusty.page, cat.funniest, nom.mariFunniest);
  await vote(sam.page, cat.funniest, nom.mariFunniest);
  await vote(dusty.page, cat.photo, photo);
  await vote(sam.page, cat.photo, photo);
  await vote(dusty.page, cat.quote, samQuote);
  await vote(mari.page, cat.quote, samQuote);
  await vote(mari.page, cat.king, nom.dustyKing);
  await vote(sam.page, cat.king, nom.dustyKing);

  // Dusty waits on the follow-along screen, and presenter mode is up on the projector, as voting
  // closes on the clock: Start ceremony turns up on both by itself, with no reload or focus
  // change (both screens sit outside the tab bar). Both open while voting is still open; the
  // close is set only once they show it.
  const { page } = dusty;
  const present = await page.context().newPage();
  await page.goto(`/games/live?trip=${tripId}`);
  await present.goto(`/games/present?trip=${tripId}`);
  await expect(
    page.getByText(
      'An organizer starts it once voting closes. You’ll get an alert, then follow along here.',
    ),
  ).toBeVisible();
  await expect(present.getByRole('heading', { name: 'The ceremony starts soon' })).toBeVisible();
  await expect(present.getByRole('button', { name: 'Start ceremony' })).toHaveCount(0);
  await closeVoting(page, tripId, Date.now() + 8_000);
  for (const p of [page, present]) {
    await expect(p.getByRole('button', { name: 'Start ceremony' })).toBeVisible({
      timeout: 30_000,
    });
  }
  await present.close();

  await page.goto('/games');
  await expect(page.getByText(/^Voting closed /)).toBeVisible();
  // Secret until revealed.
  expect((await prizesView(mari.page, tripId)).results).toBeNull();
  const tools = await openOrganizerTools(page);
  await tools.getByRole('button', { name: /^Reveal all results/ }).click();
  const confirm = page.getByRole('dialog', { name: 'Reveal all results?' });
  await expect(confirm).toContainText('Skip the ceremony and show every winner now?');
  await confirm.getByRole('button', { name: 'Reveal every winner' }).click();
  await expect(toast(page, 'Every winner is revealed')).toBeVisible();
  const winners = page.getByRole('region', { name: `${year} winners` });
  await expect(winners.getByRole('link', { name: /^Funniest/ })).toContainText('Marisol');
  await expect(winners.getByRole('link', { name: /Drunk King/ })).toContainText('Dusty');
  await expect(winners.getByRole('link', { name: /Quote of the Trip/ })).toContainText('Sam');

  const view = await prizesView(mari.page, tripId);
  expect(view.phase).toBe('done');
  expect(view.ceremony.status).toBe('done');
  expect(
    Object.fromEntries(view.results!.map((r) => [r.name, r.winners.map((w) => w.name)])),
  ).toEqual({
    Funniest: ['Marisol'],
    'Photo of the Trip': ['Marisol'],
    'Quote of the Trip': ['Sam'],
    'Drunk King': ['Dusty'],
  });

  // The automatic posts are system rows that open Prizes.
  await openChat(mari.page);
  const done = chatLog(mari.page).getByRole('link', {
    name: `The ${year} winners are in: 4 awards in the Hall of Fame`,
  });
  await expect(done).toBeVisible();
  await expect(
    chatLog(mari.page).getByRole('article').filter({ hasText: 'winners are in' }),
  ).toHaveCount(0);
  await done.click();
  await expect(mari.page).toHaveURL(new RegExp(`/games\\?trip=${tripId}$`));
  // …and the winners hear about it at the top of Prizes.
  await expect(prizeAlerts(mari.page).getByText(`You won Funniest ${year}!`)).toBeVisible();
  await expect(
    prizeAlerts(mari.page).getByText(`You won Photo of the Trip ${year}!`),
  ).toBeVisible();

  // The crown: Dusty reigns as Drunk King, next to the name in the chat.
  await say(dusty.page, 'Thank you, thank you');
  await openChat(mari.page);
  await expect(
    chatMessage(mari.page, 'Thank you, thank you').getByRole('img', {
      name: `Drunk King ${year}`,
    }),
  ).toBeVisible();
});

test('after the trip: Home’s winners strip, Past trip’s Winners tab, and trophies', async () => {
  await callApi(dusty.page, 'PATCH', `/api/trips/${tripId}`, {
    startDate: addDays(today, -5),
    endDate: addDays(today, -2),
  });
  const tripYear = addDays(today, -5).slice(0, 4);
  // Marisol's video won Photo of the Trip; two favorites put it in Best of, where it wears it.
  const winner = (await categoryView(dusty.page, cat.photo)).nominees[0]!.media!.id;
  for (const p of [dusty, sam]) await favorite(p.page, winner);
  const { page } = mari;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'That’s a wrap' })).toBeVisible();
  const homeBest = page.getByRole('region', { name: `Best of ${tripYear}` });
  const homeWinner = homeBest.getByRole('link', {
    name: /Dust devil at dusk, by Marisol\. Photo of the Trip, 2 favorites$/,
  });
  await expect(homeWinner).toContainText('Photo of the Trip');
  await expect(homeBest.getByText('Photo of the Trip')).toHaveCount(1);
  const strip = page.getByRole('region', { name: `${year} winners` });
  await expect(strip).toContainText(/Ceremony \w{3}, \w{3} \d+ · ballots revealed/);
  await expect(strip.getByRole('link', { name: /^Funniest: Marisol/ })).toBeVisible();
  await expect(strip.getByRole('link', { name: /^Drunk King: Dusty/ })).toBeVisible();
  await strip.getByRole('link', { name: /^Funniest: Marisol/ }).click();
  await expect(page).toHaveURL(at('/games/hall'));
  await expect(page.getByRole('heading', { name: 'Hall of Fame' })).toBeVisible();
  await expect(page.getByText('Golden Hour').first()).toBeVisible();
  await page.goBack();
  await strip.getByRole('link', { name: 'Hall of Fame' }).click();
  await expect(page).toHaveURL(at('/games/hall'));

  // Past trip: Best of marks the winner too, then the Winners tab.
  await page.goto(`/trips/${tripId}`);
  await expect(
    page.getByRole('region', { name: `Best of ${tripYear}` }).getByRole('link', {
      name: new RegExp(
        `Dust devil at dusk, by Marisol\\. Photo of the Trip ${tripYear}, 2 favorites$`,
      ),
    }),
  ).toContainText('Photo of the Trip');
  await expect(page.getByLabel('Trip in numbers')).toContainText(/awards\s*4/);
  await pick(page, 'Trip details', 'Winners');
  const tab = page.getByRole('region', { name: '4 awards' });
  await expect(tab.getByRole('link', { name: /Photo of the Trip/ })).toContainText('Marisol');
  await tab.getByRole('link', { name: 'Hall of Fame' }).click();
  await expect(page).toHaveURL(at('/games/hall'));

  // Profiles: trophies, the crown and votes cast.
  await page.goto(`/people/${ids.mari}`);
  const trophies = page.getByRole('group', { name: 'Trophy case' });
  await expect(
    trophies.getByRole('link', { name: `Trophy: Funniest ${year}, Golden Hour.` }),
  ).toBeVisible();
  await expect(
    trophies.getByRole('link', { name: `Trophy: Photo of the Trip ${year}, Golden Hour.` }),
  ).toBeVisible();
  // Funniest (Sam), Quote of the Trip (Sam) and Drunk King (Dusty; the skip doesn't count).
  await expect(
    page
      .locator('dl > div')
      .filter({ has: page.getByText('votes cast', { exact: true }) })
      .locator('dd'),
  ).toHaveText('3');
  await page.goto(`/people/${ids.dusty}`);
  await expect(page.getByText(`Drunk King ${year}`, { exact: true })).toBeVisible();
  await expect(page.getByText('Reigning until the next ceremony')).toBeVisible();
  const kingTrophy = page
    .getByRole('group', { name: 'Trophy case' })
    .getByRole('link', { name: new RegExp(`^Trophy: Drunk King ${year}, Golden Hour\\.`) });
  await expect(kingTrophy).toContainText('Reigning');
  await kingTrophy.click();
  await expect(page).toHaveURL(at('/games/hall'));
  // Sam: one trophy, and no trophies for nobody.
  await page.goto(`/people/${ids.sam}`);
  await expect(page.getByRole('group', { name: 'Trophy case' }).getByRole('link')).toHaveCount(1);
});
