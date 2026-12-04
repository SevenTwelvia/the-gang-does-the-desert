import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppNotification, IssuedRecoveryCode, Me } from '@dg/shared';
import { SoftAuthenticator } from './authenticator';
import {
  Client,
  HOUR,
  MARISOL,
  MIN,
  addMember,
  makeApp,
  setupOwner,
  type TestApp,
} from './helpers';

let t: TestApp;
let owner: Client;
let mari: Client;
let mariId: string;
beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t);
  const m = await addMember(t, owner, MARISOL, { passkey: true });
  mari = m.client;
  mariId = m.me.id;
});
afterEach(async () => {
  await t.close();
});

const issue = (admin: Client, id = mariId) =>
  admin.post<IssuedRecoveryCode>(`/api/admin/members/${id}/recovery-code`);

const recover = (c: Client, code: string, username = MARISOL.username) =>
  c.post<{ me: Me }>('/api/auth/recovery', { username, code });

describe('recovery codes', () => {
  it('get someone with a lost phone back in, and sign the lost phone out', async () => {
    const res = await issue(owner);
    expect(res.status).toBe(200);
    expect(res.body.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(res.body.expiresAt).toBe(t.clock.now() + 24 * HOUR);
    // Only a fingerprint is kept.
    const raw = res.body.code.replace('-', '');
    expect(JSON.stringify(t.db.prepare('SELECT * FROM recovery_codes').all())).not.toContain(raw);

    const newPhone = new Client(t, {}, new SoftAuthenticator());
    // Typed casually: lowercase, no dash, an O for a zero.
    const typed = res.body.code.replace('-', ' ').toLowerCase().replace(/0/g, 'o');
    const signedIn = await recover(newPhone, typed);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.me).toMatchObject({ id: mariId, needsCredential: true });
    expect(await mari.me()).toBeNull(); // the lost phone is out

    // A new passkey on the new phone clears the prompt.
    const added = await newPhone.addPasskey();
    expect(added.status).toBe(200);
    expect(added.body.me.needsCredential).toBe(false);
    expect((await newPhone.me())!.needsCredential).toBe(false);

    // Marisol hears about both: the code being made, and being used.
    const notes = await newPhone.get<{ notifications: AppNotification[] }>('/api/notifications');
    expect(notes.body.notifications.map((n) => n.type).sort()).toEqual([
      'account_change',
      'recovery_used',
    ]);
  });

  it('can be used once', async () => {
    const { code } = (await issue(owner)).body;
    expect((await recover(new Client(t), code)).status).toBe(200);
    const again = await recover(new Client(t), code);
    expect(again.status).toBe(401);
    expect(again.body).toMatchObject({ error: { code: 'bad_credentials' } });
  });

  it('lasts a day', async () => {
    const { code } = (await issue(owner)).body;
    t.clock.advance(24 * HOUR + 1000);
    expect((await recover(new Client(t), code)).status).toBe(401);
  });

  it('stops working after five wrong tries', async () => {
    const { code } = (await issue(owner)).body;
    const c = new Client(t);
    for (let i = 0; i < 5; i++) expect((await recover(c, 'AAAA-AAAA')).status).toBe(401);
    expect((await recover(c, code)).status).toBe(429);
    t.clock.advance(16 * MIN);
    expect((await recover(c, code)).status).toBe(401);
  });

  it('replaces any older code', async () => {
    const first = (await issue(owner)).body.code;
    const second = (await issue(owner)).body.code;
    expect((await recover(new Client(t), first)).status).toBe(401);
    expect((await recover(new Client(t), second)).status).toBe(200);
  });

  it('is made by an admin who signed in recently, for someone else', async () => {
    expect((await issue(mari, mariId)).status).toBe(403);
    const me = (await owner.me())!;
    expect((await issue(owner, me.id)).status).toBe(400);
    t.clock.advance(11 * MIN);
    const stale = await issue(owner);
    expect(stale.body).toMatchObject({ error: { code: 'recent_auth_required' } });
    await owner.post('/api/auth/reauth/password', { password: 'tacos-at-sunset-42' });
    expect((await issue(owner)).status).toBe(200);
  });

  it('can’t be used for someone else’s username', async () => {
    const { code } = (await issue(owner)).body;
    expect((await recover(new Client(t), code, 'dustin.hale')).status).toBe(401);
  });

  it('rejects codes that don’t look like codes', async () => {
    const res = await recover(new Client(t), 'hello');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { field: 'code' } });
  });

  it('leave time to set up a new password, but other changes still need a recent sign-in', async () => {
    const newPhone = new Client(t, {}, new SoftAuthenticator());
    await recover(newPhone, (await issue(owner)).body.code);
    t.clock.advance(30 * MIN);
    expect((await newPhone.post('/api/me/leave')).body).toMatchObject({
      error: { code: 'recent_auth_required' },
    });
    const res = await newPhone.put<{ me: Me }>('/api/me/password', {
      password: 'a-brand-new-desert-password',
    });
    expect(res.status).toBe(200);
    expect(res.body.me.needsCredential).toBe(false);
    // Once the new password is set, the usual rule is back.
    expect(
      (await newPhone.put('/api/me/password', { password: 'yet-another-desert-pass' })).status,
    ).toBe(403);
  });
});
