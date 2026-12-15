// The chat screen put together, against a fake server: it opens, shows the header, banners and
// messages, and a message typed in the box shows at once and is sent with a clientId.

import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter } from 'react-router';
import type { ChatState, Me, MessagePage } from '@dg/shared/client';
import { chatKeys, resetChatSession, setOnlineUsers } from '../../api/chat';
import { measureClock } from '../../lib/clock';
import { clearOutbox } from '../../lib/outbox';
import { MeProvider, ToastProvider } from '../../session';
import { Chat } from './Chat';
import { Pins } from './Pins';
import { Thread } from './Thread';
import { DUSTY, MIKE, SANDY, msg } from './testMessages';

const NOON = new Date(2028, 0, 28, 12, 0).getTime();

const me = {
  ...DUSTY,
  isAdmin: false,
  isOwner: false,
  status: 'active',
  lockScreenPreview: 'full',
} as unknown as Me;

const pinned = msg({
  id: 'm1',
  seq: 1,
  author: MIKE,
  text: 'Meet at the Exit 42 gas station, 10 AM Thu',
  writtenAt: NOON - 3_600_000,
  pinned: { by: MIKE, at: NOON - 3_000_000 },
});
const tacos = msg({
  id: 'm2',
  seq: 2,
  author: SANDY,
  text: 'Tacos at *6*',
  writtenAt: NOON - 60_000,
  thread: { count: 2, lastAt: NOON - 30_000, people: [MIKE] },
});

const state: ChatState = {
  lastReadSeq: 2,
  unread: 0,
  firstUnreadId: null,
  pins: [pinned],
  pinCount: 1,
  bookmarkCount: 0,
  mute: { until: null, mentionsOnly: false },
  memberCount: 16,
  guestCount: 1,
  guestWindows: [
    {
      person: { ...SANDY, id: 'p-jess', nickname: 'Jess', kind: 'guest' },
      tripId: 't1',
      tripName: 'Golden Hour',
      going: true,
      from: new Date(2028, 0, 9).getTime(),
      to: new Date(2028, 1, 7).getTime(),
      lastDay: '2028-02-06',
    },
  ],
  canPost: true,
  isGuest: false,
  giphy: null,
  transcripts: false,
  addToMediaDefault: false,
  rev: 5,
  reigning: [],
};

let posted: Array<Record<string, unknown>> = [];
/** The message-page requests made, as their query strings. */
let pages: string[] = [];
/** Mutable titles updated by PUT /api/chat/messages/:id/title during a test. */
let sharedTitles: Record<string, string | null> = {};

const taco = msg({
  id: 'r1',
  seq: 3,
  author: MIKE,
  text: 'Taco bar is go',
  threadId: 'm2',
  writtenAt: NOON - 40_000,
});

const withTitle = <T extends typeof pinned>(m: T): T =>
  m.id in sharedTitles ? { ...m, title: sharedTitles[m.id] ?? null } : m;

function answer(path: string, init?: RequestInit): unknown {
  const url = new URL(path, 'http://app.test');
  if (init?.method === 'POST' && url.pathname === '/api/chat/messages') {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    posted.push(body);
    // The server is slow: the message stays "Sending…" for the test to see.
    return new Promise(() => undefined);
  }
  const titleMatch = /^\/api\/chat\/messages\/([^/]+)\/title$/.exec(url.pathname);
  if (init?.method === 'PUT' && titleMatch) {
    const id = decodeURIComponent(titleMatch[1]!);
    const body = JSON.parse(String(init.body)) as { title: string | null };
    sharedTitles[id] = body.title;
    const base = id === pinned.id ? pinned : tacos;
    return withTitle(base);
  }
  switch (url.pathname) {
    case '/api/chat':
      return { ...state, pins: [withTitle(pinned)] };
    case '/api/chat/messages':
      pages.push(url.search);
      // ?around=r1, a reply only in its thread, gets the page around its thread's first message.
      return {
        messages: [withTitle(pinned), withTitle(tacos)],
        hasBefore: false,
        hasAfter: false,
      } satisfies MessagePage;
    case '/api/chat/assets':
      return { emoji: [], stickers: [], gifs: [] };
    case '/api/chat/pins':
      return { messages: [withTitle(pinned)] };
    case '/api/chat/bookmarks':
      return { messages: [] };
    case '/api/chat/threads':
      return {
        threads: [
          {
            root: withTitle(tacos),
            count: 1,
            lastAt: taco.writtenAt,
            people: [MIKE],
          },
        ],
      };
    case '/api/chat/threads/m2':
    case '/api/chat/threads/r1':
      return {
        root: withTitle(tacos),
        replies: [taco],
      };
    case '/api/chat/read':
      return { lastReadSeq: 2, unread: 0 };
    case '/api/chat/members':
      return {
        members: [DUSTY, MIKE, SANDY],
        guests: [],
      };
    case '/api/people':
      return { people: [] };
    case '/api/home':
      return {
        current: null,
        mode: 'none',
        upcoming: [],
        past: [],
        canCreateTrip: false,
        alerts: [],
        hiddenAlerts: [],
        money: null,
        media: null,
      };
    default:
      return {};
  }
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/chat', element: createElement(Chat) },
      { path: '/chat/thread/:id', element: createElement(Thread) },
      { path: '/chat/pins', element: createElement(Pins) },
    ],
    { initialEntries: [path] },
  );
  const app = createElement(RouterProvider, { router });
  const view = render(
    createElement(QueryClientProvider, {
      client,
      children: createElement(ToastProvider, {
        children: createElement(MeProvider, { me, children: app }),
      }),
    }),
  );
  return { ...view, client, router };
}

describe('the chat screen', () => {
  beforeEach(() => {
    posted = [];
    pages = [];
    sharedTitles = {};
    // Each test starts with an empty outbox (an earlier test's send never finishes).
    clearOutbox();
    resetChatSession();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init?: RequestInit) => {
        const data = await answer(path, init);
        return new Response(JSON.stringify(data), { status: 200 });
      }),
    );
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })),
    );
    Element.prototype.scrollIntoView = vi.fn();
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
  });

  afterEach(() => {
    cleanup();
    resetChatSession();
    vi.unstubAllGlobals();
  });

  it('opens with the header, the banners and the messages', async () => {
    renderAt('/chat');
    expect(await screen.findByRole('article', { name: /^Sandy, / })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'The Gang' })).toBeTruthy();
    expect(screen.getByText('16 members + 1 guest')).toBeTruthy();
    expect(screen.getByText('Pinned · 1 of 1')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All 1 pins and your bookmarks' })).toBeTruthy();
    expect(screen.getByText('Jess (guest)')).toBeTruthy();
    expect(screen.getByText('2 replies')).toBeTruthy();
    expect(screen.getByRole('log', { name: 'Messages in The Gang' })).toBeTruthy();
    // *6* is bold, never raw markup.
    expect(screen.getByText('6').tagName).toBe('STRONG');
  });

  it('shows online indicators in the header, on message avatars and in the member sheet', async () => {
    setOnlineUsers([DUSTY.id, SANDY.id]);
    renderAt('/chat');
    const sandyMsg = await screen.findByRole('article', { name: /^Sandy, / });
    const mikeMsg = screen.getByRole('article', { name: /^Big Mike, / });
    expect(screen.getByText('2 online')).toBeTruthy();
    // Sandy is online so her message avatar shows a presence dot; Big Mike is offline.
    expect(sandyMsg.querySelector('.presence-dot')).not.toBeNull();
    expect(mikeMsg.querySelector('.presence-dot')).toBeNull();

    // Tapping the header member count opens the Members sheet with online members sorted first.
    fireEvent.click(
      screen.getByRole('button', {
        name: '16 members + 1 guest. Show the member list, 2 online',
      }),
    );
    const list = await screen.findByRole('list', { name: 'Members' });
    const buttons = Array.from(list.querySelectorAll('button'));
    expect(buttons.map((b) => b.textContent)).toEqual([
      'DTDusty (you)Online',
      'STSandyOnline',
      'BTBig Mike',
    ]);
    expect(buttons[0]!.querySelector('.presence-dot')).not.toBeNull();
    expect(buttons[1]!.querySelector('.presence-dot')).not.toBeNull();
    expect(buttons[2]!.querySelector('.presence-dot')).toBeNull();
  });

  it('shows a sent message at once and sends it with a clientId and the tap time', async () => {
    renderAt('/chat');
    await screen.findByRole('article', { name: /^Sandy, / });
    const box = screen.getByRole('combobox', { name: 'Message The Gang' });
    fireEvent.change(box, { target: { value: 'On my way' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('On my way')).toBeTruthy();
    expect(await screen.findByText('Sending…')).toBeTruthy();
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ text: 'On my way', mentions: [] });
    expect(posted[0]!.clientId).toEqual(expect.any(String));
    expect(posted[0]!.writtenAt).toEqual(expect.any(Number));
  });

  it('stamps the written time on the server’s clock, not a slow device clock', async () => {
    // This device runs 5 minutes slow.
    measureClock(Date.now() + 5 * 60_000, Date.now());
    try {
      renderAt('/chat');
      await screen.findByRole('article', { name: /^Sandy, / });
      const box = screen.getByRole('combobox', { name: 'Message The Gang' });
      fireEvent.change(box, { target: { value: 'Clock check' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(posted).toHaveLength(1));
      expect(posted[0]!.writtenAt as number).toBeGreaterThan(Date.now() + 4 * 60_000);
    } finally {
      measureClock(Date.now(), Date.now());
    }
  });

  it('opens a reply that’s only in its thread (from a notification) in its thread', async () => {
    const { router } = renderAt('/chat?m=r1');
    expect(await screen.findByText('Taco bar is go')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/chat/thread/m2');
    expect(router.state.location.search).toBe('?m=r1');
  });

  it('reloads at the first unread message, not the one it opened at, after a reset', async () => {
    const { client, router } = renderAt('/chat?m=m1');
    await screen.findByRole('article', { name: /^Sandy, / });
    expect(pages).toEqual(['?around=m1']);
    // Opened: the address is tidied.
    await waitFor(() => expect(router.state.location.search).toBe(''));
    // Hours away: too much changed, so the open chat reloads.
    await client.invalidateQueries({ queryKey: chatKeys.window });
    await waitFor(() => expect(pages).toHaveLength(2));
    expect(pages[1]).toBe('');
  });

  it('opens a thread with its replies and the "Also send to chat" switch', async () => {
    renderAt('/chat/thread/m2');
    expect(await screen.findByText('Taco bar is go')).toBeTruthy();
    expect(screen.getByRole('switch', { name: /Also send to chat/ })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Reply in thread' })).toBeTruthy();
  });

  it('lists pins, newest first under "In the chat banner"', async () => {
    renderAt('/chat/pins');
    expect(await screen.findByText('In the chat banner · the newest')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Unpin: Meet at the Exit 42/ })).toBeTruthy();
    expect(screen.getByText('Pins · 1')).toBeTruthy();
  });

  it('gives mobile users direct header access to Threads and Pins & bookmarks', async () => {
    renderAt('/chat');
    const pinsLink = await screen.findByRole('link', { name: 'Pins and bookmarks' });
    expect(pinsLink.getAttribute('href')).toBe('/chat/pins');

    const threadsBtn = screen.getByRole('button', { name: /^Threads/ });
    fireEvent.click(threadsBtn);
    expect(await screen.findByRole('list', { name: 'Threads' })).toBeTruthy();
    expect(screen.getByText('1 reply', { exact: false })).toBeTruthy();
  });

  it('lets users name a thread from the Threads list and displays the title in the Thread header and chat', async () => {
    renderAt('/chat');
    fireEvent.click(await screen.findByRole('button', { name: /^Threads/ }));
    expect(await screen.findByRole('list', { name: 'Threads' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Name thread:/ }));
    const input = await screen.findByLabelText('Title');
    fireEvent.change(input, { target: { value: 'Dinner tacos' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sharedTitles.m2).toBe('Dinner tacos'));
    expect((await screen.findAllByText('Dinner tacos')).length).toBeGreaterThan(0);
  });

  it('shows the thread title in the mobile Thread header and allows renaming it', async () => {
    sharedTitles.m2 = 'Taco night';
    renderAt('/chat/thread/m2');
    expect(await screen.findByRole('heading', { name: 'Taco night' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Edit thread title' }));
    const input = await screen.findByLabelText('Title');
    fireEvent.change(input, { target: { value: 'Friday tacos' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sharedTitles.m2).toBe('Friday tacos'));
    expect(await screen.findByRole('heading', { name: 'Friday tacos' })).toBeTruthy();
  });

  it('lets users name and filter pins in Pins & bookmarks', async () => {
    renderAt('/chat/pins');
    expect(await screen.findByText('In the chat banner · the newest')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Name pin:/ }));
    const input = await screen.findByLabelText('Title');
    fireEvent.change(input, { target: { value: 'Gas station meetup' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sharedTitles.m1).toBe('Gas station meetup'));
    expect(await screen.findByText('Gas station meetup')).toBeTruthy();

    const filter = screen.getByRole('searchbox', { name: 'Filter pins' });
    fireEvent.change(filter, { target: { value: 'meetup' } });
    expect(screen.getByText('Gas station meetup')).toBeTruthy();
    fireEvent.change(filter, { target: { value: 'zzzzz' } });
    expect(screen.getByText('No pins match “zzzzz”.')).toBeTruthy();
  });
});
