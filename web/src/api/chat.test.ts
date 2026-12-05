import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { OutboxItem } from '../lib/outbox';
import { DUSTY, msg } from '../screens/chat/testMessages';
import {
  applyChanges,
  applyPage,
  applyToThread,
  inMainChat,
  markRead,
  mergeIntoWindow,
  mergeMessages,
  pendingFor,
  resetChatSession,
  withPending,
  type ChatWindow,
} from './chat';
import { signedOut } from './queries';

const win = (over: Partial<ChatWindow> = {}): ChatWindow => ({
  messages: [],
  hasBefore: false,
  hasAfter: false,
  rev: 10,
  readSeqAtOpen: 0,
  focus: null,
  epoch: 1,
  ...over,
});

const ids = (w: { messages: Array<{ id: string }> }) => w.messages.map((m) => m.id);

const pending = (
  clientId: string,
  writtenAt: number,
  threadId: string | null = null,
): OutboxItem => ({
  clientId,
  userId: DUSTY.id,
  writtenAt,
  body: { text: 'out here' },
  show: { kind: 'text', text: 'out here', replyTo: null, threadId, alsoInChat: false, summary: '' },
  prepare: null,
  attempts: 0,
  nextAt: writtenAt,
  offline: false,
  failed: null,
});

describe('the chat message store', () => {
  it('orders by when written, then by arrival, and replaces by id', () => {
    const a = msg({ id: 'a', writtenAt: 100, seq: 5 });
    const b = msg({ id: 'b', writtenAt: 100, seq: 3 });
    const c = msg({ id: 'c', writtenAt: 50, seq: 9 });
    const merged = mergeMessages([a], [b, c]);
    expect(merged.map((m) => m.id)).toEqual(['c', 'b', 'a']);
    const edited = mergeMessages(merged, [{ ...a, text: 'edited' }]);
    expect(edited.map((m) => m.id)).toEqual(['c', 'b', 'a']);
    expect(edited[2]!.text).toBe('edited');
  });

  it('keeps thread-only replies out of the main chat', () => {
    expect(inMainChat(msg({ id: 'r', threadId: 't' }))).toBe(false);
    expect(inMainChat(msg({ id: 'r', threadId: 't', alsoInChat: true }))).toBe(true);
    const w = mergeIntoWindow(win(), [
      msg({ id: 'r', threadId: 't' }),
      msg({ id: 's', threadId: 't', alsoInChat: true }),
    ]);
    expect(ids(w)).toEqual(['s']);
  });

  it('adds changes inside the loaded stretch, replaces shown ones and skips ones beyond it', () => {
    const shown = win({
      messages: [
        msg({ id: 'a', writtenAt: 100, seq: 1 }),
        msg({ id: 'b', writtenAt: 200, seq: 2 }),
      ],
      hasBefore: true,
      hasAfter: true,
    });
    const next = applyChanges(shown, {
      rev: 12,
      reset: false,
      messages: [
        msg({ id: 'late', writtenAt: 150, seq: 40, late: true }),
        msg({ id: 'b', writtenAt: 200, seq: 2, text: 'edited' }),
        msg({ id: 'older', writtenAt: 10, seq: 41 }),
        msg({ id: 'newer', writtenAt: 900, seq: 42 }),
      ],
    });
    expect(ids(next)).toEqual(['a', 'late', 'b']);
    expect(next.messages[2]!.text).toBe('edited');
    expect(next.rev).toBe(12);
  });

  it('adds new messages at the bottom when the newest are loaded', () => {
    const shown = win({ messages: [msg({ id: 'a', writtenAt: 100 })], hasBefore: true });
    const next = applyChanges(shown, {
      rev: 11,
      reset: false,
      messages: [msg({ id: 'new', writtenAt: 500, seq: 2 })],
    });
    expect(ids(next)).toEqual(['a', 'new']);
  });

  it('drops a message that moved into a thread only', () => {
    const shown = win({ messages: [msg({ id: 'a' })] });
    const next = mergeIntoWindow(shown, [msg({ id: 'a', threadId: 't' })]);
    expect(ids(next)).toEqual([]);
  });

  it('merges older and newer pages and keeps their "more" flags', () => {
    const shown = win({
      messages: [msg({ id: 'b', writtenAt: 200 })],
      hasBefore: true,
      hasAfter: true,
    });
    const older = applyPage(
      shown,
      {
        messages: [msg({ id: 'a', writtenAt: 100 }), msg({ id: 'b', writtenAt: 200 })],
        hasBefore: false,
        hasAfter: true,
      },
      'before',
    );
    expect(ids(older)).toEqual(['a', 'b']);
    expect(older).toMatchObject({ hasBefore: false, hasAfter: true });
    const newer = applyPage(
      older,
      { messages: [msg({ id: 'c', writtenAt: 300 })], hasBefore: true, hasAfter: false },
      'after',
    );
    expect(ids(newer)).toEqual(['a', 'b', 'c']);
    expect(newer).toMatchObject({ hasBefore: false, hasAfter: false });
  });

  it('updates an open thread with its first message and new replies', () => {
    const root = msg({ id: 'root', writtenAt: 100 });
    const view = { root, replies: [msg({ id: 'r1', threadId: 'root', writtenAt: 200 })] };
    const next = applyToThread(view, [
      { ...root, thread: { count: 2, lastAt: 300, people: [] } },
      msg({ id: 'r2', threadId: 'root', writtenAt: 300 }),
      msg({ id: 'elsewhere', threadId: 'other', writtenAt: 250 }),
    ]);
    expect(next.root.thread?.count).toBe(2);
    expect(next.replies.map((m) => m.id)).toEqual(['r1', 'r2']);
    expect(applyToThread(view, [msg({ id: 'x' })])).toBe(view);
  });

  it('shows outbox items as yours until the server has them, without doubles', () => {
    const server = [
      msg({ id: 'a', writtenAt: 100, seq: 1 }),
      msg({ id: 'b', writtenAt: 300, seq: 2, clientId: 'arrived1', author: DUSTY }),
    ];
    const shown = withPending(server, [pending('arrived1', 300), pending('waiting1', 200)], DUSTY);
    expect(shown.map((s) => s.m.id)).toEqual(['a', 'pending:waiting1', 'b']);
    expect(shown[1]!.pending?.clientId).toBe('waiting1');
    expect(shown[1]!.m.author).toEqual(DUSTY);
  });

  it('keeps thread replies in the outbox to their thread', () => {
    const items = [pending('main0000', 1), pending('thread00', 2, 'root')];
    expect(pendingFor(items, null).map((i) => i.clientId)).toEqual(['main0000']);
    expect(pendingFor(items, 'root').map((i) => i.clientId)).toEqual(['thread00']);
  });
});

describe('marking read across sign-ins in one tab', () => {
  afterEach(() => {
    resetChatSession();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('forgets the last person’s read point when they sign out', async () => {
    vi.useFakeTimers();
    const sent: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_path: string, init?: RequestInit) => {
        sent.push((JSON.parse(String(init?.body)) as { seq: number }).seq);
        return new Response(JSON.stringify({ lastReadSeq: 0, unread: 0 }), { status: 200 });
      }),
    );
    const client = new QueryClient();
    // Big Mike reads up to 900.
    markRead(client, 900);
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual([900]);
    // He signs out; Sandy signs in on the same tab and reads up to 500.
    signedOut(client);
    markRead(client, 500);
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual([900, 500]);
  });
});
