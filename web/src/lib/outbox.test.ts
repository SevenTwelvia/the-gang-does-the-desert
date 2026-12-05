import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@dg/shared/client';
import { ApiError } from '../api/client';
import {
  Outbox,
  afterError,
  dueItems,
  failureKind,
  memoryStorage,
  newClientId,
  pendingState,
  registerPrepare,
  retryAll,
  retryDelay,
  retryOne,
  type OutboxItem,
  type SendBody,
} from './outbox';

function item(over: Partial<OutboxItem> = {}): OutboxItem {
  return {
    clientId: 'c1aaaaaaaa',
    userId: 'u1',
    writtenAt: 1000,
    body: { text: 'hi' },
    show: {
      kind: 'text',
      text: 'hi',
      replyTo: null,
      threadId: null,
      alsoInChat: false,
      summary: '',
    },
    prepare: null,
    attempts: 0,
    nextAt: 1000,
    offline: false,
    failed: null,
    ...over,
  };
}

const offline = new ApiError(0, 'network', 'Can’t reach the app');

describe('the outbox rules', () => {
  it('makes URL-safe client ids the server accepts', () => {
    const id = newClientId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(newClientId()).not.toBe(id);
    expect(newClientId((b) => b.fill(255))).toBe('_____________________w');
  });

  it('retries no signal, hiccups, timeouts and "slow down", but not refusals', () => {
    expect(failureKind(offline)).toBe('retry');
    expect(failureKind(new TypeError('fetch failed'))).toBe('retry');
    expect(failureKind(new ApiError(500, 'server_error', 'oops'))).toBe('retry');
    expect(failureKind(new ApiError(503, 'network', 'down'))).toBe('retry');
    expect(failureKind(new ApiError(408, 'server_error', 'slow'))).toBe('retry');
    expect(failureKind(new ApiError(429, 'rate_limited', 'slow down'))).toBe('retry');
    expect(failureKind(new ApiError(400, 'bad_request', 'too long'))).toBe('stop');
    expect(failureKind(new ApiError(403, 'forbidden', 'window closed'))).toBe('stop');
    expect(failureKind(new ApiError(413, 'bad_request', 'too big'))).toBe('stop');
  });

  it('waits a little longer after each failed try, at most 15 seconds', () => {
    expect([1, 2, 3, 4, 5, 20].map(retryDelay)).toEqual([
      2000, 5000, 10_000, 15_000, 15_000, 15_000,
    ]);
  });

  it('sends due items oldest first and skips failed or waiting ones', () => {
    const a = item({ clientId: 'aaaaaaaa', writtenAt: 300 });
    const b = item({ clientId: 'bbbbbbbb', writtenAt: 100 });
    const later = item({ clientId: 'cccccccc', writtenAt: 50, nextAt: 9999 });
    const failed = item({ clientId: 'dddddddd', writtenAt: 10, failed: { message: 'no' } });
    expect(dueItems([a, b, later, failed], 1000).map((i) => i.clientId)).toEqual([
      'bbbbbbbb',
      'aaaaaaaa',
    ]);
  });

  it('backs off after no signal and stops at a refusal', () => {
    const waiting = afterError(item(), offline, 5000);
    expect(waiting).toMatchObject({ attempts: 1, offline: true, nextAt: 7000, failed: null });
    const again = afterError(waiting, offline, 7000);
    expect(again).toMatchObject({ attempts: 2, nextAt: 12_000 });
    const refused = afterError(
      item(),
      new ApiError(403, 'forbidden', 'Your chat window closed.'),
      1,
    );
    expect(refused.failed).toEqual({ message: 'Your chat window closed.' });
  });

  it('tries everything waiting at once when signal returns, and Retry clears a refusal', () => {
    const waiting = item({ nextAt: 50_000, attempts: 3 });
    const failed = item({ clientId: 'ffffffff', failed: { message: 'no' }, nextAt: 50_000 });
    const [w, f] = retryAll([waiting, failed], 2000);
    expect(w!.nextAt).toBe(2000);
    expect(f!.nextAt).toBe(50_000);
    expect(retryOne(failed, 3000)).toMatchObject({ failed: null, attempts: 0, nextAt: 3000 });
  });

  it('says what each pending message is doing', () => {
    expect(pendingState(item(), true)).toBe('sending');
    expect(pendingState(item(), false)).toBe('waiting');
    expect(pendingState(item({ offline: true }), true)).toBe('waiting');
    expect(pendingState(item({ failed: { message: 'x' } }), true)).toBe('failed');
  });
});

describe('the running outbox', () => {
  afterEach(() => vi.restoreAllMocks());

  const sent = (body: SendBody & { clientId: string; writtenAt: number }) =>
    ({ id: `m-${body.clientId}`, clientId: body.clientId, text: body.text }) as ChatMessage;

  const show = item().show;

  it('sends in the order written, stamps writtenAt at the tap and removes what the server has', async () => {
    let now = 1000;
    const bodies: Array<SendBody & { clientId: string; writtenAt: number }> = [];
    const onSent = vi.fn();
    const storage = memoryStorage();
    const box = new Outbox('u1', {
      storage,
      now: () => now,
      send: async (b) => {
        bodies.push(b);
        return sent(b);
      },
      onSent,
    });
    await box.ready;
    box.add({ body: { text: 'one' }, show });
    now = 2000;
    box.add({ body: { text: 'two' }, show });
    await box.flush();
    expect(bodies.map((b) => [b.text, b.writtenAt])).toEqual([
      ['one', 1000],
      ['two', 2000],
    ]);
    expect(onSent).toHaveBeenCalledTimes(2);
    expect(box.snapshot()).toEqual([]);
    expect(await storage.all('u1')).toEqual([]);
  });

  it('keeps a message with no signal, then sends it with the same clientId', async () => {
    let now = 1000;
    let up = false;
    const ids: string[] = [];
    const box = new Outbox('u1', {
      storage: memoryStorage(),
      now: () => now,
      send: async (b) => {
        ids.push(b.clientId);
        if (!up) throw offline;
        return sent(b);
      },
      onSent: () => undefined,
    });
    await box.ready;
    const queued = box.add({ body: { text: 'out here' }, show });
    await box.flush();
    expect(box.snapshot()[0]).toMatchObject({ attempts: 1, offline: true });
    // Not due yet: nothing is sent.
    await box.flush();
    expect(ids).toHaveLength(1);
    up = true;
    now = 2000;
    box.retryAll();
    await box.flush();
    expect(ids).toEqual([queued.clientId, queued.clientId]);
    expect(box.snapshot()).toEqual([]);
  });

  it('stops retrying a refused message but still sends the next one', async () => {
    const box = new Outbox('u1', {
      storage: memoryStorage(),
      now: () => 1000,
      send: async (b) => {
        if (b.text === 'bad') throw new ApiError(400, 'bad_request', 'Keep messages shorter.');
        return sent(b);
      },
      onSent: () => undefined,
    });
    await box.ready;
    box.add({ body: { text: 'bad' }, show });
    box.add({ body: { text: 'fine' }, show });
    await box.flush();
    expect(box.snapshot()).toHaveLength(1);
    expect(box.snapshot()[0]!.failed).toEqual({ message: 'Keep messages shorter.' });
  });

  it('picks up what was queued before a restart, for this person only', async () => {
    const storage = memoryStorage();
    await storage.put(item({ clientId: 'mine0000' }));
    await storage.put(item({ clientId: 'theirs00', userId: 'u2' }));
    const box = new Outbox('u1', {
      storage,
      now: () => 1000,
      send: async () => {
        throw offline;
      },
      onSent: () => undefined,
    });
    await box.ready;
    expect(box.snapshot().map((i) => i.clientId)).toEqual(['mine0000']);
  });

  it('runs a registered step before sending (wave 2 uploads) and keeps its progress', async () => {
    registerPrepare('test-upload', async (it, ctx) => {
      await ctx.save({ uploadId: 'up1' });
      return { uploads: [{ id: (it.prepare!.data as { file: string }).file, caption: '' }] };
    });
    const bodies: SendBody[] = [];
    const box = new Outbox('u1', {
      storage: memoryStorage(),
      now: () => 1000,
      send: async (b) => {
        bodies.push(b);
        return sent(b);
      },
      onSent: () => undefined,
    });
    await box.ready;
    box.add({ body: {}, show, prepare: { kind: 'test-upload', data: { file: 'f1' } } });
    await box.flush();
    expect(bodies[0]!.uploads).toEqual([{ id: 'f1', caption: '' }]);
  });

  it('writes nothing back once stopped (signing out while a message is still sending)', async () => {
    const storage = memoryStorage();
    let fail: (err: unknown) => void = () => undefined;
    const box = new Outbox('u1', {
      storage,
      now: () => 1000,
      send: () =>
        new Promise<ChatMessage>((_, reject) => {
          fail = reject;
        }),
      onSent: () => undefined,
    });
    await box.ready;
    box.add({ body: { text: 'bye' }, show });
    await vi.waitFor(() => expect(box.sending()).not.toBeNull());
    // Signing out: the outbox stops and the device forgets what was waiting.
    box.stop();
    await storage.clear();
    // The send in flight now fails (the session is gone): it isn't saved again.
    fail(new ApiError(401, 'unauthorized', 'Sign in again'));
    await box.settled();
    expect(await storage.all('u1')).toEqual([]);
  });

  it('ends a running step and saves none of its progress once stopped', async () => {
    const storage = memoryStorage();
    let aborted = false;
    let saveLater: () => Promise<void> = async () => undefined;
    registerPrepare('test-slow-upload', async (_it, ctx) => {
      saveLater = () => ctx.save({ uploadId: 'up2' });
      await new Promise<void>((_, reject) => {
        ctx.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(ctx.signal?.reason);
        });
      });
      return {};
    });
    const box = new Outbox('u1', {
      storage,
      now: () => 1000,
      send: async (b) => sent(b),
      onSent: () => undefined,
    });
    await box.ready;
    box.add({ body: {}, show, prepare: { kind: 'test-slow-upload', data: { file: 'f2' } } });
    await vi.waitFor(() => expect(box.sending()).not.toBeNull());
    box.stop();
    await storage.clear();
    await saveLater();
    await box.settled();
    expect(aborted).toBe(true);
    expect(await storage.all('u1')).toEqual([]);
  });
});
