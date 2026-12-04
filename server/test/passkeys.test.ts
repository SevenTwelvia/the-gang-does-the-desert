import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Bootstrap, Me, PasskeyInfo } from '@dg/shared';
import { SoftAuthenticator } from './authenticator';
import { Client, MIN, OWNER, makeApp, setupOwner, type TestApp } from './helpers';

let t: TestApp;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(async () => {
  await t.close();
});

type Options = { challengeId: string; options: never };

describe('passkeys', () => {
  it('sign in without a username, on any device the passkey syncs to', async () => {
    const owner = await setupOwner(t, { passkey: true });
    const list = await owner.get<{ passkeys: PasskeyInfo[] }>('/api/me/passkeys');
    expect(list.body.passkeys).toEqual([
      expect.objectContaining({
        name: 'Passkey on iPhone',
        synced: true,
        host: 'desert.example.com',
        onThisAddress: true,
        lastUsedAt: null,
      }),
    ]);
    const laptop = owner.newDevice();
    const res = await laptop.signInWithPasskey();
    expect(res.status).toBe(200);
    expect(res.body.me).toMatchObject({ username: OWNER.username, isOwner: true });
    expect((await laptop.me())?.id).toBe(res.body.me.id);
    const after = await owner.get<{ passkeys: PasskeyInfo[] }>('/api/me/passkeys');
    expect(after.body.passkeys[0]!.lastUsedAt).toBe(t.clock.now());
  });

  it('asks the phone for Face ID, a fingerprint or the PIN', async () => {
    const owner = await setupOwner(t, { passkey: true });
    const opt = await owner.passkeyOptions();
    expect(opt.body.options).toMatchObject({
      userVerification: 'required',
      rpId: 'desert.example.com',
    });
    const res = await owner.newDevice().signInWithPasskey({ skipUserVerification: true });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'passkey_failed' } });
  });

  it('makes discoverable passkeys that need user verification', async () => {
    const c = new Client(t);
    const opt = await c.post<{ options: Record<string, unknown> }>(
      '/api/register/passkey/options',
      {
        ticket: { type: 'setup', code: 'TEST-SETUP-CODE' },
        ...OWNER,
      },
    );
    expect(opt.body.options).toMatchObject({
      rp: { id: 'desert.example.com', name: 'The Gang Does the Desert' },
      user: { name: 'dustin.hale', displayName: 'Dustin Hale' },
      attestation: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
  });

  it('turns away a passkey that was never set up here', async () => {
    await setupOwner(t, { passkey: true });
    const stranger = new Client(t, {}, new SoftAuthenticator());
    // A passkey for this address that the server has never seen.
    stranger.passkeys.create(
      {
        rp: { id: 'desert.example.com', name: 'x' },
        user: { id: 'c29tZW9uZQ', name: 'x', displayName: 'x' },
        challenge: 'AAAA',
        pubKeyCredParams: [],
      },
      stranger.origin,
    );
    const res = await stranger.signInWithPasskey();
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'passkey_unknown' } });
  });

  it('works only on the address it was made on', async () => {
    const owner = await setupOwner(t, { passkey: true });
    // The same passkey presented on another of the app's addresses.
    const elsewhere = owner.newDevice({ host: 'nas.tail1234.ts.net' });
    const res = await elsewhere.signInWithPasskey({ rpIdOverride: 'desert.example.com' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'passkey_unknown' } });
    const list = await owner
      .fork({ host: 'nas.tail1234.ts.net' })
      .get<{ passkeys: PasskeyInfo[] }>('/api/me/passkeys');
    expect(list.body.passkeys[0]).toMatchObject({
      onThisAddress: false,
      host: 'desert.example.com',
    });
  });

  it('uses each sign-in challenge once, for five minutes, on the address it started on', async () => {
    const owner = await setupOwner(t, { passkey: true });
    const device = owner.newDevice();
    const opt = await device.passkeyOptions();
    const response = device.passkeys.get(opt.body.options, device.origin);
    const body = { challengeId: opt.body.challengeId, response };
    expect((await device.post('/api/auth/passkey/verify', body)).status).toBe(200);
    const replay = await device.newDevice().post('/api/auth/passkey/verify', body);
    expect(replay.status).toBe(400);
    expect(replay.body).toMatchObject({ error: { code: 'passkey_failed' } });

    const late = await device.passkeyOptions();
    const lateResponse = device.passkeys.get(late.body.options, device.origin);
    t.clock.advance(5 * MIN + 1000);
    const tooLate = await device.post('/api/auth/passkey/verify', {
      challengeId: late.body.challengeId,
      response: lateResponse,
    });
    expect(tooLate.body).toMatchObject({ error: { code: 'passkey_failed' } });

    // Started on one address, finished on another: refused.
    const a = await device.passkeyOptions();
    const other = device.newDevice({ host: 'other.example.com' });
    const crossed = await other.post('/api/auth/passkey/verify', {
      challengeId: a.body.challengeId,
      response: device.passkeys.get(a.body.options, device.origin),
    });
    expect(crossed.body).toMatchObject({ error: { code: 'passkey_failed' } });
  });

  it('refuses answers to someone else’s challenge or with a bad signature', async () => {
    const owner = await setupOwner(t, { passkey: true });
    const device = owner.newDevice();
    const a = await device.passkeyOptions();
    const b = await device.passkeyOptions();
    const swapped = await device.post('/api/auth/passkey/verify', {
      challengeId: b.body.challengeId,
      response: device.passkeys.get(a.body.options, device.origin),
    });
    expect(swapped.body).toMatchObject({ error: { code: 'passkey_failed' } });

    const c = await device.passkeyOptions();
    const response = device.passkeys.get(c.body.options, device.origin);
    const sig = Buffer.from(response.response.signature, 'base64url');
    sig[sig.length - 1]! ^= 1;
    response.response.signature = sig.toString('base64url');
    const forged = await device.post('/api/auth/passkey/verify', {
      challengeId: c.body.challengeId,
      response,
    });
    expect(forged.body).toMatchObject({ error: { code: 'passkey_failed' } });
    expect(await device.me()).toBeNull();
  });

  it('can be added, renamed and removed', async () => {
    const owner = await setupOwner(t); // password only
    const added = await owner.addPasskey();
    expect(added.status).toBe(200);
    expect(added.body.me).toMatchObject({ passkeyCount: 1 });
    const id = added.body.passkeys[0]!.id;

    // A second passkey, from a security key.
    const key = owner.fork({}, new SoftAuthenticator(false));
    const second = await key.addPasskey();
    expect(second.body.me.passkeyCount).toBe(2);

    // The same authenticator can't add the same passkey twice.
    await expect(owner.addPasskey()).rejects.toThrow(/already registered/);

    const renamed = await owner.patch<{ passkeys: PasskeyInfo[] }>(`/api/me/passkeys/${id}`, {
      name: '  Work   laptop ',
    });
    expect(renamed.body.passkeys.find((p) => p.id === id)?.name).toBe('Work laptop');

    const removed = await owner.del<{ me: Me; passkeys: PasskeyInfo[] }>(`/api/me/passkeys/${id}`);
    expect(removed.status).toBe(200);
    expect(removed.body.me.passkeyCount).toBe(1);
    expect((await owner.del(`/api/me/passkeys/${id}`)).status).toBe(404);
  });

  it('needs a recent sign-in to add or remove one', async () => {
    const owner = await setupOwner(t, { passkey: true });
    t.clock.advance(11 * MIN);
    const opt = await owner.passkeyOptions('/api/me/passkeys/options');
    expect(opt.status).toBe(403);
    expect(opt.body).toMatchObject({ error: { code: 'recent_auth_required' } });

    const check = await owner.reauthWithPasskey();
    expect(check.status).toBe(200);
    expect(check.body.me.recentAuthUntil).toBe(t.clock.now() + 10 * MIN);
    const key = owner.fork({}, new SoftAuthenticator());
    expect((await key.addPasskey()).status).toBe(200);
  });

  it('only checks it’s you with your own passkey', async () => {
    const owner = await setupOwner(t, { passkey: true });
    const token = (
      await owner.post<{ url: string }>('/api/admin/invites', { kind: 'member' })
    ).body.url.split('/i/')[1]!;
    const mari = new Client(t);
    await mari.registerWithPasskey(
      { type: 'invite', token },
      { firstName: 'Marisol', lastName: 'Vega', username: 'mari' },
    );
    t.clock.advance(11 * MIN);
    const opt = await mari.passkeyOptions('/api/auth/reauth/passkey/options');
    // Only Marisol's passkeys are offered; the owner's phone can't answer for her.
    const res = await mari.post('/api/auth/reauth/passkey/verify', {
      challengeId: opt.body.challengeId,
      response: owner.passkeys.get(
        { ...(opt.body.options as object), allowCredentials: [] } as never,
        mari.origin,
      ),
    });
    expect(res.status).toBe(400);
    expect((await mari.me())!.recentAuthUntil).toBeLessThan(t.clock.now());
  });

  it('keeps your last way to sign in', async () => {
    const owner = await setupOwner(t, { passkey: true });
    const [p] = (await owner.get<{ passkeys: PasskeyInfo[] }>('/api/me/passkeys')).body.passkeys;
    const res = await owner.del(`/api/me/passkeys/${p!.id}`);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: 'last_credential' } });
  });

  it('needs https, except on localhost', async () => {
    await setupOwner(t, { passkey: true });
    const plain = new Client(t, { https: false });
    expect((await plain.get<Bootstrap>('/api/bootstrap')).body.secureContext).toBe(false);
    const res = await plain.passkeyOptions();
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'insecure_context' } });

    const local = new Client(t, { https: false, host: 'localhost:8080' });
    expect((await local.get<Bootstrap>('/api/bootstrap')).body.secureContext).toBe(true);
    const opt = await local.passkeyOptions();
    expect(opt.status).toBe(200);
    expect(opt.body.options).toMatchObject({ rpId: 'localhost' });
  });

  it('limits how many sign-ins one network can start', async () => {
    await setupOwner(t, { passkey: true });
    const flood = new Client(t, { ip: '203.0.113.99' });
    for (let i = 0; i < 60; i++) expect((await flood.passkeyOptions()).status).toBe(200);
    const res = await flood.passkeyOptions();
    expect(res.status).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    // Other networks are unaffected, and the wait is minutes, not a block.
    expect((await new Client(t, { ip: '198.51.100.1' }).passkeyOptions()).status).toBe(200);
    t.clock.advance(10 * MIN + 1000);
    expect((await flood.passkeyOptions()).status).toBe(200);
  });

  it('ignores challenge ids that do not exist', async () => {
    await setupOwner(t, { passkey: true });
    const c = new Client(t);
    const res = await c.post<Options>('/api/auth/passkey/verify', {
      challengeId: 'nope',
      response: {},
    });
    expect(res.body).toMatchObject({ error: { code: 'passkey_failed' } });
  });
});
