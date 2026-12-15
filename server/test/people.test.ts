import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdminMember, Me, Person, PersonProfile } from '@dg/shared';
import {
  Client,
  MARISOL,
  MIN,
  OWNER,
  THEO,
  addMember,
  makeApp,
  setupOwner,
  type TestApp,
} from './helpers';

let t: TestApp;
let owner: Client;
let ownerId: string;
let mari: Client;
let mariId: string;
beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t);
  ownerId = (await owner.me())!.id;
  const m = await addMember(t, owner, MARISOL);
  mari = m.client;
  mariId = m.me.id;
});
afterEach(async () => {
  await t.close();
});

describe('nicknames', () => {
  it('start as the first name; anyone can change anyone’s, and every change is kept', async () => {
    const res = await mari.put<{ person: PersonProfile }>(`/api/people/${ownerId}/nickname`, {
      nickname: '  Big   D ',
    });
    expect(res.status).toBe(200);
    expect(res.body.person.nickname).toBe('Big D');
    t.clock.advance(MIN);
    await owner.put(`/api/people/${ownerId}/nickname`, { nickname: 'Dusty' });
    const profile = await mari.get<{ person: PersonProfile }>(`/api/people/${ownerId}`);
    expect(
      profile.body.person.nicknameHistory.map((h) => [
        h.oldNickname,
        h.newNickname,
        h.changedBy?.nickname,
      ]),
    ).toEqual([
      ['Big D', 'Dusty', 'Dusty'],
      ['Dustin', 'Big D', 'Marisol'],
      [null, 'Dustin', 'Dusty'],
    ]);
  });

  it('turn down blank names and sneaky characters', async () => {
    const blank = await mari.put(`/api/people/${ownerId}/nickname`, { nickname: '   ' });
    expect(blank.status).toBe(400);
    const flipped = await mari.put(`/api/people/${ownerId}/nickname`, {
      nickname: 'evil‮txt.exe',
    });
    expect(flipped.status).toBe(400);
    const long = await mari.put(`/api/people/${ownerId}/nickname`, { nickname: 'x'.repeat(33) });
    expect(long.status).toBe(400);
    const emoji = await mari.put<{ person: Person }>(`/api/people/${ownerId}/nickname`, {
      nickname: '🌵'.repeat(32),
    });
    expect(emoji.status).toBe(200);
  });
});

describe('the group', () => {
  it('shows everyone to everyone, but usernames only to the person and admins', async () => {
    const people = await mari.get<{ people: Person[] }>('/api/people');
    expect(people.body.people.map((p) => p.nickname)).toEqual(['Dustin', 'Marisol']);
    expect(JSON.stringify(people.body)).not.toContain('dustin.hale');
    const profile = await mari.get(`/api/people/${ownerId}`);
    expect(JSON.stringify(profile.body)).not.toContain('dustin.hale');
    expect((await mari.get('/api/admin/members')).status).toBe(403);
    const members = await owner.get<{ members: AdminMember[] }>('/api/admin/members');
    expect(members.body.members.map((m) => m.username)).toEqual(['dustin.hale', 'mari']);
    expect(members.body.members[1]).toMatchObject({ hasPassword: true, passkeyCount: 0 });
  });

  it('lets you change your own username', async () => {
    const taken = await mari.put('/api/me/username', { username: OWNER.username });
    expect(taken.status).toBe(409);
    const ok = await mari.put<{ me: Me }>('/api/me/username', { username: 'Mari.V' });
    expect(ok.body.me.username).toBe('mari.v');
    expect((await new Client(t).signInWithPassword('mari.v')).status).toBe(200);
    expect((await new Client(t).signInWithPassword('mari')).status).toBe(401);
    t.clock.advance(11 * MIN);
    expect((await mari.put('/api/me/username', { username: 'marisol' })).status).toBe(403);
  });

  it('saves your profile, pay handles and settings', async () => {
    const res = await mari.patch<{ me: Me }>('/api/me', {
      lastName: 'Vega-Ruiz',
      payHandles: { venmo: '@mari-v', cashapp: '$mariv', zelle: '', paypal: 'mariv' },
      onboardingStep: 'install',
      appearance: 'dark',
      lockScreenPreview: 'name',
    });
    expect(res.status).toBe(200);
    expect(res.body.me).toMatchObject({
      lastName: 'Vega-Ruiz',
      payHandles: { venmo: 'mari-v', cashapp: 'mariv', paypal: 'mariv' },
      onboardingStep: 'install',
      appearance: 'dark',
      lockScreenPreview: 'name',
    });
    const profile = await owner.get<{ person: PersonProfile }>(`/api/people/${mariId}`);
    expect(profile.body.person.payHandles).toEqual({
      venmo: 'mari-v',
      cashapp: 'mariv',
      paypal: 'mariv',
    });
    expect((await mari.patch('/api/me', { appearance: 'neon' })).status).toBe(400);
  });
});

describe('leaving and removal', () => {
  it('leaving keeps the person in the group’s history but ends their access', async () => {
    const res = await mari.post('/api/me/leave');
    expect(res.status).toBe(200);
    expect(await mari.me()).toBeNull();
    expect((await new Client(t).signInWithPassword(MARISOL.username)).status).toBe(403);
    const people = await owner.get<{ people: Person[] }>('/api/people');
    expect(people.body.people.find((p) => p.id === mariId)).toMatchObject({ status: 'left' });
    // Their nickname can't be changed any more.
    expect((await owner.put(`/api/people/${mariId}/nickname`, { nickname: 'Gone' })).status).toBe(
      404,
    );
  });

  it('the owner can’t leave', async () => {
    const res = await owner.post('/api/me/leave');
    expect(res.status).toBe(403);
    expect(await owner.me()).not.toBeNull();
  });

  it('admins can remove and restore people, but never the owner', async () => {
    const removed = await owner.post<{ person: Person }>(`/api/admin/members/${mariId}/remove`);
    expect(removed.body.person.status).toBe('removed');
    expect(await mari.me()).toBeNull();
    const restored = await owner.post<{ person: Person }>(`/api/admin/members/${mariId}/restore`);
    expect(restored.body.person.status).toBe('active');
    expect((await mari.signInWithPassword(MARISOL.username)).status).toBe(200);

    expect((await owner.post(`/api/admin/members/${ownerId}/remove`)).status).toBe(403);
    expect((await mari.post(`/api/admin/members/${ownerId}/remove`)).status).toBe(403);
  });

  it('the owner can make other members admins, after a recent sign-in', async () => {
    const granted = await owner.put<{ person: Person }>(`/api/admin/members/${mariId}/admin`, {
      isAdmin: true,
    });
    expect(granted.body.person.isAdmin).toBe(true);
    expect((await mari.get('/api/admin/members')).status).toBe(200);
    // A new admin can invite people but can't remove the owner or take away their admin.
    const { me: theo } = await addMember(t, mari, THEO);
    expect(theo.status).toBe('active');
    expect((await mari.put(`/api/admin/members/${ownerId}/admin`, { isAdmin: false })).status).toBe(
      403,
    );
    t.clock.advance(11 * MIN);
    const stale = await owner.put(`/api/admin/members/${mariId}/admin`, { isAdmin: false });
    expect(stale.body).toMatchObject({ error: { code: 'recent_auth_required' } });
  });

  it('removing an admin also ends their admin rights', async () => {
    await owner.put(`/api/admin/members/${mariId}/admin`, { isAdmin: true });
    await owner.post(`/api/admin/members/${mariId}/remove`);
    await owner.post(`/api/admin/members/${mariId}/restore`);
    const members = await owner.get<{ members: AdminMember[] }>('/api/admin/members');
    expect(members.body.members.find((m) => m.id === mariId)).toMatchObject({
      status: 'active',
      isAdmin: false,
    });
  });

  it('admin pages are for admins', async () => {
    for (const url of ['/api/admin/members', '/api/admin/invites', '/api/admin/security']) {
      expect((await mari.get(url)).status).toBe(403);
    }
    expect((await mari.get('/api/admin/recovery-sheet')).status).toBe(403);
  });
});

describe('profile photos', () => {
  const JPEG = Buffer.from(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
    'base64',
  );

  it('uploads, serves to signed-in members, replaces cleanly and removes back to initials', async () => {
    const put = (c: Client, body: Buffer, type = 'image/jpeg') =>
      t.app.inject({
        method: 'PUT',
        url: '/api/me/avatar',
        payload: body,
        headers: { ...c.headers(), 'content-type': type },
      });

    // Rejects non-image payloads.
    expect((await put(mari, Buffer.from('not an image'))).statusCode).toBe(400);

    // Uploads a JPEG and sets avatarUrl on me, /api/people and /api/people/:id.
    const up = await put(mari, JPEG);
    expect(up.statusCode).toBe(200);
    const firstUrl = (JSON.parse(up.body) as { me: Me }).me.avatarUrl;
    expect(firstUrl).toMatch(/^\/api\/avatars\/[A-Za-z0-9_-]+$/);

    const fetched = await owner.get(firstUrl!);
    expect(fetched.status).toBe(200);
    expect(fetched.headers['content-type']).toBe('image/jpeg');
    expect(fetched.headers['cache-control']).toBe('private, max-age=31536000, immutable');

    // Signed-out requests can't read member photos.
    const anon = new Client(t);
    expect((await anon.get(firstUrl!)).status).toBe(401);

    const people = await owner.get<{ people: Person[] }>('/api/people');
    expect(people.body.people.find((p) => p.id === mariId)?.avatarUrl).toBe(firstUrl);

    // Replacing removes the previous avatar file.
    const firstId = firstUrl!.split('/').pop()!;
    const up2 = await put(mari, JPEG);
    expect(up2.statusCode).toBe(200);
    const secondUrl = (JSON.parse(up2.body) as { me: Me }).me.avatarUrl;
    expect(secondUrl).not.toBe(firstUrl);
    expect(t.s.files.read(firstId)).toBeNull();
    expect((await owner.get(firstUrl!)).status).toBe(404);
    expect((await owner.get(secondUrl!)).status).toBe(200);

    // Removing clears avatarUrl and deletes the file.
    const secondId = secondUrl!.split('/').pop()!;
    const del = await mari.del<{ me: Me }>('/api/me/avatar');
    expect(del.status).toBe(200);
    expect(del.body.me.avatarUrl).toBeNull();
    expect(t.s.files.read(secondId)).toBeNull();
    expect((await owner.get(secondUrl!)).status).toBe(404);
  });
});
