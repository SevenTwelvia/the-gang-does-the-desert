import crypto from 'node:crypto';
import { expect } from 'vitest';
import type { WebSocket } from 'ws';
import type {
  Debt,
  HomeData,
  Me,
  MoneyHistoryPage,
  PaymentInfo,
  PoolDetail,
  PoolPerson,
  Trip,
  TripMoney,
} from '@dg/shared';
import {
  Client,
  GOOD_PASSWORD,
  MARISOL,
  MIN,
  THEO,
  addMember,
  invite,
  makeApp,
  setupOwner,
  type Res,
  type TestApp,
} from './helpers';

// Shared setup for the Money tests. The clock starts on Tue, Jan 5, 2027, 10 AM in California;
// Golden Hour runs Wed, Jan 27 – Sat, Jan 30.

export const OFFRAMP = { name: 'Exit 42 · Old Mine Rd', lat: 34.8461, lon: -116.3209 };
export const JESS = { firstName: 'Jess', lastName: 'Moreno', username: 'jess.m' };
export const RAY = { firstName: 'Ray', lastName: 'Okafor', username: 'ray.o' };
export const KAI = { firstName: 'Kai', lastName: 'Lund', username: 'kai.l' };

/** A moment in California in winter (UTC−8). */
export const at = (y: number, m: number, d: number, hourPacific = 10) =>
  Date.UTC(y, m - 1, d, hourPacific + 8);

/** A tiny real JPEG (1×1 pixel). */
export const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

export interface Gang {
  t: TestApp;
  /** Dustin: the owner (so an admin), organizing Golden Hour. */
  owner: Client;
  /** Marisol and Theo: members. */
  mari: Client;
  theo: Client;
  id: { owner: string; mari: string; theo: string };
  /** Golden Hour, the current trip. */
  trip: Trip;
}

export async function gang(): Promise<Gang> {
  const t = await makeApp();
  const owner = await setupOwner(t);
  const ownerId = (await owner.me())!.id;
  const m = await addMember(t, owner, MARISOL);
  const th = await addMember(t, owner, THEO);
  const trip = await createTrip(owner, [ownerId]);
  return {
    t,
    owner,
    mari: m.client,
    theo: th.client,
    id: { owner: ownerId, mari: m.me.id, theo: th.me.id },
    trip,
  };
}

export async function createTrip(
  by: Client,
  organizerIds: string[],
  body: Record<string, unknown> = {},
): Promise<Trip> {
  const res = await by.post<{ trip: Trip }>('/api/trips', {
    name: 'Golden Hour',
    startDate: '2027-01-27',
    endDate: '2027-01-30',
    offRamp: OFFRAMP,
    organizerIds,
    ...body,
  });
  if (res.status !== 200) throw new Error(`trip failed: ${res.text}`);
  return res.body.trip;
}

/** RSVPs "going", a minute apart, so who answered first is clear (they pay the odd cents). */
export async function going(t: TestApp, tripId: string, ...people: Client[]): Promise<void> {
  for (const c of people) {
    t.clock.advance(MIN);
    const res = await c.put(`/api/trips/${tripId}/rsvp`, { status: 'going' });
    expect(res.status).toBe(200);
  }
}

/** An admin invites a guest to one trip, who signs up. */
export async function joinAsGuest(
  t: TestApp,
  admin: Client,
  tripId: string,
  who = JESS,
): Promise<{ client: Client; me: Me }> {
  const token = await invite(admin, { kind: 'guest', tripId });
  const client = new Client(t);
  const res = await client.post<{ me: Me }>('/api/register/password', {
    ticket: { type: 'invite', token },
    ...who,
    password: GOOD_PASSWORD,
  });
  expect(res.status).toBe(200);
  return { client, me: res.body.me };
}

/**
 * Starts a pool (an even split of $90 called Firewood unless told otherwise). With bought: true
 * it's then marked bought for its goal, straight away.
 */
export async function newPool(by: Client, body: Record<string, unknown> = {}): Promise<PoolDetail> {
  const { bought, ...rest } = body;
  const res = await by.post<{ pool: PoolDetail }>('/api/pools', {
    name: 'Firewood',
    mode: 'even',
    goalCents: 9000,
    ...rest,
  });
  if (res.status !== 200) throw new Error(`pool failed: ${res.text}`);
  if (!bought) return res.body.pool;
  const made = res.body.pool;
  const done = await by.post<{ pool: PoolDetail }>(`/api/pools/${made.id}/bought`, {
    ...(made.mode === 'pledge' ? {} : { finalCents: made.goalCents }),
  });
  if (done.status !== 200) throw new Error(`marking bought failed: ${done.text}`);
  return done.body.pool;
}

export async function pool(c: Client, id: string): Promise<PoolDetail> {
  const res = await c.get<{ pool: PoolDetail }>(`/api/pools/${id}`);
  if (res.status !== 200) throw new Error(`pool ${id}: ${res.status} ${res.text}`);
  return res.body.pool;
}

/** A pool action that answers with the pool. */
export async function act(
  res: Promise<Res<{ pool: PoolDetail }>> | Res<{ pool: PoolDetail }>,
): Promise<PoolDetail> {
  const r = await res;
  if (r.status !== 200) throw new Error(`pool action failed: ${r.status} ${r.text}`);
  return r.body.pool;
}

export async function money(c: Client, tripId?: string): Promise<TripMoney> {
  const res = await c.get<TripMoney>(`/api/money${tripId ? `?trip=${tripId}` : ''}`);
  if (res.status !== 200) throw new Error(`money: ${res.status} ${res.text}`);
  return res.body;
}

export const pay = (c: Client, body: Record<string, unknown>) =>
  c.post<{ payment: PaymentInfo }>('/api/payments', body);

/** "I paid", which has to work. */
export async function paid(c: Client, body: Record<string, unknown>): Promise<PaymentInfo> {
  const res = await pay(c, body);
  if (res.status !== 200) throw new Error(`payment failed: ${res.status} ${res.text}`);
  return res.body.payment;
}

export async function history(c: Client, query = ''): Promise<MoneyHistoryPage> {
  const res = await c.get<MoneyHistoryPage>(`/api/money/history${query ? `?${query}` : ''}`);
  if (res.status !== 200) throw new Error(`history: ${res.status} ${res.text}`);
  return res.body;
}

export async function owing(c: Client, to: string, tripId?: string): Promise<Debt[]> {
  const res = await c.get<{ debts: Debt[] }>(
    `/api/money/owing?to=${to}${tripId ? `&trip=${tripId}` : ''}`,
  );
  if (res.status !== 200) throw new Error(`owing: ${res.status} ${res.text}`);
  return res.body.debts;
}

export const home = (c: Client) => c.get<HomeData>('/api/home').then((r) => r.body);

/** Each person's share, by nickname, in the pool's order (RSVP order). */
export const shares = (p: PoolDetail) =>
  Object.fromEntries(p.people.map((x) => [x.person.nickname, x.shareCents]));

export function person(p: PoolDetail, nickname: string): PoolPerson {
  const found = p.people.find((x) => x.person.nickname === nickname);
  if (!found) throw new Error(`${nickname} isn't in ${p.name}`);
  return found;
}

/** The alerts someone got, oldest first (their data carries the title and text). */
export function alerts(
  t: TestApp,
  userId: string,
  type?: string,
): { type: string; data: Record<string, unknown> }[] {
  const rows = t.db
    .prepare(
      `SELECT type, data FROM notifications WHERE user_id = ? ${type ? 'AND type = ?' : ''}
       ORDER BY created_at, rowid`,
    )
    .all(...(type ? [userId, type] : [userId])) as { type: string; data: string }[];
  return rows.map((r) => ({
    type: r.type,
    data: JSON.parse(r.data) as Record<string, unknown>,
  }));
}

/** Uploads a receipt or pool photo the way the app does (the image itself as the body). */
export const upload = (t: TestApp, c: Client, url: string, body = JPEG, type = 'image/jpeg') =>
  t.app.inject({
    method: 'PUT',
    url,
    payload: body,
    headers: { ...c.headers(), 'content-type': type },
  });

/** Turns on push for a device; returns its endpoint. */
export async function subscribePush(c: Client): Promise<string> {
  const endpoint = `https://web.push.apple.com/${crypto.randomBytes(24).toString('base64url')}`;
  const res = await c.post('/api/push/subscriptions', {
    endpoint,
    keys: {
      p256dh: crypto.randomBytes(65).toString('base64url'),
      auth: crypto.randomBytes(16).toString('base64url'),
    },
  });
  expect(res.status).toBe(200);
  return endpoint;
}

/** Someone's open app: every live event it gets, in order. */
export interface Listener {
  events: Record<string, unknown>[];
  close: () => void;
}

/** Opens the live channel the way the app does (same cookies and Origin) and keeps what comes. */
export async function listen(t: TestApp, c: Client): Promise<Listener> {
  const events: Record<string, unknown>[] = [];
  const ws = await t.app.injectWS(
    '/api/live',
    { headers: c.headers(), socket: { remoteAddress: '127.0.0.1', encrypted: false } } as never,
    {
      onInit: (socket: WebSocket) => {
        socket.on('message', (data: Buffer) => {
          events.push(JSON.parse(data.toString()) as Record<string, unknown>);
        });
      },
    },
  );
  return { events, close: () => ws.close() };
}

/** Lets live events and fire-and-forget pushes arrive. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
