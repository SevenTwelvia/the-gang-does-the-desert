import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppNotification, SecuritySummary } from '@dg/shared';
import { addressKey, isPrivateAddress } from '../src/security/addresses';
import { isScannerPath } from '../src/security/blocker';
import { maskUrl } from '../src/http/security';
import {
  Client,
  DAY,
  HOUR,
  MAC_CHROME,
  MARISOL,
  OWNER,
  addMember,
  makeApp,
  setupOwner,
  type TestApp,
} from './helpers';

describe('addresses', () => {
  it('groups IPv6 by /64 and unwraps IPv4-mapped addresses', () => {
    expect(addressKey('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:0db8:0001:0002:ffff:1:2:3')).toBe('2001:db8:1:2::/64');
    expect(addressKey('::ffff:203.0.113.4')).toBe('203.0.113.4');
    expect(addressKey('203.0.113.4')).toBe('203.0.113.4');
  });

  it('knows which addresses are private', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.5',
      '192.168.1.1',
      '100.64.0.1',
      '::1',
      'fd7a:115c:a1e0::1',
      '::ffff:192.168.0.9',
    ]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
    for (const ip of ['203.0.113.4', '8.8.8.8', '2001:db8::1', '172.32.0.1']) {
      expect(isPrivateAddress(ip)).toBe(false);
    }
  });

  it('spots scanner paths but leaves the app alone', () => {
    for (const p of [
      '/wp-login.php',
      '/.env',
      '/.git/config',
      '/phpmyadmin/',
      '/cgi-bin/x',
      '/backup.sql',
      '/admin/config.php',
    ]) {
      expect(isScannerPath(p)).toBe(true);
    }
    for (const p of [
      '/',
      '/settings',
      '/i/AbCd1234EfGh5678',
      '/assets/app-1234.js',
      '/.well-known/security.txt',
      '/admin/members',
    ]) {
      expect(isScannerPath(p)).toBe(false);
    }
  });

  it('hides invite tokens in logged URLs', () => {
    expect(maskUrl('/i/AbCd1234EfGh5678')).toBe('/i/***');
    expect(maskUrl('/api/invites/AbCd1234EfGh5678?x=1')).toBe('/api/invites/***?x=1');
  });
});

describe('automatic blocking', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await makeApp();
  });
  afterEach(async () => {
    await t.close();
  });

  it('blocks scanners for a day, and remembers across restarts', async () => {
    const scanner = new Client(t, { ip: '203.0.113.66' });
    for (const path of ['/wp-login.php', '/.env', '/phpmyadmin/']) {
      expect((await scanner.get(path)).status).toBe(404);
    }
    expect((await scanner.get('/api/bootstrap')).status).toBe(403);
    await t.restart();
    expect((await scanner.get('/api/bootstrap')).status).toBe(403);
    // The health check is never blocked (it comes from inside the container).
    expect((await scanner.get('/api/health')).status).toBe(200);
    t.clock.advance(DAY + 1000);
    expect((await scanner.get('/api/bootstrap')).status).toBe(200);
  });

  it('blocks repeat offenders for a day', async () => {
    const owner = await setupOwner(t);
    const guess = async () => {
      for (let i = 0; i < 10; i++) {
        await new Client(t, { ip: '203.0.113.67' }).signInWithPassword(
          `u${i}`,
          'guess-guess-guess',
        );
      }
    };
    const visitor = new Client(t, { ip: '203.0.113.67' });
    await guess();
    expect((await visitor.get('/api/bootstrap')).status).toBe(403);
    t.clock.advance(HOUR + 1000);
    expect((await visitor.get('/api/bootstrap')).status).toBe(200);
    await guess();
    const blocked = (await owner.get<SecuritySummary>('/api/admin/security')).body.blocked[0]!;
    expect(blocked).toMatchObject({ address: '203.0.113.67', strikes: 2 });
    expect(blocked.expiresAt - blocked.blockedAt).toBe(DAY);
  });

  it('treats a whole IPv6 /64 as one visitor', async () => {
    for (const ip of ['2001:db8:1:2::1', '2001:db8:1:2::2', '2001:db8:1:2::3']) {
      await new Client(t, { ip }).get('/.env');
    }
    expect((await new Client(t, { ip: '2001:db8:1:2::99' }).get('/api/bootstrap')).status).toBe(
      403,
    );
    expect((await new Client(t, { ip: '2001:db8:1:3::1' }).get('/api/bootstrap')).status).toBe(200);
  });

  it('never blocks the local network, even for scanning', async () => {
    const nas = new Client(t, { ip: '192.168.1.50' });
    for (let i = 0; i < 5; i++) await nas.get('/.env');
    expect((await nas.get('/api/bootstrap')).status).toBe(200);
  });

  it('blocks guessing at invite links', async () => {
    await setupOwner(t);
    const guesser = new Client(t, { ip: '198.51.100.23' });
    for (let i = 0; i < 20; i++) {
      const token = `Guess${String(i).padStart(11, '0')}`;
      expect((await guesser.get(`/api/invites/${token}`)).body).toEqual({ valid: false });
    }
    expect((await guesser.get('/api/bootstrap')).status).toBe(403);
  });

  it('lists blocks for admins, who can lift them', async () => {
    const owner = await setupOwner(t);
    const scanner = new Client(t, { ip: '203.0.113.70' });
    for (const path of ['/wp-login.php', '/.env', '/xmlrpc.php']) await scanner.get(path);
    const summary = await owner.get<SecuritySummary>('/api/admin/security');
    expect(summary.body.blocked).toEqual([
      expect.objectContaining({ address: '203.0.113.70', reason: 'Scanning for weak spots' }),
    ]);
    expect(summary.body.recentEvents.map((e) => e.type)).toContain('address_blocked');
    const after = await owner.del<SecuritySummary>(
      `/api/admin/blocked/${encodeURIComponent('203.0.113.70')}`,
    );
    expect(after.body.blocked).toEqual([]);
    expect((await scanner.get('/api/bootstrap')).status).toBe(200);
  });
});

describe('new-device alerts', () => {
  let t: TestApp;
  let owner: Client;
  beforeEach(async () => {
    t = await makeApp();
    owner = await setupOwner(t);
  });
  afterEach(async () => {
    await t.close();
  });

  const notes = async (c: Client) =>
    (await c.get<{ notifications: AppNotification[] }>('/api/notifications')).body.notifications;

  it('tell only the account’s owner about a sign-in from a new device', async () => {
    const { client: mari } = await addMember(t, owner, MARISOL);
    t.clock.advance(2 * HOUR);
    const laptop = new Client(t, { userAgent: MAC_CHROME });
    expect((await laptop.signInWithPassword(OWNER.username)).status).toBe(200);
    const mine = await notes(owner);
    expect(mine).toEqual([
      expect.objectContaining({
        type: 'new_device',
        readAt: null,
        data: expect.objectContaining({ device: 'Mac · Chrome', method: 'password' }),
      }),
    ]);
    expect(await notes(mari)).toEqual([]);
    const security = await owner.get<SecuritySummary>('/api/admin/security');
    expect(security.body.recentEvents.map((e) => e.type)).toContain('new_device');

    const read = await owner.post<{ notifications: AppNotification[] }>(
      '/api/notifications/read',
      {},
    );
    expect(read.body.notifications[0]!.readAt).toBe(t.clock.now());
  });

  it('stay quiet for a device already used, and while setting up a new account', async () => {
    // Right after sign-up, signing in again from the Home Screen app is expected.
    const homeScreen = new Client(t);
    await homeScreen.signInWithPassword(OWNER.username);
    expect(await notes(owner)).toEqual([]);
    t.clock.advance(2 * HOUR);
    await owner.post('/api/auth/sign-out');
    expect((await owner.signInWithPassword(OWNER.username)).status).toBe(200);
    expect(await notes(owner)).toEqual([]);
  });
});
