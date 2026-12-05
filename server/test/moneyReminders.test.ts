import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAY, MIN, type Client, type TestApp } from './helpers';
import {
  act,
  alerts,
  at,
  gang,
  going,
  joinAsGuest,
  newPool,
  paid,
  subscribePush,
  type Gang,
} from './moneyKit';

// The hourly money-reminders job (requirements §6 and §12), with the test's clock. Pools here
// are started on Tue, Jan 5; Golden Hour runs Wed, Jan 27 – Sat, Jan 30.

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

const run = () => t.s.jobs.runNow('money-reminders');
/** Runs the job at a moment (twice, to show nothing is sent twice). */
async function runAt(when: number) {
  t.clock.t = when;
  await run();
  await run();
}
const titles = (userId: string, type: string) => alerts(t, userId, type).map((a) => a.data.title);

describe('pay-by reminders', () => {
  it('go 2 days before and on the day to people who still owe', async () => {
    const fw = await newPool(owner, { payBy: '2027-01-20' });
    await runAt(at(2027, 1, 17, 9));
    expect(titles(g.id.mari, 'money_due')).toEqual([]);
    // A pool started the day before isn't reminded about yet: its alert had the date.
    t.clock.t = at(2027, 1, 18, 8);
    await newPool(theo, { name: 'Ice', goalCents: 6000, payBy: '2027-01-20' });

    await runAt(at(2027, 1, 18, 9));
    expect(alerts(t, g.id.mari, 'money_due').map((a) => a.data)).toMatchObject([
      {
        title: 'Firewood is due Wed, Jan 20',
        body: 'Pay your $30 to Dustin.',
        url: `/money/pools/${fw.id}`,
        poolId: fw.id,
        cents: 3000,
      },
    ]);
    // The collector doesn't owe themselves.
    expect(titles(g.id.owner, 'money_due')).toEqual([]);
    // A day later, Ice is old enough; the 2-day reminder also covers the day after.
    await runAt(at(2027, 1, 19, 9));
    expect(titles(g.id.theo, 'money_due')).toEqual(['Firewood is due Wed, Jan 20']);
    expect(titles(g.id.mari, 'money_due')).toEqual([
      'Firewood is due Wed, Jan 20',
      'Ice is due Wed, Jan 20',
    ]);

    // Mari sends hers: what's waiting for Got it counts.
    await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    await runAt(at(2027, 1, 20, 7));
    expect(titles(g.id.mari, 'money_due')).toEqual([
      'Firewood is due Wed, Jan 20',
      'Ice is due Wed, Jan 20',
      'Ice is due today',
    ]);
    expect(titles(g.id.theo, 'money_due')).toEqual([
      'Firewood is due Wed, Jan 20',
      'Firewood is due today',
    ]);
    expect(alerts(t, g.id.owner, 'money_due').map((a) => a.data)).toMatchObject([
      { title: 'Ice is due Wed, Jan 20', body: 'Pay your $20 to Theo.' },
      { title: 'Ice is due today', body: 'Pay your $20 to Theo.' },
    ]);
    await runAt(at(2027, 1, 21, 9));
    expect(alerts(t, g.id.theo, 'money_due')).toHaveLength(2);
  });
});

describe('last calls', () => {
  it('go before a pledge or opt-in pool buys, to people going who haven’t joined', async () => {
    const flag = await newPool(owner, {
      name: 'Camp flag',
      mode: 'pledge',
      goalCents: 20_000,
      buyOn: '2027-01-22',
    });
    await newPool(mari, {
      name: 'Kitchen run',
      mode: 'optin',
      goalCents: 6000,
      buyOn: '2027-01-22',
    });
    await newPool(owner, { name: 'Tarp', mode: 'pledge', goalCents: 5000, buyOn: '2027-01-19' });
    await newPool(owner, { name: 'Ice', goalCents: 3000 });
    await act(theo.put(`/api/pools/${flag.id}/pledge`, { cents: 5000 }));

    await runAt(at(2027, 1, 19, 9));
    // Tarp buys today; the others are 3 days off.
    expect(alerts(t, g.id.mari, 'money_last_call').map((a) => a.data)).toMatchObject([
      { title: 'Tarp buys today', body: 'Pledge now if you want in.' },
    ]);
    expect(titles(g.id.theo, 'money_last_call')).toEqual(['Tarp buys today']);
    // Dustin collects it.
    expect(titles(g.id.owner, 'money_last_call')).toEqual([]);

    await runAt(at(2027, 1, 20, 9));
    expect(alerts(t, g.id.mari, 'money_last_call').map((a) => a.data)).toMatchObject([
      {},
      { title: 'Camp flag buys Fri', body: 'Pledge by then if you want in.' },
    ]);
    // Theo pledged on the flag already.
    expect(alerts(t, g.id.theo, 'money_last_call').map((a) => a.data)).toMatchObject([
      {},
      { title: 'Kitchen run buys Fri', body: 'Tap I’m in by then to share it.' },
    ]);
    expect(titles(g.id.owner, 'money_last_call')).toEqual(['Kitchen run buys Fri']);
    await runAt(at(2027, 1, 22, 9));
    expect(alerts(t, g.id.mari, 'money_last_call')).toHaveLength(2);
  });

  it('skip pools already bought, and people not going', async () => {
    await newPool(owner, {
      name: 'Camp flag',
      mode: 'pledge',
      goalCents: 20_000,
      buyOn: '2027-01-22',
    });
    await theo.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
    const kr = await newPool(owner, {
      name: 'Kitchen run',
      mode: 'optin',
      goalCents: 6000,
      buyOn: '2027-01-22',
    });
    await act(owner.post(`/api/pools/${kr.id}/bought`, { finalCents: 6000 }));
    await runAt(at(2027, 1, 20, 9));
    expect(titles(g.id.mari, 'money_last_call')).toEqual(['Camp flag buys Fri']);
    expect(titles(g.id.theo, 'money_last_call')).toEqual([]);
  });
});

describe('debt reminders', () => {
  it('go weekly once the pay-by date passes (or the trip ends), until it’s paid', async () => {
    await newPool(owner, { payBy: '2027-01-20' });
    // No pay-by date: not until the trip is over.
    await newPool(theo, { name: 'Tarp', goalCents: 3000 });
    await runAt(at(2027, 1, 20, 12));
    expect(titles(g.id.mari, 'money_debt')).toEqual([]);
    await runAt(at(2027, 1, 21, 9));
    expect(alerts(t, g.id.mari, 'money_debt').map((a) => a.data)).toMatchObject([
      {
        title: 'You still owe $30 for Golden Hour',
        body: 'Dustin $30.',
        url: `/money?trip=${g.trip.id}`,
        cents: 3000,
      },
    ]);
    await runAt(at(2027, 1, 27, 9));
    expect(alerts(t, g.id.mari, 'money_debt')).toHaveLength(1);
    await runAt(at(2027, 1, 28, 9));
    expect(alerts(t, g.id.mari, 'money_debt')).toHaveLength(2);

    // After the trip, every pool counts.
    await runAt(at(2027, 2, 4, 9));
    expect(alerts(t, g.id.mari, 'money_debt')[2]!.data).toMatchObject({
      title: 'You still owe $40 for Golden Hour',
      body: 'Dustin $30 · Theo $10.',
    });
    // Theo collects Tarp, so only owes Dustin; Dustin owes Theo for Tarp now.
    expect(alerts(t, g.id.theo, 'money_debt').at(-1)!.data).toMatchObject({ body: 'Dustin $30.' });
    expect(alerts(t, g.id.owner, 'money_debt').map((a) => a.data.body)).toEqual(['Theo $10.']);

    // Once it's sent, it stops.
    await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    await paid(mari, { tripId: g.trip.id, to: g.id.theo, cents: 1000 });
    await runAt(at(2027, 2, 11, 9));
    expect(alerts(t, g.id.mari, 'money_debt')).toHaveLength(3);
    expect(alerts(t, g.id.theo, 'money_debt')).toHaveLength(4);
  });

  it('stop for people who leave the group', async () => {
    await newPool(owner, { payBy: '2027-01-20' });
    await owner.post(`/api/admin/members/${g.id.mari}/remove`);
    await runAt(at(2027, 1, 21, 9));
    expect(alerts(t, g.id.mari, 'money_debt')).toEqual([]);
    expect(alerts(t, g.id.theo, 'money_debt')).toHaveLength(1);
  });
});

describe('Got it nudges', () => {
  it('go once per payment after 3 days waiting', async () => {
    await newPool(owner);
    await newPool(theo, { name: 'Ice', goalCents: 6000 });
    await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    await paid(theo, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    const start = t.clock.t;
    await runAt(start + 3 * DAY - MIN);
    expect(titles(g.id.owner, 'money_confirm_nudge')).toEqual([]);
    await runAt(start + 3 * DAY);
    expect(alerts(t, g.id.owner, 'money_confirm_nudge').map((a) => a.data)).toMatchObject([
      {
        title: '2 payments are waiting for your Got it',
        body: 'From Marisol, Theo. Tap Got it once each arrives.',
        url: `/money?trip=${g.trip.id}`,
        count: 2,
        cents: 6000,
      },
    ]);

    const ice = await paid(mari, { tripId: g.trip.id, to: g.id.theo, cents: 2000 });
    await runAt(t.clock.t + 3 * DAY);
    expect(alerts(t, g.id.theo, 'money_confirm_nudge').map((a) => a.data)).toMatchObject([
      {
        title: 'Marisol’s $20 is waiting for your Got it',
        body: 'Tap Got it once it arrives, or Didn’t get it so they can check.',
        paymentIds: [ice.id],
      },
    ]);
    await runAt(t.clock.t + 10 * DAY);
    expect(alerts(t, g.id.owner, 'money_confirm_nudge')).toHaveLength(1);
    expect(alerts(t, g.id.theo, 'money_confirm_nudge')).toHaveLength(1);
  });
});

describe('money alerts', () => {
  it('reach phones unless Money is muted', async () => {
    const mariPhone = await subscribePush(mari);
    const theoPhone = await subscribePush(theo);
    await mari.patch('/api/me', { notify: { money: false } });
    await newPool(owner, { payBy: '2027-01-20' });
    await runAt(at(2027, 1, 18, 9));
    // Both see them in the app; only Theo's phone buzzes.
    expect(titles(g.id.mari, 'pool_created')).toEqual(['New pool: Firewood']);
    expect(titles(g.id.mari, 'money_due')).toEqual(['Firewood is due Wed, Jan 20']);
    expect(t.pushes.filter((p) => p.endpoint === mariPhone)).toEqual([]);
    expect(t.pushes.filter((p) => p.endpoint === theoPhone).map((p) => p.message)).toMatchObject([
      { title: 'New pool: Firewood', url: expect.stringMatching(/^\/money\/pools\//) },
      { title: 'Firewood is due Wed, Jan 20', body: 'Pay your $30 to Dustin.' },
    ]);
  });

  it('reach guests on their trip', async () => {
    const { client: jess, me } = await joinAsGuest(t, owner, g.trip.id);
    await going(t, g.trip.id, jess);
    await newPool(owner, { payBy: '2027-01-20' });
    await runAt(at(2027, 1, 18, 9));
    expect(alerts(t, me.id, 'money_due').map((a) => a.data)).toMatchObject([
      { body: 'Pay your $22.50 to Dustin.' },
    ]);
  });
});
