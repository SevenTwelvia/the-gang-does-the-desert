import { expect, test, type Page } from '@playwright/test';
import { CODE_ALPHABET } from '../shared/src/text';
import { startApp, type TestApp } from './support/app';
import { message, openChatAtLatest, postApi } from './support/chat';
import { apiStatus, guestInvite } from './support/money';
import { Cast, at, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import {
  categoryIds,
  categoryView,
  ceremonyView,
  closeVoting,
  leaks,
  nominate,
  nomineeRadio,
  openCategory,
  openOrganizerTools,
  openPrizes,
  prizesTab,
  prizesView,
  recordPrizeAnswers,
  revealAll,
  uploadPhoto,
  vote,
} from './support/prizes';
import { addDays, callApi, campToday, makeTrip, myId, pick } from './support/trips';

// The Desert Olympics through one trip, with several people's phones at once: the organizers
// (Dusty, the owner, and Marisol) set the list up before voting, Sandy suggests a category and
// Marisol +1s it; from the trip's first day everyone going nominates, adds evidence and votes
// (Jess is a guest; Ray, a member, isn't going and only watches); then the ceremony on the
// phones, presenter mode and a TV; and after it the Hall of Fame and the crown, into the next
// trip. Votes stay secret until the ceremony reveals them: the tests read the JSON too.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
let dusty: Person;
let mari: Person;
let sandy: Person;
let ray: Person;
let jess: Person;
let presenter: Person;
let tv: Person;
const ids: Record<string, string> = {};
let tripId: string;
let cats: Record<string, string> = {};
const today = campToday();
const year = Number(today.slice(0, 4));

const CHEF = 'Camp Chef';
const KING = 'Drunk King';
const QUOTE = 'Quote of the Trip';
const PHOTO = 'Photo of the Trip';
const TENT = 'Worst Tent Setup';
const QUOTE_TEXT = 'I’m not lost, the desert moved';
const CAPTION = 'Sunset over the playa';

test.beforeAll(async ({ browser }) => {
  // A big cast to set up (every phone onboards), slower when the suite runs files side by side.
  test.setTimeout(180_000);
  app = await startApp();
  cast = new Cast(browser, app);
  dusty = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(dusty), { first: 'Marisol', last: 'Vega' });
  sandy = await joinWithInvite(cast, await createInvite(dusty), { first: 'Sandy', last: 'Reyes' });
  ray = await joinWithInvite(cast, await createInvite(dusty), { first: 'Ray', last: 'Okafor' });
  for (const [name, p] of Object.entries({ dusty, mari, sandy, ray }))
    ids[name] = await myId(p.page);
  // The trip starts tomorrow: before voting, while the list can change.
  tripId = await makeTrip(dusty.page, {
    name: 'Golden Hour',
    startDate: addDays(today, 1),
    endDate: addDays(today, 2),
    organizerIds: [ids.dusty!, ids.mari!],
  });
  jess = await joinWithInvite(cast, await guestInvite(dusty.page, tripId), {
    first: 'Jess',
    last: 'Park',
  });
  ids.jess = await myId(jess.page);
  for (const p of [dusty, mari, sandy, jess]) {
    await callApi(p.page, 'PUT', `/api/trips/${tripId}/rsvp`, { status: 'going' });
  }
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

/** A toast's words (toasts are said in a status region too). */
function toast(page: Page, text: string | RegExp) {
  return page.getByRole('status').filter({ hasText: text });
}

/** A category's row on the ballot (Prize alerts above it can name it too). */
function ballotRow(page: Page, name: string) {
  return page.locator('a.pz-row').filter({ hasText: name }).first();
}

/** Adds a category on the open Categories screen through its sheet. */
async function addCategoryUi(
  page: Page,
  c: { name: string; emoji: string; description?: string; kinds?: string; crown?: boolean },
) {
  const fold = await openOrganizerTools(page);
  await fold.getByRole('button', { name: /^Add a category/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Add a category' });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel('Emoji', { exact: true }).fill(c.emoji);
  await sheet.getByLabel('Name', { exact: true }).fill(c.name);
  if (c.description) await sheet.getByLabel(/^Description/).fill(c.description);
  if (c.kinds) await pick(page, 'Nominees', c.kinds);
  if (c.crown) await sheet.getByRole('switch', { name: /^Crown/ }).check();
  await sheet.getByRole('button', { name: 'Add category' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(toast(page, `Added ${c.name}`)).toBeAttached();
}

/** The category names on the list, in order. */
function listNames(page: Page) {
  return page
    .getByRole('region', { name: /categories$/ })
    .locator('.pz-row-title > span:first-child');
}

test('before voting: organizers make the list, members suggest and +1, then it’s final', async () => {
  // An empty list: organizers add categories, everyone else waits.
  await openPrizes(sandy.page, tripId);
  await expect(sandy.page.getByText('No categories yet. Organizers set them up.')).toBeVisible();

  const { page } = dusty;
  await openPrizes(page, tripId);
  await expect(page.getByText('Plenty of time to start a rivalry.')).toBeVisible();
  await addCategoryUi(page, {
    name: CHEF,
    emoji: '🍳',
    description: 'Fed the camp, one way or another.',
    kinds: 'People',
  });
  await addCategoryUi(page, { name: KING, emoji: '👑', crown: true });
  await addCategoryUi(page, { name: PHOTO, emoji: '📸', kinds: 'Photos' });
  await addCategoryUi(page, { name: QUOTE, emoji: '💬', kinds: 'Quotes' });
  await expect(listNames(page)).toHaveText([CHEF, KING, PHOTO, QUOTE]);
  await expect(page.getByText('Nominees are photos and videos.')).toBeVisible();
  await expect(page.getByText('Nominees are chat messages.')).toBeVisible();
  await expect(page.locator('.pz-tag-crown')).toHaveCount(1);

  // The ceremony order: the quote goes before the photo.
  await page.getByRole('button', { name: `Move ${QUOTE} up` }).click();
  await expect(listNames(page)).toHaveText([CHEF, KING, QUOTE, PHOTO]);
  await expect(page.getByRole('button', { name: `Move ${CHEF} up` })).toBeDisabled();

  // Sandy suggests one; Marisol +1s it; Sandy can't +1 her own.
  await sandy.page.reload();
  await expect(listNames(sandy.page)).toHaveText([CHEF, KING, QUOTE, PHOTO]);
  await expect(sandy.page.getByRole('button', { name: `Edit ${CHEF}` })).toHaveCount(0);
  await sandy.page.getByRole('button', { name: 'Suggest a category' }).click();
  const suggest = sandy.page.getByRole('dialog', { name: 'Suggest a category' });
  // The emoji comes from the picker (desktop keyboards have none); no custom emoji there.
  await suggest.getByRole('button', { name: 'Choose an emoji' }).click();
  const picker = sandy.page.getByRole('dialog', { name: 'Category emoji' });
  await expect(picker.getByRole('heading', { name: 'Ours' })).toHaveCount(0);
  await picker.getByRole('searchbox', { name: 'Search emoji' }).fill('tent');
  await picker.getByRole('button', { name: 'tent', exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(suggest.getByLabel('Emoji', { exact: true })).toHaveValue('⛺');
  await suggest.getByLabel('Name', { exact: true }).fill(TENT);
  await suggest.getByLabel(/^Description/).fill('Collapsed before sunset.');
  await suggest.getByRole('button', { name: 'Suggest', exact: true }).click();
  await expect(suggest).toHaveCount(0);
  await expect(toast(sandy.page, 'Suggested. Now rally some +1s.')).toBeAttached();
  await expect(sandy.page.getByRole('button', { name: `+1 ${TENT}, 0 so far` })).toBeDisabled();

  await openPrizes(mari.page, tripId);
  const plus = mari.page.getByRole('button', { name: new RegExp(`^\\+1 ${TENT}`) });
  await expect(plus).toHaveAttribute('aria-pressed', 'false');
  await plus.click();
  await expect(mari.page.getByRole('button', { name: `+1 ${TENT}, 1 so far` })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // Everyone else's list follows live.
  await expect(sandy.page.getByRole('button', { name: `+1 ${TENT}, 1 so far` })).toBeVisible();

  // Dusty adds the suggestion to the list, as a loser award.
  await expect(page.getByText(`· by Sandy`)).toBeVisible();
  await page.getByRole('button', { name: `Add ${TENT} to the list` }).click();
  const sheet = page.getByRole('dialog', { name: 'Add a category' });
  await expect(sheet.getByText('Suggested by Sandy')).toBeVisible();
  await expect(sheet.getByLabel('Name', { exact: true })).toHaveValue(TENT);
  await sheet.getByRole('switch', { name: /^Loser award/ }).check();
  await sheet.getByRole('button', { name: 'Add category' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(listNames(page)).toHaveText([CHEF, KING, QUOTE, PHOTO, TENT]);
  await expect(page.getByText('Loser award', { exact: true })).toHaveCount(1);
  await expect(page.getByText('No suggestions yet. Got a category in mind?')).toBeVisible();

  // Finalized: suggestions close. The organizer tools are open with a list in place.
  const fold = page.getByRole('region', { name: 'Organizer tools' });
  await fold.getByRole('button', { name: /^Finalize list/ }).click();
  await expect(toast(page, 'List finalized')).toBeAttached();
  await expect(fold.getByRole('button', { name: /^Reopen suggestions/ })).toBeVisible();
  await expect(sandy.page.getByText('Closed: the list is final')).toBeVisible();
  await expect(sandy.page.getByRole('button', { name: 'Suggest a category' })).toHaveCount(0);
});

test('the list locks when voting opens on the trip’s first day', async () => {
  // The organizers move the trip to start today: voting is open.
  await callApi(dusty.page, 'PATCH', `/api/trips/${tripId}`, { startDate: today });
  cats = await categoryIds(dusty.page, tripId);
  expect((await prizesView(dusty.page, tripId)).phase).toBe('voting');

  const { page } = dusty;
  await openPrizes(page, tripId);
  await expect(page.getByText('No pressure. Some pressure.')).toBeVisible();
  const fold = await openOrganizerTools(page);
  await fold.getByRole('link', { name: /^Category list/ }).click();
  await expect(page).toHaveURL(at('/prizes/categories'));
  await expect(page.getByText(/^Locked .+, when voting opened$/)).toBeVisible();
  await expect(listNames(page)).toHaveText([CHEF, KING, QUOTE, PHOTO, TENT]);
  await expect(page.getByRole('button', { name: `Edit ${CHEF}` })).toHaveCount(0);
  await expect(page.getByRole('button', { name: `Move ${KING} up` })).toHaveCount(0);
  expect(
    await apiStatus(page, 'POST', '/api/prizes/categories', {
      tripId,
      name: 'Too Late',
      emoji: '⏰',
    }),
  ).toBe(409);
  expect(
    await apiStatus(page, 'PATCH', `/api/prizes/categories/${cats[CHEF]}`, { name: 'X' }),
  ).toBe(409);
});

test('nominees of every kind, through the sheet, with the self rules', async () => {
  // Sandy's photo is in Media; Sandy says something quotable in the chat.
  await uploadPhoto(sandy.page, tripId, { caption: CAPTION });
  await postApi(sandy.page, QUOTE_TEXT);
  await postApi(mari.page, 'Sandy fell asleep in the hammock holding a taco');

  // Marisol nominates a person: herself shows, but can't be picked.
  let page = mari.page;
  await openCategory(page, cats[CHEF]!, CHEF);
  await page.getByRole('button', { name: /^Add a nominee/ }).click();
  let sheet = page.getByRole('dialog', { name: 'Add a nominee' });
  await expect(sheet.getByRole('radiogroup', { name: 'What kind of nominee' })).toBeVisible();
  await expect(sheet.getByRole('radio', { name: 'Person' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  // Only the kinds a "People" category takes.
  await expect(sheet.getByRole('radio', { name: 'Photo or video' })).toHaveCount(0);
  const me = sheet.getByRole('radio', { name: /that’s you/ });
  await expect(me).toHaveText(/Marisol \(you\)/);
  await expect(me).toHaveAttribute('aria-disabled', 'true');
  await expect(me).toHaveAccessibleName('Marisol, that’s you. You can’t nominate yourself.');
  await expect(sheet.getByText('You can’t nominate yourself, or a team you’re on.')).toBeVisible();
  // Each radio group is one tab stop; the arrow keys, Home and End move and pick (the "you"
  // chip is skipped).
  const kinds = sheet.getByRole('radiogroup', { name: 'What kind of nominee' }).getByRole('radio');
  await expect(kinds.first()).toHaveAttribute('tabindex', '0');
  await expect(kinds.nth(1)).toHaveAttribute('tabindex', '-1');
  await kinds.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(kinds.nth(1)).toBeFocused();
  await expect(kinds.nth(1)).toHaveAttribute('aria-checked', 'true');
  await expect(kinds.nth(1)).toHaveAttribute('tabindex', '0');
  await page.keyboard.press('ArrowLeft');
  await expect(kinds.first()).toBeFocused();
  await expect(kinds.first()).toHaveAttribute('aria-checked', 'true');
  const people = sheet.getByRole('radiogroup', { name: /^Who\?/ }).getByRole('radio');
  const count = await people.count();
  await expect(people.nth(count - 1)).toHaveAccessibleName(/that’s you/);
  await expect(people.first()).toHaveAttribute('tabindex', '0');
  await expect(people.nth(1)).toHaveAttribute('tabindex', '-1');
  await people.first().focus();
  await page.keyboard.press('End');
  await expect(people.nth(count - 2)).toBeFocused();
  await expect(people.nth(count - 2)).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(people.first()).toBeFocused();
  await expect(people.first()).toHaveAttribute('aria-checked', 'true');
  await expect(people.nth(count - 2)).toHaveAttribute('tabindex', '-1');
  // People going only: Ray isn't, Jess (a guest) is.
  await expect(sheet.getByRole('radio', { name: 'Jess' })).toBeVisible();
  await expect(sheet.getByRole('radio', { name: 'Ray' })).toHaveCount(0);
  await sheet.getByRole('radio', { name: 'Sandy' }).click();
  await sheet.getByLabel('For').fill('the taco bar');
  await sheet.getByLabel('Why? Add a reason').fill('Tacos at midnight, for everyone.');
  await sheet.getByRole('button', { name: 'Add nominee' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(toast(page, 'Added. It’s on the ballot now.')).toBeAttached();
  await expect(nomineeRadio(page, /^Sandy/)).toBeVisible();
  await expect(page.getByRole('list', { name: 'Evidence for Sandy' })).toContainText(
    '“Tacos at midnight, for everyone.”',
  );

  // Sandy nominates a team; a team she's on would be refused, and so is herself.
  page = sandy.page;
  await openCategory(page, cats[CHEF]!, CHEF);
  await page.getByRole('button', { name: /^Add a nominee/ }).click();
  sheet = page.getByRole('dialog', { name: 'Add a nominee' });
  await sheet.getByRole('radio', { name: 'Team' }).click();
  await expect(sheet.getByRole('button', { name: /that’s you/ })).toHaveAccessibleName(
    'Sandy, that’s you. You can’t nominate a team you’re on.',
  );
  await sheet.getByRole('button', { name: 'Dusty' }).click();
  await sheet.getByRole('button', { name: 'Add nominee' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Pick 2 or more for a team.');
  await sheet.getByRole('button', { name: 'Marisol' }).click();
  await expect(sheet.getByRole('button', { name: 'Marisol' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await sheet.getByLabel('For').fill('the hammock tower');
  await sheet.getByRole('button', { name: 'Add nominee' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(nomineeRadio(page, /^Dusty \+ Marisol/)).toBeEnabled();
  // Sandy can't vote for herself.
  const self = nomineeRadio(page, /That’s you/);
  await expect(self).toBeDisabled();
  await expect(self).toHaveAccessibleName(
    'Sandy, the taco bar. That’s you, so you can’t vote for yourself.',
  );

  // The same nominee twice is refused.
  page = dusty.page;
  await openCategory(page, cats[CHEF]!, CHEF);
  // Dusty is on the team: it shows, but can't be voted for (the mockup's words).
  const team = nomineeRadio(page, /hammock tower/);
  await expect(team).toBeDisabled();
  await expect(team).toHaveAccessibleName(
    'Dusty + Marisol, the hammock tower. You’re on this team, so you can’t vote for it.',
  );
  await expect(
    page.getByText('You’re on this team, so you can’t vote for it. Added by Sandy.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add evidence for Dusty + Marisol' })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: /^Add a nominee/ }).click();
  sheet = page.getByRole('dialog', { name: 'Add a nominee' });
  await sheet.getByRole('radio', { name: 'Sandy' }).click();
  await sheet.getByRole('button', { name: 'Add nominee' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Already nominated: add evidence instead.');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toHaveCount(0);

  // A photo from Media: only others' photos are listed (Sandy's, for Dusty).
  await openCategory(page, cats[PHOTO]!, PHOTO);
  await expect(page.getByText('Nominees are photos and videos.')).toBeVisible();
  await page.getByRole('button', { name: /^Add a nominee/ }).click();
  sheet = page.getByRole('dialog', { name: 'Add a nominee' });
  // One kind only: no kind picker.
  await expect(sheet.getByRole('radiogroup', { name: 'What kind of nominee' })).toHaveCount(0);
  const photos = sheet.getByRole('radiogroup', { name: 'Pick from this trip’s Media' });
  await photos.getByRole('radio', { name: `${CAPTION}, by Sandy` }).click();
  await expect(sheet.getByText(`Selected: ${CAPTION} · Sandy`)).toBeVisible();
  await sheet.getByRole('button', { name: 'Add nominee' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('link', { name: new RegExp(CAPTION) }).first()).toBeVisible();

  // A chat message: Marisol nominates Sandy's quote (her own messages aren't offered).
  page = mari.page;
  await openCategory(page, cats[QUOTE]!, QUOTE);
  await page.getByRole('button', { name: /^Add a nominee/ }).click();
  sheet = page.getByRole('dialog', { name: 'Add a nominee' });
  const msgs = sheet.getByRole('radiogroup', { name: 'Pick a message' });
  await expect(msgs.getByRole('radio').filter({ hasText: QUOTE_TEXT })).toBeVisible();
  await expect(
    msgs.getByRole('radio').filter({ hasText: 'fell asleep in the hammock' }),
  ).toHaveCount(0);
  await msgs.getByRole('radio').filter({ hasText: QUOTE_TEXT }).click();
  await sheet.getByRole('button', { name: 'Add nominee' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText(`“${QUOTE_TEXT}”`)).toBeVisible();
  await expect(page.getByText(/^Sandy in chat · /)).toBeVisible();

  // A write-in from the guest.
  page = jess.page;
  await openCategory(page, cats[TENT]!, TENT);
  await expect(page.getByText('Loser award', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Add a nominee/ }).click();
  sheet = page.getByRole('dialog', { name: 'Add a nominee' });
  await sheet.getByRole('radio', { name: 'Write-in' }).click();
  await sheet.getByLabel('Who or what').fill('The wind');
  await sheet.getByLabel('For').fill('flattening three tents at once');
  await sheet.getByRole('button', { name: 'Add nominee' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(nomineeRadio(page, /^The wind/)).toHaveAccessibleName(
    'The wind flattening three tents at once · Write-in',
  );

  // Drunk King's two nominees go in through the API (the sheet is covered above).
  await nominate(dusty.page, cats[KING]!, { kind: 'person', userIds: [ids.sandy!] });
  await nominate(jess.page, cats[KING]!, { kind: 'person', userIds: [ids.mari!] });
});

test('evidence: a reason, a photo from Media and a message from the chat', async () => {
  const { page } = dusty;
  await openCategory(page, cats[KING]!, KING);
  await page.getByRole('button', { name: 'Add evidence for Sandy' }).click();
  let sheet = page.getByRole('dialog', { name: 'Add evidence' });
  await expect(sheet.getByText('For Sandy')).toBeVisible();
  await sheet.getByRole('button', { name: 'Add evidence' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Add a reason.');
  await sheet.getByLabel('Why?').fill('Day 1, noon: led a conga line through the dunes.');
  await sheet.getByRole('button', { name: 'Add evidence' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(toast(page, 'Added as evidence for Sandy')).toBeAttached();
  const evidence = page.getByRole('list', { name: 'Evidence for Sandy' });
  await expect(evidence).toContainText('“Day 1, noon: led a conga line through the dunes.”');
  await expect(evidence).toContainText('Reason from Dusty');

  await page.getByRole('button', { name: 'Add evidence for Sandy' }).click();
  sheet = page.getByRole('dialog', { name: 'Add evidence' });
  await pick(page, 'Kind of evidence', 'From chat');
  await sheet
    .getByRole('group', { name: /^Messages from the chat/ })
    .getByRole('button')
    .filter({ hasText: 'fell asleep in the hammock' })
    .click();
  await sheet.getByRole('button', { name: 'Add evidence' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(evidence).toContainText('“Sandy fell asleep in the hammock holding a taco”');
  await expect(evidence).toContainText('Marisol in chat');
  await expect(evidence).toContainText('added by Dusty');

  // A photo from Media: own photos count as evidence (Sandy's own, on the write-in).
  await openCategory(sandy.page, cats[TENT]!, TENT);
  await sandy.page.getByRole('button', { name: 'Add evidence for The wind' }).click();
  sheet = sandy.page.getByRole('dialog', { name: 'Add evidence' });
  await pick(sandy.page, 'Kind of evidence', 'From Media');
  const tile = sheet.getByRole('button', { name: `${CAPTION}, by Sandy` });
  await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet.getByText('1 selected')).toBeVisible();
  await sheet.getByRole('button', { name: 'Add evidence' }).click();
  await expect(sheet).toHaveCount(0);
  const windEvidence = sandy.page.getByRole('list', { name: 'Evidence for The wind' });
  await expect(windEvidence).toContainText(CAPTION);
  await expect(windEvidence).toContainText('Media · Sandy · added by Sandy');
  // That photo is marked in the picker now, and can't be added twice.
  await sandy.page.getByRole('button', { name: 'Add evidence for The wind' }).click();
  sheet = sandy.page.getByRole('dialog', { name: 'Add evidence' });
  await pick(sandy.page, 'Kind of evidence', 'From Media');
  const taken = sheet.getByRole('button', { name: `${CAPTION}, by Sandy. Already evidence here` });
  await expect(taken).toHaveAttribute('aria-disabled', 'true');
  await taken.click({ force: true });
  await expect(taken).toHaveAttribute('aria-pressed', 'false');
  await sheet.getByRole('button', { name: 'Add evidence' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Pick a photo or video.');
  await sandy.page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  const wind = (await categoryView(sandy.page, cats[TENT]!)).nominees[0]!;
  const photoId = wind.evidence.find((e) => e.kind === 'media')!.media!.id;
  expect(
    await apiStatus(sandy.page, 'POST', `/api/prizes/nominees/${wind.id}/evidence`, {
      mediaIds: [photoId],
    }),
  ).toBe(409);
  // Sandy can remove her own evidence; Dusty's isn't hers.
  await expect(
    sandy.page.getByRole('button', { name: 'Remove this evidence for The wind' }),
  ).toBeVisible();
  await openCategory(sandy.page, cats[KING]!, KING);
  await expect(sandy.page.getByRole('button', { name: /^Remove this evidence/ })).toHaveCount(0);
  // Nobody adds evidence to a nominee they're part of.
  await expect(sandy.page.getByRole('button', { name: 'Add evidence for Sandy' })).toHaveCount(0);
  await expect(sandy.page.getByRole('button', { name: 'Add evidence for Marisol' })).toBeVisible();
});

test('voting: pick, change, clear and skip; progress and the badge; nobody else’s votes leak', async () => {
  test.setTimeout(120_000);
  // Everyone else has voted already.
  const chef = await categoryView(dusty.page, cats[CHEF]!);
  const sandyChef = chef.nominees.find((n) => n.kind === 'person')!.id;
  const teamChef = chef.nominees.find((n) => n.kind === 'team')!.id;
  const king = await categoryView(dusty.page, cats[KING]!);
  const sandyKing = king.nominees.find((n) => n.people[0]?.id === ids.sandy)!.id;
  const quote = (await categoryView(dusty.page, cats[QUOTE]!)).nominees[0]!.id;
  const photo = (await categoryView(dusty.page, cats[PHOTO]!)).nominees[0]!.id;
  const wind = (await categoryView(dusty.page, cats[TENT]!)).nominees[0]!.id;
  // Camp Chef ends in a tie (Sandy 2, the team 2, with Sandy's and Jess's votes below).
  await vote(dusty.page, cats[CHEF]!, sandyChef);
  await vote(mari.page, cats[CHEF]!, sandyChef);
  await vote(dusty.page, cats[KING]!, sandyKing);
  await vote(mari.page, cats[KING]!, sandyKing);
  await vote(jess.page, cats[KING]!, sandyKing);
  await vote(dusty.page, cats[QUOTE]!, quote);
  await vote(mari.page, cats[QUOTE]!, quote);
  await vote(jess.page, cats[QUOTE]!, 'skip');
  await vote(dusty.page, cats[PHOTO]!, photo);
  await vote(mari.page, cats[PHOTO]!, photo);
  await vote(dusty.page, cats[TENT]!, wind);
  await vote(mari.page, cats[TENT]!, wind);
  // The server refuses a vote for yourself, whatever the screen shows.
  expect(
    await apiStatus(sandy.page, 'PUT', `/api/prizes/categories/${cats[CHEF]}/vote`, {
      nomineeId: sandyChef,
    }),
  ).toBe(409);
  expect(
    await apiStatus(dusty.page, 'PUT', `/api/prizes/categories/${cats[CHEF]}/vote`, {
      nomineeId: teamChef,
    }),
  ).toBe(409);

  const { page } = sandy;
  const answers = recordPrizeAnswers(page);
  await openPrizes(page);
  await expect(prizesTab(page)).toHaveAccessibleName('Prizes, vote waiting');
  // Prize alerts sit on top: Sandy was nominated.
  await expect(
    page
      .getByRole('region', { name: 'Prize alerts' })
      .getByText('Dusty nominated you for Drunk King'),
  ).toBeVisible();
  const hero = page.locator('.pz-progress');
  await expect(hero).toContainText('You’ve voted in 0 of 5');
  await expect(hero).toContainText('5 to go');

  // Camp Chef: the team.
  await ballotRow(page, CHEF).click();
  await expect(page.getByRole('heading', { name: CHEF })).toBeVisible();
  const yourVote = page.getByRole('region', { name: 'Your vote' });
  await expect(yourVote.getByRole('button', { name: 'Save vote' })).toBeDisabled();
  await nomineeRadio(page, /^Dusty \+ Marisol/).check();
  await yourVote.getByRole('button', { name: 'Save vote' }).click();
  await expect(yourVote).toContainText('Saved: Dusty + Marisol');

  // Drunk King: Marisol, then cleared, skipped, un-skipped and changed to Marisol again.
  await page.getByRole('link', { name: 'Next category' }).click();
  await expect(page.getByRole('heading', { name: KING })).toBeVisible();
  await expect(nomineeRadio(page, /That’s you/)).toBeDisabled();
  // By keyboard: each button that goes away hands focus to the one that undoes it, not the top
  // of the page.
  await nomineeRadio(page, /^Marisol/).check();
  await yourVote.getByRole('button', { name: 'Save vote' }).focus();
  await page.keyboard.press('Enter');
  await expect(yourVote).toContainText('Saved: Marisol');
  await expect(yourVote.getByRole('button', { name: 'Clear vote' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(yourVote.getByRole('button', { name: 'Save vote' })).toBeVisible();
  await expect(yourVote.getByRole('button', { name: 'Clear vote' })).toHaveCount(0);
  await expect(yourVote.getByRole('button', { name: 'Skip this category' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(yourVote).toContainText('Skipped this category');
  await expect(yourVote.getByRole('button', { name: 'Undo skip' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(yourVote.getByRole('button', { name: 'Save vote' })).toBeVisible();
  await expect(yourVote.getByRole('button', { name: 'Skip this category' })).toBeFocused();
  await nomineeRadio(page, /^Marisol/).check();
  await yourVote.getByRole('button', { name: 'Save vote' }).click();
  await expect(yourVote).toContainText('Saved: Marisol');

  // Her own quote and photo: skipped.
  await page.getByRole('link', { name: 'Next category' }).click();
  await expect(page.getByRole('heading', { name: QUOTE })).toBeVisible();
  await expect(nomineeRadio(page, /It’s your message/)).toBeDisabled();
  await yourVote.getByRole('button', { name: 'Skip this category' }).click();
  await expect(yourVote).toContainText('Skipped this category');
  await page.getByRole('link', { name: 'Next category' }).click();
  await expect(page.getByRole('heading', { name: PHOTO })).toBeVisible();
  await expect(nomineeRadio(page, /It’s your photo or video/)).toBeDisabled();
  await yourVote.getByRole('button', { name: 'Skip this category' }).click();
  await expect(yourVote).toContainText('Skipped this category');

  // Back on the ballot: one left, and the badge still waits.
  await page.getByRole('link', { name: 'Back to Prizes' }).click();
  await expect(hero).toContainText('You’ve voted in 2 of 5');
  await expect(hero).toContainText('2 skipped · 1 to go');
  await expect(ballotRow(page, KING)).toContainText('Your pick: Marisol');
  await expect(ballotRow(page, QUOTE)).toContainText('Skipped · you can still vote');
  await expect(ballotRow(page, TENT)).toContainText('Not voted');
  await expect(prizesTab(page)).toHaveAccessibleName('Prizes, vote waiting');

  await ballotRow(page, TENT).click();
  await nomineeRadio(page, /^The wind/).check();
  await yourVote.getByRole('button', { name: 'Save vote' }).click();
  await expect(yourVote).toContainText('Saved: The wind');
  // Every category answered: the dot goes.
  await expect(prizesTab(page)).toHaveAccessibleName('Prizes');
  await page.getByRole('link', { name: 'Back to Prizes' }).click();
  await expect(hero).toContainText('You’ve voted in 3 of 5');
  await expect(hero).toContainText('2 skipped · All done');
  await expect(
    page.getByRole('img', { name: '3 voted, 2 skipped, 0 not voted yet' }),
  ).toBeVisible();

  // Nothing Sandy's phone was sent says who else voted for what, or how many votes anyone has.
  const seen = await answers();
  expect(seen.length).toBeGreaterThan(5);
  for (const a of seen) expect(leaks(a.body), a.url).toEqual([]);
  // Not even by asking for it.
  for (const id of Object.values(cats)) {
    const c = await categoryView(page, id);
    expect(leaks(c)).toEqual([]);
    for (const n of c.nominees) expect(Object.keys(n)).not.toContain('votes');
  }
  for (const path of ['/api/prizes/hall', `/api/prizes/ceremony?trip=${tripId}`]) {
    const res = await page.request.get(path, { headers: { 'x-requested-with': 'fetch' } });
    expect(leaks(await res.json()), path).toEqual([]);
  }
  // Turnout isn't secret: 4 of the 4 going have voted.
  expect((await prizesView(page, tripId)).turnout).toEqual({ voted: 4, going: 4 });
});

test('the guest votes; a member who isn’t going sees it read-only', async () => {
  const { page } = jess;
  await openCategory(page, cats[CHEF]!, CHEF);
  await nomineeRadio(page, /^Dusty \+ Marisol/).check();
  const yourVote = page.getByRole('region', { name: 'Your vote' });
  await yourVote.getByRole('button', { name: 'Save vote' }).click();
  await expect(yourVote).toContainText('Saved: Dusty + Marisol');

  await openPrizes(ray.page);
  await expect(ray.page.getByText('Only people going vote. You can still cheer.')).toBeVisible();
  await expect(ray.page.locator('.pz-progress')).toHaveCount(0);
  await expect(prizesTab(ray.page)).toHaveAccessibleName('Prizes');
  await expect(ballotRow(ray.page, CHEF)).toContainText('2 nominees');
  await ballotRow(ray.page, CHEF).click();
  await expect(ray.page.getByRole('heading', { name: 'Nominees', exact: true })).toBeVisible();
  for (const radio of await ray.page.getByRole('radio').all()) await expect(radio).toBeDisabled();
  await expect(ray.page.getByRole('region', { name: 'Your vote' })).toHaveCount(0);
  await expect(ray.page.getByRole('button', { name: /^Add a nominee/ })).toHaveCount(0);
  await expect(ray.page.getByRole('button', { name: /^Add evidence/ })).toHaveCount(0);
  await expect(ray.page.getByText('Only people going vote. You can still cheer.')).toBeVisible();
  expect(
    await apiStatus(ray.page, 'PUT', `/api/prizes/categories/${cats[CHEF]}/vote`, { skip: true }),
  ).toBe(403);
});

test('an organizer closes voting; picks are final and still secret', async () => {
  const { page } = dusty;
  await openPrizes(page, tripId);
  // The organizer tools start open.
  const fold = page.getByRole('region', { name: 'Organizer tools' });
  await expect(fold).toContainText('4 of 4 have voted');
  await fold.getByRole('button', { name: /^Move close time/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Move close time' });
  await sheet.getByRole('button', { name: 'Close voting now' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText('Results stay secret until the ceremony.')).toBeVisible();

  await openPrizes(sandy.page);
  await expect(sandy.page.getByText('Voting has closed. Results at the ceremony.')).toBeVisible();
  // Her skipped quote can't be voted in any more.
  await expect(ballotRow(sandy.page, QUOTE)).toContainText('You skipped it');
  await expect(ballotRow(sandy.page, QUOTE)).not.toContainText('you can still vote');
  await ballotRow(sandy.page, KING).click();
  await expect(sandy.page.getByText('Voting has closed. Your pick: Marisol.')).toBeVisible();
  await expect(sandy.page.getByRole('region', { name: 'Your vote' })).toHaveCount(0);
  expect(leaks(await categoryView(sandy.page, cats[KING]!))).toEqual([]);
  expect(
    await apiStatus(sandy.page, 'PUT', `/api/prizes/categories/${cats[KING]}/vote`, {
      clear: true,
    }),
  ).toBe(409);
});

/** The step a phone following along shows: its award, and the drumroll, winner or ballots. */
async function shows(
  page: Page,
  award: number,
  name: string,
  stage: 'drum' | 'winner' | 'ballots',
) {
  await expect(page.getByText(`Award ${award} of 5`, { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  if (stage === 'drum') await expect(page.getByText('Drumroll…', { exact: true })).toBeVisible();
  if (stage === 'winner') {
    await expect(page.getByText(/^And the winners? (is|are)…$/)).toBeVisible();
  }
  if (stage === 'ballots')
    await expect(page.getByText('Ballots revealed', { exact: true })).toBeVisible();
}

test('the ceremony: the host reveals Camp Chef’s tie while two phones follow along', async () => {
  const { page } = dusty;
  await openPrizes(page, tripId);
  // Voting is closed: the organizer tools are open, Start ceremony is right there.
  const fold = page.getByRole('region', { name: 'Organizer tools' });
  await expect(fold.getByRole('button', { name: /^Organizer tools/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await fold.getByRole('button', { name: /^Start ceremony/ }).click();
  const confirm = page.getByRole('dialog', { name: 'Start the ceremony?' });
  await confirm.getByRole('button', { name: 'Start ceremony' }).click();
  await expect(page).toHaveURL(at('/prizes/live'));
  await shows(page, 1, CHEF, 'drum');
  await expect(page.getByText('Live from camp', { exact: true })).toBeVisible();

  // Sandy follows from the banner; Jess opens it from her badge's Prizes.
  await openPrizes(sandy.page);
  await expect(prizesTab(sandy.page)).toHaveAccessibleName('Prizes, ceremony live');
  await sandy.page.getByRole('link', { name: /The ceremony is live/ }).click();
  await expect(sandy.page).toHaveURL(at('/prizes/live'));
  await openPrizes(jess.page);
  await jess.page.getByRole('link', { name: /The ceremony is live/ }).click();
  for (const p of [sandy.page, jess.page]) {
    await shows(p, 1, CHEF, 'drum');
    await expect(p.getByText('2 nominees. 4 ballots. One winner.', { exact: true })).toBeVisible();
    // Screen readers hear each step.
    await expect(p.locator('[aria-live="polite"]').filter({ hasText: /^Award 1 of 5/ })).toHaveText(
      'Award 1 of 5: Camp Chef. Drumroll. 2 nominees. 4 ballots. One winner.',
    );
    await expect(p.getByRole('list', { name: 'Nominees' })).toContainText('Dusty + Marisol');
    await expect(p.getByText('Dusty is hosting', { exact: true })).toBeVisible();
    await expect(p.getByRole('button', { name: 'Reveal the winner' })).toHaveCount(0);
    await expect(p.getByRole('button', { name: 'Take over hosting' })).toHaveCount(0);
  }
  // The drumroll gives nothing away.
  const drum = await ceremonyView(sandy.page, tripId);
  expect([drum.winners, drum.winnerVotes, drum.result]).toEqual([null, null, null]);
  expect(leaks(drum.nominees)).toEqual([]);

  await page.getByRole('button', { name: 'Reveal the winner' }).click();
  for (const p of [page, sandy.page, jess.page]) {
    await shows(p, 1, CHEF, 'winner');
    await expect(p.getByText('And the winners are…', { exact: true })).toBeVisible();
    await expect(p.getByText('Sandy and Dusty + Marisol', { exact: true })).toBeVisible();
    await expect(p.getByText('Co-winners · a tie', { exact: true })).toBeVisible();
    await expect(p.getByText('2 votes', { exact: true })).toBeVisible();
  }
  // Who voted for whom waits for its own step.
  expect((await ceremonyView(sandy.page, tripId)).result).toBeNull();

  // Back: the drumroll again (on every phone), then on.
  await page.getByRole('button', { name: 'Back a step' }).click();
  for (const p of [page, sandy.page]) await shows(p, 1, CHEF, 'drum');
  await expect(page.getByRole('button', { name: 'Back a step' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Reveal the winner' }).click();
  await shows(sandy.page, 1, CHEF, 'winner');
  await page.getByRole('button', { name: 'Reveal the ballots' }).click();
  for (const p of [page, sandy.page, jess.page]) {
    await shows(p, 1, CHEF, 'ballots');
    await expect(p.getByText('Who voted for whom · 4 ballots', { exact: true })).toBeVisible();
  }
  const ballots = sandy.page.locator('.cer-ballot');
  await expect(ballots.filter({ hasText: /^Sandy/ })).toContainText(
    /Dusty, Marisol|Marisol, Dusty/,
  );
  await expect(ballots.filter({ hasText: /^Dusty \+ Marisol/ })).toContainText(
    /Jess, Sandy|Sandy, Jess/,
  );
  // The awards still to come give nothing away.
  for (const name of [KING, QUOTE, PHOTO, TENT]) {
    expect(leaks(await categoryView(sandy.page, cats[name]!)), name).toEqual([]);
  }

  await page.getByRole('button', { name: 'Next award' }).click();
  for (const p of [page, sandy.page, jess.page]) await shows(p, 2, KING, 'drum');
  // Leaving and coming back shows the current step.
  await jess.page.reload();
  await shows(jess.page, 2, KING, 'drum');
});

test('Marisol takes over hosting and runs presenter mode at 1920×1080 with the arrow keys', async () => {
  test.setTimeout(90_000);
  await mari.page.goto(`/prizes/live?trip=${tripId}`);
  await shows(mari.page, 2, KING, 'drum');
  await expect(mari.page.getByText('Dusty is hosting', { exact: true })).toBeVisible();
  await mari.page.getByRole('button', { name: 'Take over hosting' }).click();
  await expect(mari.page.getByRole('button', { name: 'Reveal the winner' })).toBeVisible();
  // Dusty sees the hand-over and could take it back.
  await expect(dusty.page.getByText('Marisol is hosting', { exact: true })).toBeVisible();
  await expect(dusty.page.getByRole('button', { name: 'Reveal the winner' })).toHaveCount(0);
  await expect(dusty.page.getByRole('button', { name: 'Take over hosting' })).toBeVisible();
  await expect(sandy.page.getByText('Marisol is hosting', { exact: true })).toBeVisible();

  presenter = await cast.add('presenter', {
    viewport: { width: 1920, height: 1080 },
    signedInLike: mari,
  });
  const { page } = presenter;
  await page.goto(`/prizes/present?trip=${tripId}`);
  // In a main landmark, like the TV and the follow-along screen.
  await expect(page.getByRole('main').getByRole('heading', { name: KING })).toBeVisible();
  await expect(page.getByText('Drumroll…', { exact: true })).toBeVisible();
  await expect(
    page.getByText('Everyone’s phones follow along live', { exact: true }),
  ).toBeVisible();
  const next = page.getByRole('button', { name: /^Host: press for next/ });
  await expect(next).toHaveAccessibleName('Host: press for next, reveal the winner');
  await expect(page.getByRole('heading', { name: 'The nominees' })).toBeVisible();

  await page.keyboard.press('ArrowRight');
  await expect(page.getByText('And the winner is…', { exact: true })).toBeVisible();
  await expect(page.getByText('3 votes', { exact: true })).toBeVisible();
  await expect(next).toHaveAccessibleName('Host: press for next, reveal the ballots');
  for (const p of [sandy.page, jess.page]) {
    await shows(p, 2, KING, 'winner');
    await expect(p.locator('.cer-live-win-name')).toHaveText('Sandy');
    await expect(p.getByText('3 votes', { exact: true })).toBeVisible();
  }
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByText('Drumroll…', { exact: true })).toBeVisible();
  await shows(sandy.page, 2, KING, 'drum');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText('And the winner is…', { exact: true })).toBeVisible();
  // Space steps even with the clicked Full screen button still focused: it doesn't press it again.
  const full = page.getByRole('button', { name: /full screen$/i });
  await full.click();
  await expect(full).toBeFocused();
  await expect(full).toHaveAccessibleName('Leave full screen');
  await page.keyboard.press('Space');
  await expect(page.getByRole('heading', { name: 'Ballots revealed' })).toBeVisible();
  await expect(full).toHaveAccessibleName('Leave full screen');
  await page.evaluate(() => document.exitFullscreen());
  await expect(full).toHaveAccessibleName('Full screen');
  await expect(
    page.getByText('Who voted for whom · 4 ballots · no self-votes', { exact: true }),
  ).toBeVisible();
  await shows(sandy.page, 2, KING, 'ballots');
  await expect(next).toHaveAccessibleName('Host: press for next, next award');
  // Anyone else in presenter mode just watches.
  await dusty.page.goto(`/prizes/present?trip=${tripId}`);
  await expect(dusty.page.getByRole('heading', { name: 'Ballots revealed' })).toBeVisible();
  await expect(dusty.page.getByRole('button', { name: /^Host: press/ })).toHaveCount(0);
  await dusty.page.keyboard.press('ArrowRight');
  await expect(dusty.page.getByRole('heading', { name: 'Ballots revealed' })).toBeVisible();
  expect((await ceremonyView(dusty.page, tripId)).award).toBe(2);
});

test('a TV joins with the host’s code, refuses a wrong one, and follows by itself', async () => {
  test.setTimeout(90_000);
  // Dusty (an organizer) gets the code from the follow-along screen's sheet.
  await dusty.page.goto(`/prizes/live?trip=${tripId}`);
  await dusty.page.getByRole('button', { name: /^Present on TV/ }).click();
  const sheet = dusty.page.getByRole('dialog', { name: 'Present on TV' });
  await sheet.getByRole('button', { name: 'Get a TV code' }).click();
  const shown = sheet.locator('.pz-tv-code');
  await expect(shown).toHaveText(/^[0-9A-Z]{6}$/);
  const code = (await shown.textContent())!.trim();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toHaveCount(0);
  // Walking to the TV, Dusty opens the sheet again: the same code, not a new one to ask for.
  await dusty.page.getByRole('button', { name: /^Present on TV/ }).click();
  await expect(sheet.locator('.pz-tv-code')).toHaveText(code);
  await expect(sheet.getByRole('button', { name: 'Get a TV code' })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Done' }).click();

  // A fresh browser with nobody signed in.
  tv = await cast.add('tv', { viewport: { width: 1920, height: 1080 } });
  const { page } = tv;
  await page.goto('/tv');
  const box = page.getByLabel('Enter the code from the host’s phone');
  await expect(box).toBeFocused();
  const wrong = [...CODE_ALPHABET].find((c) => c !== code[0])! + code.slice(1);
  await box.fill(wrong);
  await page.getByRole('button', { name: 'Show the ceremony' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'That code doesn’t work. Check it, or ask for a new one.',
  );
  await box.fill(code.toLowerCase());
  await expect(box).toHaveValue(code);
  await page.getByRole('button', { name: 'Show the ceremony' }).click();
  await expect(page.getByRole('heading', { name: KING })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ballots revealed' })).toBeVisible();
  // No controls on the TV.
  await expect(page.getByRole('button', { name: /^Host: press/ })).toHaveCount(0);
  // The TV's sign-in is its own: it isn't anyone's account.
  expect(await apiStatus(page, 'GET', `/api/prizes/ceremony?trip=${tripId}`)).toBe(401);

  // Marisol presses on: the TV catches up by asking.
  await presenter.page.keyboard.press('ArrowRight');
  await expect(page.getByRole('heading', { name: QUOTE })).toBeVisible();
  await expect(page.getByText('Drumroll…', { exact: true })).toBeVisible();
  await expect(page.getByText(`“${QUOTE_TEXT}”`, { exact: true })).toBeVisible();
  await presenter.page.keyboard.press('ArrowRight');
  await expect(page.getByText('And the winner is…', { exact: true })).toBeVisible();
  await expect(page.locator('.cer-tv-win .cer-tv-huge')).toHaveText('Sandy');
  await expect(page.getByText('2 votes', { exact: true })).toBeVisible();
  await shows(sandy.page, 3, QUOTE, 'winner');
});

test('the rest of the awards, then the host finishes the ceremony', async () => {
  test.setTimeout(90_000);
  const { page } = presenter;
  const next = page.getByRole('button', { name: /^Host: press for next/ });
  // Quote's ballots: Jess skipped.
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('heading', { name: 'Ballots revealed' })).toBeVisible();
  await expect(page.locator('.cer-ballot.is-skip')).toContainText('Jess');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('heading', { name: PHOTO })).toBeVisible();
  await expect(tv.page.getByRole('heading', { name: PHOTO })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText('And the winner is…', { exact: true })).toBeVisible();
  await expect(tv.page.getByText(CAPTION, { exact: true })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('heading', { name: 'Ballots revealed' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('heading', { name: TENT })).toBeVisible();
  await expect(page.getByText('Loser award', { exact: true })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.cer-tv-win .cer-tv-huge')).toHaveText('The wind');
  await shows(sandy.page, 5, TENT, 'winner');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('heading', { name: 'Ballots revealed' })).toBeVisible();
  await expect(next).toHaveAccessibleName('Host: press for next, finish the ceremony');
  await expect(mari.page.getByRole('button', { name: /^Finish the ceremony/ })).toBeVisible();
  await page.keyboard.press('ArrowRight');

  await expect(page.getByRole('heading', { name: 'That’s a wrap' })).toBeVisible();
  await expect(tv.page.getByRole('heading', { name: 'That’s a wrap' })).toBeVisible();
  for (const p of [sandy.page, jess.page, mari.page]) {
    await expect(p.getByRole('heading', { name: 'That’s a wrap' })).toBeVisible();
  }
  const done = await prizesView(sandy.page, tripId);
  expect(done.phase).toBe('done');
  // Now the results are out (and the secrecy check above would have caught them).
  expect(leaks(done)).not.toEqual([]);
  await openPrizes(sandy.page);
  await expect(prizesTab(sandy.page)).toHaveAccessibleName('Prizes');
  await expect(sandy.page.getByRole('heading', { name: `${year} winners` })).toBeVisible();
  await expect(ballotRow(sandy.page, CHEF)).toContainText('Sandy and Dusty + Marisol');
});

test('the Hall of Fame: winners, ballots that open, the leaderboard', async () => {
  const { page } = sandy;
  await page.goto(`/prizes/live?trip=${tripId}`);
  await page.getByRole('link', { name: 'Open the Hall of Fame' }).click();
  await expect(page).toHaveURL(at('/prizes/hall'));
  await expect(page.getByRole('heading', { name: 'Hall of Fame' })).toBeVisible();
  await expect(page.getByRole('heading', { name: `${year} winners` })).toBeVisible();
  // One year so far: no switcher.
  await expect(page.getByRole('group', { name: 'Year' })).toHaveCount(0);
  const rows = page.locator('.cer-hall-row');
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toContainText(CHEF);
  await expect(rows.nth(0)).toContainText('Sandy and Dusty + Marisol');
  await expect(rows.nth(2)).toContainText(`“${QUOTE_TEXT}”`);
  await expect(rows.nth(3).getByRole('link', { name: `Open the photo: ${CAPTION}` })).toBeVisible();
  await expect(rows.nth(4)).toContainText('Loser award');
  await expect(rows.nth(4)).toContainText('The wind');

  const king = page.getByRole('button', { name: new RegExp(KING) });
  await expect(king).toHaveAttribute('aria-expanded', 'false');
  await king.click();
  await expect(king).toHaveAttribute('aria-expanded', 'true');
  const opened = rows.nth(1).locator('.cer-hall-ballots');
  await expect(opened).toBeVisible();
  await expect(opened).toContainText(/4 ballots, no self-votes · revealed /);
  await expect(opened.locator('.cer-ballot').filter({ hasText: /^Marisol/ })).toContainText(
    'Sandy',
  );

  const board = page.getByRole('region', { name: 'All-time leaderboard' });
  await expect(board).toContainText(`since ${year}`);
  await expect(board).toContainText('Loser awards count too. Team wins and ties: one each.');
  const leaders = board.getByRole('link');
  // Sandy: Camp Chef (a tie), Drunk King, the quote, the photo. The wind isn't a person.
  await expect(leaders.first()).toContainText('Sandy');
  await expect(leaders.first().getByLabel('4 wins')).toBeVisible();
  await expect(leaders.first().getByRole('img', { name: `reigning ${KING}` })).toBeVisible();
  await expect(board).not.toContainText('The wind');
  await expect(leaders).toHaveCount(3);
  await leaders.filter({ hasText: 'Marisol' }).click();
  await expect(page).toHaveURL(at(`/people/${ids.mari}`));
});

test('next trip: the crown in the chat and on the profile, then a second year in the Hall', async () => {
  test.setTimeout(90_000);
  // Last year's trip moves back a year; this year's starts today and copies its list.
  await callApi(dusty.page, 'PATCH', `/api/trips/${tripId}`, {
    startDate: addDays(today, -365),
    endDate: addDays(today, -364),
  });
  const lastYear = Number(addDays(today, -365).slice(0, 4));
  const nextId = await makeTrip(dusty.page, {
    name: 'Second Wind',
    startDate: today,
    endDate: addDays(today, 2),
    organizerIds: [ids.dusty!],
  });
  for (const p of [dusty, mari, sandy]) {
    await callApi(p.page, 'PUT', `/api/trips/${nextId}/rsvp`, { status: 'going' });
  }

  // Home's Past trips card counts last year's awards.
  await dusty.page.goto('/');
  await expect(
    dusty.page.getByRole('link', { name: new RegExp(`^${lastYear} · Golden Hour`) }),
  ).toContainText(/ · \d+ went · 5 awards$/);

  // Sandy reigns: a crown after her name in the chat…
  await postApi(sandy.page, 'Long live the king');
  await openChatAtLatest(dusty.page);
  const said = message(dusty.page, 'Long live the king');
  await expect(said.getByRole('img', { name: `${KING} ${lastYear}` })).toBeVisible();

  // …on her profile, with her trophies and votes cast…
  await dusty.page.goto(`/people/${ids.sandy}`);
  await expect(dusty.page.getByText(`${KING} ${lastYear}`, { exact: true })).toBeVisible();
  await expect(
    dusty.page.getByText(`Reigning until the ${year} ceremony`, { exact: true }),
  ).toBeVisible();
  const votesCast = dusty.page.locator('dl[aria-label^="Stats"] > div').filter({
    hasText: 'votes cast',
  });
  await expect(votesCast.locator('dd')).toHaveText('3');
  const trophies = dusty.page.getByRole('group', { name: 'Trophy case' });
  await expect(trophies.getByRole('link')).toHaveCount(4);
  await expect(trophies).toContainText('Reigning');

  // …and on this year's ballot, whose list came over from last year.
  await openPrizes(sandy.page, nextId);
  await expect(ballotRow(sandy.page, KING)).toContainText('Sandy reigns');

  // This year is decided in a hurry (Reveal all), and Marisol takes the crown.
  const kingNow = (await categoryIds(dusty.page, nextId))[KING]!;
  const mariNow = await nominate(sandy.page, kingNow, { kind: 'person', userIds: [ids.mari!] });
  await vote(sandy.page, kingNow, mariNow);
  await vote(dusty.page, kingNow, mariNow);
  await closeVoting(dusty.page, nextId);
  await revealAll(dusty.page, nextId);

  const { page } = sandy;
  await page.goto('/prizes/hall');
  await expect(page.getByRole('heading', { name: `${year} winners` })).toBeVisible();
  await expect(page.locator('.cer-hall-row').filter({ hasText: KING })).toContainText(
    'Marisol · Takes the crown from Sandy',
  );
  await pick(page, 'Year', `${lastYear} · Golden Hour`);
  await expect(page.getByRole('heading', { name: `${lastYear} winners` })).toBeVisible();
  await expect(page.locator('.cer-hall-row').filter({ hasText: KING })).toContainText('Sandy');
  await pick(page, 'Year', `${year} · Second Wind`);
  await expect(page.getByRole('heading', { name: `${year} winners` })).toBeVisible();
  const board = page.getByRole('region', { name: 'All-time leaderboard' });
  await expect(board).toContainText(`since ${lastYear}`);
  await expect(board.getByRole('img', { name: `reigning ${KING}` })).toHaveCount(1);
  await expect(
    board.getByRole('link').filter({ hasText: 'Marisol' }).getByLabel('2 wins'),
  ).toBeVisible();

  // The crown moved: Sandy's profile no longer has it.
  await dusty.page.goto(`/people/${ids.sandy}`);
  await expect(dusty.page.getByText(/^Reigning until/)).toHaveCount(0);
  await dusty.page.goto(`/people/${ids.mari}`);
  await expect(dusty.page.getByText(`${KING} ${year}`, { exact: true })).toBeVisible();
  await expect(
    dusty.page.getByText('Reigning until the next ceremony', { exact: true }),
  ).toBeVisible();
});
