import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PaymentInfo, PoolDetail } from '@dg/shared';
import type { Client, TestApp } from './helpers';
import {
  act,
  alerts,
  gang,
  going,
  history,
  newPool,
  paid,
  person,
  pool,
  shares,
  type Gang,
} from './moneyKit';

// Admin tools on pools (requirements §6): setting someone's pledge or opt-in amount, recording
// that someone paid, and confirming (or undoing) a payment for the person paid.

let g: Gang;
let t: TestApp;
let owner: Client;
let mari: Client;
let theo: Client;

beforeEach(async () => {
  g = await gang();
  ({ t, owner, mari, theo } = g);
});
afterEach(async () => {
  await t.close();
});

const member = (c: Client, poolId: string, userId: string, body: Record<string, unknown>) =>
  c.put<{ pool: PoolDetail }>(`/api/pools/${poolId}/members/${userId}`, body);

describe('admins setting amounts', () => {
  it('set anyone’s opt-in amount or pledge, even once bought, and tell them', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    // Marisol collects; Dustin (the owner) is an admin.
    const gas = await newPool(mari, { name: 'Gas', mode: 'optin', goalCents: 9000 });
    await act(mari.put(`/api/pools/${gas.id}/optin`, { in: true }));
    let p = await act(member(owner, gas.id, g.id.theo, { in: true, cents: 1500 }));
    expect(shares(p)).toEqual({ Marisol: 7500, Theo: 1500 });
    expect(p.can.admin).toBe(true);
    expect((await pool(mari, gas.id)).can.admin).toBe(false);
    expect(alerts(t, g.id.theo, 'money_bought').map((a) => a.data)).toMatchObject([
      { title: 'Dustin changed your Gas share', body: 'Your share is $15 now.' },
    ]);
    const h = await history(mari, `pool=${gas.id}&filter=pledges`);
    expect(h.events[0]).toMatchObject({
      type: 'opted_in',
      actor: { nickname: 'Dustin' },
      data: { cents: 1500, who: 'Theo' },
    });

    // Once it's bought, people can't change theirs, but an admin can.
    await act(mari.post(`/api/pools/${gas.id}/bought`, { finalCents: 9000 }));
    expect((await theo.put(`/api/pools/${gas.id}/optin`, { in: true, cents: 1000 })).status).toBe(
      409,
    );
    p = await act(member(owner, gas.id, g.id.theo, { in: true, cents: 3000 }));
    expect(shares(p)).toEqual({ Marisol: 6000, Theo: 3000 });
    p = await act(member(owner, gas.id, g.id.theo, { in: false }));
    expect(shares(p)).toEqual({ Marisol: 9000 });
    expect(alerts(t, g.id.theo, 'money_bought').at(-1)!.data.title).toBe(
      'Dustin took you out of Gas',
    );

    // Pledges too.
    const flag = await newPool(mari, { name: 'Flag', mode: 'pledge' });
    p = await act(member(owner, flag.id, g.id.theo, { in: true, cents: 2500 }));
    expect(person(p, 'Theo').pledgeCents).toBe(2500);
    expect((await member(owner, flag.id, g.id.theo, { in: true })).status).toBe(400);
  });

  it('are for admins only, on people going, and not on even splits', async () => {
    await going(t, g.trip.id, owner, mari);
    const gas = await newPool(mari, { name: 'Gas', mode: 'optin', goalCents: 9000 });
    expect((await member(mari, gas.id, g.id.owner, { in: true })).status).toBe(403);
    const notGoing = await member(owner, gas.id, g.id.theo, { in: true });
    expect(notGoing.status).toBe(409);
    expect(notGoing.text).toContain('Theo isn’t going on this trip.');
    const fw = await newPool(mari);
    expect((await member(owner, fw.id, g.id.mari, { in: true })).status).toBe(409);
  });
});

describe('admins recording payments', () => {
  it('count at once, can be undone, and tell the payer and the collector', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    const fw = await newPool(mari, { name: 'Firewood', goalCents: 9000 });
    expect((await theo.post(`/api/pools/${fw.id}/record`, { userId: g.id.theo })).status).toBe(403);
    // Part of it, then the rest.
    let p = await act(owner.post(`/api/pools/${fw.id}/record`, { userId: g.id.theo, cents: 1000 }));
    expect(person(p, 'Theo')).toMatchObject({ paidCents: 1000, balanceCents: 2000 });
    p = await act(owner.post(`/api/pools/${fw.id}/record`, { userId: g.id.theo }));
    expect(person(p, 'Theo')).toMatchObject({ paidCents: 3000, balanceCents: 0, state: 'paid' });
    const again = await owner.post(`/api/pools/${fw.id}/record`, { userId: g.id.theo });
    expect(again.status).toBe(409);
    expect((await owner.post(`/api/pools/${fw.id}/record`, { userId: g.id.mari })).status).toBe(
      409,
    );
    expect(
      (await owner.post(`/api/pools/${fw.id}/record`, { userId: g.id.owner, cents: 3001 })).status,
    ).toBe(400);

    const h = await history(theo, `pool=${fw.id}`);
    expect(h.events[0]).toMatchObject({
      type: 'confirmed',
      actor: { nickname: 'Dustin' },
      data: { cents: 2000, recorded: true, payer: 'Theo', recipient: 'Marisol' },
    });
    expect(alerts(t, g.id.theo, 'money_confirmed').at(-1)!.data.title).toBe(
      'Dustin recorded your $20 to Marisol',
    );
    expect(alerts(t, g.id.mari, 'money_confirmed').at(-1)!.data.title).toBe(
      'Dustin recorded Theo’s $20 to you',
    );

    // Theo can't cancel it; the collector can undo it, which takes it away.
    const id = h.events[0]!.paymentId!;
    expect((await theo.del(`/api/payments/${id}`)).status).toBe(409);
    const undone = await mari.post<{ payment: PaymentInfo }>(`/api/payments/${id}/undo`);
    expect(undone.body.payment).toMatchObject({
      status: 'cancelled',
      recordedBy: { nickname: 'Dustin' },
    });
    expect(person(await pool(owner, fw.id), 'Theo')).toMatchObject({ balanceCents: 2000 });
  });
});

describe('admins confirming payments', () => {
  it('can confirm and undo for the person paid; others still can’t', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    await newPool(mari, { name: 'Firewood', goalCents: 9000 });
    const pay = await paid(theo, { tripId: g.trip.id, to: g.id.mari, cents: 3000 });
    // Theo can't confirm his own.
    expect((await theo.post(`/api/payments/${pay.id}/confirm`)).status).toBe(403);
    let r = await owner.post<{ payment: PaymentInfo }>(`/api/payments/${pay.id}/confirm`);
    expect(r.body.payment.status).toBe('confirmed');
    // Its alert asking Marisol to confirm it is done with.
    expect(
      t.db
        .prepare(
          "SELECT count(*) AS n FROM notifications WHERE user_id = ? AND type = 'money_paid' AND read_at IS NULL",
        )
        .get(g.id.mari),
    ).toEqual({ n: 0 });
    r = await owner.post<{ payment: PaymentInfo }>(`/api/payments/${pay.id}/undo`);
    expect(r.body.payment.status).toBe('waiting');
    // Not received stays the person paid's to say.
    expect((await owner.post(`/api/payments/${pay.id}/dispute`)).status).toBe(403);
  });
});
