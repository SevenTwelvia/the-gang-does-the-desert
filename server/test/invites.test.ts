import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CreatedInvite, InvitePreview, InviteSummary, Me } from '@dg/shared';
import {
  Client,
  DAY,
  GOOD_PASSWORD,
  MARISOL,
  THEO,
  addMember,
  invite,
  makeApp,
  setupOwner,
  type TestApp,
} from './helpers';

let t: TestApp;
let owner: Client;
beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t);
});
afterEach(async () => {
  await t.close();
});

const signUp = (c: Client, token: string, who = MARISOL) =>
  c.post<{ me: Me }>('/api/register/password', {
    ticket: { type: 'invite', token },
    ...who,
    password: GOOD_PASSWORD,
  });

describe('invites', () => {
  it('gives the admin a link to share once, and keeps only its fingerprint', async () => {
    const res = await owner.post<CreatedInvite>('/api/admin/invites', { kind: 'member' });
    expect(res.status).toBe(200);
    const { url, invite: summary } = res.body;
    expect(url).toMatch(/^https:\/\/desert\.example\.com\/i\/[A-Za-z0-9]{16}$/);
    expect(summary).toMatchObject({
      kind: 'member',
      status: 'pending',
      createdBy: { nickname: 'Dustin' },
      expiresAt: t.clock.now() + 7 * DAY,
    });
    const token = url.split('/i/')[1]!;
    const stored = JSON.stringify(t.db.prepare('SELECT * FROM invites').all());
    expect(stored).not.toContain(token);
    const list = await owner.get<{ invites: InviteSummary[] }>('/api/admin/invites');
    expect(list.body.invites).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(token);
  });

  it('uses the address the admin is on for the link', async () => {
    const onTailnet = owner.fork({ host: 'nas.tail1234.ts.net' });
    const res = await onTailnet.post<CreatedInvite>('/api/admin/invites', {});
    expect(res.body.url).toMatch(/^https:\/\/nas\.tail1234\.ts\.net\/i\//);
  });

  it('shows who sent it before signing up', async () => {
    const token = await invite(owner);
    const preview = await new Client(t).get<InvitePreview>(`/api/invites/${token}`);
    expect(preview.body).toMatchObject({
      valid: true,
      kind: 'member',
      invitedBy: { nickname: 'Dustin', firstName: 'Dustin', lastName: 'Hale' },
    });
    expect((await new Client(t).get<InvitePreview>('/api/invites/AAAAAAAAAAAAAAAA')).body).toEqual({
      valid: false,
    });
    expect((await new Client(t).get<InvitePreview>('/api/invites/short')).body).toEqual({
      valid: false,
    });
  });

  it('signs up a member and is used up', async () => {
    const token = await invite(owner);
    const mari = new Client(t);
    const res = await signUp(mari, token);
    expect(res.status).toBe(200);
    expect(res.body.me).toMatchObject({
      nickname: 'Marisol',
      kind: 'member',
      isAdmin: false,
      isOwner: false,
      onboardingStep: 'profile',
    });
    expect((await mari.me())?.id).toBe(res.body.me.id);

    const again = await signUp(new Client(t), token, THEO);
    expect(again.status).toBe(410);
    expect(again.body).toMatchObject({ error: { code: 'invalid_ticket' } });
    expect((await new Client(t).get(`/api/invites/${token}`)).body).toEqual({ valid: false });

    const list = await owner.get<{ invites: InviteSummary[] }>('/api/admin/invites');
    expect(list.body.invites[0]).toMatchObject({ status: 'used', usedBy: { nickname: 'Marisol' } });
  });

  it('expires', async () => {
    const token = await invite(owner, { days: 1 });
    t.clock.advance(DAY + 1000);
    expect((await new Client(t).get(`/api/invites/${token}`)).body).toEqual({ valid: false });
    expect((await signUp(new Client(t), token)).status).toBe(410);
    const list = await owner.get<{ invites: InviteSummary[] }>('/api/admin/invites');
    expect(list.body.invites[0]!.status).toBe('expired');
  });

  it('can be cancelled', async () => {
    const token = await invite(owner);
    const list = await owner.get<{ invites: InviteSummary[] }>('/api/admin/invites');
    const id = list.body.invites[0]!.id;
    const del = await owner.del<{ invites: InviteSummary[] }>(`/api/admin/invites/${id}`);
    expect(del.body.invites[0]!.status).toBe('revoked');
    expect((await signUp(new Client(t), token)).status).toBe(410);
  });

  it('is made by admins only', async () => {
    const { client: mari } = await addMember(t, owner, MARISOL);
    expect((await mari.post('/api/admin/invites', {})).status).toBe(403);
    expect((await mari.get('/api/admin/invites')).status).toBe(403);
    expect((await new Client(t).post('/api/admin/invites', {})).status).toBe(401);
  });

  it('needs a trip for guests', async () => {
    const res = await owner.post('/api/admin/invites', { kind: 'guest' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { field: 'tripId' } });
  });

  it('keeps usernames unique, whatever the case', async () => {
    const token = await invite(owner);
    const c = new Client(t);
    const check = (username: string) =>
      c.post<{ available: boolean }>('/api/register/username', {
        ticket: { type: 'invite', token },
        username,
      });
    expect((await check('Dustin.Hale')).body).toEqual({ available: false });
    expect((await check('marisol')).body).toEqual({ available: true });
    const taken = await signUp(c, token, { ...MARISOL, username: 'DUSTIN.HALE' });
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({ error: { code: 'username_taken', field: 'username' } });
    // The invite is still good after a failed try.
    expect((await signUp(c, token)).status).toBe(200);
  });

  it('can be used with a passkey', async () => {
    const { client, me } = await addMember(t, owner, THEO, { passkey: true });
    expect(me).toMatchObject({ passkeyCount: 1, hasPassword: false });
    await client.post('/api/auth/sign-out');
    expect((await client.newDevice().signInWithPasskey()).status).toBe(200);
  });

  it('records who invited whom', async () => {
    const { me } = await addMember(t, owner, MARISOL);
    const members = await owner.get<{
      members: { id: string; invitedBy: { nickname: string } | null }[];
    }>('/api/admin/members');
    expect(members.body.members.find((m) => m.id === me.id)?.invitedBy?.nickname).toBe('Dustin');
  });
});
