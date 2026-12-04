import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Me, SecuritySummary } from '@dg/shared';
import { passwordProblem } from '../src/auth/passwords';
import {
  Client,
  GOOD_PASSWORD,
  MARISOL,
  MIN,
  OWNER,
  addMember,
  invite,
  makeApp,
  setupOwner,
  type TestApp,
} from './helpers';

describe('password rules', () => {
  const personal = ['dustin.hale', 'Dustin', 'Hale'];
  it.each([
    ['short1!', /at least 12/],
    ['password1234', /common|easy/],
    ['qwertyuiop123', /common|easy/],
    ['111111111111', /easy|common/],
    ['dustinhale2027', /name|easy/],
    ['desertgang2027', /easy|common|name/],
  ])('turns down %s', (password, message) => {
    expect(passwordProblem(password, personal)).toMatch(message);
  });

  it.each([
    GOOD_PASSWORD,
    'correct horse battery staple',
    'Ocotillo-bloom-7-quail',
    '🌵🌵 cactus juice at noon',
  ])('accepts %s', (password) => {
    expect(passwordProblem(password, personal)).toBeNull();
  });

  it('counts emoji as one character each', () => {
    expect(passwordProblem('🌵'.repeat(11), [])).toMatch(/at least 12/);
  });
});

describe('password sign-in', () => {
  let t: TestApp;
  let owner: Client;
  beforeEach(async () => {
    t = await makeApp();
    owner = await setupOwner(t);
  });
  afterEach(async () => {
    await t.close();
  });

  it('refuses weak passwords when signing up', async () => {
    const token = await invite(owner);
    const c = new Client(t);
    const res = await c.post('/api/register/password', {
      ticket: { type: 'invite', token },
      ...MARISOL,
      password: 'marisolvega1',
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'weak_password', field: 'password' } });
    const short = await c.post('/api/register/password', {
      ticket: { type: 'invite', token },
      ...MARISOL,
      password: 'short',
    });
    expect(short.body).toMatchObject({ error: { field: 'password' } });
  });

  it('signs in with username and password (username in any case)', async () => {
    const c = new Client(t, { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0' });
    const res = await c.signInWithPassword('  Dustin.HALE ');
    expect(res.status).toBe(200);
    expect(res.body.me.username).toBe(OWNER.username);
  });

  it('gives the same answer for a wrong password and an unknown username', async () => {
    const c = new Client(t);
    const wrong = await c.signInWithPassword(OWNER.username, 'not-the-password!');
    const unknown = await c.signInWithPassword('nobody.here', 'not-the-password!');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(await c.me()).toBeNull();
  });

  it('pauses a username after five wrong tries, even for the right password', async () => {
    const c = new Client(t);
    for (let i = 0; i < 5; i++) {
      expect((await c.signInWithPassword(OWNER.username, `wrong-${i}-password`)).status).toBe(401);
    }
    const paused = await c.signInWithPassword(OWNER.username);
    expect(paused.status).toBe(429);
    expect(Number(paused.headers['retry-after'])).toBeGreaterThan(0);
    expect(paused.body).toMatchObject({ error: { code: 'rate_limited' } });
    t.clock.advance(15 * MIN + 1000);
    expect((await c.signInWithPassword(OWNER.username)).status).toBe(200);
  });

  it('a passkey still works while the password is paused', async () => {
    expect((await owner.addPasskey()).status).toBe(200);
    const c = new Client(t);
    for (let i = 0; i < 5; i++) await c.signInWithPassword(OWNER.username, `wrong-${i}-password`);
    expect((await c.signInWithPassword(OWNER.username)).status).toBe(429);
    expect((await owner.newDevice().signInWithPasskey()).status).toBe(200);
  });

  it('blocks an outside address after ten failed sign-ins, until an admin unblocks it', async () => {
    const attacker = new Client(t, { ip: '203.0.113.50' });
    for (let i = 0; i < 10; i++) {
      expect((await attacker.signInWithPassword(`user${i}`, 'guessing-password')).status).toBe(401);
    }
    const blocked = await attacker.get('/api/bootstrap');
    expect(blocked.status).toBe(403);
    expect(blocked.text).toMatch(/blocked/);
    // Everyone else is fine.
    expect((await new Client(t, { ip: '198.51.100.7' }).get('/api/bootstrap')).status).toBe(200);

    const security = await owner.get<SecuritySummary>('/api/admin/security');
    expect(security.body.blocked).toEqual([
      expect.objectContaining({ address: '203.0.113.50', reason: 'Repeated failed sign-ins' }),
    ]);
    expect(security.body.blockedThisWeek).toBe(1);
    await owner.del('/api/admin/blocked/203.0.113.50');
    expect((await attacker.get('/api/bootstrap')).status).toBe(200);
  });

  it('never blocks private addresses (the proxy, the LAN, Tailscale)', async () => {
    for (const ip of ['192.168.1.20', '100.101.102.103', '10.0.0.5']) {
      const c = new Client(t, { ip });
      for (let i = 0; i < 12; i++) await c.signInWithPassword(`user${i}`, 'guessing-password');
      expect((await c.get('/api/bootstrap')).status).toBe(200);
    }
  });

  it('changes the password after a recent sign-in, or a quick re-check', async () => {
    const changed = await owner.put<{ me: Me }>('/api/me/password', {
      password: 'saguaro-sunrise-88',
    });
    expect(changed.status).toBe(200);
    expect((await new Client(t).signInWithPassword(OWNER.username)).status).toBe(401);
    expect(
      (await new Client(t).signInWithPassword(OWNER.username, 'saguaro-sunrise-88')).status,
    ).toBe(200);

    t.clock.advance(11 * MIN);
    const stale = await owner.put('/api/me/password', { password: 'another-good-one-91' });
    expect(stale.body).toMatchObject({ error: { code: 'recent_auth_required' } });
    const wrong = await owner.post('/api/auth/reauth/password', { password: 'nope-nope-nope' });
    expect(wrong.status).toBe(401);
    const right = await owner.post<{ me: Me }>('/api/auth/reauth/password', {
      password: 'saguaro-sunrise-88',
    });
    expect(right.status).toBe(200);
    expect(right.body.me.recentAuthUntil).toBe(t.clock.now() + 10 * MIN);
    expect((await owner.put('/api/me/password', { password: 'another-good-one-91' })).status).toBe(
      200,
    );
    const weak = await owner.put('/api/me/password', { password: 'dustinhale12' });
    expect(weak.body).toMatchObject({ error: { code: 'weak_password' } });
  });

  it('can be removed once there is a passkey', async () => {
    const res = await owner.del('/api/me/password');
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: 'last_credential' } });
    await owner.addPasskey();
    const removed = await owner.del<{ me: Me }>('/api/me/password');
    expect(removed.body.me).toMatchObject({ hasPassword: false, passkeyCount: 1 });
    expect((await new Client(t).signInWithPassword(OWNER.username)).status).toBe(401);
  });

  it('only lets members with access sign in', async () => {
    const { me } = await addMember(t, owner, MARISOL);
    await owner.post(`/api/admin/members/${me.id}/remove`);
    const res = await new Client(t).signInWithPassword(MARISOL.username);
    expect(res.status).toBe(403);
  });
});
