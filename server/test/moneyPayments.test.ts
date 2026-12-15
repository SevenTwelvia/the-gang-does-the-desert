import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { moneyEventText, type PaymentInfo } from '@dg/shared';
import { THEO, addMember, type Client, type TestApp } from './helpers';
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
  owing,
  paid,
  pay,
  person,
  pool,
  type Gang,
} from './moneyKit';

// Payments (requirements §6): they count once the person paid taps Received.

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

/** "I paid" on Golden Hour. */
const send = (c: Client, body: Record<string, unknown>) => pay(c, { tripId: g.trip.id, ...body });
const sent = (c: Client, body: Record<string, unknown>) => paid(c, { tripId: g.trip.id, ...body });
const tap = async (c: Client, id: string, what: 'confirm' | 'dispute' | 'undo' | 'resend') => {
  const res = await c.post<{ payment: PaymentInfo }>(`/api/payments/${id}/${what}`);
  if (res.status !== 200) throw new Error(`${what}: ${res.status} ${res.text}`);
  return res.body.payment;
};
const types = async (c: Client, query: string) =>
  (await history(c, query)).events.map((e) => e.type);

describe('paying', () => {
  it('counts once the person paid taps Received', async () => {
    const fw = await newPool(owner);
    const live = vi.spyOn(t.s.hub, 'sendWhere');
    const p = await sent(mari, { to: g.id.owner, cents: 3000, app: 'venmo' });
    expect(live).toHaveBeenLastCalledWith(expect.any(Function), {
      type: 'money-changed',
      tripId: g.trip.id,
    });
    expect(p).toMatchObject({
      kind: 'pay',
      status: 'waiting',
      cents: 3000,
      app: 'venmo',
      payer: { nickname: 'Marisol' },
      recipient: { nickname: 'Dustin' },
      forPerson: { nickname: 'Marisol' },
      parts: [{ poolId: fw.id, poolName: 'Firewood', cents: 3000 }],
      createdAt: t.clock.t,
      confirmedAt: null,
    });
    let seen = await pool(theo, fw.id);
    expect(person(seen, 'Marisol')).toMatchObject({
      paidCents: 0,
      waitingCents: 3000,
      balanceCents: 3000,
      state: 'waiting',
    });
    expect(seen.totals).toMatchObject({ paidCents: 3000, waitingCents: 3000, paidCount: 0 });
    expect(seen.payments.map((x) => x.id)).toEqual([p.id]);
    expect((await money(mari)).me).toMatchObject({ owe: [], oweCents: 0, sent: [{ id: p.id }] });
    expect((await money(owner)).me.toConfirm.map((x) => x.id)).toEqual([p.id]);
    expect((await pool(owner, fw.id)).toConfirmCount).toBe(1);
    expect(alerts(t, g.id.owner, 'money_paid').map((a) => a.data)).toMatchObject([
      {
        title: 'Marisol says they paid you $30',
        body: 'Firewood. Tap Received once it arrives.',
        url: `/money?trip=${g.trip.id}`,
        paymentId: p.id,
      },
    ]);

    // Only the person paid taps Received.
    for (const c of [mari, theo]) {
      expect((await c.post(`/api/payments/${p.id}/confirm`)).status).toBe(403);
    }
    live.mockClear();
    const got = await tap(owner, p.id, 'confirm');
    expect(live).toHaveBeenCalledWith(expect.any(Function), {
      type: 'money-changed',
      tripId: g.trip.id,
    });
    expect(got).toMatchObject({ status: 'confirmed', confirmedAt: t.clock.t });
    seen = await pool(theo, fw.id);
    expect(person(seen, 'Marisol')).toMatchObject({
      paidCents: 3000,
      waitingCents: 0,
      balanceCents: 0,
      state: 'paid',
    });
    expect(seen.totals).toMatchObject({ paidCents: 6000, waitingCents: 0, paidCount: 1 });
    expect(seen.payments).toEqual([]);
    expect(alerts(t, g.id.mari, 'money_confirmed').map((a) => a.data)).toMatchObject([
      { title: 'Dustin got your $30', body: 'Firewood. It counts as paid now.' },
    ]);
    // A second tap changes nothing.
    expect((await tap(owner, p.id, 'confirm')).status).toBe('confirmed');
    expect(await types(theo, `pool=${fw.id}`)).toEqual(['confirmed', 'paid', 'pool_created']);
  });

  it('are confirmed by the person paid or an admin; only the person paid says it didn’t arrive', async () => {
    // Dustin is an admin and organizes the trip; Theo collects.
    await newPool(theo, { name: 'Ice', goalCents: 6000 });
    const p = await sent(mari, { to: g.id.theo, cents: 2000 });
    const res = await owner.post(`/api/payments/${p.id}/dispute`);
    expect(res.status).toBe(403);
    expect(res.text).toContain('Only Theo can');
    expect((await mari.post(`/api/payments/${p.id}/confirm`)).status).toBe(403);
    expect((await owner.del(`/api/payments/${p.id}`)).status).toBe(403);
    expect((await tap(owner, p.id, 'confirm')).status).toBe('confirmed');
    expect((await tap(owner, p.id, 'undo')).status).toBe('waiting');
    expect((await tap(theo, p.id, 'confirm')).status).toBe('confirmed');
    // An admin doesn't confirm a payment they sent.
    const own = await sent(owner, { to: g.id.theo, cents: 2000 });
    expect((await owner.post(`/api/payments/${own.id}/confirm`)).status).toBe(403);
  });

  it('can be undone by the person paid, and cancelled by the payer until it’s confirmed', async () => {
    const fw = await newPool(owner);
    const p = await sent(mari, { to: g.id.owner, cents: 3000 });
    await tap(owner, p.id, 'confirm');
    const cancel = await mari.del(`/api/payments/${p.id}`);
    expect(cancel.status).toBe(409);
    expect(cancel.text).toContain(
      'Dustin already tapped Received. Ask them to undo it if it’s wrong.',
    );
    expect((await mari.post(`/api/payments/${p.id}/undo`)).status).toBe(403);
    expect((await tap(owner, p.id, 'undo')).status).toBe('waiting');
    expect(person(await pool(theo, fw.id), 'Marisol').state).toBe('waiting');
    // A second Undo (a double tap, or another device) changes nothing.
    expect((await tap(owner, p.id, 'undo')).status).toBe('waiting');
    // Undoing Received is on the record for everyone.
    expect(await types(theo, `pool=${fw.id}`)).toEqual([
      'unconfirmed',
      'confirmed',
      'paid',
      'pool_created',
    ]);

    expect((await theo.del(`/api/payments/${p.id}`)).status).toBe(403);
    const cancelled = await mari.del<{ payment: PaymentInfo }>(`/api/payments/${p.id}`);
    expect(cancelled.body.payment.status).toBe('cancelled');
    expect((await money(mari)).me.owe).toMatchObject([
      { person: { nickname: 'Dustin' }, cents: 3000 },
    ]);
    expect((await types(theo, `pool=${fw.id}`))[0]).toBe('cancelled');
    for (const what of ['confirm', 'undo', 'dispute', 'resend']) {
      const c = what === 'resend' ? mari : owner;
      expect((await c.post(`/api/payments/${p.id}/${what}`)).status).toBe(409);
    }
    expect((await owner.post(`/api/payments/${p.id}/undo`)).text).toContain(
      'This payment was cancelled.',
    );
    expect((await mari.del(`/api/payments/${p.id}`)).status).toBe(200);
  });

  it('can’t be more than is owed, or go to someone owed nothing', async () => {
    await newPool(owner);
    const tooMuch = await send(mari, { to: g.id.owner, cents: 3001 });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body).toMatchObject({ error: { field: 'cents' } });
    expect(tooMuch.text).toContain('That’s more than you owe Dustin.');
    const nothing = await send(mari, { to: g.id.theo, cents: 100 });
    expect(nothing.status).toBe(409);
    expect(nothing.text).toContain('You don’t owe Theo anything right now.');
    expect((await send(mari, { to: g.id.mari, cents: 100 })).status).toBe(400);
    expect((await send(mari, { to: 'nobody', cents: 100 })).status).toBe(404);
    expect((await pay(mari, { tripId: 'nope', to: g.id.owner, cents: 100 })).status).toBe(404);
    for (const cents of [0, -5, 12.5, '30']) {
      expect((await send(mari, { to: g.id.owner, cents })).status).toBe(400);
    }
    expect((await send(mari, { to: g.id.owner, cents: 100, app: 'bitcoin' })).status).toBe(400);
    // What's waiting counts as sent.
    await sent(mari, { to: g.id.owner, cents: 2000 });
    expect((await send(mari, { to: g.id.owner, cents: 1001 })).status).toBe(400);
    await sent(mari, { to: g.id.owner, cents: 1000 });
    expect((await send(mari, { to: g.id.owner, cents: 1 })).status).toBe(409);
  });

  it('spreads over the collector’s pools, earliest pay-by date first, or as the payer says', async () => {
    await owner.patch('/api/me', { payHandles: { venmo: '@dustin-hale' } });
    const fw = await newPool(owner, { payBy: '2027-01-22' });
    t.clock.advance(1000);
    const ice = await newPool(owner, { name: 'Ice', goalCents: 6000, payBy: '2027-01-20' });
    t.clock.advance(1000);
    const tarp = await newPool(owner, { name: 'Tarp', goalCents: 3000 });
    const gas = await newPool(theo, { name: 'Gas', goalCents: 1500 });
    expect((await money(mari)).me.owe).toEqual([
      {
        person: expect.objectContaining({ nickname: 'Dustin' }),
        cents: 6000,
        payHandles: { venmo: 'dustin-hale' },
        lines: [
          { poolId: ice.id, poolName: 'Ice', cents: 2000, payBy: '2027-01-20', kind: 'share' },
          { poolId: fw.id, poolName: 'Firewood', cents: 3000, payBy: '2027-01-22', kind: 'share' },
          { poolId: tarp.id, poolName: 'Tarp', cents: 1000, payBy: null, kind: 'share' },
        ],
      },
      {
        person: expect.objectContaining({ nickname: 'Theo' }),
        cents: 500,
        payHandles: {},
        lines: [{ poolId: gas.id, poolName: 'Gas', cents: 500, payBy: null, kind: 'share' }],
      },
    ]);

    const p = await sent(mari, { to: g.id.owner, cents: 4500 });
    expect(p.parts).toEqual([
      { poolId: ice.id, poolName: 'Ice', cents: 2000 },
      { poolId: fw.id, poolName: 'Firewood', cents: 2500 },
    ]);
    // Each pool's history has its part, and the whole payment's amount.
    expect((await history(theo, `pool=${fw.id}&filter=payments`)).events).toMatchObject([
      {
        type: 'paid',
        paymentId: p.id,
        actor: { nickname: 'Marisol' },
        pool: { id: fw.id, name: 'Firewood' },
        data: { cents: 2500, total: 4500, kind: 'pay', payer: 'Marisol', recipient: 'Dustin' },
        private: false,
      },
    ]);
    // So does its confirmation: an Undo there takes back all of it, Ice's part too.
    await tap(owner, p.id, 'confirm');
    const [got] = (await history(owner, `pool=${fw.id}&filter=payments`)).events;
    expect(got).toMatchObject({ type: 'confirmed', data: { cents: 2500, total: 4500 } });
    await tap(owner, p.id, 'undo');
    expect((await history(theo, `pool=${ice.id}&filter=payments`)).events[0]).toMatchObject({
      type: 'unconfirmed',
      data: { cents: 2000, total: 4500 },
    });
    expect(alerts(t, g.id.owner, 'money_paid')[0]!.data).toMatchObject({
      title: 'Marisol says they paid you $45',
      body: 'Ice + Firewood. Tap Received once it arrives.',
    });

    const bad = [
      // Parts that don't add up,
      { cents: 900, parts: [{ poolId: tarp.id, cents: 1000 }] },
      // more than is owed on a pool,
      { cents: 1100, parts: [{ poolId: tarp.id, cents: 1100 }] },
      // a pool someone else collects,
      { cents: 500, parts: [{ poolId: gas.id, cents: 500 }] },
      // or the same pool twice.
      {
        cents: 1000,
        parts: [
          { poolId: tarp.id, cents: 500 },
          { poolId: tarp.id, cents: 500 },
        ],
      },
    ];
    for (const b of bad) {
      const res = await send(mari, { to: g.id.owner, ...b });
      expect(res.status, JSON.stringify(b)).toBe(400);
      expect(res.body).toMatchObject({ error: { field: 'parts' } });
    }
    const chosen = await sent(mari, {
      to: g.id.owner,
      cents: 1000,
      parts: [{ poolId: tarp.id, cents: 1000 }],
    });
    expect(chosen.parts).toEqual([{ poolId: tarp.id, poolName: 'Tarp', cents: 1000 }]);
    expect((await money(mari)).me.owe).toMatchObject([
      { person: { nickname: 'Dustin' }, cents: 500, lines: [{ poolName: 'Firewood', cents: 500 }] },
      { person: { nickname: 'Theo' }, cents: 500 },
    ]);
  });
});

describe('paying someone who can’t see the trip', () => {
  it('isn’t possible: they couldn’t confirm', async () => {
    const fw = await newPool(owner, { collectorId: g.id.theo });
    expect((await owner.post(`/api/admin/members/${g.id.theo}/remove`)).status).toBe(200);
    const res = await send(mari, { to: g.id.theo, cents: 3000 });
    expect(res.status).toBe(409);
    expect(res.text).toContain(
      'Theo can’t take payments for this trip anymore. Ask an organizer to hand off collecting.',
    );
    // My to-do, Home and the pool say so. It's still owed ($45 each for Dustin and Marisol now),
    // but not on her to-do count: it waits for someone else to collect.
    expect((await money(mari)).me.owe).toMatchObject([
      { person: { id: g.id.theo }, cents: 4500, collectorAway: true },
    ]);
    expect((await home(mari)).money).toMatchObject({
      oweCents: 4500,
      owePeople: 1,
      owe: [{ person: { id: g.id.theo }, collectorAway: true }],
      badge: 0,
    });
    expect(await pool(mari, fw.id)).toMatchObject({ collectorAway: true });
    // Once someone else collects, people pay them.
    await act(owner.post(`/api/pools/${fw.id}/collector`, { userId: g.id.owner }));
    const owe = (await money(mari)).me.owe;
    expect(owe).toMatchObject([{ person: { id: g.id.owner }, cents: 4500 }]);
    expect(owe[0]).not.toHaveProperty('collectorAway');
    expect((await home(mari)).money).toMatchObject({ badge: 1 });
    expect(await pool(mari, fw.id)).not.toHaveProperty('collectorAway');
    expect((await send(mari, { to: g.id.owner, cents: 3000 })).status).toBe(200);
  });

  it('but a refund to a guest who lost the trip counts once it’s sent: nobody could confirm', async () => {
    const { client: jess, me } = await joinAsGuest(t, owner, g.trip.id);
    await going(t, g.trip.id, jess);
    const fw = await newPool(owner, { goalCents: 12_000 });
    await tap(owner, (await sent(jess, { to: g.id.owner, cents: 3000 })).id, 'confirm');
    // Jess stops going: $40 each for the other three, and her $30 comes back to her.
    await jess.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    for (const c of [mari, theo]) {
      await tap(owner, (await sent(c, { to: g.id.owner, cents: 4000 })).id, 'confirm');
    }
    // While she can still open the trip, a refund to her waits for her confirmation as usual.
    const before = (await money(owner)).me.owe;
    expect(before).toMatchObject([{ person: { id: me.id }, cents: 3000 }]);
    expect(before[0]).not.toHaveProperty('countsWhenSent');
    expect(person(await pool(owner, fw.id), 'Jess')).not.toHaveProperty('countsWhenSent');
    t.clock.t = at(2027, 2, 2);
    expect((await jess.get(`/api/money?trip=${g.trip.id}`)).status).toBe(404);
    // Now she can't: My to-do, Home and the pool say it counts once it's sent.
    expect((await money(owner)).me.owe).toMatchObject([
      {
        person: { id: me.id },
        cents: 3000,
        lines: [{ kind: 'refund', cents: 3000 }],
        countsWhenSent: true,
      },
    ]);
    expect((await home(owner)).money).toMatchObject({
      owePeople: 1,
      badge: 1,
      settled: false,
      owe: [{ person: { id: me.id }, countsWhenSent: true }],
    });
    expect(person(await pool(owner, fw.id), 'Jess')).toMatchObject({
      state: 'refund',
      countsWhenSent: true,
    });

    const p = await sent(owner, { kind: 'refund', to: me.id, cents: 3000, app: 'venmo' });
    expect(p).toMatchObject({ kind: 'refund', status: 'confirmed', confirmedAt: t.clock.t });
    // Off Dustin's to-do and badge, and the trip is settled.
    const m = await money(owner);
    expect(m.me).toMatchObject({ owe: [], oweCents: 0, sent: [] });
    expect(m.totals.settled).toBe(true);
    expect((await home(owner)).money).toMatchObject({ owePeople: 0, badge: 0, settled: true });
    expect((await pool(owner, fw.id)).people.find((x) => x.person.id === me.id)).toBeUndefined();
    // Nobody is told: Jess can't open the trip, and Dustin did it himself.
    expect(alerts(t, me.id, 'money_paid')).toEqual([]);
    expect(alerts(t, g.id.owner, 'money_confirmed')).toEqual([]);
    // The history says it counted without being confirmed, and why.
    const [counted, paidEntry] = (await history(theo, `pool=${fw.id}&filter=payments`)).events;
    expect(paidEntry).toMatchObject({
      type: 'paid',
      actor: { nickname: 'Dustin' },
      private: false,
    });
    expect(counted).toMatchObject({
      type: 'confirmed',
      paymentId: p.id,
      actor: { nickname: 'Dustin' },
      data: { cents: 3000, total: 3000, kind: 'refund', reason: 'no_access' },
      private: false,
    });
    expect(moneyEventText(counted!)).toBe(
      'Dustin’s $30 refund to Jess counts without being confirmed · Jess can’t see this trip anymore',
    );
    // Nobody can take it back: only Jess could undo it, and it can't be cancelled.
    expect((await owner.post(`/api/payments/${p.id}/undo`)).status).toBe(403);
    const cancel = await owner.del(`/api/payments/${p.id}`);
    expect(cancel.status).toBe(409);
    expect(cancel.text).toContain(
      'This already counts. Jess can’t see this trip anymore, so it can’t be undone.',
    );
  });

  it('and likewise to a member who left the group before the trip (D2)', async () => {
    const ray = await addMember(t, owner, RAY);
    await going(t, g.trip.id, ray.client);
    await newPool(owner, { goalCents: 12_000 });
    await tap(owner, (await sent(ray.client, { to: g.id.owner, cents: 3000 })).id, 'confirm');
    expect((await ray.client.post('/api/me/leave')).status).toBe(200);
    expect((await money(owner)).me.owe).toMatchObject([
      { person: { id: ray.me.id }, cents: 3000, lines: [{ kind: 'refund' }], countsWhenSent: true },
    ]);
    expect((await home(owner)).money).toMatchObject({ badge: 1 });
    // Part of it, then the rest: each counts at once.
    expect(await sent(owner, { kind: 'refund', to: ray.me.id, cents: 1000 })).toMatchObject({
      status: 'confirmed',
    });
    expect((await money(owner)).me.owe).toMatchObject([{ person: { id: ray.me.id }, cents: 2000 }]);
    await sent(owner, { kind: 'refund', to: ray.me.id, cents: 2000 });
    expect((await money(owner)).me.owe).toEqual([]);
    expect((await home(owner)).money).toMatchObject({ badge: 0 });
    expect(alerts(t, ray.me.id, 'money_paid')).toEqual([]);
    // Paying someone who left is still refused: they collect nothing now.
    expect((await send(mari, { to: ray.me.id, cents: 100 })).status).toBe(409);
  });

  it('leaves payments already sent to them to the payer to cancel, then pay whoever collects now', async () => {
    // Jess, a guest who isn't going, collects Firewood: $30 each for Dustin, Marisol and Theo.
    const { client: jess, me } = await joinAsGuest(t, owner, g.trip.id);
    await jess.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    const fw = await newPool(owner, { collectorId: me.id });
    t.clock.t = at(2027, 1, 29);
    const fromMari = await sent(mari, { to: me.id, cents: 3000 });
    const fromTheo = await sent(theo, { to: me.id, cents: 3000 });
    await tap(jess, fromTheo.id, 'dispute');
    expect(fromMari).not.toHaveProperty('recipientAway');
    expect((await home(mari)).money).toMatchObject({ stuck: 0, badge: 0 });
    expect((await home(theo)).money).toMatchObject({ asked: 1, stuck: 0, badge: 1 });

    // The trip is over: Jess didn't go, so she can't open it to tap Received on either of them.
    t.clock.t = at(2027, 2, 2);
    expect((await jess.post(`/api/payments/${fromMari.id}/confirm`)).status).toBe(404);
    // They're the payers' to cancel: My to-do, Home, the badge and the pool say so. Marisol's
    // share isn't owed again while hers is there.
    const m = await money(mari);
    expect(m.me.owe).toEqual([]);
    expect(m.me.sent).toMatchObject([{ id: fromMari.id, status: 'waiting', recipientAway: true }]);
    expect((await home(mari)).money).toMatchObject({
      stuck: 1,
      asked: 0,
      owePeople: 0,
      badge: 1,
      settled: false,
    });
    // Theo's "Not received" can't be answered with "I did send it" any more: nobody can tap Got
    // it. It's his to cancel, like Marisol's.
    expect((await home(theo)).money).toMatchObject({ stuck: 1, asked: 0, badge: 1 });
    const again = await theo.post(`/api/payments/${fromTheo.id}/resend`);
    expect(again.status).toBe(409);
    expect(again.text).toContain(
      'Jess can’t see this trip anymore, so nobody can confirm it. Cancel it, then pay whoever collects now.',
    );
    // Everyone sees why it's stuck; it's only a to-do for whoever sent it.
    expect((await pool(owner, fw.id)).payments).toMatchObject([
      { id: fromMari.id, recipientAway: true },
      { id: fromTheo.id, status: 'waiting', recipientAway: true },
    ]);
    // Dusty still owes Jess his own share, but she can't be paid until someone else collects, so
    // it isn't on his to-do count meanwhile; nor are their payments.
    expect((await home(owner)).money).toMatchObject({
      stuck: 0,
      owePeople: 1,
      owe: [{ person: { id: me.id }, collectorAway: true }],
      badge: 0,
    });

    // Handing off collecting doesn't move them: they stay Jess's.
    await act(owner.post(`/api/pools/${fw.id}/collector`, { userId: g.id.owner }));
    expect((await money(mari)).me.sent).toMatchObject([
      { id: fromMari.id, recipient: { id: me.id }, recipientAway: true },
    ]);
    // Marisol cancels hers, and owes Dustin, who collects now.
    expect((await mari.del(`/api/payments/${fromMari.id}`)).status).toBe(200);
    expect((await home(mari)).money).toMatchObject({ stuck: 0, owePeople: 1, badge: 1 });
    expect((await money(mari)).me.owe).toMatchObject([{ person: { id: g.id.owner }, cents: 3000 }]);
    await tap(owner, (await sent(mari, { to: g.id.owner, cents: 3000 })).id, 'confirm');
    expect((await home(mari)).money).toMatchObject({ badge: 0 });

    // On the next trip, Theo's is still on his to-do, from Golden Hour.
    await createTrip(owner, [g.id.owner], {
      name: 'Blue Hour',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    expect((await money(theo)).elsewhere).toMatchObject([
      { trip: { id: g.trip.id }, oweCents: 0, toConfirm: 0, toCheck: 0, stuck: 1 },
    ]);
    expect((await home(theo)).money).toMatchObject({ stuck: 0, badge: 1 });
  });

  it('counts a refund already waiting for them once the money job sees it', async () => {
    const fw = await newPool(owner);
    for (const c of [mari, theo]) {
      await tap(owner, (await sent(c, { to: g.id.owner, cents: 3000 })).id, 'confirm');
    }
    // Theo stops going: Dustin and Marisol share it ($45 each), and his $30 goes back to him.
    await theo.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    await tap(owner, (await sent(mari, { to: g.id.owner, cents: 1500 })).id, 'confirm');
    const back = await sent(owner, { kind: 'refund', to: g.id.theo, cents: 3000 });
    expect(back.status).toBe('waiting');
    // Then he's removed from the group, so he can't confirm it.
    expect((await owner.post(`/api/admin/members/${g.id.theo}/remove`)).status).toBe(200);
    expect((await money(owner)).me.sent).toMatchObject([
      { id: back.id, status: 'waiting', recipientAway: true },
    ]);
    // It isn't Dustin's to do anything about: it counts by itself, as one sent now would.
    expect((await home(owner)).money).toMatchObject({ stuck: 0, asked: 0, badge: 0 });
    expect((await money(owner)).totals.settled).toBe(false);

    await t.s.jobs.runNow('money-reminders');
    const m = await money(owner);
    expect(m.me.sent).toEqual([]);
    expect(m.totals.settled).toBe(true);
    // Nothing's left between Theo and the pool.
    expect(
      (await pool(owner, fw.id)).people.find((x) => x.person.id === g.id.theo),
    ).toBeUndefined();
    const [counted] = (await history(mari, `pool=${fw.id}&filter=payments`)).events;
    expect(counted).toMatchObject({
      type: 'confirmed',
      paymentId: back.id,
      actor: { nickname: 'Dustin' },
      data: { cents: 3000, kind: 'refund', reason: 'no_access' },
      private: false,
    });
    expect(moneyEventText(counted!)).toBe(
      'Dustin’s $30 refund to Theo counts without being confirmed · Theo can’t see this trip anymore',
    );
    // Dustin hears; Theo can't open the trip.
    expect(alerts(t, g.id.owner, 'money_confirmed').map((a) => a.data)).toMatchObject([
      {
        title: 'Your $30 refund to Theo counts now',
        body: 'Theo can’t see this trip anymore, so there’s nothing to confirm.',
        paymentId: back.id,
        reason: 'no_access',
      },
    ]);
    expect(alerts(t, g.id.theo).filter((a) => a.data.paymentId === back.id)).toMatchObject([
      { type: 'money_paid', data: { title: 'Dustin says they sent you a $30 refund' } },
    ]);
    // Once is enough.
    await t.s.jobs.runNow('money-reminders');
    expect(alerts(t, g.id.owner, 'money_confirmed')).toHaveLength(1);
  });

  it('and a refund they said didn’t arrive counts once the collector says it was sent', async () => {
    await newPool(owner);
    await tap(owner, (await sent(theo, { to: g.id.owner, cents: 3000 })).id, 'confirm');
    await theo.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    const back = await sent(owner, { kind: 'refund', to: g.id.theo, cents: 3000 });
    await tap(theo, back.id, 'dispute');
    expect((await owner.post(`/api/admin/members/${g.id.theo}/remove`)).status).toBe(200);
    // The money job leaves it to Dustin: he's asked to check, as before.
    await t.s.jobs.runNow('money-reminders');
    expect((await money(owner)).me.sent).toMatchObject([
      { id: back.id, status: 'disputed', recipientAway: true },
    ]);
    expect((await home(owner)).money).toMatchObject({ asked: 1, stuck: 0 });
    // "I did send it": nobody can confirm, so it counts now.
    expect(await tap(owner, back.id, 'resend')).toMatchObject({
      status: 'confirmed',
      confirmedAt: t.clock.t,
    });
    expect((await home(owner)).money).toMatchObject({ asked: 0, badge: 0 });
    // Theo heard when it was sent, not now: he can't open the trip.
    expect(alerts(t, g.id.theo, 'money_paid').map((a) => a.data.resent)).toEqual([false]);
    expect(
      (await history(owner, 'filter=payments')).events.slice(0, 2).map((e) => [e.type, e.private]),
    ).toEqual([
      ['confirmed', false],
      ['resent', true],
    ]);
  });
});

describe('a collector who can’t take payments anymore', () => {
  it('isn’t listed under Coming up until someone else collects', async () => {
    const fw = await newPool(owner, { collectorId: g.id.theo, payBy: '2027-01-21' });
    expect((await money(mari)).me.comingUp).toMatchObject([
      { kind: 'pay', poolId: fw.id, cents: 3000 },
    ]);
    t.clock.t = at(2027, 1, 10);
    expect((await owner.post(`/api/admin/members/${g.id.theo}/remove`)).status).toBe(200);
    const m = await money(mari);
    expect(m.me.owe).toMatchObject([{ person: { id: g.id.theo }, collectorAway: true }]);
    expect(m.me.comingUp.filter((d) => d.kind === 'pay' && d.poolId === fw.id)).toEqual([]);
    expect((await home(mari)).money).toMatchObject({ next: null, badge: 0 });
    // Handed off: it's due to Dustin, by the same date.
    await act(owner.post(`/api/pools/${fw.id}/collector`, { userId: g.id.owner }));
    const due = {
      kind: 'pay',
      poolId: fw.id,
      date: '2027-01-21',
      collector: { id: g.id.owner },
      cents: 4500,
    };
    expect((await money(mari)).me.comingUp).toMatchObject([due]);
    expect((await home(mari)).money).toMatchObject({ next: due, badge: 1 });
  });

  it('is said on the pool only while money is still owed on it', async () => {
    const fw = await newPool(owner, { collectorId: g.id.theo });
    for (const c of [owner, mari]) {
      await tap(theo, (await sent(c, { to: g.id.theo, cents: 3000 })).id, 'confirm');
    }
    // He leaves after the trip has started, so keeps his share (D2): nobody owes anything.
    t.clock.t = at(2027, 1, 31);
    expect((await owner.post(`/api/admin/members/${g.id.theo}/remove`)).status).toBe(200);
    const seen = await pool(mari, fw.id);
    expect(seen.people.every((p) => p.balanceCents === 0)).toBe(true);
    expect(seen).not.toHaveProperty('collectorAway');
  });

  it('leaves a payment made for someone else stuck, on that person’s to-do but not their badge', async () => {
    const fw = await newPool(owner, { collectorId: g.id.mari });
    const p = await sent(theo, { to: g.id.mari, cents: 3000, forUserId: g.id.owner });
    expect((await money(owner)).me.forMe).toMatchObject([{ id: p.id, status: 'waiting' }]);
    expect((await money(owner)).me.forMe[0]).not.toHaveProperty('recipientAway');
    expect((await money(theo)).me.forMe).toEqual([]);
    expect((await owner.post(`/api/admin/members/${g.id.mari}/remove`)).status).toBe(200);
    const m = await money(owner);
    expect(m.me.forMe).toMatchObject([
      { id: p.id, payer: { id: g.id.theo }, parts: [{ poolId: fw.id }], recipientAway: true },
    ]);
    expect(m.me.sent).toEqual([]);
    // Marisol is out of the split now: $45 each for Dustin and Theo.
    expect(m.pools.find((x) => x.id === fw.id)!.mine).toMatchObject({
      balanceCents: 4500,
      waitingCents: 3000,
      stuckCents: 3000,
    });
    // It's Theo's to cancel, so only his badge counts it.
    expect((await home(owner)).money).toMatchObject({ stuck: 0, badge: 0 });
    expect((await home(theo)).money).toMatchObject({ stuck: 1, badge: 1 });
  });
});

describe('a payer who can’t see the trip anymore', () => {
  it('can’t answer a “Not received”, so it’s cancelled and the trip can settle', async () => {
    await newPool(owner);
    const p = await sent(theo, { to: g.id.owner, cents: 3000 });
    await tap(owner, p.id, 'dispute');
    // Theo is removed before the trip: out of the split, so $45 each for Dustin and Marisol.
    expect((await owner.post(`/api/admin/members/${g.id.theo}/remove`)).status).toBe(200);
    await tap(owner, (await sent(mari, { to: g.id.owner, cents: 4500 })).id, 'confirm');
    expect((await money(owner)).totals.settled).toBe(false);

    await t.s.jobs.runNow('money-reminders');
    const m = await money(owner);
    expect(m.totals.settled).toBe(true);
    expect(m.me.toConfirm).toEqual([]);
    expect((await home(mari)).money).toMatchObject({ settled: true });
    expect((await home(owner)).money).toMatchObject({ settled: true, badge: 0 });
    const [cancelled] = (await history(mari, 'filter=payments')).events;
    expect(cancelled).toMatchObject({
      type: 'cancelled',
      paymentId: p.id,
      actor: { nickname: 'Dustin' },
      data: { reason: 'no_access', payer: 'Theo', cents: 3000 },
      private: false,
    });
    expect(moneyEventText(cancelled!)).toBe(
      'Theo’s $30 payment was cancelled · Theo can’t see this trip anymore',
    );
    // Dustin hears why it's gone from his to-do.
    const about = () =>
      alerts(t, g.id.owner, 'money_paid').filter((a) => a.data.paymentId === p.id);
    expect(about().map((a) => a.data)).toMatchObject([
      { resent: false },
      {
        paymentId: p.id,
        title: 'Theo’s $30 payment was cancelled',
        body: 'Theo can’t see this trip anymore, so nobody can say it was sent.',
        reason: 'no_access',
      },
    ]);
    // Once is enough.
    await t.s.jobs.runNow('money-reminders');
    expect(about()).toHaveLength(2);
  });

  it('is cancelled at once when the person paid says it didn’t arrive', async () => {
    const fw = await newPool(owner);
    const p = await sent(theo, { to: g.id.owner, cents: 3000 });
    t.clock.t = at(2027, 1, 28);
    expect((await owner.post(`/api/admin/members/${g.id.theo}/remove`)).status).toBe(200);
    // He left during the trip, so he keeps his share, and it's owed again.
    expect(await tap(owner, p.id, 'dispute')).toMatchObject({ status: 'cancelled' });
    expect(person(await pool(owner, fw.id), 'Theo')).toMatchObject({
      waitingCents: 0,
      balanceCents: 3000,
      state: 'owes',
    });
    // Dustin did it, so isn't told; the history says why.
    expect(alerts(t, g.id.owner, 'money_paid').map((a) => a.data.paymentId)).toEqual([p.id]);
    expect((await history(owner, 'filter=payments')).events[0]).toMatchObject({
      type: 'cancelled',
      data: { reason: 'no_access' },
      private: false,
    });
    // He can forgive it.
    await act(owner.post(`/api/pools/${fw.id}/forgive`, { userId: g.id.theo }));
    expect((await money(owner)).totals.settled).toBe(false);
    await tap(owner, (await sent(mari, { to: g.id.owner, cents: 3000 })).id, 'confirm');
    expect((await money(owner)).totals.settled).toBe(true);
  });
});

describe('a refund that counted without being confirmed', () => {
  it('can be undone by the person paid once they can open the trip again', async () => {
    await newPool(owner);
    await tap(owner, (await sent(theo, { to: g.id.owner, cents: 3000 })).id, 'confirm');
    expect((await owner.post(`/api/admin/members/${g.id.theo}/remove`)).status).toBe(200);
    const back = await sent(owner, { kind: 'refund', to: g.id.theo, cents: 3000 });
    expect(back.status).toBe('confirmed');
    const [counted] = (await history(owner, 'filter=payments')).events;
    expect(counted).toMatchObject({
      type: 'confirmed',
      data: { reason: 'no_access', recipientId: g.id.theo },
    });

    t.clock.advance(24 * 60 * 60 * 1000);
    expect((await owner.post(`/api/admin/members/${g.id.theo}/restore`)).status).toBe(200);
    expect((await theo.signInWithPassword(THEO.username)).status).toBe(200);
    // Nobody tapped Received, so Dustin is sent to Theo, who can undo it.
    const cancel = await owner.del(`/api/payments/${back.id}`);
    expect(cancel.status).toBe(409);
    expect(cancel.text).toContain(
      'This counted without being confirmed while Theo couldn’t see the trip. Ask them to undo it from the change history if it didn’t arrive.',
    );
    expect(cancel.text).not.toContain('tapped Received');
    expect(await tap(theo, back.id, 'undo')).toMatchObject({ status: 'waiting' });
    const [undone] = (await history(mari, 'filter=payments')).events;
    expect(undone).toMatchObject({ type: 'unconfirmed', data: { reason: 'no_access' } });
    expect(moneyEventText(undone!)).toBe(
      'Theo undid Dustin’s $30 refund that counted without being confirmed',
    );
    // Now it's an ordinary refund waiting for his confirmation, so Dustin can cancel it.
    expect((await owner.del(`/api/payments/${back.id}`)).status).toBe(200);
  });

  it('isn’t told to a sender who can’t open the trip either', async () => {
    // Jess, a guest who isn't going, collects; Ray, a guest, pays her, then stops going.
    const { client: jess, me: jessMe } = await joinAsGuest(t, owner, g.trip.id);
    await jess.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    await newPool(owner, { collectorId: jessMe.id, goalCents: 12_000 });
    const { client: ray, me: rayMe } = await joinAsGuest(t, owner, g.trip.id, RAY);
    await going(t, g.trip.id, ray);
    await tap(jess, (await sent(ray, { to: jessMe.id, cents: 3000 })).id, 'confirm');
    await ray.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    const back = await sent(jess, { kind: 'refund', to: rayMe.id, cents: 3000 });
    expect(back.status).toBe('waiting');
    // The trip ends without either of them.
    t.clock.t = at(2027, 2, 2);
    expect((await jess.get(`/api/money?trip=${g.trip.id}`)).status).toBe(404);
    await t.s.jobs.runNow('money-reminders');
    expect(t.db.prepare('SELECT status FROM payments WHERE id = ?').get(back.id)).toEqual({
      status: 'confirmed',
    });
    expect(alerts(t, jessMe.id, 'money_confirmed')).toEqual([]);
  });
});

describe('cancelling a payment', () => {
  it('marks its weekly reminders read', async () => {
    await newPool(owner, { collectorId: g.id.theo });
    const p = await sent(mari, { to: g.id.theo, cents: 3000 });
    expect((await owner.post(`/api/admin/members/${g.id.theo}/remove`)).status).toBe(200);
    await t.s.jobs.runNow('money-reminders');
    t.clock.advance(7 * 24 * 60 * 60 * 1000);
    await t.s.jobs.runNow('money-reminders');
    const stuck = () =>
      t.s.notifier
        .list(g.id.mari, { types: ['money_disputed'] })
        .filter((n) => n.data.paymentId === p.id);
    expect(stuck()).toHaveLength(2);
    expect(stuck().every((n) => n.readAt === null)).toBe(true);
    expect((await mari.del(`/api/payments/${p.id}`)).status).toBe(200);
    expect(stuck().every((n) => n.readAt !== null)).toBe(true);
  });

  it('marks the person paid’s “says they paid you” read, and the one for whoever it was for', async () => {
    await newPool(owner);
    const p = await sent(mari, { to: g.id.owner, cents: 3000, forUserId: g.id.theo });
    const about = (userId: string, type: 'money_paid' | 'money_paid_for_you') =>
      t.s.notifier.list(userId, { types: [type] }).filter((n) => n.data.paymentId === p.id);
    expect(about(g.id.owner, 'money_paid')).toMatchObject([{ readAt: null }]);
    expect(about(g.id.theo, 'money_paid_for_you')).toMatchObject([{ readAt: null }]);
    expect((await mari.del(`/api/payments/${p.id}`)).status).toBe(200);
    expect(about(g.id.owner, 'money_paid')[0]!.readAt).not.toBeNull();
    expect(about(g.id.theo, 'money_paid_for_you')[0]!.readAt).not.toBeNull();
  });
});

describe('undoing an answer', () => {
  const about = (userId: string, type: 'money_confirmed' | 'money_disputed', id: string) =>
    t.s.notifier.list(userId, { types: [type] }).filter((n) => n.data.paymentId === id);

  it('marks the payer’s “didn’t get your $30” read: it’s waiting again', async () => {
    await newPool(owner);
    const p = await sent(mari, { to: g.id.owner, cents: 3000 });
    await tap(owner, p.id, 'dispute');
    expect(about(g.id.mari, 'money_disputed', p.id)).toMatchObject([{ readAt: null }]);
    expect((await tap(owner, p.id, 'undo')).status).toBe('waiting');
    expect(about(g.id.mari, 'money_disputed', p.id)[0]!.readAt).not.toBeNull();
    expect((await home(mari)).money).toMatchObject({ asked: 0 });
  });

  it('marks the “got your $30” read for the payer and whoever it was for', async () => {
    await newPool(owner);
    const p = await sent(mari, { to: g.id.owner, cents: 3000, forUserId: g.id.theo });
    await tap(owner, p.id, 'confirm');
    expect(about(g.id.mari, 'money_confirmed', p.id)).toMatchObject([{ readAt: null }]);
    expect(about(g.id.theo, 'money_confirmed', p.id)).toMatchObject([{ readAt: null }]);
    expect((await tap(owner, p.id, 'undo')).status).toBe('waiting');
    expect(about(g.id.mari, 'money_confirmed', p.id)[0]!.readAt).not.toBeNull();
    expect(about(g.id.theo, 'money_confirmed', p.id)[0]!.readAt).not.toBeNull();
  });
});

describe('paying for someone else', () => {
  it('counts toward their share, and they hear about it', async () => {
    const fw = await newPool(owner);
    expect((await owing(theo, g.id.owner)).map((d) => [d.person.nickname, d.cents])).toEqual([
      ['Marisol', 3000],
      ['Theo', 3000],
    ]);
    const tooMuch = await send(theo, { to: g.id.owner, forUserId: g.id.mari, cents: 3500 });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.text).toContain('That’s more than Marisol owes Dustin.');
    const p = await sent(theo, { to: g.id.owner, forUserId: g.id.mari, cents: 3000 });
    expect(p).toMatchObject({
      payer: { nickname: 'Theo' },
      recipient: { nickname: 'Dustin' },
      forPerson: { nickname: 'Marisol' },
    });
    expect(alerts(t, g.id.mari, 'money_paid_for_you').map((a) => a.data)).toMatchObject([
      {
        title: 'Theo paid Dustin $30 for you',
        body: 'Firewood. It counts once Dustin taps Received.',
      },
    ]);
    expect(alerts(t, g.id.owner, 'money_paid')[0]!.data).toMatchObject({
      title: 'Theo says they paid you $30 for Marisol',
    });
    const seen = await pool(owner, fw.id);
    expect(person(seen, 'Marisol')).toMatchObject({ waitingCents: 3000, state: 'waiting' });
    expect(person(seen, 'Theo')).toMatchObject({ waitingCents: 0, state: 'owes' });
    expect((await money(mari)).me.owe).toEqual([]);
    expect((await owing(theo, g.id.owner)).map((d) => d.person.nickname)).toEqual(['Theo']);
    expect((await history(mari, `pool=${fw.id}`)).events[0]).toMatchObject({
      type: 'paid',
      actor: { nickname: 'Theo' },
      data: { payer: 'Theo', recipient: 'Dustin', forName: 'Marisol', cents: 3000 },
    });

    await tap(owner, p.id, 'confirm');
    expect(alerts(t, g.id.theo, 'money_confirmed').map((a) => a.data.title)).toEqual([
      'Dustin got your $30 for Marisol',
    ]);
    expect(alerts(t, g.id.mari, 'money_confirmed').map((a) => a.data.title)).toEqual([
      'Dustin got Theo’s $30 for you',
    ]);
    expect(person(await pool(owner, fw.id), 'Marisol').state).toBe('paid');
    const nothing = await send(theo, { to: g.id.owner, forUserId: g.id.mari, cents: 100 });
    expect(nothing.status).toBe(409);
    expect(nothing.text).toContain('Marisol doesn’t owe Dustin anything right now.');
    expect((await mari.get('/api/money/owing')).status).toBe(400);
  });
});

describe('“Not received”', () => {
  it('stays between the people involved', async () => {
    const fw = await newPool(owner);
    const p = await sent(mari, { to: g.id.owner, cents: 3000 });
    expect((await mari.post(`/api/payments/${p.id}/dispute`)).status).toBe(403);
    expect((await tap(owner, p.id, 'dispute')).status).toBe('disputed');
    expect(alerts(t, g.id.mari, 'money_disputed').map((a) => a.data)).toMatchObject([
      {
        title: 'Dustin didn’t get your $30',
        body: 'Check your payment app, then tell them it’s sent or cancel it.',
      },
    ]);
    // It still counts as waiting, and that's all anyone else sees.
    const seen = await pool(theo, fw.id);
    expect(seen.payments).toMatchObject([{ id: p.id, status: 'waiting' }]);
    expect(person(seen, 'Marisol')).toMatchObject({ waitingCents: 3000, state: 'waiting' });
    expect((await pool(mari, fw.id)).payments).toMatchObject([{ id: p.id, status: 'disputed' }]);
    expect((await money(mari)).me.sent).toMatchObject([{ id: p.id, status: 'disputed' }]);
    expect((await money(owner)).me.toConfirm).toMatchObject([{ id: p.id, status: 'disputed' }]);
    expect(await types(theo, `pool=${fw.id}`)).toEqual(['paid', 'pool_created']);
    expect(await types(mari, `pool=${fw.id}`)).toEqual(['disputed', 'paid', 'pool_created']);
    expect((await history(owner, `pool=${fw.id}`)).events[0]).toMatchObject({
      type: 'disputed',
      private: true,
    });
    // Twice is the same as once.
    expect((await tap(owner, p.id, 'dispute')).status).toBe('disputed');

    // The payer says it was sent: it waits to be confirmed again, and the person paid hears.
    expect((await owner.post(`/api/payments/${p.id}/resend`)).status).toBe(403);
    expect((await tap(mari, p.id, 'resend')).status).toBe('waiting');
    expect(alerts(t, g.id.owner, 'money_paid').map((a) => a.data)).toMatchObject([
      { title: 'Marisol says they paid you $30' },
      { title: 'Marisol says the $30 was sent', body: 'Firewood. Check again, then tap Received.' },
    ]);
    expect(await types(theo, `pool=${fw.id}`)).toEqual(['paid', 'pool_created']);
    expect(await types(mari, `pool=${fw.id}`)).toEqual([
      'resent',
      'disputed',
      'paid',
      'pool_created',
    ]);

    // Taking back a "Not received" is quiet too, and reads as Dustin taking it back (not as
    // him saying it was sent); Received works on a disputed payment.
    await tap(owner, p.id, 'dispute');
    expect((await tap(owner, p.id, 'undo')).status).toBe('waiting');
    for (const c of [mari, owner]) {
      const [taken] = (await history(c, `pool=${fw.id}`)).events;
      expect(taken).toMatchObject({
        type: 'resent',
        private: true,
        actor: { nickname: 'Dustin' },
        data: { cents: 3000, payer: 'Marisol', undo: true },
      });
      expect(moneyEventText(taken!)).toBe('Dustin took back “Not received” on Marisol’s $30');
    }
    // Undo again: nothing changes, nothing more is logged.
    expect((await tap(owner, p.id, 'undo')).status).toBe('waiting');
    expect(await types(mari, `pool=${fw.id}`)).toEqual([
      'resent',
      'disputed',
      'resent',
      'disputed',
      'paid',
      'pool_created',
    ]);
    // Marisol's own "I did send it" still reads as hers.
    expect(moneyEventText((await history(mari, `pool=${fw.id}`)).events[2]!)).toBe(
      'Marisol says the $30 was sent',
    );
    await tap(owner, p.id, 'dispute');
    expect((await tap(owner, p.id, 'confirm')).status).toBe('confirmed');
    expect(await types(theo, `pool=${fw.id}`)).toEqual(['confirmed', 'paid', 'pool_created']);
    expect((await owner.post(`/api/payments/${p.id}/dispute`)).status).toBe(409);
    expect((await mari.post(`/api/payments/${p.id}/resend`)).status).toBe(409);
  });
});

describe('an unanswered “Not received”', () => {
  it('is a to-do for the payer on Home, in the badge and on other trips (D4)', async () => {
    const fw = await newPool(owner);
    const p = await sent(mari, { to: g.id.owner, cents: 3000 });
    expect((await home(mari)).money).toMatchObject({ asked: 0, badge: 0 });
    await tap(owner, p.id, 'dispute');
    expect((await home(mari)).money).toMatchObject({ owePeople: 0, asked: 1, badge: 1 });
    expect((await home(owner)).money).toMatchObject({ toConfirm: 0, asked: 0, badge: 0 });
    // The people involved see how much didn't arrive; everyone else sees it as waiting.
    for (const c of [owner, mari]) {
      expect(person(await pool(c, fw.id), 'Marisol')).toMatchObject({
        waitingCents: 3000,
        disputedCents: 3000,
      });
    }
    expect(person(await pool(theo, fw.id), 'Marisol')).toMatchObject({
      waitingCents: 3000,
      disputedCents: 0,
      state: 'waiting',
    });

    // Once Golden Hour ends, the next trip takes over Home and the Money tab; Golden Hour still shows what's to do.
    t.clock.t = Date.UTC(2027, 1, 1, 20);
    const blue = await createTrip(owner, [g.id.owner], {
      name: 'Blue Hour',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    const fromTheo = await sent(theo, { to: g.id.owner, cents: 3000 });
    expect((await home(mari)).money).toMatchObject({ tripId: blue.id, asked: 0, badge: 1 });
    expect((await money(mari)).elsewhere).toMatchObject([
      { trip: { id: g.trip.id }, oweCents: 0, owedCents: 0, toConfirm: 0, toCheck: 1 },
    ]);
    expect((await money(owner)).elsewhere).toMatchObject([
      { trip: { id: g.trip.id }, oweCents: 0, owedCents: 0, toConfirm: 1, toCheck: 0 },
    ]);
    expect((await home(owner)).money).toMatchObject({ tripId: blue.id, badge: 1 });

    // Mari says it was sent: it's Dustin's to confirm again.
    await tap(mari, p.id, 'resend');
    expect((await home(mari)).money!.badge).toBe(0);
    expect((await money(mari)).elsewhere).toEqual([]);
    expect((await money(owner)).elsewhere).toMatchObject([{ toConfirm: 2, toCheck: 0 }]);
    expect((await home(owner)).money!.badge).toBe(2);
    expect(person(await pool(mari, fw.id), 'Marisol').disputedCents).toBe(0);
    await tap(owner, fromTheo.id, 'confirm');
  });
});

describe('refunds', () => {
  it('go back from the collector, or the collector keeps them', async () => {
    await mari.patch('/api/me', { payHandles: { zelle: 'mari@example.com' } });
    const flag = await newPool(owner, { name: 'Camp flag', mode: 'pledge', goalCents: 10_000 });
    await act(mari.put(`/api/pools/${flag.id}/pledge`, { cents: 8000 }));
    await act(theo.put(`/api/pools/${flag.id}/pledge`, { cents: 4000 }));
    // Both pay their pledges up front.
    await tap(owner, (await sent(mari, { to: g.id.owner, cents: 8000 })).id, 'confirm');
    await tap(owner, (await sent(theo, { to: g.id.owner, cents: 4000 })).id, 'confirm');
    // Then they lower their pledges to $60 and $30, and it's bought for the $90 pledged.
    await act(mari.put(`/api/pools/${flag.id}/pledge`, { cents: 6000 }));
    await act(theo.put(`/api/pools/${flag.id}/pledge`, { cents: 3000 }));
    let p = await act(owner.post(`/api/pools/${flag.id}/bought`, {}));
    expect(p.finalCents).toBe(9000);
    expect(person(p, 'Marisol')).toMatchObject({
      shareCents: 6000,
      paidCents: 8000,
      balanceCents: -2000,
      state: 'refund',
    });
    expect(person(p, 'Theo')).toMatchObject({ balanceCents: -1000, state: 'refund' });
    expect((await money(owner)).me.owe).toMatchObject([
      {
        person: { nickname: 'Marisol' },
        cents: 2000,
        payHandles: { zelle: 'mari@example.com' },
        lines: [{ poolName: 'Camp flag', cents: 2000, kind: 'refund' }],
      },
      { person: { nickname: 'Theo' }, cents: 1000 },
    ]);
    expect((await money(mari)).me).toMatchObject({
      owe: [],
      owedCents: 2000,
      owed: [{ person: { nickname: 'Dustin' }, lines: [{ kind: 'refund' }] }],
    });

    // Only the collector sends them, up to what's owed.
    const notTheirs = await send(theo, { kind: 'refund', to: g.id.mari, cents: 100 });
    expect(notTheirs.status).toBe(409);
    expect(notTheirs.text).toContain('You don’t owe Marisol a refund right now.');
    expect((await send(owner, { kind: 'refund', to: g.id.mari, cents: 2001 })).status).toBe(400);
    const elsewhere = await send(owner, {
      kind: 'refund',
      to: g.id.mari,
      forUserId: g.id.theo,
      cents: 100,
    });
    expect(elsewhere.body).toMatchObject({ error: { field: 'forUserId' } });
    const r = await sent(owner, { kind: 'refund', to: g.id.mari, cents: 2000, app: 'zelle' });
    expect(r).toMatchObject({
      kind: 'refund',
      payer: { nickname: 'Dustin' },
      recipient: { nickname: 'Marisol' },
      forPerson: { nickname: 'Marisol' },
      status: 'waiting',
    });
    expect(alerts(t, g.id.mari, 'money_paid').map((a) => a.data.title)).toEqual([
      'Dustin says they sent you a $20 refund',
    ]);
    expect(person(await pool(owner, flag.id), 'Marisol')).toMatchObject({
      waitingCents: -2000,
      balanceCents: -2000,
    });
    expect((await money(owner)).me.owe.map((d) => d.person.nickname)).toEqual(['Theo']);
    expect((await money(mari)).me.toConfirm.map((x) => x.id)).toEqual([r.id]);
    await tap(mari, r.id, 'confirm');
    expect(person(await pool(owner, flag.id), 'Marisol')).toMatchObject({
      paidCents: 6000,
      balanceCents: 0,
      state: 'paid',
    });
    expect(alerts(t, g.id.owner, 'money_confirmed').map((a) => a.data.title)).toEqual([
      'Marisol got your $20 refund',
    ]);

    // Theo lets Dustin keep his $10.
    expect((await mari.post(`/api/pools/${flag.id}/waive`)).status).toBe(409);
    p = await act(theo.post(`/api/pools/${flag.id}/waive`));
    expect(person(p, 'Theo')).toMatchObject({ waivedCents: 1000, balanceCents: 0, state: 'paid' });
    expect(p.history[0]).toMatchObject({
      type: 'waived',
      actor: { nickname: 'Theo' },
      data: { cents: 1000, who: 'Dustin' },
    });
    const after = await money(owner);
    expect(after.me.owe).toEqual([]);
    expect(after.totals.settled).toBe(true);
  });
});

describe('“Keep it”', () => {
  it('only ever lowers a refund, even when the cost changes later (D1)', async () => {
    const kr = await newPool(owner, { name: 'Kitchen run', mode: 'optin', goalCents: 12_000 });
    await act(mari.put(`/api/pools/${kr.id}/optin`, { in: true }));
    await act(theo.put(`/api/pools/${kr.id}/optin`, { in: true }));
    await tap(owner, (await sent(mari, { to: g.id.owner, cents: 6000 })).id, 'confirm');
    await tap(owner, (await sent(theo, { to: g.id.owner, cents: 6000 })).id, 'confirm');
    // Bought for $90: shares drop to $45, so each is owed $15. Theo lets Dustin keep it.
    await act(owner.post(`/api/pools/${kr.id}/bought`, { finalCents: 9000 }));
    await act(theo.post(`/api/pools/${kr.id}/waive`));
    // It really cost $105: shares grow to $52.50. Theo let Dustin keep $15; only $7.50 of
    // that still applies, and Theo doesn't owe the other $7.50.
    const p = await act(owner.post(`/api/pools/${kr.id}/bought`, { finalCents: 10_500 }));
    expect(person(p, 'Theo')).toMatchObject({
      shareCents: 5250,
      waivedCents: 750,
      balanceCents: 0,
      state: 'paid',
    });
    expect(person(p, 'Marisol')).toMatchObject({
      shareCents: 5250,
      balanceCents: -750,
      state: 'refund',
    });
    expect((await money(theo)).me).toMatchObject({ owe: [], owed: [] });
  });
});

describe('forgiving', () => {
  it('is the collector’s call, for part or all of what’s left', async () => {
    const fw = await newPool(mari);
    const notYours = await owner.post(`/api/pools/${fw.id}/forgive`, { userId: g.id.theo });
    expect(notYours.status).toBe(403);
    expect(notYours.text).toContain('Only the collector, Marisol, can forgive a debt.');
    expect((await pool(owner, fw.id)).can.forgive).toBe(false);
    expect((await pool(mari, fw.id)).can.forgive).toBe(true);

    let p = await act(mari.post(`/api/pools/${fw.id}/forgive`, { userId: g.id.theo, cents: 1000 }));
    expect(person(p, 'Theo')).toMatchObject({
      forgivenCents: 1000,
      balanceCents: 2000,
      state: 'owes',
    });
    expect(alerts(t, g.id.theo, 'money_forgiven').map((a) => a.data)).toMatchObject([
      { title: 'Marisol forgave $10 of your Firewood share', body: 'You still owe $20 on it.' },
    ]);
    const tooMuch = await mari.post(`/api/pools/${fw.id}/forgive`, {
      userId: g.id.theo,
      cents: 2001,
    });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body).toMatchObject({ error: { field: 'cents' } });
    p = await act(mari.post(`/api/pools/${fw.id}/forgive`, { userId: g.id.theo }));
    expect(person(p, 'Theo')).toMatchObject({
      forgivenCents: 3000,
      balanceCents: 0,
      state: 'forgiven',
    });
    expect(p.history[0]).toMatchObject({ type: 'forgiven', data: { cents: 2000, who: 'Theo' } });
    expect(alerts(t, g.id.theo, 'money_forgiven')[1]!.data).toMatchObject({
      title: 'Marisol forgave $20 of your Firewood share',
      body: 'Nothing’s left to pay on it.',
    });
    expect((await money(theo)).me.owe).toEqual([]);
    expect((await mari.post(`/api/pools/${fw.id}/forgive`, { userId: g.id.theo })).status).toBe(
      409,
    );
    for (const userId of ['nobody', g.id.mari]) {
      expect((await mari.post(`/api/pools/${fw.id}/forgive`, { userId })).status).toBe(404);
    }
  });
});

describe('forgiving, later on', () => {
  it('never turns into a refund when the share drops (D1)', async () => {
    const fw = await newPool(owner);
    await act(owner.post(`/api/pools/${fw.id}/forgive`, { userId: g.id.theo }));
    await theo.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    expect((await money(theo)).me).toMatchObject({ owe: [], owed: [] });
    expect((await money(owner)).me.owe).toEqual([]);
    const refund = await send(owner, { kind: 'refund', to: g.id.theo, cents: 100 });
    expect(refund.status).toBe(409);

    // A pledge lowered after it was forgiven stays settled.
    const flag = await newPool(owner, { name: 'Camp flag', mode: 'pledge', goalCents: 5000 });
    await act(mari.put(`/api/pools/${flag.id}/pledge`, { cents: 3000 }));
    await act(owner.post(`/api/pools/${flag.id}/forgive`, { userId: g.id.mari }));
    const p = await act(mari.put(`/api/pools/${flag.id}/pledge`, { cents: 1000 }));
    expect(person(p, 'Marisol')).toMatchObject({
      shareCents: 1000,
      forgivenCents: 1000,
      balanceCents: 0,
      state: 'forgiven',
    });
    expect((await money(mari)).me.owed).toEqual([]);
  });

  it('counts a payment the collector didn’t get as not sent (D4)', async () => {
    const fw = await newPool(owner);
    const p = await sent(mari, { to: g.id.owner, cents: 3000 });
    // While it waits to be confirmed, there's nothing to forgive: it's on its way.
    const waiting = await owner.post(`/api/pools/${fw.id}/forgive`, { userId: g.id.mari });
    expect(waiting.status).toBe(409);
    expect(waiting.text).toContain('Marisol has nothing left to pay on this pool.');
    await tap(owner, p.id, 'dispute');
    const tooMuch = await owner.post(`/api/pools/${fw.id}/forgive`, {
      userId: g.id.mari,
      cents: 3001,
    });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body).toMatchObject({ error: { field: 'cents' } });
    expect(tooMuch.text).toContain('That’s more than Marisol has left to pay on this pool.');
    const forgiven = await act(owner.post(`/api/pools/${fw.id}/forgive`, { userId: g.id.mari }));
    expect(person(forgiven, 'Marisol')).toMatchObject({
      forgivenCents: 3000,
      waitingCents: 3000,
      disputedCents: 3000,
      balanceCents: 0,
      state: 'forgiven',
    });
    expect(alerts(t, g.id.mari, 'money_forgiven').map((a) => a.data)).toMatchObject([
      { title: 'Dustin forgave $30 of your Firewood share', body: 'Nothing’s left to pay on it.' },
    ]);
    // If it turns up after all, it doesn't become a refund.
    await tap(mari, p.id, 'resend');
    await tap(owner, p.id, 'confirm');
    expect(person(await pool(owner, fw.id), 'Marisol')).toMatchObject({
      paidCents: 3000,
      forgivenCents: 0,
      balanceCents: 0,
      state: 'paid',
    });
  });
});

describe('a new collector', () => {
  it('leaves payments already sent with the old one to confirm', async () => {
    const fw = await newPool(owner);
    const p = await sent(mari, { to: g.id.owner, cents: 1000 });
    await act(owner.post(`/api/pools/${fw.id}/collector`, { userId: g.id.theo }));
    // What's left goes to Theo now.
    expect((await money(mari)).me.owe).toMatchObject([
      { person: { nickname: 'Theo' }, cents: 2000 },
    ]);
    expect((await send(mari, { to: g.id.owner, cents: 100 })).status).toBe(409);
    expect((await theo.post(`/api/payments/${p.id}/confirm`)).status).toBe(403);
    await tap(owner, p.id, 'confirm');
    expect(person(await pool(theo, fw.id), 'Marisol')).toMatchObject({
      paidCents: 1000,
      balanceCents: 2000,
    });
    // Dustin isn't collecting any more, so his own share is owed to Theo like everyone's, and so
    // is the $10 of Mari's he took in.
    expect((await money(owner)).me.owe).toMatchObject([
      { person: { nickname: 'Theo' }, cents: 4000 },
    ]);
  });

  it('is owed what the old collector took in, as well as their share (D3)', async () => {
    const fw = await newPool(owner);
    await tap(owner, (await sent(mari, { to: g.id.owner, cents: 3000 })).id, 'confirm');
    await act(owner.post(`/api/pools/${fw.id}/collector`, { userId: g.id.theo }));
    let seen = await pool(theo, fw.id);
    expect(person(seen, 'Dustin')).toMatchObject({
      shareCents: 3000,
      paidCents: 0,
      heldCents: 3000,
      balanceCents: 6000,
      state: 'owes',
    });
    expect(person(seen, 'Marisol')).toMatchObject({ paidCents: 3000, heldCents: 0, state: 'paid' });
    // Only Theo's own share has reached Theo.
    expect(seen.totals).toMatchObject({ targetCents: 9000, paidCents: 3000 });
    // The debt line says how much of it is the money he took in, not his share.
    expect((await money(owner)).me.owe).toMatchObject([
      {
        person: { nickname: 'Theo' },
        cents: 6000,
        lines: [{ poolId: fw.id, kind: 'share', cents: 6000, heldCents: 3000 }],
      },
    ]);
    expect((await home(owner)).money!.owe).toMatchObject([
      { lines: [{ cents: 6000, heldCents: 3000 }] },
    ]);
    expect((await money(theo)).me.owed).toMatchObject([
      { person: { nickname: 'Dustin' }, cents: 6000, lines: [{ heldCents: 3000 }] },
    ]);
    expect((await home(theo)).money!.settled).toBe(false);
    // His share goes first: once he's sent $40, what's left is all money he took in.
    const part = await sent(owner, { to: g.id.theo, cents: 4000 });
    expect((await money(owner)).me.owe).toMatchObject([
      { cents: 2000, lines: [{ cents: 2000, heldCents: 2000 }] },
    ]);
    expect((await owner.del(`/api/payments/${part.id}`)).status).toBe(200);
    const csv = (await owner.get(`/api/money/export.csv?trip=${g.trip.id}`)).text;
    expect(csv).toContain(
      ',Firewood,Share,Dustin,30.00,paid $0.00; holds $30.00 collected for this pool; owes $60.00',
    );

    // Dustin passes it on, his share with it.
    const p = await sent(owner, { to: g.id.theo, cents: 6000 });
    expect(p.parts).toMatchObject([{ poolId: fw.id, cents: 6000 }]);
    await tap(theo, p.id, 'confirm');
    seen = await pool(theo, fw.id);
    expect(person(seen, 'Dustin')).toMatchObject({
      paidCents: 3000,
      heldCents: 0,
      balanceCents: 0,
      state: 'paid',
    });
    expect(seen.totals.paidCents).toBe(9000);
    expect((await money(theo)).me.owed).toEqual([]);
    expect((await money(theo)).totals.settled).toBe(true);

    // Handed back to Dustin: now Theo holds it all.
    await act(theo.post(`/api/pools/${fw.id}/collector`, { userId: g.id.owner }));
    expect(person(await pool(owner, fw.id), 'Theo')).toMatchObject({
      heldCents: 6000,
      balanceCents: 9000,
    });
    expect((await money(theo)).me.owe).toMatchObject([
      { person: { nickname: 'Dustin' }, cents: 9000 },
    ]);
  });

  it('is owed back what they paid the old collector themselves', async () => {
    const fw = await newPool(owner);
    await tap(owner, (await sent(theo, { to: g.id.owner, cents: 3000 })).id, 'confirm');
    await act(owner.post(`/api/pools/${fw.id}/collector`, { userId: g.id.theo }));
    const owe = (await money(owner)).me.owe;
    expect(owe).toMatchObject([{ person: { nickname: 'Theo' }, cents: 6000 }]);
    expect(owe[0]!.lines[0]).toMatchObject({ cents: 6000, heldCents: 3000 });
    expect((await money(theo)).me.owe).toEqual([]);
    // Someone who never collected owes just their share.
    expect((await money(mari)).me.owe[0]!.lines[0]).not.toHaveProperty('heldCents');
  });

  it('refunds someone who stops going, while the old collector owes it on', async () => {
    const fw = await newPool(owner);
    await tap(owner, (await sent(mari, { to: g.id.owner, cents: 3000 })).id, 'confirm');
    await act(owner.post(`/api/pools/${fw.id}/collector`, { userId: g.id.theo }));
    await mari.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    expect((await money(theo)).me).toMatchObject({
      owe: [{ person: { nickname: 'Marisol' }, cents: 3000, lines: [{ kind: 'refund' }] }],
      owed: [{ person: { nickname: 'Dustin' }, cents: 7500 }],
    });
  });
});

describe('Home’s money card', () => {
  it('shows what’s owed, what to confirm and what’s next; the badge counts every trip', async () => {
    let h = (await home(mari)).money!;
    expect(h).toEqual({
      tripId: g.trip.id,
      poolCount: 0,
      totalCents: 0,
      oweCents: 0,
      owe: [],
      owePeople: 0,
      owedCents: 0,
      toConfirm: 0,
      asked: 0,
      stuck: 0,
      settled: true,
      next: null,
      badge: 0,
    });
    await newPool(owner, { payBy: '2027-01-22' });
    await newPool(theo, { name: 'Ice', goalCents: 6000, payBy: '2027-01-20' });
    h = (await home(mari)).money!;
    expect(h).toMatchObject({
      poolCount: 2,
      totalCents: 15_000,
      oweCents: 5000,
      owe: [
        { person: { nickname: 'Dustin' }, cents: 3000 },
        { person: { nickname: 'Theo' }, cents: 2000 },
      ],
      owePeople: 2,
      settled: false,
      next: { kind: 'pay', poolName: 'Ice', date: '2027-01-20', cents: 2000 },
      badge: 2,
    });
    const fromMari = await sent(mari, { to: g.id.owner, cents: 3000 });
    // Dustin owes Theo for Ice, and has Mari's payment to confirm.
    expect((await home(owner)).money).toMatchObject({
      owePeople: 1,
      owedCents: 3000,
      toConfirm: 1,
      badge: 2,
    });

    // Once Golden Hour ends, the next trip takes over Home; Golden Hour's money still counts in the badge.
    t.clock.t = Date.UTC(2027, 1, 1, 20);
    const blue = await createTrip(owner, [g.id.owner], {
      name: 'Blue Hour',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    expect((await home(mari)).money).toMatchObject({ tripId: blue.id, poolCount: 0, badge: 1 });
    const m = await money(mari);
    expect(m.trip.id).toBe(blue.id);
    expect(m.elsewhere).toMatchObject([
      { trip: { id: g.trip.id, name: 'Golden Hour' }, oweCents: 2000, owedCents: 0 },
    ]);

    // Everyone pays up.
    await tap(owner, fromMari.id, 'confirm');
    await tap(owner, (await sent(theo, { to: g.id.owner, cents: 3000 })).id, 'confirm');
    await tap(theo, (await sent(mari, { to: g.id.theo, cents: 2000 })).id, 'confirm');
    await tap(theo, (await sent(owner, { to: g.id.theo, cents: 2000 })).id, 'confirm');
    expect((await money(mari, g.trip.id)).totals).toEqual({
      poolCount: 2,
      totalCents: 15_000,
      paidCents: 15_000,
      waitingCents: 0,
      settled: true,
    });
    for (const c of [owner, mari, theo]) expect((await home(c)).money!.badge).toBe(0);
    expect((await money(mari)).elsewhere).toEqual([]);
  });
});
