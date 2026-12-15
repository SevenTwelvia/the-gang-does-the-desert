import { expect, test, type Page } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import {
  act,
  chatLog,
  chatTab,
  comesBefore,
  composer,
  homeTab,
  inView,
  loadAllHistory,
  message,
  openActions,
  openChat,
  openChatAtLatest,
  postApi,
  send,
  threadLog,
} from './support/chat';
import { Cast, at, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { OFF_RAMP, addDays, campToday, makeTrip, myId, pick } from './support/trips';

// The group chat on one install: the first message and the unread badge, formatting and
// mentions, quotes and threads, reactions, edit and unsend, pins and bookmarks, read receipts
// and typing, muting, sending with no signal and late messages, the desktop layout, and automatic
// posts.
test.describe.configure({ mode: 'serial' });

let app: TestApp;
let cast: Cast;
/** Dusty: the owner and the only admin. */
let owner: Person;
let mari: Person;
let sandy: Person;
let ownerId: string;
let mariId: string;
let jess: Person;

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(owner), { first: 'Marisol', last: 'Vega' });
  sandy = await joinWithInvite(cast, await createInvite(owner), { first: 'Sandy', last: 'Ruiz' });
  ownerId = await myId(owner.page);
  mariId = await myId(mari.page);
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

/** Asserts that desktop chat and its chrome fit the window and scroll inside .chat-scroll. */
async function expectDesktopChatFitsViewport(
  page: Page,
  { shouldScroll }: { shouldScroll: boolean },
): Promise<void> {
  const metrics = await page.evaluate(() => {
    const rectOf = (selector: string) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) };
    };
    const scroll = document.querySelector('.chat-scroll');
    const box = document.querySelector('.chat-main textarea[role="combobox"]');
    const boxRect = box?.getBoundingClientRect() ?? null;
    return {
      innerHeight: window.innerHeight,
      scrollY: Math.round(window.scrollY),
      docScrollHeight: Math.round(document.documentElement.scrollHeight),
      app: rectOf('.app'),
      sidebar: rectOf('.sidebar'),
      appMain: rectOf('.app-main'),
      chatScreen: rectOf('.chat-screen'),
      scroll: scroll
        ? {
            clientHeight: Math.round(scroll.clientHeight),
            scrollHeight: Math.round(scroll.scrollHeight),
            scrollTop: Math.round(scroll.scrollTop),
          }
        : null,
      composer: boxRect
        ? { top: Math.round(boxRect.top), bottom: Math.round(boxRect.bottom) }
        : null,
    };
  });

  expect(metrics.scrollY).toBe(0);
  expect(metrics.docScrollHeight).toBe(metrics.innerHeight);
  for (const part of [metrics.app, metrics.sidebar, metrics.appMain, metrics.chatScreen]) {
    expect(part).toEqual({ top: 0, bottom: metrics.innerHeight, height: metrics.innerHeight });
  }
  expect(metrics.composer).not.toBeNull();
  expect(metrics.composer!.top).toBeGreaterThanOrEqual(0);
  expect(metrics.composer!.bottom).toBeLessThanOrEqual(metrics.innerHeight);
  expect(metrics.scroll).not.toBeNull();
  expect(metrics.scroll!.clientHeight).toBeGreaterThan(0);
  expect(metrics.scroll!.clientHeight).toBeLessThan(metrics.innerHeight);
  if (shouldScroll) {
    expect(metrics.scroll!.scrollHeight).toBeGreaterThan(metrics.scroll!.clientHeight);
    expect(
      metrics.scroll!.scrollHeight - metrics.scroll!.scrollTop - metrics.scroll!.clientHeight,
    ).toBeLessThanOrEqual(2);
  }
}

test('a new chat is empty; a message shows for the others at once', async () => {
  const { page } = owner;
  await page.goto('/');
  await chatTab(page).click();
  await expect(page).toHaveURL(at('/chat'));
  await expect(page.getByRole('heading', { name: 'The Gang' })).toBeVisible();
  await expect(page.getByText('3 members')).toBeVisible();
  await expect(page.getByText('The start of the chat')).toBeVisible();
  // Nobody has written yet. Picking a nickname while signing up posts nothing (it's a first
  // nickname, not a change).
  await expect(chatLog(page).getByRole('article')).toHaveCount(0);
  await expect(chatLog(page).getByText(/changed their nickname/)).toHaveCount(0);

  // Sandy has the chat open; Mari is on Home, with nothing unread yet.
  await openChat(sandy.page);
  await mari.page.goto('/');
  await expect(chatTab(mari.page)).toHaveAccessibleName('Chat');

  await send(page, 'Who is bringing the big tarp?');
  await expect(message(page, 'Who is bringing the big tarp?')).toHaveAccessibleName(/^You, /);
  // Sandy sees it without reloading, and Mari's tab counts it.
  await expect(message(sandy.page, 'Who is bringing the big tarp?')).toHaveAccessibleName(
    /^Dusty, /,
  );
  await expect(chatTab(mari.page)).toHaveAccessibleName('Chat, 1 unread');
  // Sandy had it on screen, so it doesn't count for her.
  await homeTab(sandy.page).click();
  await expect(chatTab(sandy.page)).toHaveAccessibleName('Chat');

  // Even a short chat fills the desktop viewport instead of leaving a blank band below the sidebar.
  const shortDesk = await cast.add('Dusty on a desktop (short chat)', {
    viewport: { width: 1440, height: 900 },
    signedInLike: owner,
  });
  await openChatAtLatest(shortDesk.page);
  await expectDesktopChatFitsViewport(shortDesk.page, { shouldScroll: false });
  await shortDesk.close();
});

test('opening the chat goes to the first unread message, with "New messages" and "Jump to latest"', async () => {
  // A busy morning: two dozen more messages while Mari is away.
  for (let i = 1; i <= 24; i++) {
    await postApi(i % 3 ? owner.page : sandy.page, `Packing note ${i}: bring more water`);
  }
  await expect(chatTab(mari.page)).toHaveAccessibleName('Chat, 25 unread');

  const { page } = mari;
  await chatTab(page).click();
  const log = chatLog(page);
  // The first unread is Dusty's question, just under the line.
  const first = message(page, 'Who is bringing the big tarp?');
  await expect(first).toBeVisible();
  // The line sits just above the first unread message, near the top of the screen.
  const line = page.getByText('New messages', { exact: true });
  await expect(line).toBeVisible();
  expect(await inView(first)).toBe(true);
  const last = message(page, 'Packing note 24:');
  expect(await inView(last)).toBe(false);
  await expect(log.getByRole('article')).toHaveCount(25);

  // Reading down: "Jump to latest" goes to the newest, and the badge clears.
  await page.getByRole('button', { name: 'Jump to latest' }).click();
  await expect.poll(() => inView(last)).toBe(true);
  await expect(page.getByRole('button', { name: 'Jump to latest' })).toHaveCount(0);
  await expect(chatTab(page)).toHaveAccessibleName('Chat');
  // The line stays where it was while the chat is open.
  await expect(line).toHaveCount(1);

  // Scrolled back up, "Jump to latest" comes back.
  await first.scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: 'Jump to latest' })).toBeVisible();

  // Opened again with nothing unread: at the bottom, no line.
  await page.goto('/');
  await chatTab(page).click();
  await expect(last).toBeVisible();
  await expect.poll(() => inView(last)).toBe(true);
  await expect(page.getByText('New messages', { exact: true })).toHaveCount(0);
});

test('/chat?m= opens the chat at that message and marks it', async () => {
  const { page } = mari;
  const target = await postApi(owner.page, 'Gate code is 4471, keep it handy');
  // Pushes the target off the bottom of the first screen.
  for (let i = 1; i <= 12; i++) await postApi(owner.page, `Filler ${i}`);
  await page.goto('/');
  await openChat(page, `?m=${target.id}`);
  const msg = message(page, 'Gate code is 4471');
  await expect(msg).toBeVisible();
  await expect.poll(() => inView(msg)).toBe(true);
  await expect(msg).toHaveClass(/is-flashing/);
  expect(await inView(message(page, 'Packing note 1:'))).toBe(false);
  // The address is tidied, so going back doesn't jump again.
  await expect(page).toHaveURL((u) => u.pathname === '/chat' && !u.search.includes('m='));
});

test('formatting: bold, italic, strike, a spoiler to tap and a link that opens a new tab', async () => {
  const { page } = owner;
  await openChatAtLatest(page);
  await send(
    page,
    '*Ice* is _sold out_ at the ~gas station~ store. ||Mari won the raffle|| See https://example.com/x',
  );
  const msg = message(page, 'sold out');
  await expect(msg.locator('strong')).toHaveText('Ice');
  await expect(msg.locator('em')).toHaveText('sold out');
  await expect(msg.locator('s')).toHaveText('gas station');
  const link = msg.getByRole('link', { name: 'https://example.com/x' });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  // Others see the spoiler hidden until they tap it.
  await openChatAtLatest(sandy.page);
  const theirs = message(sandy.page, 'sold out');
  const spoiler = theirs.getByRole('button', { name: 'Spoiler. Tap to show it' });
  await expect(spoiler).toBeVisible();
  await spoiler.click();
  await expect(spoiler).toHaveCount(0);
  await expect(theirs.getByText('Mari won the raffle')).toBeVisible();
  // Tapping it didn't open the message's actions.
  await expect(sandy.page.getByRole('dialog', { name: 'Message' })).toHaveCount(0);
});

test('@mentions: suggestions while typing, "mentions you", and @everyone', async () => {
  const { page } = sandy;
  const box = composer(page);
  await box.fill('Can you grab ice on the way, @Mar');
  const list = page.getByRole('listbox', { name: 'People to mention' });
  await expect(list).toBeVisible();
  // Nickname first, the real name beside it.
  const option = list.getByRole('option', { name: /Marisol/ });
  await expect(option).toContainText('Marisol Vega');
  await option.click();
  await expect(box).toHaveValue('Can you grab ice on the way, @Marisol ');
  await expect(list).toHaveCount(0);
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  // Mari sees it marked.
  await openChatAtLatest(mari.page);
  const msg = message(mari.page, 'grab ice on the way');
  await expect(msg.getByText('· mentions you')).toBeVisible();
  await expect(msg.locator('.mention-me')).toHaveText('@Marisol');
  // Dusty sees the mention, but it isn't about Dusty.
  await openChatAtLatest(owner.page);
  await expect(message(owner.page, 'grab ice on the way').getByText('· mentions you')).toHaveCount(
    0,
  );

  // "everyone" comes first in the list.
  await box.fill('Heads up @ev');
  await expect(list.getByRole('option').first()).toContainText('everyone');
  await box.press('Enter');
  await expect(box).toHaveValue('Heads up @everyone ');
  await box.pressSequentially('dinner is at 6');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(message(owner.page, 'dinner is at 6').getByText('· mentions you')).toBeVisible();
  // Mari's copy follows Sandy's last message, so it has no name line of its own; the mention
  // stands out in the bubble.
  await expect(message(mari.page, 'dinner is at 6').locator('.mention-me')).toHaveText('@everyone');
});

test('a quoted reply shows what it answers, and tapping the quote goes there', async () => {
  // A screenful of talk after Sandy's question.
  for (let i = 1; i <= 14; i++) await postApi(i % 2 ? owner.page : sandy.page, `Camp chore ${i}`);
  const { page } = mari;
  await openChatAtLatest(page);
  const original = chatLog(page)
    .getByRole('article', { name: /^Sandy, / })
    .filter({ hasText: 'grab ice on the way' });
  await act(original, 'Reply');
  await expect(page.getByText('Replying to Sandy', { exact: true })).toBeVisible();
  await send(page, 'On it, two bags');
  const reply = message(page, 'On it, two bags');
  // Sending takes you to the newest messages, where yours shows.
  await expect.poll(() => inView(reply)).toBe(true);
  expect(await inView(original)).toBe(false);
  const quote = reply.getByRole('button', { name: /^Replying to Sandy: Can you grab ice/ });
  await quote.click();
  await expect.poll(() => inView(original)).toBe(true);
  await expect(original).toHaveClass(/is-flashing/);

  // Sandy sees whose message it answers.
  await openChatAtLatest(sandy.page);
  await expect(
    message(sandy.page, 'On it, two bags').getByRole('button', { name: /^Replying to you:/ }),
  ).toBeVisible();
});

test('threads: replies stay in the thread unless also sent to the chat, and don’t count as unread', async () => {
  const { page } = sandy;
  await send(page, 'Firewood plan: who has a truck?');
  // Dusty is on Home with everything read.
  await openChatAtLatest(owner.page);
  await expect(message(owner.page, 'Firewood plan')).toBeVisible();
  await homeTab(owner.page).click();
  await expect(chatTab(owner.page)).toHaveAccessibleName('Chat');

  // Mari answers in a thread.
  await openChatAtLatest(mari.page);
  await act(message(mari.page, 'Firewood plan'), 'Reply in thread');
  await expect(mari.page).toHaveURL(/\/chat\/thread\/[^/]+$/);
  const thread = threadLog(mari.page);
  await expect(message(thread, 'Firewood plan')).toBeVisible();
  await expect(mari.page.getByText('No replies yet. Start the thread below.')).toBeVisible();
  const box = mari.page.getByRole('combobox', { name: 'Reply in thread' });
  await box.fill('I have the truck, picking up Friday');
  await mari.page.getByRole('button', { name: 'Send reply' }).click();
  await expect(message(thread, 'I have the truck')).toBeVisible();
  await expect(thread.getByText('1 reply', { exact: true })).toBeVisible();

  // The chat shows the thread under its first message, not the reply itself.
  await mari.page.getByRole('link', { name: 'Chat', exact: true }).first().click();
  await expect(mari.page).toHaveURL(at('/chat'));
  const root = message(mari.page, 'Firewood plan');
  const row = root.getByRole('button', { name: /^1 reply Last reply \d{1,2}:\d{2} [AP]M/ });
  await expect(row).toBeVisible();
  await expect(message(mari.page, 'I have the truck')).toHaveCount(0);

  // A second reply, also sent to the chat.
  await row.click();
  await expect(mari.page).toHaveURL(/\/chat\/thread\//);
  const also = mari.page.getByRole('switch', { name: /Also send to chat/ });
  await expect(also).not.toBeChecked();
  await also.check();
  await box.fill('Sandy, can you bring the chainsaw?');
  await mari.page.getByRole('button', { name: 'Send reply' }).click();
  await expect(threadLog(mari.page).getByText('2 replies', { exact: true })).toBeVisible();

  // Only the one also sent to the chat counts for Dusty.
  await expect(chatTab(owner.page)).toHaveAccessibleName('Chat, 1 unread');
  await chatTab(owner.page).click();
  await expect(message(owner.page, 'can you bring the chainsaw')).toBeVisible();
  await expect(message(owner.page, 'I have the truck')).toHaveCount(0);
  await expect(
    message(owner.page, 'Firewood plan').getByRole('button', { name: /^2 replies Last reply/ }),
  ).toBeVisible();
  await expect(chatTab(owner.page)).toHaveAccessibleName('Chat');
});

test('reactions: a quick one, toggling it off, any emoji from the picker, and who reacted', async () => {
  const { page } = owner;
  const msg = message(page, 'On it, two bags');
  let sheet = await openActions(msg);
  await sheet.getByRole('button', { name: 'React with thumbs up' }).click();
  const thumbs = msg.getByRole('button', { name: 'thumbs up, 1 reaction including yours' });
  await expect(thumbs).toBeVisible();
  await expect(thumbs).toHaveAttribute('aria-pressed', 'true');
  // Tapping your reaction takes it back.
  await thumbs.click();
  await expect(msg.getByRole('button', { name: /^thumbs up/ })).toHaveCount(0);

  // Any emoji, from the picker.
  sheet = await openActions(msg);
  await sheet.getByRole('button', { name: 'More emoji, including our custom ones' }).click();
  const picker = page.getByRole('dialog', { name: 'React' });
  await picker.getByLabel('Search emoji').fill('cactus');
  await picker
    .getByRole('button', { name: /cactus/ })
    .first()
    .click();
  await expect(picker).toHaveCount(0);
  await expect(
    msg.getByRole('button', { name: /^cactus.*, 1 reaction including yours$/ }),
  ).toBeVisible();

  // Sandy adds hers by tapping it, and sees who reacted.
  const theirs = message(sandy.page, 'On it, two bags');
  const chip = theirs.getByRole('button', { name: /^cactus.*, 1 reaction$/ });
  await chip.click();
  const both = theirs.getByRole('button', { name: /^cactus.*, 2 reactions including yours$/ });
  await expect(both).toBeVisible();
  await both.click({ button: 'right' });
  const who = sandy.page.getByRole('dialog', { name: /· 2$/ });
  await expect(who).toBeVisible();
  await expect(who.getByText('Dusty', { exact: true })).toBeVisible();
  await expect(who.getByText('Sandy', { exact: true })).toBeVisible();
  await who.getByRole('button', { name: 'Close' }).click();
  // Dusty's copy catches up.
  await expect(
    msg.getByRole('button', { name: /^cactus.*, 2 reactions including yours$/ }),
  ).toBeVisible();
});

test('edit leaves "edited"; unsend leaves "Message deleted" with Undo and Restore', async () => {
  const { page } = sandy;
  await send(page, 'Leaving at 7');
  await act(message(page, 'Leaving at 7'), 'Edit');
  await expect(page.getByText('Editing your message')).toBeVisible();
  const box = composer(page);
  await expect(box).toHaveValue('Leaving at 7');
  await box.fill('Leaving at 8');
  await page.getByRole('button', { name: 'Save the edit' }).click();
  const mine = message(page, 'Leaving at 8');
  await expect(mine.getByText('· edited')).toBeVisible();
  await expect(message(page, 'Leaving at 7')).toHaveCount(0);
  // Dusty sees the new text, marked edited.
  await expect(message(owner.page, 'Leaving at 8').getByText('· edited')).toBeVisible();

  // Unsend, then Undo straight after.
  await act(mine, /^Unsend/);
  const trace = message(page, 'Message deleted');
  await expect(trace).toBeVisible();
  await expect(message(owner.page, 'Message deleted')).toBeVisible();
  await expect(message(owner.page, 'Leaving at 8')).toHaveCount(0);
  await trace.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Restored' })).toBeVisible();
  await expect(mine).toBeVisible();
  await expect(message(owner.page, 'Leaving at 8')).toBeVisible();

  // Unsend again, and restore it later from the message's actions.
  await act(mine, /^Unsend/);
  await expect(trace).toBeVisible();
  await act(trace, /^Restore/);
  await expect(mine).toBeVisible();
  await expect(message(page, 'Message deleted')).toHaveCount(0);
});

test('an admin removes a message ("Removed by admin") and restores it; others can’t remove', async () => {
  // Mari can't remove Sandy's message, or edit or unsend it.
  await openChatAtLatest(mari.page);
  let sheet = await openActions(message(mari.page, 'Leaving at 8'));
  await expect(sheet.getByRole('button', { name: /Remove/ })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: /^Unsend/ })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Close' }).click();

  const { page } = owner;
  await act(message(page, 'Leaving at 8'), /^Remove \(admin\)/);
  const trace = message(page, 'Removed by admin');
  await expect(trace).toBeVisible();
  await expect(message(sandy.page, 'Removed by admin')).toBeVisible();
  await expect(message(mari.page, 'Removed by admin')).toBeVisible();
  await expect(message(mari.page, 'Leaving at 8')).toHaveCount(0);
  // Sandy (the writer) can't bring back what an admin removed.
  sheet = await openActions(message(sandy.page, 'Removed by admin'));
  await expect(sheet.getByRole('button', { name: /^Restore/ })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Close' }).click();

  await act(trace, /^Restore/);
  await expect(message(page, 'Leaving at 8')).toBeVisible();
  await expect(message(mari.page, 'Leaving at 8')).toBeVisible();
});

test('pins: the banner rotates through the newest and jumps; All opens the list; bookmarks are private', async () => {
  const { page } = mari;
  const ice = chatLog(page)
    .getByRole('article', { name: /^Sandy, / })
    .filter({ hasText: 'grab ice on the way' });
  for (const msg of [ice, message(page, 'Firewood plan'), message(page, 'On it, two bags')]) {
    await act(msg, 'Pin');
    await expect(page.getByRole('status').filter({ hasText: 'Pinned' })).toBeVisible();
  }
  // Newest pin first, one at a time.
  const banner = page.getByRole('button', { name: /^Pinned message \d of 3/ });
  await expect(banner).toContainText('Pinned · 1 of 3');
  await expect(banner).toContainText('On it, two bags');
  await banner.click();
  await expect(banner).toContainText('Pinned · 2 of 3');
  await expect(banner).toContainText('Firewood plan');
  // Tapping it went to the pin it showed, and now shows the next.
  await banner.click();
  await expect(banner).toContainText('Pinned · 3 of 3');
  await expect.poll(() => inView(message(page, 'Firewood plan'))).toBe(true);
  await banner.click();
  await expect.poll(() => inView(ice)).toBe(true);
  await expect(banner).toContainText('Pinned · 1 of 3');

  // Everyone sees the pins.
  await openChatAtLatest(sandy.page);
  await expect(sandy.page.getByRole('button', { name: /^Pinned message 1 of 3/ })).toBeVisible();

  // A bookmark, just for Mari.
  await act(message(page, 'can you bring the chainsaw'), 'Bookmark');
  await expect(page.getByRole('status').filter({ hasText: 'Bookmarked' })).toBeVisible();

  await page.getByRole('link', { name: 'All 3 pins and your bookmarks' }).click();
  await expect(page).toHaveURL(at('/chat/pins'));
  await expect(page.getByRole('heading', { name: 'Pins & bookmarks' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Go to the message from/ })).toHaveCount(3);
  await page.getByRole('button', { name: /^Unpin: Can you grab ice/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Unpinned' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Go to the message from/ })).toHaveCount(2);
  await pick(page, 'Pins or bookmarks', 'Bookmarks · 1');
  const mark = page.getByRole('button', {
    name: /^Go to the message from you: Sandy, can you bring/,
  });
  await expect(mark).toBeVisible();
  // A bookmark opens the chat at it.
  await mark.click();
  await expect(page).toHaveURL(at('/chat'));
  await expect.poll(() => inView(message(page, 'can you bring the chainsaw'))).toBe(true);
  await expect(page.getByRole('button', { name: /^Pinned message 1 of 2/ })).toBeVisible();

  // Sandy sees the pins but not Mari's bookmark.
  await sandy.page.goto('/chat/pins');
  await expect(sandy.page.getByRole('button', { name: /^Go to the message from/ })).toHaveCount(2);
  await pick(sandy.page, 'Pins or bookmarks', 'Bookmarks · 0');
  await expect(sandy.page.getByText(/No bookmarks yet/)).toBeVisible();
});

test('read receipts: "Seen by" under your newest message, and who is typing', async () => {
  const { page } = owner;
  await openChatAtLatest(page);
  await send(page, 'Headcount check, everyone read this?');
  const mine = message(page, 'Headcount check');
  // Mari and Sandy read it.
  await openChatAtLatest(mari.page);
  await expect(message(mari.page, 'Headcount check')).toBeVisible();
  await openChatAtLatest(sandy.page);
  await expect(message(sandy.page, 'Headcount check')).toBeVisible();
  const seen = mine.getByRole('button', { name: 'Seen by 2' });
  await expect(seen).toBeVisible();
  await seen.click();
  const list = page.getByRole('dialog', { name: 'Seen by 2' });
  await expect(list.getByText('Marisol', { exact: true })).toBeVisible();
  await expect(list.getByText('Sandy', { exact: true })).toBeVisible();
  await list.getByRole('button', { name: 'Close' }).click();

  // Sandy starts typing; Dusty and Mari see it, and it goes once she sends.
  await composer(sandy.page).pressSequentially('Yep, got it');
  await expect(page.getByText('Sandy is typing…')).toBeVisible();
  await expect(mari.page.getByText('Sandy is typing…')).toBeVisible();
  await sandy.page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(message(page, 'Yep, got it')).toBeVisible();
  await expect(page.getByText('Sandy is typing…')).toHaveCount(0);
});

test('muting: for an hour, mentions only and unmute; Settings shows it', async () => {
  const { page } = mari;
  await openChatAtLatest(page);
  await page.getByRole('button', { name: 'Mute and notifications' }).click();
  let sheet = page.getByRole('dialog', { name: 'Chat notifications' });
  await expect(sheet.getByRole('status')).toHaveText('Not muted · every message notifies you');
  await sheet.getByRole('radio', { name: 'For 1 hour' }).check();
  await expect(sheet.getByRole('status')).toHaveText(
    /^Muted until (tomorrow, )?\d{1,2}:\d{2} [AP]M$/,
  );
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toHaveCount(0);
  // The bell says so.
  await expect(
    page.getByRole('button', { name: 'Mute and notifications, muted', exact: true }),
  ).toBeVisible();

  // Settings' Notifications screen shows it, and opens the same sheet.
  await page.goto('/settings');
  await page.getByRole('link', { name: /^Notifications/ }).click();
  const row = page.getByRole('button', { name: /^Chat mute/ });
  await expect(row).toContainText(/Muted until (tomorrow, )?\d{1,2}:\d{2} [AP]M/);
  await row.click();
  sheet = page.getByRole('dialog', { name: 'Chat notifications' });
  await expect(sheet.getByRole('radio', { name: 'For 1 hour' })).toBeVisible();
  await expect(sheet.getByRole('status')).toHaveText(/^Muted until/);
  // Unmute, and only mentions from now on.
  await sheet.getByRole('button', { name: 'Unmute' }).click();
  await sheet.getByRole('switch', { name: /Mentions only/ }).check();
  await expect(sheet.getByRole('status')).toHaveText('Not muted · only @mentions notify you');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(row).toContainText('Mentions only');

  // The chat's own button opens it with the same settings; back to every message.
  await page.goto('/chat');
  const bell = page.getByRole('button', { name: /^Mute and notifications/ });
  await expect(bell).toHaveAccessibleName('Mute and notifications, mentions only');
  await bell.click();
  sheet = page.getByRole('dialog', { name: 'Chat notifications' });
  const only = sheet.getByRole('switch', { name: /Mentions only/ });
  await expect(only).toBeChecked();
  await only.uncheck();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(bell).toHaveAccessibleName('Mute and notifications');
  await page.goto('/settings/notifications');
  await expect(page.getByRole('button', { name: /^Chat mute/ })).toContainText('Not muted');
});

test('with no signal, messages wait, then send by themselves once the signal is back, once each', async () => {
  const { page, context } = sandy;
  await openChatAtLatest(page);
  // The app's files are cached, as on a phone that has opened it before.
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await openChatAtLatest(owner.page);

  await context.setOffline(true);
  await send(page, 'No bars out here');
  await send(page, 'Second try from the ridge');
  const first = message(page, 'No bars out here');
  const second = message(page, 'Second try from the ridge');
  await expect(first.getByText('Waiting for signal')).toBeVisible();
  await expect(second.getByText('Waiting for signal')).toBeVisible();
  await expect(message(owner.page, 'No bars out here')).toHaveCount(0);

  // Back in range: no tap needed.
  await context.setOffline(false);
  await expect(first.getByText('Waiting for signal')).toHaveCount(0);
  await expect(second.getByText('Waiting for signal')).toHaveCount(0);
  await expect(first.getByText('Sending…')).toHaveCount(0);
  await expect(message(owner.page, 'No bars out here')).toHaveCount(1);
  await expect(message(owner.page, 'Second try from the ridge')).toHaveCount(1);
  // In the order they were written, and still once each after a fresh load.
  await openChatAtLatest(owner.page);
  await expect(message(owner.page, 'No bars out here')).toHaveCount(1);
  await expect(message(owner.page, 'Second try from the ridge')).toHaveCount(1);
  expect(
    await comesBefore(
      message(owner.page, 'No bars out here'),
      message(owner.page, 'Second try from the ridge'),
    ),
  ).toBe(true);
  await openChatAtLatest(page);
  await expect(message(page, 'No bars out here')).toHaveCount(1);
});

test('a late message goes back to where it was written; someone reading is told it arrived', async () => {
  const { page } = owner;
  // Dusty has the whole chat loaded and is at the newest message.
  await openChatAtLatest(page);
  await loadAllHistory(page);
  await page.getByRole('button', { name: 'Jump to latest' }).click();
  // A screenful of trail reports, written now.
  for (let i = 1; i <= 10; i++) await postApi(mari.page, `Trail report ${i}`);
  const lastReport = message(page, 'Trail report 10');
  await expect.poll(() => inView(lastReport)).toBe(true);

  // Sandy's phone finally sends what she wrote three minutes ago.
  const late = await postApi(sandy.page, 'Lost signal at the wash, all good here', {
    writtenAt: Date.now() - 3 * 60_000,
  });
  expect(late.late).toBe(true);
  const chip = page.getByRole('button', { name: '1 earlier message arrived' });
  await expect(chip).toBeVisible();
  const msg = message(page, 'Lost signal at the wash');
  expect(await inView(msg)).toBe(false);
  // It sits above the reports written after it, though it arrived after them.
  expect(await comesBefore(msg, message(page, /Trail report 1$/))).toBe(true);
  await chip.click();
  await expect.poll(() => inView(msg)).toBe(true);
  await expect(chip).toHaveCount(0);
  const [written, arrived] = await page.evaluate(
    (times) =>
      times.map((t) =>
        new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(t),
      ),
    [late.writtenAt, late.createdAt],
  );
  await expect(msg.getByText(`Written offline at ${written} · arrived ${arrived}`)).toBeVisible();
});

test('a new member joins, sees the chat and posts', async () => {
  const today = campToday();
  const start = addDays(today, 10);
  await makeTrip(owner.page, {
    name: 'Golden Hour',
    startDate: start,
    endDate: addDays(start, 3),
    offRamp: OFF_RAMP,
    organizerIds: [ownerId],
  });
  jess = await joinWithInvite(cast, await createInvite(owner), {
    first: 'Jess',
    last: 'Park',
  });
  const { page } = jess;
  await openChat(page);
  await expect(page.getByText('4 members')).toBeVisible();

  await send(page, 'Hi all, Jess here, Sandy’s cousin');
  await expect(message(page, 'Jess here')).toBeVisible();

  // The other members see it, with the updated count.
  await openChatAtLatest(mari.page);
  await expect(message(mari.page, 'Jess here')).toHaveAccessibleName(/^Jess, /);
  await expect(mari.page.getByText('4 members')).toBeVisible();
});

test('on a desktop: Thread, Pins and Members beside the chat, the hover toolbar, and Enter to send', async () => {
  const desk = await cast.add('Dusty on a desktop', {
    viewport: { width: 1440, height: 900 },
    signedInLike: owner,
  });
  const { page } = desk;
  await openChatAtLatest(page);

  // With a long history, the chat and sidebar still match the window height and scroll inside
  // .chat-scroll, keeping the newest message and composer on-screen without scrolling the page.
  await expectDesktopChatFitsViewport(page, { shouldScroll: true });
  const latestRect = await message(page, 'Jess here').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom) };
  });
  expect(latestRect.top).toBeGreaterThanOrEqual(0);
  expect(latestRect.bottom).toBeLessThanOrEqual(900);

  // Also fits narrower desktop windows above the 1024px breakpoint and keeps narrow viewports working.
  await page.setViewportSize({ width: 1100, height: 800 });
  await openChatAtLatest(page);
  await expectDesktopChatFitsViewport(page, { shouldScroll: true });

  await page.setViewportSize({ width: 800, height: 900 });
  await openChatAtLatest(page);
  const narrow = await page.evaluate(() => {
    const screen = document.querySelector('.chat-screen')?.getBoundingClientRect();
    const tabbar = document.querySelector('.tabbar')?.getBoundingClientRect();
    const box = document
      .querySelector('.chat-main textarea[role="combobox"]')
      ?.getBoundingClientRect();
    return {
      innerHeight: window.innerHeight,
      screenHeight: screen ? Math.round(screen.height) : 0,
      screenBottom: screen ? Math.round(screen.bottom) : 0,
      tabbarTop: tabbar ? Math.round(tabbar.top) : 0,
      composerBottom: box ? Math.round(box.bottom) : 0,
    };
  });
  expect(narrow.screenHeight).toBeGreaterThan(0);
  expect(narrow.screenBottom).toBeLessThanOrEqual(narrow.tabbarTop + 1);
  expect(narrow.composerBottom).toBeLessThanOrEqual(narrow.screenBottom);

  await page.setViewportSize({ width: 1440, height: 900 });
  await openChatAtLatest(page);
  const panel = page.getByRole('complementary', { name: 'Side panel' });
  // Pins first.
  await expect(panel.getByRole('button', { name: /^Go to the message from/ })).toHaveCount(2);

  // Members: the header's count opens the list.
  await page.getByRole('button', { name: /^4 members\. Show the member list/ }).click();
  const members = panel.getByRole('list', { name: 'Members' });
  await expect(members.getByRole('button', { name: /^Dusty \(you\)/ })).toContainText('Admin');
  const jessRow = members.getByRole('button', { name: /^Jess/ });
  await expect(jessRow).toBeVisible();
  await jessRow.click();
  await expect(jessRow).toContainText('Jess Park');
  const marisol = members.getByRole('button', { name: /^Marisol/ });
  await marisol.click();
  await expect(marisol).toContainText('Marisol Vega');

  // Hovering a message shows React · Reply in thread · More.
  const msg = message(page, 'Jess here');
  await msg.hover();
  const tools = msg.getByRole('toolbar', { name: 'Actions for Jess’s message' });
  await expect(tools.getByRole('button', { name: 'React' })).toBeVisible();
  await expect(tools.getByRole('button', { name: 'More actions' })).toBeVisible();
  await tools.getByRole('button', { name: 'React' }).click();
  const picker = page.getByRole('dialog', { name: 'React' });
  await picker.getByRole('button', { name: 'Close' }).click();
  await expect(picker).toHaveCount(0);
  await msg.hover();
  await tools.getByRole('button', { name: 'Reply in thread' }).click();
  // The thread opens in the panel, beside the chat.
  await expect(page).toHaveURL(at('/chat'));
  const thread = panel.getByRole('log', { name: 'Thread' });
  await expect(message(thread, 'Jess here')).toBeVisible();
  await expect(panel.getByText('Replies notify Jess and people in this thread')).toBeVisible();
  const replyBox = panel.getByRole('combobox', { name: 'Reply in thread' });
  const panelRect = await panel.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) };
  });
  expect(panelRect).toEqual({ top: 0, bottom: 900, height: 900 });
  const replyRect = await replyBox.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom) };
  });
  expect(replyRect.top).toBeGreaterThanOrEqual(0);
  expect(replyRect.bottom).toBeLessThanOrEqual(900);
  await replyBox.fill('Welcome, Jess!');
  await replyBox.press('Enter');
  await expect(message(thread, 'Welcome, Jess!')).toBeVisible();
  await expect(replyBox).toHaveValue('');

  // Shift+Enter starts a new line; Enter sends.
  const box = composer(page);
  await box.fill('Shopping list:');
  await box.press('Shift+Enter');
  await box.pressSequentially('ice, limes');
  await expect(box).toHaveValue('Shopping list:\nice, limes');
  await box.press('Enter');
  await expect(box).toHaveValue('');
  const sent = message(page, 'ice, limes');
  await expect(sent).toBeVisible();
  expect(await sent.locator('p').first().innerText()).toBe('Shopping list:\nice, limes');
  await expect(message(jess.page, 'ice, limes')).toBeVisible();
});

test('a nickname change is posted in the chat', async () => {
  const { page } = owner;
  await page.goto(`/people/${mariId}`);
  await page.getByRole('button', { name: 'Change nickname' }).click();
  const sheet = page.getByRole('dialog', { name: 'Change nickname' });
  await sheet.getByLabel('New nickname').fill('Mojave Mari');
  await expect(sheet.getByText('Dusty changed Marisol’s nickname to Mojave Mari')).toBeVisible();
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Marisol is now Mojave Mari. Posted in chat.' }),
  ).toBeVisible();

  await openChatAtLatest(sandy.page);
  await expect(
    chatLog(sandy.page).getByRole('link', {
      name: 'Dusty changed Marisol’s nickname to Mojave Mari',
    }),
  ).toBeVisible();
  // Mari reads it as hers.
  await openChatAtLatest(mari.page);
  await expect(
    chatLog(mari.page).getByRole('link', { name: 'Dusty changed your nickname to Mojave Mari' }),
  ).toBeVisible();
  // Her messages carry the new name.
  await expect(message(sandy.page, 'Trail report 10')).toHaveAccessibleName(/^Mojave Mari, /);
  await openChatAtLatest(jess.page);
  await expect(
    chatLog(jess.page).getByRole('link', {
      name: 'Dusty changed Marisol’s nickname to Mojave Mari',
    }),
  ).toBeVisible();
});

test('online indicators update live as green/red dots in the member list only', async () => {
  // Dusty, Marisol, Sandy and Jess all have the app open right now.
  await openChatAtLatest(sandy.page);
  await send(sandy.page, 'Checking online dot');
  await openChatAtLatest(owner.page);
  const headerBtn = owner.page.getByRole('button', {
    name: /^4 members\. Show the member list$/,
  });
  await expect(headerBtn).toBeVisible();
  await expect(headerBtn).not.toContainText('online');
  // Message avatars in chat carry no online indicator.
  const sandyMsg = message(owner.page, 'Checking online dot');
  await expect(sandyMsg.locator('.online-dot, .presence-dot')).toHaveCount(0);

  // Tapping the mobile header opens the Members sheet with live green/red online dots.
  await headerBtn.click();
  const sheet = owner.page.getByRole('dialog', { name: 'Members' });
  await expect(sheet).toBeVisible();
  const members = sheet.getByRole('list', { name: 'Members' });
  const dustyRow = members.getByRole('button', { name: /^Dusty \(you\)/ });
  const sandyRow = members.getByRole('button', { name: /^Sandy/ });
  const jessRow = members.getByRole('button', { name: /^Jess/ });
  await expect(dustyRow.locator('.online-dot.is-online')).toHaveCount(1);
  await expect(sandyRow.locator('.online-dot.is-online')).toHaveCount(1);
  await expect(jessRow.locator('.online-dot.is-online')).toHaveCount(1);

  // Sandy goes offline (closes her app): her dot switches live from green to red without a reload.
  await sandy.context.close();
  await expect(sandyRow.locator('.online-dot.is-offline')).toHaveCount(1);
  await expect(sandyRow.locator('.online-dot.is-online')).toHaveCount(0);
  await expect(dustyRow.locator('.online-dot.is-online')).toHaveCount(1);
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(headerBtn).toBeVisible();
});
