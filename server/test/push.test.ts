import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Me, PushStatus } from '@dg/shared';
import { applyPreview, isPushEndpointAllowed } from '../src/notifications/push';
import {
  Client,
  HOUR,
  MAC_CHROME,
  MARISOL,
  OWNER,
  addMember,
  makeApp,
  setupOwner,
  type TestApp,
} from './helpers';

const keys = () => ({
  p256dh: crypto.randomBytes(65).toString('base64url'),
  auth: crypto.randomBytes(16).toString('base64url'),
});
const appleEndpoint = () =>
  `https://web.push.apple.com/${crypto.randomBytes(24).toString('base64url')}`;
const googleEndpoint = () =>
  `https://fcm.googleapis.com/fcm/send/${crypto.randomBytes(24).toString('base64url')}`;

let t: TestApp;
let owner: Client;
beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t);
});
afterEach(async () => {
  await t.close();
});

async function subscribe(c: Client, endpoint = appleEndpoint()) {
  const res = await c.post<PushStatus>('/api/push/subscriptions', { endpoint, keys: keys() });
  return { res, endpoint };
}

describe('push notifications', () => {
  it('give the app the server’s public key and remember this device', async () => {
    const before = await owner.get<PushStatus>('/api/push');
    expect(before.body.subscribed).toBe(false);
    expect(before.body.publicKey).toMatch(/^[A-Za-z0-9_-]{80,90}$/);
    const { res } = await subscribe(owner);
    expect(res.status).toBe(200);
    expect(res.body.subscribed).toBe(true);
    // The same key after a restart.
    await t.restart();
    expect((await owner.get<PushStatus>('/api/push')).body.publicKey).toBe(before.body.publicKey);
  });

  it('send a test to this device only', async () => {
    const { endpoint } = await subscribe(owner);
    const laptop = owner.newDevice({ userAgent: MAC_CHROME });
    await laptop.signInWithPassword(OWNER.username);
    await subscribe(laptop, googleEndpoint());
    const res = await owner.post('/api/push/test');
    expect(res.body).toEqual({ sent: 1 });
    expect(t.pushes).toEqual([
      {
        endpoint,
        message: expect.objectContaining({ title: 'Test notification', tag: 'test' }),
        subject: 'https://desert.example.com',
      },
    ]);
  });

  it('can’t test before turning notifications on', async () => {
    const res = await owner.post('/api/push/test');
    expect(res.status).toBe(409);
  });

  it('only talk to real push services', async () => {
    for (const endpoint of [
      'https://192.168.1.1/admin',
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://evil.example/fcm.googleapis.com',
      'https://fcm.googleapis.com:8443/x',
      'https://localhost/push',
    ]) {
      expect(isPushEndpointAllowed(endpoint)).toBe(false);
      expect((await subscribe(owner, endpoint)).res.status).toBe(400);
    }
    for (const endpoint of [
      appleEndpoint(),
      googleEndpoint(),
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://wns2-by3p.notify.windows.com/w/?token=abc',
    ]) {
      expect(isPushEndpointAllowed(endpoint)).toBe(true);
    }
  });

  it('stop when signing out, and move to whoever signs in next on that browser', async () => {
    const { endpoint } = await subscribe(owner);
    await owner.post('/api/auth/sign-out');
    const count = () =>
      (t.db.prepare('SELECT count(*) AS n FROM push_subscriptions').get() as { n: number }).n;
    expect(count()).toBe(0);
    const { client: mari, me } = await addMember(t, await signedInOwner(), MARISOL);
    await subscribe(mari, endpoint);
    const row = t.db.prepare('SELECT user_id FROM push_subscriptions').get() as { user_id: string };
    expect(row.user_id).toBe(me.id);
    expect(count()).toBe(1);
  });

  it('can be turned off for this device', async () => {
    await subscribe(owner);
    const res = await owner.del<PushStatus>('/api/push/subscriptions');
    expect(res.body.subscribed).toBe(false);
  });

  it('drop subscriptions the push service says are gone', async () => {
    const { endpoint } = await subscribe(owner);
    t.pushFailures.set(endpoint, 410);
    const res = await owner.post('/api/push/test');
    expect(res.status).toBe(502);
    expect((await owner.get<PushStatus>('/api/push')).body.subscribed).toBe(false);
  });

  it('carry new-device alerts, following the lock-screen preview choice', async () => {
    const { endpoint } = await subscribe(owner);
    t.clock.advance(2 * HOUR);
    await new Client(t, { userAgent: MAC_CHROME }).signInWithPassword(OWNER.username);
    await new Promise((r) => setTimeout(r, 10));
    expect(t.pushes).toEqual([
      expect.objectContaining({
        endpoint,
        message: expect.objectContaining({
          title: 'New sign-in to your account',
          body: expect.stringContaining('Mac · Chrome'),
        }),
      }),
    ]);
    await owner.patch('/api/me', { lockScreenPreview: 'generic' });
    await new Client(t, {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0',
    }).signInWithPassword(OWNER.username);
    await new Promise((r) => setTimeout(r, 10));
    expect(t.pushes[1]!.message).toMatchObject({ title: 'Desert Gang', body: 'New notification' });
  });

  it('respect mutes, kept per person', async () => {
    const res = await owner.patch<{ me: Me }>('/api/me', { notify: { chat: false } });
    expect(res.body.me.notify).toEqual({
      chat: false,
      money: true,
      prizes: true,
      media: true,
      trip: true,
      weather: true,
    });
    await subscribe(owner);
    const me = res.body.me;
    expect(
      await t.s.push.sendToUser(me.id, { title: 'Sunny', body: 'Hi' }, { category: 'chat' }),
    ).toBe(0);
    expect(
      await t.s.push.sendToUser(me.id, { title: 'Pool', body: 'New' }, { category: 'money' }),
    ).toBe(1);
    // Account alerts always get through.
    expect(await t.s.push.sendToUser(me.id, { title: 'Alert', body: 'x' })).toBe(1);
  });

  it('shorten previews as chosen', () => {
    const m = { title: 'Sunny', body: 'Everyone zip your tents NOW', kind: 'message' as const };
    expect(applyPreview(m, 'full')).toEqual(m);
    expect(applyPreview(m, 'name')).toMatchObject({ title: 'Sunny', body: 'New message' });
    expect(applyPreview(m, 'generic')).toMatchObject({
      title: 'Desert Gang',
      body: 'New notification',
    });
    // An alert with names only shows who or what it's from, never its title's amounts (D12).
    const alert = { title: 'Dustin didn’t get your $30', body: 'Check your app.', name: 'Dustin' };
    expect(applyPreview(alert, 'name')).toEqual({ title: 'Dustin', body: 'New notification' });
    expect(applyPreview(alert, 'full')).toEqual({ title: alert.title, body: alert.body });
    expect(applyPreview(alert, 'generic')).toEqual({
      title: 'Desert Gang',
      body: 'New notification',
    });
    // Alerts without a name (account and trip alerts) keep their title, as before.
    expect(applyPreview({ title: 'New sign-in to your account', body: 'x' }, 'name')).toEqual({
      title: 'New sign-in to your account',
      body: 'New notification',
    });
  });

  async function signedInOwner(): Promise<Client> {
    const c = new Client(t);
    await c.signInWithPassword(OWNER.username);
    return c;
  }
});
