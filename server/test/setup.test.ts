import { afterEach, describe, expect, it } from 'vitest';
import type { Bootstrap, Me } from '@dg/shared';
import {
  Client,
  GOOD_PASSWORD,
  OWNER,
  SETUP_CODE,
  makeApp,
  setupOwner,
  type TestApp,
} from './helpers';

let t: TestApp;
afterEach(async () => {
  await t.close();
});

const setupTicket = (code = SETUP_CODE) => ({ type: 'setup', code });

describe('first-run setup', () => {
  it('asks for setup until the first person signs up', async () => {
    t = await makeApp();
    const c = new Client(t);
    const boot = await c.get<Bootstrap>('/api/bootstrap');
    expect(boot.status).toBe(200);
    expect(boot.body).toMatchObject({ setupRequired: true, me: null, secureContext: true });
  });

  it('makes up a readable code when none is configured', async () => {
    t = await makeApp({ SETUP_CODE: '' });
    const code = t.s.setup.code!;
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    const c = new Client(t);
    // Typed in lowercase, without dashes: still fine.
    const typed = code.replace(/-/g, ' ').toLowerCase();
    expect((await c.post('/api/setup/verify', { code: typed })).status).toBe(200);
  });

  it('turns away a wrong setup code', async () => {
    t = await makeApp();
    const c = new Client(t);
    const res = await c.post('/api/setup/verify', { code: 'NOPE-NOPE-NOPE' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'invalid_ticket', field: 'code' } });
    const reg = await c.post('/api/register/password', {
      ticket: setupTicket('NOPE-NOPE-NOPE'),
      ...OWNER,
      password: GOOD_PASSWORD,
    });
    expect(reg.status).toBe(400);
    expect(await c.me()).toBeNull();
  });

  it('makes the first person the owner and only admin', async () => {
    t = await makeApp();
    const owner = await setupOwner(t);
    const me = (await owner.me())!;
    expect(me).toMatchObject({
      firstName: 'Dustin',
      lastName: 'Hale',
      nickname: 'Dustin',
      username: 'dustin.hale',
      kind: 'member',
      isOwner: true,
      isAdmin: true,
      hasPassword: true,
      passkeyCount: 0,
      onboardingStep: 'profile',
      needsCredential: false,
    });
    const boot = await owner.get<Bootstrap>('/api/bootstrap');
    expect(boot.body.setupRequired).toBe(false);
    expect(boot.body.me?.id).toBe(me.id);
  });

  it('can be done with a passkey', async () => {
    t = await makeApp();
    const owner = await setupOwner(t, { passkey: true });
    expect(await owner.me()).toMatchObject({ isOwner: true, hasPassword: false, passkeyCount: 1 });
  });

  it('works only once', async () => {
    t = await makeApp();
    await setupOwner(t);
    const late = new Client(t);
    const again = await late.post('/api/register/password', {
      ticket: setupTicket(),
      firstName: 'Someone',
      lastName: 'Else',
      username: 'someone',
      password: GOOD_PASSWORD,
    });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: { code: 'setup_done' } });
    expect((await late.post('/api/setup/verify', { code: SETUP_CODE })).status).toBe(409);
    const owners = t.db.prepare('SELECT count(*) AS n FROM users WHERE is_owner = 1').get() as {
      n: number;
    };
    expect(owners.n).toBe(1);
  });

  it('stays done after a restart', async () => {
    t = await makeApp();
    await setupOwner(t);
    await t.restart();
    expect(t.s.setup.required).toBe(false);
    expect(t.s.setup.code).toBeNull();
    const c = new Client(t);
    expect((await c.get<Bootstrap>('/api/bootstrap')).body.setupRequired).toBe(false);
    expect((await c.signInWithPassword(OWNER.username)).status).toBe(200);
  });

  it('keeps sign-in and invites closed until setup is done', async () => {
    t = await makeApp();
    const c = new Client(t);
    expect((await c.passkeyOptions()).body).toMatchObject({ error: { code: 'setup_required' } });
    const viaInvite = await c.post('/api/register/password', {
      ticket: { type: 'invite', token: 'AAAAAAAAAAAAAAAA' },
      ...OWNER,
      password: GOOD_PASSWORD,
    });
    expect(viaInvite.body).toMatchObject({ error: { code: 'setup_required' } });
    expect((await c.get('/api/invites/AAAAAAAAAAAAAAAA')).body).toEqual({ valid: false });
  });

  it('checks the details before creating anything', async () => {
    t = await makeApp();
    const c = new Client(t);
    const bad = await c.post('/api/register/password', {
      ticket: setupTicket(),
      firstName: '   ',
      lastName: '',
      username: 'ok.name',
      password: GOOD_PASSWORD,
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ error: { field: 'firstName' } });
    const badUser = await c.post('/api/register/password', {
      ticket: setupTicket(),
      firstName: 'Dustin',
      lastName: '',
      username: '.dots.',
      password: GOOD_PASSWORD,
    });
    expect(badUser.body).toMatchObject({ error: { field: 'username' } });
    expect(t.s.setup.required).toBe(true);
    // Names are tidied: extra spaces go, a missing last name is fine.
    const ok = await c.post<{ me: Me }>('/api/register/password', {
      ticket: setupTicket(),
      firstName: '  Dustin   James ',
      lastName: '',
      username: ' Dusty ',
      password: GOOD_PASSWORD,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.me).toMatchObject({
      firstName: 'Dustin James',
      lastName: '',
      username: 'dusty',
    });
  });
});
