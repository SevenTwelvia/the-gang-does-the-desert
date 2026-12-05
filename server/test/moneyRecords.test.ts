import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POOL_PHOTO_MAX_BYTES, type PoolDetail } from '@dg/shared';
import { DAY, HOUR, MIN, addMember, type Client, type TestApp } from './helpers';
import {
  RAY,
  act,
  alerts,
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

  it('logs each payment it cancels and tells the people involved (D8)', async () => {
    const ray = await addMember(t, owner, RAY);
    await going(t, g.trip.id, ray.client);
    const collect = { collectorId: g.id.mari };
    const fw = await newPool(owner, { goalCents: 12_000, payBy: '2027-01-20', ...collect });
    await newPool(owner, { name: 'Ice', goalCents: 8000, payBy: '2027-01-22', ...collect });
    const own = await paid(theo, {
      tripId: g.trip.id,
      to: g.id.mari,
      cents: 3000,
      parts: [{ poolId: fw.id, cents: 3000 }],
    });
    const forRay = await paid(theo, {
      tripId: g.trip.id,
      to: g.id.mari,
      cents: 5000,
      forUserId: ray.me.id,
    });
    expect(forRay.parts.map((x) => [x.poolName, x.cents])).toEqual([
      ['Firewood', 3000],
      ['Ice', 2000],
    ]);
    expect((await owner.del(`/api/pools/${fw.id}`)).status).toBe(200);

    // In the history for everyone, just before the deletion.
    const events = (await history(ray.client)).events;
    expect(events.map((e) => e.type).slice(0, 3)).toEqual([
      'pool_deleted',
      'cancelled',
      'cancelled',
    ]);
    expect(events.slice(1, 3)).toMatchObject([
      {
        paymentId: forRay.id,
        actor: { nickname: 'Dustin' },
        pool: { id: fw.id, name: 'Firewood' },
        private: false,
        data: {
          cents: 3000,
          kind: 'pay',
          payer: 'Theo',
          recipient: 'Marisol',
          forName: 'Ray',
          reason: 'pool_deleted',
        },
      },
      {
        paymentId: own.id,
        data: { cents: 3000, payer: 'Theo', recipient: 'Marisol', reason: 'pool_deleted' },
      },
    ]);
    expect(events[2]!.data).not.toHaveProperty('forName');

    // Everyone involved hears, except whoever deleted it.
    const told = (userId: string) =>
      alerts(t, userId, 'money_paid')
        .filter((a) => a.data.cancelled === true)
        .map((a) => [a.data.title, a.data.body]);
    expect(told(g.id.theo)).toEqual([
      [
        'Firewood was deleted, so your $30 to Marisol was cancelled',
        'If you sent it, ask Marisol to send it back.',
      ],
      [
        'Firewood was deleted, so $30 of your $50 to Marisol for Ray was cancelled',
        'If you sent it, ask Marisol to send the $30 back.',
      ],
    ]);
    expect(told(ray.me.id)).toEqual([
      [
        'Firewood was deleted, so $30 of Theo’s $50 for you was cancelled',
        'If it was sent, Marisol can send it back to Theo.',
      ],
    ]);
    expect(told(g.id.mari)).toEqual([
      [
        'Firewood was deleted, so Theo’s $30 to you was cancelled',
        'If it arrived, send it back to Theo.',
      ],
      [
        'Firewood was deleted, so $30 of Theo’s $50 to you was cancelled',
        'If it arrived, send the $30 back to Theo.',
      ],
    ]);
    expect(told(g.id.owner)).toEqual([]);
    // What asked anyone to act on the payment that's gone is read; the alerts saying it was
    // cancelled aren't. The payment that goes on for Ice keeps its alerts.
    const unread = (userId: string, type: 'money_paid' | 'money_paid_for_you', id: string) =>
      t.s.notifier
        .list(userId, { types: [type] })
        .filter((n) => n.data.paymentId === id && n.readAt === null)
        .map((n) => (n.data.cancelled === true ? 'cancelled' : 'paid'));
    expect(unread(g.id.mari, 'money_paid', own.id)).toEqual(['cancelled']);
    expect(unread(g.id.mari, 'money_paid', forRay.id)).toEqual(['cancelled', 'paid']);
    expect(unread(ray.me.id, 'money_paid_for_you', forRay.id)).toEqual(['paid']);
    expect(alerts(t, g.id.theo, 'money_paid')[0]!.data).toMatchObject({
      paymentId: own.id,
      poolId: fw.id,
      cents: 3000,
      totalCents: 3000,
      reason: 'pool_deleted',
      url: `/money?trip=${g.trip.id}`,
    });

    // The CSV has them too.
    const csv = (await owner.get(`/api/money/export.csv?trip=${g.trip.id}`)).text;
    expect(csv).toContain(
      ',Firewood,Change,Dustin,30.00,Theo’s $30 payment was cancelled when Dustin deleted the pool',
    );
  });

  it('marks the payer’s “didn’t get your $30” read for a payment it cancels', async () => {
    const fw = await newPool(owner, { collectorId: g.id.mari });
    const p = await paid(theo, { tripId: g.trip.id, to: g.id.mari, cents: 3000 });
    await act(mari.post(`/api/payments/${p.id}/dispute`));
    const asked = () =>
      t.s.notifier
        .list(g.id.theo, { types: ['money_disputed'] })
        .filter((n) => n.data.paymentId === p.id);
    expect(asked()).toMatchObject([{ readAt: null }]);
    expect((await owner.del(`/api/pools/${fw.id}`)).status).toBe(200);
    expect(asked()[0]!.readAt).not.toBeNull();
    expect((await home(theo)).money).toMatchObject({ asked: 0 });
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

  it('take cancelled payments with them when they covered only that pool, and trim the rest', async () => {
    const fw = await newPool(owner);
    const ice = await newPool(owner, { name: 'Ice', goalCents: 3000 });
    // Cancelled by the delete: it was only for Firewood.
    const onlyFirewood = await paid(mari, {
      tripId: g.trip.id,
      to: g.id.owner,
      cents: 3000,
      parts: [{ poolId: fw.id, cents: 3000 }],
    });
    // Cancelled by Theo before the delete, so the delete leaves its Firewood part alone.
    const both = await paid(theo, {
      tripId: g.trip.id,
      to: g.id.owner,
      cents: 4000,
      parts: [
        { poolId: fw.id, cents: 3000 },
        { poolId: ice.id, cents: 1000 },
      ],
    });
    expect((await theo.del(`/api/payments/${both.id}`)).status).toBe(200);
    // Theo pays again, and it's still waiting: the delete takes its Firewood part off.
    const live = await paid(theo, {
      tripId: g.trip.id,
      to: g.id.owner,
      cents: 4000,
      parts: [
        { poolId: fw.id, cents: 3000 },
        { poolId: ice.id, cents: 1000 },
      ],
    });
    await owner.del(`/api/pools/${fw.id}`);
    const cents = (id: string) =>
      (
        t.db.prepare('SELECT cents FROM payments WHERE id = ?').get(id) as
          { cents: number } | undefined
      )?.cents;
    // In the trash, nothing changes yet.
    expect(cents(onlyFirewood.id)).toBe(3000);
    expect(cents(both.id)).toBe(4000);
    expect(cents(live.id)).toBe(1000);

    t.clock.advance(30 * DAY);
    await t.s.jobs.runNow('maintenance');
    expect(cents(onlyFirewood.id)).toBeUndefined();
    expect(count(`SELECT count(*) AS n FROM payment_parts WHERE payment_id = '${both.id}'`)).toBe(
      1,
    );
    expect(cents(both.id)).toBe(1000);
    expect(cents(live.id)).toBe(1000);

    const csv = (await owner.get(`/api/money/export.csv?trip=${g.trip.id}`)).text;
    expect(csv).not.toMatch(/^[^,]*,,Payment,/m);
    expect(csv).toContain('Ice,Payment,Theo → Dustin,10.00,cancelled\r\n');
    expect(csv).toContain('Ice,Payment,Theo → Dustin,10.00,waiting\r\n');
    expect(csv).not.toContain('Payment,Marisol → Dustin');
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

  it('sent with a new expense show in its “added” entry, not as an edit', async () => {
    const kitchen = await newPool(owner, {
      name: 'Camp kitchen run',
      bought: true,
      goalCents: 18640,
    });
    t.clock.advance(MIN);
    const p = poolOf(await upload(t, owner, `/api/pools/${kitchen.id}/receipt`));
    expect(p.hasReceipt).toBe(true);
    expect(p.history).toHaveLength(1);
    expect(p.history[0]).toMatchObject({
      type: 'pool_created',
      data: { bought: true, goalCents: 18640, receipt: true },
    });
    expect((await history(theo)).events.map((e) => e.type)).toEqual(['pool_created']);
    const csv = (await owner.get('/api/money/export.csv')).text;
    expect(csv).toContain(
      ',Camp kitchen run,Change,Dustin,,Dustin added a $186.40 expense · receipt attached\r\n',
    );

    // A new receipt after that is an edit.
    const again = poolOf(await upload(t, owner, `/api/pools/${kitchen.id}/receipt`));
    expect(again.history.map((e) => e.type)).toEqual(['pool_edited', 'pool_created']);
    expect(again.history[0]!.data).toEqual({
      changes: [{ field: 'Receipt', from: 'photo', to: 'new photo' }],
    });

    // So is one sent later, or by someone else, or after something else happened to the pool.
    const edited = async (
      name: string,
      by: Client,
      before: (x: PoolDetail) => unknown = () => undefined,
    ) => {
      const x = await newPool(mari, { name, bought: true, goalCents: 6000 });
      await before(x);
      return poolOf(await upload(t, by, `/api/pools/${x.id}/receipt`)).history.map((e) => e.type);
    };
    const later = await edited('Ice', mari, () => t.clock.advance(10 * MIN));
    const byOwner = await edited('Tarp', owner);
    const afterPay = await edited('Rope', mari, (x) =>
      paid(theo, {
        tripId: g.trip.id,
        to: g.id.mari,
        cents: 2000,
        parts: [{ poolId: x.id, cents: 2000 }],
      }),
    );
    for (const types of [later, byOwner]) expect(types).toEqual(['pool_edited', 'pool_created']);
    expect(afterPay).toEqual(['pool_edited', 'paid', 'pool_created']);
  });

  it('keep a trip with a confirmed payment from being deleted (D6)', async () => {
    await newPool(owner);
    const p = await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    await confirm(owner, p.id);
    const res = await owner.del(`/api/trips/${g.trip.id}`);
    expect(res.status).toBe(409);
    expect(res.text).toContain(
      'Payments are confirmed on this trip, so it stays. Refund or forgive in Money instead.',
    );
    for (const table of ['trips', 'pools', 'payments', 'payment_parts']) {
      expect(count(`SELECT count(*) AS n FROM ${table}`), table).toBe(1);
    }
    // With Got it undone, it can go.
    await owner.post(`/api/payments/${p.id}/undo`);
    expect((await owner.del(`/api/trips/${g.trip.id}`)).status).toBe(200);
    expect(count('SELECT count(*) AS n FROM trips')).toBe(0);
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
