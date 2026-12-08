import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { Client, MARISOL, addMember, makeApp, setupOwner, type TestApp } from './helpers';

let t: TestApp;
let owner: Client;
beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t);
});
afterEach(async () => {
  await t.close();
});

interface Live {
  ws: WebSocket;
  /** The next message from the server (waits for it if needed). */
  next: () => Promise<Record<string, unknown>>;
  closed: Promise<number>;
}

/** Opens the live channel the way the app does: same cookies, same Origin, through the proxy. */
async function connect(c: Client, headers: Record<string, string | null> = {}): Promise<Live> {
  const queue: Record<string, unknown>[] = [];
  const waiting: ((m: Record<string, unknown>) => void)[] = [];
  let closed!: Promise<number>;
  const ws = await t.app.injectWS(
    '/api/live',
    {
      headers: c.headers(headers),
      socket: { remoteAddress: '127.0.0.1', encrypted: false },
    } as never,
    {
      // Listen from the start: the server says hello straight away.
      onInit: (socket: WebSocket) => {
        socket.on('message', (data: Buffer) => {
          const m = JSON.parse(data.toString()) as Record<string, unknown>;
          const w = waiting.shift();
          if (w) w(m);
          else queue.push(m);
        });
        closed = new Promise((resolve) => socket.once('close', (code: number) => resolve(code)));
      },
    },
  );
  const next = () =>
    queue.length
      ? Promise.resolve(queue.shift()!)
      : new Promise<Record<string, unknown>>((resolve) => waiting.push(resolve));
  return { ws, next, closed };
}

describe('live channel', () => {
  it('says hello to a signed-in app', async () => {
    const live = await connect(owner);
    const me = (await owner.me())!;
    expect(await live.next()).toMatchObject({ type: 'hello', userId: me.id });
    live.ws.close();
  });

  it('turns away visitors who aren’t signed in, and other sites', async () => {
    const stranger = await connect(new Client(t));
    expect(await stranger.closed).toBe(4003);
    const evil = await connect(owner, { origin: 'https://evil.example' });
    expect(await evil.closed).toBe(4003);
  });

  it('passes on changes and signs out removed people at once', async () => {
    const { client: mari, me } = await addMember(t, owner, MARISOL);
    const live = await connect(mari);
    expect(await live.next()).toMatchObject({ type: 'hello' });
    await owner.put(`/api/people/${me.id}/nickname`, { nickname: 'Mars' });
    expect(await live.next()).toEqual({ type: 'people-changed' });
    // The change is posted in chat too.
    expect(await live.next()).toMatchObject({ type: 'chat' });

    await owner.post(`/api/admin/members/${me.id}/recovery-code`);
    expect(await live.next()).toMatchObject({ type: 'notification' });

    await owner.post(`/api/admin/members/${me.id}/remove`);
    expect(await live.next()).toEqual({ type: 'signed-out' });
    expect(await live.closed).toBe(4001);
  });
});
