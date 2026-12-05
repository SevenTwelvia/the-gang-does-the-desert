import { expect, type Locator, type Page } from '@playwright/test';
import { callApi } from './trips';

/** The group chat's name, as its header and message box show it. */
export const CHAT_NAME = 'The Gang';

/** The Chat tab on a phone, or the Chat link in the sidebar on a desktop. */
export function chatTab(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Chat/ });
}

/** The Home tab (in-app, so what the chat was doing, like marking read, carries on). */
export function homeTab(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Home' });
}

/** The main chat's messages (a role="log" region). */
export function chatLog(page: Page): Locator {
  return page.getByRole('log', { name: `Messages in ${CHAT_NAME}` });
}

/** A thread's messages: its first message and the replies. */
export function threadLog(page: Page): Locator {
  return page.getByRole('log', { name: 'Thread' });
}

/** The message (an article labelled "<nickname>, <time>") whose text has this in it. */
export function message(where: Page | Locator, text: string | RegExp): Locator {
  const scope = 'getByRole' in where && 'goto' in where ? chatLog(where) : where;
  return scope.getByRole('article').filter({ hasText: text });
}

/** The chat's message box. */
export function composer(page: Page): Locator {
  return page.getByRole('combobox', { name: `Message ${CHAT_NAME}` });
}

/** Opens the chat and waits for its messages. */
export async function openChat(page: Page, query = ''): Promise<void> {
  await page.goto(`/chat${query}`);
  // (An empty log has no size, so it's attached rather than visible.)
  await expect(chatLog(page)).toBeAttached();
}

/** Waits for the browser to draw twice, so what the list does in its next frame has happened. */
export async function nextFrames(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
}

/**
 * Opens the chat and goes to the newest message (it opens at the first unread one, which may
 * be a page or more above).
 */
export async function openChatAtLatest(page: Page): Promise<void> {
  await openChat(page);
  await expect(chatLog(page).locator('[data-row]').first()).toBeVisible();
  await nextFrames(page);
  const jump = page.getByRole('button', { name: 'Jump to latest' });
  if (await jump.isVisible()) {
    await jump.click();
    await expect(jump).toHaveCount(0);
  }
}

/** Types a message in the main chat and taps Send. */
export async function send(page: Page, text: string): Promise<void> {
  const box = composer(page);
  await box.fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(box).toHaveValue('');
}

/**
 * Opens a message's actions: a tap on its time where it shows one, else a right-click (the
 * stand-in for a long-press, which opens the same sheet).
 */
export async function openActions(msg: Locator): Promise<Locator> {
  const page = msg.page();
  const time = msg.getByRole('button', { name: /Options for this message$/ });
  if (await time.count()) await time.click();
  else await msg.click({ button: 'right' });
  const sheet = page.getByRole('dialog', { name: 'Message' });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** Picks one of the actions sheet's rows ("Pin", "Edit", "Reply in thread"…). */
export async function act(msg: Locator, action: string | RegExp): Promise<void> {
  const sheet = await openActions(msg);
  await sheet
    .getByRole(
      'button',
      typeof action === 'string' ? { name: action, exact: true } : { name: action },
    )
    .click();
  await expect(sheet).toHaveCount(0);
}

let counter = 0;

/** A fresh clientId, as the phone makes for each message. */
export function clientId(): string {
  counter += 1;
  return `e2e-${Date.now().toString(36)}-${counter}`;
}

export interface SentMessage {
  id: string;
  seq: number;
  text: string;
  writtenAt: number;
  createdAt: number;
  late: boolean;
}

/** Posts a message through the API, as whoever is signed in on the page. */
export async function postApi(
  page: Page,
  text: string,
  extra: {
    writtenAt?: number;
    threadId?: string;
    alsoInChat?: boolean;
    replyTo?: string;
    mentions?: string[];
  } = {},
): Promise<SentMessage> {
  return callApi<SentMessage>(page, 'POST', '/api/chat/messages', {
    clientId: clientId(),
    text,
    ...extra,
  });
}

/** Whether the element is inside the chat's scrolling area right now. */
export async function inView(el: Locator): Promise<boolean> {
  return el.evaluate((node) => {
    const scroller = node.closest('.chat-scroll, .thread-scroll') ?? document.documentElement;
    const box = scroller.getBoundingClientRect();
    const r = node.getBoundingClientRect();
    return r.bottom > box.top && r.top < box.bottom;
  });
}

/** Scrolls to the top until the whole history has loaded (it loads 50 at a time). */
export async function loadAllHistory(page: Page): Promise<void> {
  const start = page.getByText('The start of the chat');
  await expect(async () => {
    await chatLog(page).evaluate((log) => {
      const scroller = log.closest('.chat-scroll');
      if (scroller) scroller.scrollTop = 0;
    });
    await expect(start).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
}

/** Whether one message comes before another in the list (chat order). */
export async function comesBefore(a: Locator, b: Locator): Promise<boolean> {
  const other = await b.elementHandle();
  return a.evaluate(
    (node, then) =>
      !!then && !!(node.compareDocumentPosition(then) & Node.DOCUMENT_POSITION_FOLLOWING),
    other,
  );
}
