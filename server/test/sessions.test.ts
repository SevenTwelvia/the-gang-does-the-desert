import { afterEach, describe, expect, it } from 'vitest';
import type { Bootstrap } from '@dg/shared';
import { Client, DAY, HOUR, OWNER, makeApp, setupOwner, type TestApp } from './helpers';

let t: TestApp;
afterEach(async () => {
  await t.close();
});

function setCookies(headers: Record<string, unknown>): string[] {
  const v = headers['set-cookie'];
  return Array.isArray(v) ? (v as string[]) : v ? [String(v)] : [];
}

describe('sessions', () => {
  it('use __Host- cookies over https: secure, http-only, host-only', async () => {
    t = await makeApp();
    const owner = new Client(t);
    const res = await owner.post('/api/register/password', {
      ticket: { type: 'setup', code: 'TEST-SETUP-CODE' },
      ...OWNER,
      password: 'tacos-at-sunset-42',
    });
    const cookies = setCookies(res.headers);
    const session = cookies.find((c) => c.startsWith('__Host-dg_session='))!;
    const device = cookies.find((c) => c.startsWith('__Host-dg_device='))!;
    for (const c of [session, device]) {
      expect(c).toMatch(/; Path=\//);
      expect(c).toMatch(/; HttpOnly/);
      expect(c).toMatch(/; Secure/);
      expect(c).toMatch(/; SameSite=Lax/);
      expect(c).not.toMatch(/Domain=/i);
    }
    expect(session).toMatch(/Max-Age=31536000/);
    // Only a fingerprint of the cookie is stored.
    const token = session.split(';')[0]!.split('=')[1]!;
    expect(JSON.stringify(t.db.prepare('SELECT * FROM sessions').all())).not.toContain(token);
  });

  it('use plain cookie names on http://localhost (development)', async () => {
    t = await makeApp();
    const local = new Client(t, { https: false, host: 'localhost:5173' });
    await local.post('/api/register/password', {
      ticket: { type: 'setup', code: 'TEST-SETUP-CODE' },
      ...OWNER,
      password: 'tacos-at-sunset-42',
    });
    expect([...local.cookies.keys()].sort()).toEqual(['dg_device', 'dg_session']);
    expect(await local.me()).not.toBeNull();
  });

  it('last a year and renew when used', async () => {
    t = await makeApp();
    const owner = await setupOwner(t);
    t.clock.advance(300 * DAY);
    const used = await owner.get('/api/me');
    expect(used.status).toBe(200);
    expect(setCookies(used.headers).some((c) => c.startsWith('__Host-dg_session='))).toBe(true);
    // Not re-sent again within the hour.
    t.clock.advance(10 * 60_000);
    expect(setCookies((await owner.get('/api/me')).headers)).toEqual([]);
    t.clock.advance(300 * DAY);
    expect(await owner.me()).not.toBeNull();
    t.clock.advance(366 * DAY);
    expect(await owner.me()).toBeNull();
  });

  it('end when signing out', async () => {
    t = await makeApp();
    const owner = await setupOwner(t);
    const stolen = owner.fork();
    const res = await owner.post('/api/auth/sign-out');
    expect(res.status).toBe(200);
    expect(owner.cookies.has('__Host-dg_session')).toBe(false);
    // The device cookie stays, so this device is still recognised next time.
    expect(owner.cookies.has('__Host-dg_device')).toBe(true);
    expect(await owner.me()).toBeNull();
    expect(await stolen.me()).toBeNull();
    expect((await owner.get<Bootstrap>('/api/bootstrap')).body.me).toBeNull();
  });

  it('need sign-in for private pages', async () => {
    t = await makeApp();
    await setupOwner(t);
    const c = new Client(t);
    for (const url of ['/api/me', '/api/people', '/api/notifications', '/api/me/passkeys']) {
      const res = await c.get(url);
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ error: { code: 'unauthorized' } });
    }
  });
});

describe('request safety', () => {
  it('blocks changes from other sites', async () => {
    t = await makeApp();
    const owner = await setupOwner(t);
    const evil = await owner.post('/api/auth/sign-out', {}, { origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    const noOrigin = await owner.post('/api/auth/sign-out', {}, { origin: null });
    expect(noOrigin.status).toBe(403);
    const crossSite = await owner.post(
      '/api/auth/sign-out',
      {},
      { origin: null, 'sec-fetch-site': 'cross-site' },
    );
    expect(crossSite.status).toBe(403);
    // http:// page posting to the https:// app counts as another site.
    const downgraded = await owner.post(
      '/api/auth/sign-out',
      {},
      { origin: 'http://desert.example.com' },
    );
    expect(downgraded.status).toBe(403);
    expect(await owner.me()).not.toBeNull();
    const sameSite = await owner.post(
      '/api/auth/sign-out',
      {},
      { origin: null, 'sec-fetch-site': 'same-origin' },
    );
    expect(sameSite.status).toBe(200);
  });

  it('sends strict security headers', async () => {
    t = await makeApp();
    const res = await new Client(t).get('/api/bootstrap');
    const h = res.headers;
    const csp = String(h['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(h['referrer-policy']).toBe('no-referrer');
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['x-frame-options']).toBe('DENY');
    expect(h['strict-transport-security']).toBe('max-age=31536000');
    expect(h['cache-control']).toBe('no-store');
    expect(String(h['permissions-policy'])).toContain('publickey-credentials-get=(self)');
    const plain = await new Client(t, { https: false, host: 'localhost:8080' }).get(
      '/api/bootstrap',
    );
    expect(plain.headers['strict-transport-security']).toBeUndefined();
  });

  it('answers only on the allowed host names when ALLOWED_HOSTS is set', async () => {
    t = await makeApp({ ALLOWED_HOSTS: 'desert.example.com, nas.tail1234.ts.net' });
    expect((await new Client(t).get('/api/bootstrap')).status).toBe(200);
    expect(
      (await new Client(t, { host: 'nas.tail1234.ts.net' }).get('/api/bootstrap')).status,
    ).toBe(200);
    const other = await new Client(t, { host: '192.0.2.10' }).get('/api/bootstrap');
    expect(other.status).toBe(421);
    // The container's own health check still works.
    expect((await new Client(t, { host: 'localhost:8080' }).get('/api/health')).status).toBe(200);
  });

  it('answers on any host name by default', async () => {
    t = await makeApp();
    for (const host of ['desert.example.com', 'nas.local:8443', 'desert.tail1234.ts.net']) {
      expect((await new Client(t, { host }).get('/api/bootstrap')).status).toBe(200);
    }
  });

  it('trusts forwarded headers only from the proxy', async () => {
    t = await makeApp();
    // Straight from the internet, claiming to be a private address: the claim is ignored,
    // so the scanner gets blocked under its real address.
    const direct = new Client(t, { remoteAddress: '203.0.113.9', ip: '10.0.0.1' });
    for (const path of ['/wp-login.php', '/.env', '/phpmyadmin/']) await direct.get(path);
    expect((await direct.get('/api/bootstrap')).status).toBe(403);
    expect(t.s.blocker.list().map((b) => b.address)).toEqual(['203.0.113.9']);
    // Over plain http, so no secure context either.
    const boot = await new Client(t, { remoteAddress: '203.0.113.10' }).get<Bootstrap>(
      '/api/bootstrap',
    );
    expect(boot.body.secureContext).toBe(false);
  });

  it('reports health without touching the data', async () => {
    t = await makeApp({ APP_VERSION: '1.2.3' });
    const res = await new Client(t).get('/api/health');
    expect(res.body).toEqual({ ok: true, version: '1.2.3' });
  });
});

describe('the web app', () => {
  it('hands out the app shell for screens, and 404s for missing files', async () => {
    t = await makeApp({}, { web: true });
    const c = new Client(t);
    for (const path of ['/', '/settings', '/i/AbCdEfGh12345678', '/trips/2027']) {
      const res = await c.get(path);
      expect(res.status).toBe(200);
      expect(res.text).toContain('Desert Gang');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
    const asset = await c.get('/assets/app-1234.js');
    expect(asset.status).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect((await c.get('/assets/missing-999.js')).status).toBe(404);
    expect((await c.get('/api/nothing-here')).status).toBe(404);
  });

  it('explains when the web app is not built', async () => {
    t = await makeApp();
    const res = await new Client(t).get('/settings');
    expect(res.status).toBe(503);
    expect(res.text).toMatch(/isn’t built/);
  });

  it('times out idle sessions only after a year without use', async () => {
    t = await makeApp();
    const owner = await setupOwner(t);
    t.clock.advance(365 * DAY - HOUR);
    expect(await owner.me()).not.toBeNull();
  });
});
