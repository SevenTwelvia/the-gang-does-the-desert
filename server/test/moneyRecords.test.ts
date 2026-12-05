import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POOL_PHOTO_MAX_BYTES, type PoolDetail } from '@dg/shared';
import { DAY, HOUR, MIN, type Client, type TestApp } from './helpers';
import {
  RAY,
  act,
  at,
  createTrip,
  gang,
  going,
  history,
  home,
  joinAsGuest,
  money,
  newPool,
  paid,
  person,
  pool,
  upload,
  type Gang,
} from './moneyKit';

// What's kept: deleting and restoring pools, the change history, the CSV export, and the
// receipts and photos.

let g: Gang;
let t: TestApp;
let owner: Client;
let mari: Client;
let theo: Client;

beforeEach(async () => {
  g = await gang();
  ({ t, owner, mari, theo } = g);
  await going(t, g.trip.id, owner, mari, theo);
});
afterEach(async () => {
  await t.close();
});

const confirm = (c: Client, id: string) => c.post(`/api/payments/${id}/confirm`);
const poolOf = (res: { body: string }) => (JSON.parse(res.body) as { pool: PoolDetail }).pool;
const count = (sql: string) => (t.db.prepare(sql).get() as { n: number }).n;

describe('deleting pools', () => {
  it('cancels what’s waiting on them, and they can be restored for 30 days', async () => {
    const fw = await newPool(owner, { payBy: '2027-01-20' });
    await newPool(owner, { name: 'Ice', goalCents: 6000, payBy: '2027-01-22' });
    // One payment covers both pools; another only Firewood.
    const both = await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 4000 });
    expect(both.parts.map((x) => [x.poolName, x.cents])).toEqual([
      ['Firewood', 3000],
      ['Ice', 1000],
    ]);
    await paid(theo, {
      tripId: g.trip.id,
      to: g.id.owner,
      cents: 3000,
      parts: [{ poolId: fw.id, cents: 3000 }],
    });
    expect((await theo.del(`/api/pools/${fw.id}`)).status).toBe(403);
    const del = await owner.del(`/api/pools/${fw.id}`);
    expect(del.status).toBe(200);
    expect((await mari.get(`/api/pools/${fw.id}`)).status).toBe(404);
    expect((await owner.patch(`/api/pools/${fw.id}`, { name: 'Wood' })).status).toBe(404);
    const m = await money(mari);
    expect(m.pools.map((p) => p.name)).toEqual(['Ice']);
    // Mari's payment goes on for the part on Ice; Theo's is cancelled.
    expect(m.me.sent).toMatchObject([
      { id: both.id, cents: 1000, status: 'waiting', parts: [{ poolName: 'Ice', cents: 1000 }] },
    ]);
    expect((await money(theo)).me.sent).toEqual([]);
    expect((await money(owner)).me.toConfirm.map((p) => p.id)).toEqual([both.id]);

    // The history keeps it; managers can restore it from there.
    expect((await history(owner)).events[0]).toMatchObject({
      type: 'pool_deleted',
      actor: { nickname: 'Dustin' },
      pool: { id: fw.id, name: 'Firewood' },
      canRestore: true,
    });
    expect((await history(theo)).events[0]).toMatchObject({
      type: 'pool_deleted',
      canRestore: false,
    });
    expect((await history(theo, `pool=${fw.id}`)).events[0]!.type).toBe('pool_deleted');
    expect((await theo.post(`/api/pools/${fw.id}/restore`)).status).toBe(403);

    t.clock.advance(29 * DAY);
    const back = await act(owner.post(`/api/pools/${fw.id}/restore`));
    expect(back.history[0]).toMatchObject({ type: 'pool_restored' });
    // What was waiting on it stays cancelled: people owe their shares again.
    expect(person(back, 'Marisol')).toMatchObject({ waitingCents: 0, balanceCents: 3000 });
    expect(person(back, 'Theo')).toMatchObject({ waitingCents: 0, balanceCents: 3000 });
    expect((await money(mari)).pools.map((p) => p.name)).toEqual(['Ice', 'Firewood']);
    const entry = (await history(owner)).events.find((e) => e.type === 'pool_deleted');
    expect(entry?.canRestore).toBe(false);
    // Restoring twice is fine.
    expect((await owner.post(`/api/pools/${fw.id}/restore`)).status).toBe(200);
  });

  it('isn’t possible once a payment on it is confirmed', async () => {
    const fw = await newPool(owner);
    const p = await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    await confirm(owner, p.id);
    const res = await owner.del(`/api/pools/${fw.id}`);
    expect(res.status).toBe(409);
    expect(res.text).toContain('Payments are confirmed on this pool. Forgive or refund instead.');
    // Undone, it can go.
    await owner.post(`/api/payments/${p.id}/undo`);
    expect((await owner.del(`/api/pools/${fw.id}`)).status).toBe(200);
  });

  it('erases them, with their files, 30 days later', async () => {
    const fw = await newPool(owner);
    const receipt = poolOf(await upload(t, owner, `/api/pools/${fw.id}/receipt`)).receipt!;
    const photo = poolOf(await upload(t, owner, `/api/pools/${fw.id}/photos`)).photos[0]!;
    await act(mari.post(`/api/pools/${fw.id}/comments`, { body: 'Oak?' }));
    await owner.del(`/api/pools/${fw.id}`);
    // The files of a deleted pool aren't shown.
    expect((await owner.get(receipt.url)).status).toBe(404);
    expect((await owner.get(photo.url)).status).toBe(404);

    t.clock.advance(30 * DAY - HOUR);
    await t.s.jobs.runNow('maintenance');
    expect(t.s.files.read(receipt.id)).not.toBeNull();
    t.clock.advance(HOUR);
    expect((await owner.post(`/api/pools/${fw.id}/restore`)).status).toBe(404);
    expect((await history(owner)).events[0]).toMatchObject({
      type: 'pool_deleted',
      canRestore: false,
    });
    await t.s.jobs.runNow('maintenance');
    expect(count('SELECT count(*) AS n FROM pools')).toBe(0);
    expect(count('SELECT count(*) AS n FROM pool_comments')).toBe(0);
    expect(t.s.files.read(receipt.id)).toBeNull();
    expect(t.s.files.read(photo.id)).toBeNull();
    // The history stays, with nothing to open.
    const events = (await history(owner)).events;
    expect(events.map((e) => e.type)).toEqual([
      'pool_deleted',
      'pool_edited',
      'pool_edited',
      'pool_created',
    ]);
    expect(events.every((e) => e.pool === null && !e.canRestore)).toBe(true);
    expect((await owner.post(`/api/pools/${fw.id}/restore`)).status).toBe(404);
  });
});

describe('the change history', () => {
  it('is newest first, filtered, and in pages that keep a moment together', async () => {
    const fw = await newPool(owner);
    t.clock.advance(MIN);
    const ice = await newPool(owner, { name: 'Ice', goalCents: 6000 });
    t.clock.advance(MIN);
    const tarp = await newPool(owner, { name: 'Tarp', goalCents: 3000 });
    t.clock.advance(MIN);
    const flag = await newPool(owner, { name: 'Camp flag', mode: 'pledge', goalCents: 20_000 });
    t.clock.advance(MIN);
    // One payment over three pools: three entries at the same moment.
    const p = await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 6000 });
    expect(p.parts).toHaveLength(3);
    for (let i = 1; i <= 48; i++) {
      t.clock.advance(MIN);
      await act(mari.put(`/api/pools/${flag.id}/pledge`, { cents: i * 100 }));
    }
    // 48 pledge entries, 3 payment entries, 4 new pools: 55 in all.
    const first = await history(theo);
    expect(first.trip.name).toBe('Golden Hour');
    expect(first.events).toHaveLength(51);
    expect(first.events.slice(48).map((e) => e.type)).toEqual(['paid', 'paid', 'paid']);
    expect(first.nextBefore).toBe(first.events[50]!.at);
    const second = await history(theo, `before=${first.nextBefore}`);
    expect(second.events.map((e) => e.pool?.name)).toEqual([
      'Camp flag',
      'Tarp',
      'Ice',
      'Firewood',
    ]);
    expect(second.nextBefore).toBeNull();
    expect(first.events.map((e) => e.at)).toEqual(
      [...first.events.map((e) => e.at)].sort((a, b) => b - a),
    );

    const sizes = async (query: string) => (await history(theo, query)).events.length;
    expect(await sizes('filter=pledges')).toBe(48);
    expect(await sizes('filter=payments')).toBe(3);
    expect(await sizes('filter=edits')).toBe(4);
    expect(await sizes(`pool=${flag.id}`)).toBe(49);
    expect(await sizes(`pool=${ice.id}&filter=payments`)).toBe(1);
    expect(await sizes(`pool=${tarp.id}&filter=pledges`)).toBe(0);
    expect((await history(theo, `trip=${g.trip.id}&pool=${fw.id}`)).events).toHaveLength(2);
    for (const q of ['filter=everything', 'before=soon', 'pool=nope', 'trip=nope']) {
      expect((await theo.get(`/api/money/history?${q}`)).status, q).toBeGreaterThanOrEqual(400);
    }
    const other = await createTrip(owner, [g.id.owner], {
      name: 'Blue Hour',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    expect((await theo.get(`/api/money/history?trip=${other.id}&pool=${fw.id}`)).status).toBe(404);
    expect((await history(theo)).trip.name).toBe('Blue Hour');
  });
});

describe('the CSV export', () => {
  it('has every pool, share, payment and change, for admins, safe for spreadsheets', async () => {
    t.clock.t = at(2027, 1, 6, 9);
    const evil = '=HYPERLINK("https://evil.example","Free money")';
    await newPool(mari, { name: evil });
    const p = await paid(theo, { tripId: g.trip.id, to: g.id.mari, cents: 3000, app: 'venmo' });
    t.clock.advance(5 * MIN);
    await confirm(mari, p.id);
    const fromOwner = await paid(owner, { tripId: g.trip.id, to: g.id.mari, cents: 3000 });
    await mari.post(`/api/payments/${fromOwner.id}/dispute`);
    const ice = await newPool(theo, { name: 'Ice', goalCents: 3000 });
    await owner.del(`/api/pools/${ice.id}`);

    expect((await mari.get('/api/money/export.csv')).status).toBe(403);
    const res = await owner.get(`/api/money/export.csv?trip=${g.trip.id}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="money-golden-hour-2027.csv"',
    );
    expect(res.text.startsWith('﻿')).toBe(true);
    const lines = res.text.slice(1).trimEnd().split('\r\n');
    const name = `"'=HYPERLINK(""https://evil.example"",""Free money"")"`;
    expect(lines).toEqual([
      'Date,Pool,Type,Who,Amount,Details',
      `2027-01-06 09:00,${name},Pool,Marisol,90.00,Even split; open; started by Marisol`,
      '2027-01-06 09:05,Ice,Pool,Theo,30.00,' +
        'Even split; open; started by Theo; deleted by Dustin 2027-01-06 09:05',
      `,${name},Share,Dustin,30.00,paid $0.00; waiting $30.00; owes $30.00`,
      `,${name},Share,Marisol,30.00,collector`,
      `,${name},Share,Theo,30.00,paid $30.00`,
      `2027-01-06 09:00,${name},Payment,Theo → Marisol,30.00,confirmed 2027-01-06 09:05; via Venmo`,
      // Dustin sent this one, so sees that Mari didn't get it.
      `2027-01-06 09:05,${name},Payment,Dustin → Marisol,30.00,didn’t get it`,
      `2027-01-06 09:00,${name},Change,Marisol,,"Marisol started the pool · Even split, $90 goal"`,
      `2027-01-06 09:00,${name},Change,Theo,30.00,Theo says they paid Marisol $30`,
      `2027-01-06 09:05,${name},Change,Marisol,30.00,Marisol confirmed Theo’s $30`,
      `2027-01-06 09:05,${name},Change,Dustin,30.00,Dustin says they paid Marisol $30`,
      `2027-01-06 09:05,${name},Change,Marisol,30.00,Marisol didn’t get Dustin’s $30 · asked them to check`,
      '2027-01-06 09:05,Ice,Change,Theo,,"Theo started the pool · Even split, $30 goal"',
      '2027-01-06 09:05,Ice,Change,Dustin,,Dustin deleted the pool',
    ]);
    // Nothing starts with a formula.
    for (const line of lines) expect(line).not.toMatch(/(^|,)[=+\-@]/);
  });

  it('keeps others’ “Didn’t get it” private', async () => {
    await newPool(mari);
    const p = await paid(theo, { tripId: g.trip.id, to: g.id.mari, cents: 3000 });
    await mari.post(`/api/payments/${p.id}/dispute`);
    const csv = (await owner.get('/api/money/export.csv')).text;
    expect(csv).toContain('Payment,Theo → Marisol,30.00,waiting');
    expect(csv).not.toContain('didn’t get');
  });
});

describe('receipts and photos', () => {
  it('are added by managers and shown to people who can see the trip', async () => {
    const fw = await newPool(mari);
    expect((await upload(t, theo, `/api/pools/${fw.id}/receipt`)).statusCode).toBe(403);
    const notImage = await upload(t, mari, `/api/pools/${fw.id}/receipt`, Buffer.from('hello'));
    expect(notImage.statusCode).toBe(400);
    const huge = await upload(
      t,
      mari,
      `/api/pools/${fw.id}/receipt`,
      Buffer.alloc(POOL_PHOTO_MAX_BYTES + 1),
    );
    expect(huge.statusCode).toBe(413);
    const res = await upload(t, mari, `/api/pools/${fw.id}/receipt`);
    expect(res.statusCode).toBe(200);
    const first = poolOf(res);
    expect(first.hasReceipt).toBe(true);
    expect(first.receipt!.url).toBe(`/api/files/${first.receipt!.id}`);
    expect(first.history[0]).toMatchObject({
      type: 'pool_edited',
      data: { changes: [{ field: 'Receipt', from: 'none', to: 'new photo' }] },
    });
    const got = await theo.get(first.receipt!.url);
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('image/jpeg');

    // A guest of another trip can't load it.
    const blue = await createTrip(owner, [g.id.owner], {
      name: 'Blue Hour',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    const { client: ray } = await joinAsGuest(t, owner, blue.id, RAY);
    expect((await ray.get(first.receipt!.url)).status).toBe(404);

    // A new receipt replaces the old one.
    const second = poolOf(await upload(t, mari, `/api/pools/${fw.id}/receipt`)).receipt!;
    expect(t.s.files.read(first.receipt!.id)).toBeNull();

    // Up to 6 photos.
    for (let i = 0; i < 6; i++) {
      expect((await upload(t, owner, `/api/pools/${fw.id}/photos`)).statusCode).toBe(200);
    }
    const seventh = await upload(t, owner, `/api/pools/${fw.id}/photos`);
    expect(seventh.statusCode).toBe(409);
    expect(count("SELECT count(*) AS n FROM files WHERE kind = 'pool-photo'")).toBe(6);
    const photos = (await pool(theo, fw.id)).photos;
    expect(photos).toHaveLength(6);
    expect((await theo.get(photos[0]!.url)).status).toBe(200);
    expect((await theo.del(`/api/pools/${fw.id}/photos/${photos[0]!.id}`)).status).toBe(403);
    const fewer = await act(mari.del(`/api/pools/${fw.id}/photos/${photos[0]!.id}`));
    expect(fewer.photos).toHaveLength(5);
    expect(fewer.history[0]!.data).toEqual({
      changes: [{ field: 'Photos', from: '6 photos', to: '5 photos' }],
    });
    expect(t.s.files.read(photos[0]!.id)).toBeNull();
    expect((await mari.del(`/api/pools/${fw.id}/photos/${photos[0]!.id}`)).status).toBe(404);

    // Removing the receipt.
    const none = await act(mari.patch(`/api/pools/${fw.id}`, { removeReceipt: true }));
    expect(none).toMatchObject({ receipt: null, hasReceipt: false });
    expect(t.s.files.read(second.id)).toBeNull();
    expect((await theo.get(second.url)).status).toBe(404);
  });

  it('go with an upcoming trip when it’s deleted', async () => {
    const fw = await newPool(owner);
    const receipt = poolOf(await upload(t, owner, `/api/pools/${fw.id}/receipt`)).receipt!;
    const photo = poolOf(await upload(t, owner, `/api/pools/${fw.id}/photos`)).photos[0]!;
    await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    expect((await owner.del(`/api/trips/${g.trip.id}`)).status).toBe(200);
    expect(t.s.files.read(receipt.id)).toBeNull();
    expect(t.s.files.read(photo.id)).toBeNull();
    for (const table of ['pools', 'payments', 'payment_parts', 'money_events']) {
      expect(count(`SELECT count(*) AS n FROM ${table}`), table).toBe(0);
    }
    expect((await home(mari)).money).toBeNull();
    expect((await mari.get('/api/money')).status).toBe(404);
  });
});
