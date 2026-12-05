import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PoolDetail } from '@dg/shared';
import { Client, DAY, HOUR, addMember, type TestApp } from './helpers';
import {
  JESS,
  KAI,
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
  listen,
  money,
  newPool,
  paid,
  person,
  pool,
  settle,
  shares,
  type Gang,
  type Listener,
} from './moneyKit';

// Pools: who shares what (requirements §6), and who may do what.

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

const types = async (c: Client, query: string) =>
  (await history(c, query)).events.map((e) => e.type);

describe('even splits', () => {
  it('share the cost among everyone going, the first to answer paying the odd cents', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    const fw = await newPool(owner, { name: 'Firewood', goalCents: 10_000 });
    expect(fw).toMatchObject({
      tripId: g.trip.id,
      mode: 'even',
      status: 'open',
      collector: { nickname: 'Dustin' },
      goalCents: 10_000,
      finalCents: null,
      createdBy: { nickname: 'Dustin' },
    });
    expect(shares(fw)).toEqual({ Dustin: 3334, Marisol: 3333, Theo: 3333 });
    // The collector's own share counts as paid: they hold the money.
    expect(person(fw, 'Dustin')).toMatchObject({
      isCollector: true,
      state: 'collector',
      paidCents: 3334,
      balanceCents: 0,
    });
    expect(fw.totals).toEqual({
      targetCents: 10_000,
      pledgedCents: 10_000,
      paidCents: 3334,
      waitingCents: 0,
      peopleCount: 3,
      paidCount: 0,
      payerCount: 2,
      shortCents: 0,
    });
    expect((await pool(mari, fw.id)).mine).toEqual({
      inPool: true,
      pledgeCents: null,
      shareCents: 3333,
      balanceCents: 3333,
      waitingCents: 0,
      toPayCents: 3333,
      state: 'owes',
    });
    expect((await pool(mari, fw.id)).can).toEqual({
      manage: false,
      join: false,
      forgive: false,
      comment: true,
    });
  });

  it('follow RSVPs as they change', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    const fw = await newPool(owner, { goalCents: 10_000 });
    const live = vi.spyOn(t.s.hub, 'sendWhere');
    await theo.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    expect(live).toHaveBeenCalledWith(expect.any(Function), {
      type: 'money-changed',
      tripId: g.trip.id,
    });
    expect(shares(await pool(owner, fw.id))).toEqual({ Dustin: 5000, Marisol: 5000 });
    expect((await pool(theo, fw.id)).mine).toMatchObject({
      inPool: false,
      shareCents: 0,
      toPayCents: 0,
      state: 'none',
    });
    // Back again, in the place they first answered.
    await theo.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'going' });
    expect(shares(await pool(owner, fw.id))).toEqual({ Dustin: 3334, Marisol: 3333, Theo: 3333 });

    // Someone who paid and then stopped going is owed it back.
    const p = await paid(theo, { tripId: g.trip.id, to: g.id.owner, cents: 3333 });
    await owner.post(`/api/payments/${p.id}/confirm`);
    await theo.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    expect(person(await pool(owner, fw.id), 'Theo')).toMatchObject({
      shareCents: 0,
      paidCents: 3333,
      balanceCents: -3333,
      state: 'refund',
    });
    expect((await money(theo)).me.owed).toMatchObject([
      { person: { nickname: 'Dustin' }, cents: 3333, lines: [{ kind: 'refund', cents: 3333 }] },
    ]);
  });

  it('leave out people who left the group before the trip, for good (D2)', async () => {
    const ray = await addMember(t, owner, RAY);
    const kai = await addMember(t, owner, KAI);
    await going(t, g.trip.id, owner, mari, theo, ray.client, kai.client);
    const fw = await newPool(owner, { goalCents: 15_000 });
    expect(shares(fw)).toEqual({ Dustin: 3000, Marisol: 3000, Theo: 3000, Ray: 3000, Kai: 3000 });
    // Ray leaves on his own; Kai is removed.
    expect((await ray.client.post('/api/me/leave')).status).toBe(200);
    expect((await owner.post(`/api/admin/members/${kai.me.id}/remove`)).status).toBe(200);
    const three = { Dustin: 5000, Marisol: 5000, Theo: 5000 };
    expect(shares(await pool(owner, fw.id))).toEqual(three);
    for (const c of [mari, theo]) {
      const p = await paid(c, { tripId: g.trip.id, to: g.id.owner, cents: 5000 });
      await owner.post(`/api/payments/${p.id}/confirm`);
    }
    // Once the trip starts, and after it, they're still out of it.
    for (const when of [at(2027, 1, 27), at(2027, 2, 5)]) {
      t.clock.t = when;
      expect(shares(await pool(owner, fw.id))).toEqual(three);
      const m = await money(owner, g.trip.id);
      expect(m.totals.settled).toBe(true);
      expect(m.me).toMatchObject({ owe: [], owed: [] });
    }
    t.clock.t = at(2027, 1, 28);
    expect((await home(owner)).money).toMatchObject({ tripId: g.trip.id, badge: 0 });
  });

  it('keep the share of someone who leaves once the trip has started', async () => {
    const kai = await addMember(t, owner, KAI);
    await going(t, g.trip.id, owner, mari, theo, kai.client);
    const fw = await newPool(owner, { goalCents: 12_000 });
    t.clock.t = at(2027, 1, 28, 12);
    expect((await owner.post(`/api/admin/members/${kai.me.id}/remove`)).status).toBe(200);
    for (const when of [at(2027, 1, 29, 12), at(2027, 2, 5)]) {
      t.clock.t = when;
      const p = await pool(owner, fw.id);
      expect(shares(p)).toEqual({ Dustin: 3000, Marisol: 3000, Theo: 3000, Kai: 3000 });
      expect(person(p, 'Kai')).toMatchObject({ balanceCents: 3000, state: 'owes' });
    }
  });
});

describe('opt-in splits', () => {
  it('share the cost among the people who tap I’m in, in RSVP order', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    const kr = await newPool(mari, {
      name: 'Kitchen run',
      mode: 'optin',
      goalCents: 6000,
      buyOn: '2027-01-22',
    });
    expect(kr).toMatchObject({ buyOn: '2027-01-22', people: [], can: { join: true } });
    await act(theo.put(`/api/pools/${kr.id}/optin`, { in: true }));
    let p = await act(owner.put(`/api/pools/${kr.id}/optin`, { in: true }));
    // Dustin answered the RSVP first, so is listed first (and pays any odd cent).
    expect(shares(p)).toEqual({ Dustin: 3000, Theo: 3000 });
    expect(p.mine).toMatchObject({ inPool: true, toPayCents: 3000, state: 'owes' });
    p = await act(mari.put(`/api/pools/${kr.id}/optin`, { in: true }));
    expect(shares(p)).toEqual({ Dustin: 2000, Marisol: 2000, Theo: 2000 });
    expect(person(p, 'Marisol').state).toBe('collector');
    // Twice is the same as once.
    await act(theo.put(`/api/pools/${kr.id}/optin`, { in: true }));
    p = await act(theo.put(`/api/pools/${kr.id}/optin`, { in: false }));
    expect(shares(p)).toEqual({ Dustin: 3000, Marisol: 3000 });
    expect(await types(mari, `pool=${kr.id}&filter=pledges`)).toEqual([
      'opted_out',
      'opted_in',
      'opted_in',
      'opted_in',
    ]);
  });

  it('are for people going, until bought', async () => {
    await going(t, g.trip.id, owner, mari);
    const kr = await newPool(mari, { name: 'Kitchen run', mode: 'optin', goalCents: 6000 });
    const notGoing = await theo.put(`/api/pools/${kr.id}/optin`, { in: true });
    expect(notGoing.status).toBe(403);
    expect(notGoing.text).toContain('Only people going on the trip can opt in.');
    expect((await pool(theo, kr.id)).can.join).toBe(false);
    // Opting in is only for opt-in pools; pledging only for pledge pools.
    const fw = await newPool(owner);
    expect((await owner.put(`/api/pools/${fw.id}/optin`, { in: true })).status).toBe(409);
    expect((await owner.put(`/api/pools/${kr.id}/pledge`, { cents: 100 })).status).toBe(409);

    await act(owner.put(`/api/pools/${kr.id}/optin`, { in: true }));
    await act(mari.post(`/api/pools/${kr.id}/bought`, { finalCents: 5000 }));
    const late = await owner.put(`/api/pools/${kr.id}/optin`, { in: false });
    expect(late.status).toBe(409);
    expect(late.text).toContain('too late to opt in or out');
  });
});

describe('pledge pools', () => {
  it('owe what each pledged; once bought for less, shares shrink in proportion', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    const flag = await newPool(owner, { name: 'Camp flag', mode: 'pledge', goalCents: 20_000 });
    await act(mari.put(`/api/pools/${flag.id}/pledge`, { cents: 5000 }));
    let p = await act(theo.put(`/api/pools/${flag.id}/pledge`, { cents: 10_000 }));
    expect(p.people.map((x) => [x.person.nickname, x.pledgeCents, x.shareCents])).toEqual([
      ['Marisol', 5000, 5000],
      ['Theo', 10_000, 10_000],
    ]);
    expect(p.totals).toMatchObject({ targetCents: 20_000, pledgedCents: 15_000, shortCents: 0 });
    expect(p.mine).toMatchObject({ pledgeCents: 10_000, toPayCents: 10_000 });

    // Pledges change and are withdrawn until it's bought.
    await act(mari.put(`/api/pools/${flag.id}/pledge`, { cents: 8000 }));
    p = await act(theo.del(`/api/pools/${flag.id}/pledge`));
    expect(shares(p)).toEqual({ Marisol: 8000 });
    expect(p.mine).toMatchObject({ inPool: false, pledgeCents: null });
    await act(theo.put(`/api/pools/${flag.id}/pledge`, { cents: 12_000 }));
    // The same pledge again changes nothing.
    await act(theo.put(`/api/pools/${flag.id}/pledge`, { cents: 12_000 }));
    expect((await history(owner, `pool=${flag.id}&filter=pledges`)).events).toMatchObject([
      { type: 'pledged', actor: { nickname: 'Theo' }, data: { cents: 12_000 } },
      { type: 'pledge_withdrawn', actor: { nickname: 'Theo' }, data: { cents: 10_000 } },
      { type: 'pledge_changed', actor: { nickname: 'Marisol' }, data: { from: 5000, to: 8000 } },
      { type: 'pledged', data: { cents: 10_000 } },
      { type: 'pledged', data: { cents: 5000 } },
    ]);

    // $200 pledged, bought for $150.
    p = await act(owner.post(`/api/pools/${flag.id}/bought`, { finalCents: 15_000 }));
    expect(p).toMatchObject({ status: 'bought', finalCents: 15_000, goalCents: 20_000 });
    expect(shares(p)).toEqual({ Marisol: 6000, Theo: 9000 });
    expect(p.history[0]).toMatchObject({ type: 'pool_bought', data: { cents: 15_000 } });
    expect(alerts(t, g.id.mari, 'money_bought').map((a) => a.data)).toMatchObject([
      { title: 'Camp flag was bought for $150', body: 'Your share is now $60.' },
    ]);
    expect(alerts(t, g.id.theo, 'money_bought').map((a) => a.data.body)).toEqual([
      'Your share is now $90.',
    ]);

    // Pledges lock.
    const locked = await mari.put(`/api/pools/${flag.id}/pledge`, { cents: 1000 });
    expect(locked.status).toBe(409);
    expect(locked.text).toContain('Pledges are locked');
    expect((await mari.del(`/api/pools/${flag.id}/pledge`)).status).toBe(409);
    expect((await pool(mari, flag.id)).can.join).toBe(false);

    // A new final cost: shares follow, and the change is on the record.
    p = await act(owner.post(`/api/pools/${flag.id}/bought`, { finalCents: 10_000 }));
    expect(shares(p)).toEqual({ Marisol: 4000, Theo: 6000 });
    expect(p.history[0]).toMatchObject({
      type: 'final_changed',
      data: { from: 15_000, to: 10_000 },
    });
    expect(alerts(t, g.id.theo, 'money_bought').map((a) => a.data)).toMatchObject([
      {},
      { title: 'Camp flag now costs $100', body: 'Your share is now $60.' },
    ]);
  });

  it('that fall short: each pays their pledge and the collector covers the rest', async () => {
    await going(t, g.trip.id, owner, mari);
    const tarp = await newPool(owner, { name: 'Tarp', mode: 'pledge', goalCents: 10_000 });
    await act(mari.put(`/api/pools/${tarp.id}/pledge`, { cents: 3000 }));
    const p = await act(owner.post(`/api/pools/${tarp.id}/bought`, { finalCents: 5000 }));
    expect(shares(p)).toEqual({ Marisol: 3000 });
    expect(p.totals).toMatchObject({ targetCents: 5000, pledgedCents: 3000, shortCents: 2000 });
    // Mari's share didn't change, so there's nothing to tell.
    expect(alerts(t, g.id.mari, 'money_bought')).toEqual([]);
  });

  it('are for people going', async () => {
    await going(t, g.trip.id, owner);
    const flag = await newPool(owner, { name: 'Camp flag', mode: 'pledge', goalCents: 20_000 });
    const res = await mari.put(`/api/pools/${flag.id}/pledge`, { cents: 1000 });
    expect(res.status).toBe(403);
    expect(res.text).toContain('Only people going on the trip can pledge.');
    expect((await mari.put(`/api/pools/${flag.id}/pledge`, { cents: 0 })).status).toBe(400);
    // A pledge stops counting when they stop going (and counts again if they go again).
    await going(t, g.trip.id, mari);
    await act(mari.put(`/api/pools/${flag.id}/pledge`, { cents: 1000 }));
    await mari.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    expect((await pool(owner, flag.id)).people).toEqual([]);
    await mari.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'going' });
    expect(shares(await pool(owner, flag.id))).toEqual({ Marisol: 1000 });
  });
});

describe('already-bought pools', () => {
  it('start bought, and people pay the buyer back', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    const ice = await newPool(mari, {
      name: 'Ice',
      bought: true,
      goalCents: 4500,
      payBy: '2027-01-20',
      buyOn: '2027-01-19',
    });
    expect(ice).toMatchObject({ status: 'bought', goalCents: 4500, finalCents: 4500, buyOn: null });
    expect(shares(ice)).toEqual({ Dustin: 1500, Marisol: 1500, Theo: 1500 });
    expect(ice.history).toMatchObject([
      { type: 'pool_created', data: { mode: 'even', bought: true, goalCents: 4500 } },
    ]);
    // Everyone going hears about it, except whoever added it.
    expect(alerts(t, g.id.theo, 'pool_created').map((a) => a.data)).toMatchObject([
      {
        title: 'New pool: Ice',
        body: 'Marisol bought it for $45, split evenly among everyone going. Pay by Wed, Jan 20.',
        url: `/money/pools/${ice.id}`,
      },
    ]);
    expect(alerts(t, g.id.mari, 'pool_created')).toEqual([]);

    // Pledge pools can't start bought.
    const pledge = await owner.post('/api/pools', {
      name: 'Flag',
      mode: 'pledge',
      bought: true,
      goalCents: 100,
    });
    expect(pledge.status).toBe(400);
    expect(pledge.body).toMatchObject({ error: { field: 'mode' } });
  });

  it('that are opt-in stay open to opt-ins, and follow what was paid', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    const gas = await newPool(owner, {
      name: 'Gas',
      mode: 'optin',
      bought: true,
      goalCents: 9000,
    });
    expect(gas.can.join).toBe(true);
    await act(mari.put(`/api/pools/${gas.id}/optin`, { in: true }));
    let p = await act(theo.put(`/api/pools/${gas.id}/optin`, { in: true }));
    expect(shares(p)).toEqual({ Marisol: 4500, Theo: 4500 });
    // Editing what was paid changes the final cost, and the shares.
    p = await act(owner.patch(`/api/pools/${gas.id}`, { goalCents: 8000 }));
    expect(p).toMatchObject({ goalCents: 8000, finalCents: 8000, status: 'bought' });
    expect(shares(p)).toEqual({ Marisol: 4000, Theo: 4000 });
    expect(p.history[0]).toMatchObject({ type: 'final_changed', data: { from: 9000, to: 8000 } });
    expect(alerts(t, g.id.mari, 'money_bought').map((a) => a.data)).toMatchObject([
      { title: 'Gas now costs $80', body: 'Your share is now $40.' },
    ]);
    // So does "mark bought" with a new cost.
    p = await act(owner.post(`/api/pools/${gas.id}/bought`, { finalCents: 7000 }));
    expect(p).toMatchObject({ goalCents: 7000, finalCents: 7000 });
    expect(shares(p)).toEqual({ Marisol: 3500, Theo: 3500 });
    expect((await pool(owner, gas.id)).can.join).toBe(true);
  });
});

describe('starting pools', () => {
  it('is for members', async () => {
    const { client: jess } = await joinAsGuest(t, owner, g.trip.id);
    const res = await jess.post('/api/pools', { name: 'Snacks', mode: 'even', goalCents: 2000 });
    expect(res.status).toBe(403);
    expect(res.text).toContain('Only members can start pools.');
    expect((await money(jess)).canCreate).toBe(false);
    expect((await money(mari)).canCreate).toBe(true);
  });

  it('checks what it’s given', async () => {
    const bad: [Record<string, unknown>, string | undefined][] = [
      [{ name: '  ' }, 'name'],
      [{ name: 'x'.repeat(61) }, 'name'],
      [{ goalCents: 0 }, 'goalCents'],
      [{ goalCents: 12.5 }, 'goalCents'],
      [{ goalCents: 10_000_001 }, 'goalCents'],
      [{ mode: 'split' }, 'mode'],
      [{ payBy: '2027-02-30' }, 'payBy'],
      [{ link: 'javascript:alert(1)' }, 'link'],
      // Short as typed, but 2,893 characters stored.
      [{ link: 'https://a.co/' + 'é'.repeat(480) }, 'link'],
      [{ items: [{ name: 'Oak', qty: 0, unitCents: 100 }] }, 'items.0.qty'],
    ];
    for (const [body, field] of bad) {
      const res = await mari.post('/api/pools', {
        name: 'Snacks',
        mode: 'even',
        goalCents: 2000,
        ...body,
      });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body).toMatchObject({ error: { field } });
    }
    const nowhere = await mari.post('/api/pools', {
      name: 'Snacks',
      mode: 'even',
      goalCents: 2000,
      tripId: 'nope',
    });
    expect(nowhere.status).toBe(404);
    // Edits are checked the same way.
    const fw = await newPool(mari);
    const long = await mari.patch(`/api/pools/${fw.id}`, {
      link: 'https://a.co/' + 'é'.repeat(480),
    });
    expect(long.status).toBe(400);
    expect(long.body).toMatchObject({ error: { field: 'link' } });
  });

  it('works on the current trip, or on any trip that isn’t over', async () => {
    const mirage = await createTrip(owner, [g.id.owner], {
      name: 'Mirage',
      startDate: '2026-01-28',
      endDate: '2026-01-31',
    });
    const old = await mari.post('/api/pools', {
      name: 'Snacks',
      mode: 'even',
      goalCents: 2000,
      tripId: mirage.id,
    });
    expect(old.status).toBe(409);
    expect(old.text).toContain('This trip is over');
    expect((await money(mari, mirage.id)).canCreate).toBe(false);

    // Golden Hour is still the current trip after it ends, until the next one exists.
    t.clock.t = at(2027, 2, 2);
    const late = await newPool(mari, { name: 'Late snacks' });
    expect(late.tripId).toBe(g.trip.id);
    await createTrip(owner, [g.id.owner], {
      name: 'Blue Hour',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    const after = await mari.post('/api/pools', {
      name: 'Snacks',
      mode: 'even',
      goalCents: 2000,
      tripId: g.trip.id,
    });
    expect(after.status).toBe(409);
    expect((await money(mari, g.trip.id)).canCreate).toBe(false);
    // Without a trip, it's for the current one.
    expect((await newPool(mari, { name: 'Blue snacks' })).trip.name).toBe('Blue Hour');
  });

  it('lets anyone who can see the trip collect, and tells people going', async () => {
    const { me: jess } = await joinAsGuest(t, owner, g.trip.id);
    const { me: kai } = await addMember(t, owner, KAI);
    await going(t, g.trip.id, owner, mari, theo);
    const snacks = await newPool(mari, {
      name: 'Snacks',
      mode: 'pledge',
      goalCents: 4000,
      collectorId: jess.id,
      payBy: '2027-01-25',
    });
    expect(snacks.collector.nickname).toBe('Jess');
    expect(alerts(t, g.id.theo, 'pool_created').map((a) => a.data)).toMatchObject([
      {
        title: 'New pool: Snacks',
        body: 'Pledge any amount toward the $40 goal. Jess collects. Pay by Mon, Jan 25.',
      },
    ]);
    // Jess isn't going (yet), but collects, so hears about it too; Kai isn't going.
    expect(alerts(t, jess.id, 'pool_created').map((a) => a.data.body)).toEqual([
      'Pledge any amount toward the $40 goal. You collect. Pay by Mon, Jan 25.',
    ]);
    expect(alerts(t, kai.id, 'pool_created')).toEqual([]);
    const kr = await newPool(owner, {
      name: 'Kitchen run',
      mode: 'optin',
      goalCents: 6000,
      collectorId: g.id.mari,
    });
    expect(alerts(t, g.id.mari, 'pool_created').map((a) => a.data)).toMatchObject([
      {
        poolId: kr.id,
        body: '$60, split among everyone who taps I’m in. You collect.',
      },
    ]);

    // Not a guest of another trip, nor someone who left.
    const blue = await createTrip(owner, [g.id.owner], {
      name: 'Blue Hour',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    const { me: ray } = await joinAsGuest(t, owner, blue.id, RAY);
    await owner.post(`/api/admin/members/${g.id.theo}/remove`);
    for (const collectorId of [ray.id, g.id.theo, 'nobody']) {
      const res = await mari.post('/api/pools', {
        name: 'Snacks',
        mode: 'even',
        goalCents: 2000,
        tripId: g.trip.id,
        collectorId,
      });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ error: { field: 'collectorId' } });
    }
  });
});

describe('managing pools', () => {
  it('is for the creator, the collector, the trip’s organizers and admins', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    const kai = await addMember(t, owner, KAI);
    // Mari starts it and Theo collects; Dustin is an admin and organizes the trip.
    const fw = await newPool(mari, { collectorId: g.id.theo });
    for (const c of [mari, theo, owner]) expect((await pool(c, fw.id)).can.manage).toBe(true);
    const k = kai.client;
    expect((await pool(k, fw.id)).can).toEqual({
      manage: false,
      join: false,
      forgive: false,
      comment: true,
    });
    const tries = [
      k.patch(`/api/pools/${fw.id}`, { name: 'Wood' }),
      k.post(`/api/pools/${fw.id}/bought`, { finalCents: 9000 }),
      k.post(`/api/pools/${fw.id}/collector`, { userId: kai.me.id }),
      k.del(`/api/pools/${fw.id}`),
      k.post(`/api/pools/${fw.id}/restore`),
    ];
    for (const res of await Promise.all(tries)) {
      expect(res.status).toBe(403);
      expect(res.text).toContain('Only the pool’s creator, its collector');
    }
    // Organizers can, admin or not.
    await owner.patch(`/api/trips/${g.trip.id}`, { organizerIds: [g.id.owner, kai.me.id] });
    expect((await pool(k, fw.id)).can.manage).toBe(true);
    expect((await k.patch(`/api/pools/${fw.id}`, { notes: 'Oak only.' })).status).toBe(200);
  });

  it('logs every edit', async () => {
    const fw = await newPool(owner, { goalCents: 20_000 });
    const p = await act(
      owner.patch(`/api/pools/${fw.id}`, {
        name: 'Firewood & kindling',
        goalCents: 24_000,
        payBy: '2027-01-20',
        buyOn: '2027-01-19',
        notes: '  Oak,   not pine. ',
        link: 'example.com/wood',
        items: [{ name: 'Oak bundle', qty: 8, unitCents: 3000 }],
      }),
    );
    expect(p).toMatchObject({
      name: 'Firewood & kindling',
      goalCents: 24_000,
      payBy: '2027-01-20',
      // Even splits have no buy date: everyone going is in.
      buyOn: null,
      notes: 'Oak, not pine.',
      link: 'https://example.com/wood',
      items: [{ name: 'Oak bundle', qty: 8, unitCents: 3000 }],
    });
    expect(p.history[0]).toMatchObject({
      type: 'pool_edited',
      actor: { nickname: 'Dustin' },
      pool: { id: fw.id, name: 'Firewood & kindling' },
      data: {
        changes: [
          { field: 'Name', from: 'Firewood', to: 'Firewood & kindling' },
          { field: 'Goal', from: '$200', to: '$240' },
          { field: 'Pay by', from: 'none', to: 'Wed, Jan 20' },
          { field: 'Notes', from: 'none', to: 'Oak, not pine.' },
          { field: 'Link', from: 'none', to: 'https://example.com/wood' },
          { field: 'Items', from: 'none', to: '1 item · $240' },
        ],
      },
    });
    // Nothing new, nothing logged.
    const same = await act(owner.patch(`/api/pools/${fw.id}`, { name: 'Firewood & kindling' }));
    expect(same.history).toHaveLength(2);
    const cleared = await act(owner.patch(`/api/pools/${fw.id}`, { payBy: null, link: null }));
    expect(cleared).toMatchObject({ payBy: null, link: null });
    expect(cleared.history[0]!.data).toEqual({
      changes: [
        { field: 'Pay by', from: 'Wed, Jan 20', to: 'none' },
        { field: 'Link', from: 'https://example.com/wood', to: 'none' },
      ],
    });
    // Older entries show the pool's name as it is now.
    expect(cleared.history.at(-1)).toMatchObject({
      type: 'pool_created',
      pool: { name: 'Firewood & kindling' },
    });
  });

  it('hands collecting to someone else, who is told', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    const fw = await newPool(owner);
    const p = await act(owner.post(`/api/pools/${fw.id}/collector`, { userId: g.id.theo }));
    expect(p.collector.nickname).toBe('Theo');
    expect(person(p, 'Theo').state).toBe('collector');
    expect(p.history[0]).toMatchObject({
      type: 'collector_changed',
      data: { from: 'Dustin', to: 'Theo' },
    });
    expect(alerts(t, g.id.theo, 'money_collector').map((a) => a.data)).toMatchObject([
      {
        title: 'You collect Firewood now',
        body: 'Dustin handed it to you. Payments for it come to you from now on.',
      },
    ]);
    // The new collector manages it now.
    expect((await pool(theo, fw.id)).can).toMatchObject({ manage: true, forgive: true });
    const nobody = await owner.post(`/api/pools/${fw.id}/collector`, { userId: 'nobody' });
    expect(nobody.body).toMatchObject({ error: { field: 'userId' } });
  });

  it('tells people whose share changed, but not whoever changed it', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    // Marisol collects; Dustin organizes the trip and is in the split.
    const ice = await newPool(mari, { name: 'Ice', goalCents: 9000 });
    await act(owner.post(`/api/pools/${ice.id}/bought`, { finalCents: 12_000 }));
    expect(alerts(t, g.id.theo, 'money_bought').map((a) => a.data)).toMatchObject([
      { title: 'Ice was bought for $120', body: 'Your share is now $40.' },
    ]);
    expect(alerts(t, g.id.owner, 'money_bought')).toEqual([]);
    expect(alerts(t, g.id.mari, 'money_bought')).toEqual([]);

    // The same when the cost of an "already bought" pool is edited.
    const kitchen = await newPool(mari, { name: 'Kitchen', goalCents: 6000, bought: true });
    await act(owner.patch(`/api/pools/${kitchen.id}`, { goalCents: 9000 }));
    expect(alerts(t, g.id.theo, 'money_bought').map((a) => a.data.title)).toEqual([
      'Ice was bought for $120',
      'Kitchen now costs $90',
    ]);
    expect(alerts(t, g.id.owner, 'money_bought')).toEqual([]);
    // Theo changing it tells Dustin.
    await owner.patch(`/api/trips/${g.trip.id}`, { organizerIds: [g.id.owner, g.id.theo] });
    await act(theo.post(`/api/pools/${kitchen.id}/bought`, { finalCents: 12_000 }));
    expect(alerts(t, g.id.owner, 'money_bought').map((a) => a.data.title)).toEqual([
      'Kitchen now costs $120',
    ]);
    expect(alerts(t, g.id.theo, 'money_bought')).toHaveLength(2);
  });
});

describe('comments', () => {
  it('are for anyone who can see the trip; the author and managers delete them', async () => {
    const fw = await newPool(owner);
    let p = await act(mari.post(`/api/pools/${fw.id}/comments`, { body: '  Oak burns longer. ' }));
    expect(p.comments).toEqual([
      {
        id: expect.any(String),
        author: expect.objectContaining({ nickname: 'Marisol' }),
        body: 'Oak burns longer.',
        createdAt: t.clock.t,
        canDelete: true,
      },
    ]);
    const id = p.comments[0]!.id;
    expect((await pool(theo, fw.id)).comments[0]!.canDelete).toBe(false);
    expect((await pool(owner, fw.id)).comments[0]!.canDelete).toBe(true);
    expect((await theo.del(`/api/pools/${fw.id}/comments/${id}`)).status).toBe(403);
    expect((await mari.post(`/api/pools/${fw.id}/comments`, { body: '   ' })).status).toBe(400);
    p = await act(owner.del(`/api/pools/${fw.id}/comments/${id}`));
    expect(p.comments).toEqual([]);
    expect((await mari.del(`/api/pools/${fw.id}/comments/${id}`)).status).toBe(404);
  });

  it('can be restored by their author, whoever deleted them and admins, for 30 days (D9)', async () => {
    const fw = await newPool(owner);
    let p = await act(mari.post(`/api/pools/${fw.id}/comments`, { body: 'Oak burns longer.' }));
    const id = p.comments[0]!.id;
    const restore = (c: Client) =>
      c.post<{ pool: PoolDetail }>(`/api/pools/${fw.id}/comments/${id}/restore`);
    await act(owner.del(`/api/pools/${fw.id}/comments/${id}`));
    const no = await restore(theo);
    expect(no.status).toBe(403);
    expect(no.text).toContain(
      'Only the person who wrote it, whoever deleted it and admins can restore it.',
    );
    // The author brings it back, as it was.
    p = await act(restore(mari));
    expect(p.comments).toMatchObject([{ id, body: 'Oak burns longer.', canDelete: true }]);
    // Restoring one that's back is fine.
    expect((await restore(theo)).status).toBe(200);
    // Deleted by the author: an admin can restore it too.
    await act(mari.del(`/api/pools/${fw.id}/comments/${id}`));
    expect((await act(restore(owner))).comments).toHaveLength(1);
    // After 30 days it's gone.
    await act(owner.del(`/api/pools/${fw.id}/comments/${id}`));
    t.clock.advance(30 * DAY);
    const gone = await restore(owner);
    expect(gone.status).toBe(404);
    expect(gone.text).toContain('That comment is gone.');
    expect((await mari.post(`/api/pools/${fw.id}/comments/nope/restore`)).status).toBe(404);
  });

  it('are erased 30 days after they’re deleted (D9)', async () => {
    const fw = await newPool(owner);
    await act(mari.post(`/api/pools/${fw.id}/comments`, { body: 'Call me at 555-0118' }));
    const p = await act(mari.post(`/api/pools/${fw.id}/comments`, { body: 'Oak burns longer.' }));
    const phone = p.comments.find((c) => c.body.startsWith('Call'))!.id;
    await act(mari.del(`/api/pools/${fw.id}/comments/${phone}`));
    const kept = () =>
      (
        t.db.prepare('SELECT body FROM pool_comments ORDER BY created_at, rowid').all() as {
          body: string;
        }[]
      ).map((r) => r.body);

    // Still in the trash an hour before.
    t.clock.advance(30 * DAY - HOUR);
    await t.s.jobs.runNow('maintenance');
    expect(kept()).toEqual(['Call me at 555-0118', 'Oak burns longer.']);
    t.clock.advance(HOUR);
    await t.s.jobs.runNow('maintenance');
    expect(kept()).toEqual(['Oak burns longer.']);
    expect((await mari.post(`/api/pools/${fw.id}/comments/${phone}/restore`)).status).toBe(404);
    expect((await pool(theo, fw.id)).comments.map((c) => c.body)).toEqual(['Oak burns longer.']);
  });
});

describe('guests', () => {
  it('share, pledge, pay and collect on their trip', async () => {
    const { client: jess, me } = await joinAsGuest(t, owner, g.trip.id);
    await going(t, g.trip.id, owner, mari, jess);
    const fw = await newPool(owner);
    expect(shares(fw)).toEqual({ Dustin: 3000, Marisol: 3000, Jess: 3000 });
    t.clock.advance(1000);
    const flag = await newPool(owner, { name: 'Camp flag', mode: 'pledge', goalCents: 5000 });
    await act(jess.put(`/api/pools/${flag.id}/pledge`, { cents: 2000 }));
    expect((await money(jess)).me.oweCents).toBe(5000);
    const sent = await paid(jess, { tripId: g.trip.id, to: g.id.owner, cents: 5000 });
    expect(sent.parts.map((x) => [x.poolName, x.cents])).toEqual([
      ['Firewood', 3000],
      ['Camp flag', 2000],
    ]);
    await act(jess.post(`/api/pools/${fw.id}/comments`, { body: 'Thanks!' }));

    // A guest who collects runs that pool, and only that one.
    const snacks = await newPool(mari, { name: 'Snacks', goalCents: 3000, collectorId: me.id });
    expect((await pool(jess, snacks.id)).can).toMatchObject({ manage: true, forgive: true });
    const p = await act(jess.post(`/api/pools/${snacks.id}/bought`, { finalCents: 2700 }));
    expect(shares(p)).toEqual({ Dustin: 900, Marisol: 900, Jess: 900 });
    expect((await jess.patch(`/api/pools/${fw.id}`, { name: 'Wood' })).status).toBe(403);
  });

  it('see nothing of other trips’ money', async () => {
    const { client: jess } = await joinAsGuest(t, owner, g.trip.id);
    const blue = await createTrip(owner, [g.id.owner], {
      name: 'Blue Hour',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    const bp = await newPool(owner, { name: 'Blue firewood', tripId: blue.id });
    expect((await money(jess)).trip.id).toBe(g.trip.id);
    const tries = [
      jess.get(`/api/pools/${bp.id}`),
      jess.get(`/api/money?trip=${blue.id}`),
      jess.get(`/api/money/history?trip=${blue.id}`),
      jess.get(`/api/money/history?pool=${bp.id}`),
      jess.get(`/api/money/owing?trip=${blue.id}&to=${g.id.owner}`),
      jess.post(`/api/pools/${bp.id}/comments`, { body: 'hi' }),
      jess.put(`/api/pools/${bp.id}/pledge`, { cents: 100 }),
      jess.post('/api/payments', { tripId: blue.id, to: g.id.owner, cents: 100 }),
      jess.post('/api/pools', { name: 'X', mode: 'even', goalCents: 100, tripId: blue.id }),
    ];
    for (const res of await Promise.all(tries)) expect(res.status).toBe(404);
  });

  it('hear live only about the money of their own trip', async () => {
    const { client: jess, me } = await joinAsGuest(t, owner, g.trip.id);
    await going(t, g.trip.id, owner, mari, jess);
    const blue = await createTrip(owner, [g.id.owner], {
      name: 'Blue Hour',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    const jessApp = await listen(t, jess);
    const mariApp = await listen(t, mari);
    const heard = (app: Listener) =>
      app.events.filter((e) => e.type === 'money-changed').map((e) => e.tripId);

    // Blue Hour's pools and RSVPs: Marisol's app refetches, Jess's never hears of the trip.
    const bp = await newPool(owner, { name: 'Blue firewood', tripId: blue.id });
    await mari.put(`/api/trips/${blue.id}/rsvp`, { status: 'going' });
    await act(mari.post(`/api/pools/${bp.id}/comments`, { body: 'Oak?' }));
    await settle();
    expect(heard(mariApp)).toEqual([blue.id, blue.id, blue.id]);
    expect(heard(jessApp)).toEqual([]);
    expect(JSON.stringify(jessApp.events)).not.toContain(blue.id);

    // Golden Hour's: both hear.
    await newPool(owner, { tripId: g.trip.id });
    await settle();
    expect(heard(mariApp)).toEqual([blue.id, blue.id, blue.id, g.trip.id]);
    expect(heard(jessApp)).toEqual([g.trip.id]);

    // Taken off the trip, Jess hears that her trips changed, not about its money.
    jessApp.events.length = 0;
    expect((await owner.del(`/api/trips/${g.trip.id}/guests/${me.id}`)).status).toBe(200);
    await settle();
    expect(jessApp.events).toEqual([{ type: 'trips-changed' }]);
    expect(heard(mariApp).at(-1)).toBe(g.trip.id);
    jessApp.close();
    mariApp.close();
  });

  it('stay on a trip they went on, and on one where they collect or have money (D7)', async () => {
    const { client: jess, me } = await joinAsGuest(t, owner, g.trip.id);
    await going(t, g.trip.id, owner, mari, theo, jess);
    const fw = await newPool(owner, { goalCents: 12_000 });
    const remove = () => owner.del(`/api/trips/${g.trip.id}/guests/${me.id}`);
    const settleFirst = 'Jess has money on this trip. Settle up first.';
    // A payment waiting for Got it, then confirmed.
    const p = await paid(jess, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    let res = await remove();
    expect(res.status).toBe(409);
    expect(res.text).toContain(settleFirst);
    await owner.post(`/api/payments/${p.id}/confirm`);
    res = await remove();
    expect(res.status).toBe(409);
    expect(res.text).toContain(settleFirst);
    // Collecting a pool, even one in the trash (it could be restored).
    const snacks = await newPool(mari, { name: 'Snacks', goalCents: 3000, collectorId: me.id });
    res = await remove();
    expect(res.status).toBe(409);
    expect(res.text).toContain('Jess collects Snacks on this trip. Hand off collecting first.');
    expect((await mari.del(`/api/pools/${snacks.id}`)).status).toBe(200);
    res = await remove();
    expect(res.status).toBe(409);
    expect(res.text).toContain(
      'Jess collects Snacks, which is in the trash. Restore it from the change history and hand off collecting first, or wait until it’s erased on Thu, Feb 4.',
    );
    // Once the trip has started, someone going stays on it.
    t.clock.t = at(2027, 1, 28);
    res = await remove();
    expect(res.status).toBe(409);
    expect(res.text).toContain(
      'Jess went on this trip, so stays on it. To end their access, remove them in Members.',
    );
    expect(shares(await pool(owner, fw.id))).toEqual({
      Dustin: 3000,
      Marisol: 3000,
      Theo: 3000,
      Jess: 3000,
    });
    expect((await jess.get(`/api/money?trip=${g.trip.id}`)).status).toBe(200);
  });

  it('who collect a pool in the trash can go once it’s handed off, or once it’s erased', async () => {
    const { me: jess } = await joinAsGuest(t, owner, g.trip.id);
    const { me: ray } = await joinAsGuest(t, owner, g.trip.id, RAY);
    const remove = (id: string) => owner.del(`/api/trips/${g.trip.id}/guests/${id}`);
    const snacks = await newPool(mari, { name: 'Snacks', goalCents: 3000, collectorId: jess.id });
    const ice = await newPool(mari, { name: 'Ice', goalCents: 3000, collectorId: ray.id });
    // Deleted on Tue, Jan 5: in the trash until Thu, Feb 4.
    for (const p of [snacks, ice]) expect((await mari.del(`/api/pools/${p.id}`)).status).toBe(200);
    for (const [id, name, pool] of [
      [jess.id, 'Jess', 'Snacks'],
      [ray.id, 'Ray', 'Ice'],
    ]) {
      const res = await remove(id!);
      expect(res.status).toBe(409);
      expect(res.text).toContain(
        `${name} collects ${pool}, which is in the trash. Restore it from the change history and hand off collecting first, or wait until it’s erased on Thu, Feb 4.`,
      );
    }
    // Restored and handed off (then deleted again, as the admin likes): Jess can go.
    await act(owner.post(`/api/pools/${snacks.id}/restore`));
    await act(owner.post(`/api/pools/${snacks.id}/collector`, { userId: g.id.mari }));
    expect((await owner.del(`/api/pools/${snacks.id}`)).status).toBe(200);
    expect((await remove(jess.id)).status).toBe(200);
    // Ice can't be restored once its 30 days are up, so Ray can go then.
    t.clock.t = at(2027, 2, 4, 9);
    expect((await remove(ray.id)).status).toBe(409);
    t.clock.t = at(2027, 2, 4, 11);
    expect((await owner.post(`/api/pools/${ice.id}/restore`)).status).toBe(404);
    expect((await remove(ray.id)).status).toBe(200);
    const setup = await owner.get<{ guests: { id: string }[] }>(`/api/trips/${g.trip.id}/setup`);
    expect(setup.body.guests).toEqual([]);
  });

  it('who only owe a share can be taken off an upcoming trip, out of the split', async () => {
    const { client: jess, me } = await joinAsGuest(t, owner, g.trip.id);
    await going(t, g.trip.id, owner, mari, theo, jess);
    const fw = await newPool(owner, { goalCents: 12_000 });
    expect((await owner.del(`/api/trips/${g.trip.id}/guests/${me.id}`)).status).toBe(200);
    const three = { Dustin: 4000, Marisol: 4000, Theo: 4000 };
    expect(shares(await pool(owner, fw.id))).toEqual(three);
    expect((await jess.get(`/api/money?trip=${g.trip.id}`)).status).toBe(404);
    // Someone who isn't a guest of the trip: nothing changes (Marisol's RSVP stays).
    expect((await owner.del(`/api/trips/${g.trip.id}/guests/${g.id.mari}`)).status).toBe(200);
    expect(shares(await pool(owner, fw.id))).toEqual(three);
  });

  it('who didn’t go lose the trip’s money once it ends', async () => {
    const { client: jess } = await joinAsGuest(t, owner, g.trip.id, JESS);
    await going(t, g.trip.id, owner, jess);
    const fw = await newPool(owner);
    await jess.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    t.clock.t = at(2027, 2, 2);
    expect((await jess.get('/api/money')).status).toBe(404);
    expect((await jess.get(`/api/pools/${fw.id}`)).status).toBe(404);
  });
});

describe('the Money tab', () => {
  it('lists the trip’s pools, newest first, with totals', async () => {
    await going(t, g.trip.id, owner, mari, theo);
    const fw = await newPool(owner, { payBy: '2027-01-22' });
    t.clock.advance(1000);
    const kr = await newPool(mari, {
      name: 'Kitchen run',
      mode: 'optin',
      goalCents: 6000,
      buyOn: '2027-01-21',
    });
    const m = await money(theo);
    expect(m.trip).toMatchObject({ id: g.trip.id, name: 'Golden Hour' });
    expect(m.pools.map((p) => p.name)).toEqual(['Kitchen run', 'Firewood']);
    expect(m.pools[1]).toMatchObject({
      id: fw.id,
      collector: { nickname: 'Dustin' },
      mine: { toPayCents: 3000 },
      toConfirmCount: 0,
      hasReceipt: false,
    });
    expect(m.totals).toEqual({
      poolCount: 2,
      totalCents: 15_000,
      paidCents: 3000,
      waitingCents: 0,
      settled: false,
    });
    expect(m.me).toMatchObject({
      oweCents: 3000,
      owe: [{ person: { nickname: 'Dustin' }, cents: 3000 }],
      owedCents: 0,
      toConfirm: [],
      sent: [],
    });
    // What's coming up: the buy date of a pool Theo could join, then his pay-by date.
    expect(m.me.comingUp).toEqual([
      {
        poolId: kr.id,
        poolName: 'Kitchen run',
        kind: 'buy',
        date: '2027-01-21',
        cents: 0,
        collector: expect.objectContaining({ nickname: 'Marisol' }),
        joined: false,
      },
      {
        poolId: fw.id,
        poolName: 'Firewood',
        kind: 'pay',
        date: '2027-01-22',
        cents: 3000,
        collector: expect.objectContaining({ nickname: 'Dustin' }),
        joined: true,
      },
    ]);
    expect(m).toMatchObject({ canCreate: true, canExport: false, elsewhere: [] });
    expect((await money(owner)).canExport).toBe(true);
    expect((await mari.get('/api/money?trip=nope')).status).toBe(404);
  });

  it('is for people signed in', async () => {
    expect((await new Client(t).get('/api/money')).status).toBe(401);
  });
});
