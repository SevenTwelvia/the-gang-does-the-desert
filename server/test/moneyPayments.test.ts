import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaymentInfo } from '@dg/shared';
import type { Client, TestApp } from './helpers';
import {
  act,
  alerts,
  createTrip,
  gang,
  going,
  history,
  home,
  money,
  newPool,
  owing,
  paid,
  pay,
  person,
  pool,
  type Gang,
} from './moneyKit';

// Payments (requirements §6): they count once the person paid taps Got it.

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
  it('counts once the person paid taps Got it', async () => {
    const fw = await newPool(owner);
    const live = vi.spyOn(t.s.hub, 'broadcast');
    const p = await sent(mari, { to: g.id.owner, cents: 3000, app: 'venmo' });
    expect(live).toHaveBeenLastCalledWith({ type: 'money-changed', tripId: g.trip.id });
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
        body: 'Firewood. Tap Got it once it arrives.',
        url: `/money?trip=${g.trip.id}`,
        paymentId: p.id,
      },
    ]);

    // Only the person paid taps Got it.
    for (const c of [mari, theo]) {
      expect((await c.post(`/api/payments/${p.id}/confirm`)).status).toBe(403);
    }
    live.mockClear();
    const got = await tap(owner, p.id, 'confirm');
    expect(live).toHaveBeenCalledWith({ type: 'money-changed', tripId: g.trip.id });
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

  it('are confirmed by the person paid, not by admins or organizers', async () => {
    // Dustin is an admin and organizes the trip; Theo collects.
    await newPool(theo, { name: 'Ice', goalCents: 6000 });
    const p = await sent(mari, { to: g.id.theo, cents: 2000 });
    for (const what of ['confirm', 'dispute', 'undo']) {
      const res = await owner.post(`/api/payments/${p.id}/${what}`);
      expect(res.status).toBe(403);
      expect(res.text).toContain('Only Theo can');
    }
    expect((await owner.del(`/api/payments/${p.id}`)).status).toBe(403);
    expect((await tap(theo, p.id, 'confirm')).status).toBe('confirmed');
  });

  it('can be undone by the person paid, and cancelled by the payer until it’s confirmed', async () => {
    const fw = await newPool(owner);
    const p = await sent(mari, { to: g.id.owner, cents: 3000 });
    await tap(owner, p.id, 'confirm');
    const cancel = await mari.del(`/api/payments/${p.id}`);
    expect(cancel.status).toBe(409);
    expect(cancel.text).toContain(
      'Dustin already tapped Got it. Ask them to undo it if it’s wrong.',
    );
    expect((await mari.post(`/api/payments/${p.id}/undo`)).status).toBe(403);
    expect((await tap(owner, p.id, 'undo')).status).toBe('waiting');
    expect(person(await pool(theo, fw.id), 'Marisol').state).toBe('waiting');
    // Undoing Got it is on the record for everyone.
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
    // Each pool's history has its part.
    expect((await history(theo, `pool=${fw.id}&filter=payments`)).events).toMatchObject([
      {
        type: 'paid',
        paymentId: p.id,
        actor: { nickname: 'Marisol' },
        pool: { id: fw.id, name: 'Firewood' },
        data: { cents: 2500, kind: 'pay', payer: 'Marisol', recipient: 'Dustin' },
        private: false,
      },
    ]);
    expect(alerts(t, g.id.owner, 'money_paid')[0]!.data).toMatchObject({
      title: 'Marisol says they paid you $45',
      body: 'Ice + Firewood. Tap Got it once it arrives.',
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
        body: 'Firewood. It counts once Dustin taps Got it.',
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

describe('“Didn’t get it”', () => {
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

    // The payer says it was sent: it waits for Got it again, and the person paid hears.
    expect((await owner.post(`/api/payments/${p.id}/resend`)).status).toBe(403);
    expect((await tap(mari, p.id, 'resend')).status).toBe('waiting');
    expect(alerts(t, g.id.owner, 'money_paid').map((a) => a.data)).toMatchObject([
      { title: 'Marisol says they paid you $30' },
      { title: 'Marisol says the $30 was sent', body: 'Firewood. Check again, then tap Got it.' },
    ]);
    expect(await types(theo, `pool=${fw.id}`)).toEqual(['paid', 'pool_created']);
    expect(await types(mari, `pool=${fw.id}`)).toEqual([
      'resent',
      'disputed',
      'paid',
      'pool_created',
    ]);

    // Taking back a "Didn't get it" is quiet too; Got it works on a disputed payment.
    await tap(owner, p.id, 'dispute');
    expect((await tap(owner, p.id, 'undo')).status).toBe('waiting');
    await tap(owner, p.id, 'dispute');
    expect((await tap(owner, p.id, 'confirm')).status).toBe('confirmed');
    expect(await types(theo, `pool=${fw.id}`)).toEqual(['confirmed', 'paid', 'pool_created']);
    expect((await owner.post(`/api/payments/${p.id}/dispute`)).status).toBe(409);
    expect((await mari.post(`/api/payments/${p.id}/resend`)).status).toBe(409);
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
    // It cost $90: $120 pledged, so shares shrink to $60 and $30.
    let p = await act(owner.post(`/api/pools/${flag.id}/bought`, { finalCents: 9000 }));
    expect(person(p, 'Marisol')).toMatchObject({
      shareCents: 6000,
      paidCents: 8000,
      balanceCents: -2000,
      state: 'refund',
    });
    expect(person(p, 'Theo')).toMatchObject({ balanceCents: -1000, state: 'refund' });
    expect(alerts(t, g.id.mari, 'money_bought').map((a) => a.data)).toMatchObject([
      { title: 'Camp flag was bought for $90', body: 'You’re owed a $20 refund.' },
    ]);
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
    // Dustin isn't collecting any more, so his own share is owed to Theo like everyone's.
    expect((await money(owner)).me.owe).toMatchObject([
      { person: { nickname: 'Theo' }, cents: 3000 },
    ]);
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

    // The next trip takes over Home; Golden Hour's money still counts in the badge.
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
