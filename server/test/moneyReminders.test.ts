import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { todayIn, type AppNotification } from '@dg/shared';
import { Client, DAY, HOUR, MAC_CHROME, MIN, OWNER, addMember, type TestApp } from './helpers';
import {
  KAI,
  act,
  alerts,
  at,
  gang,
  going,
  joinAsGuest,
  newPool,
  paid,
  pay,
  settle,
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
const count = (sql: string) => (t.db.prepare(sql).get() as { n: number }).n;

describe('pay-by reminders', () => {
  it('go 2 days before and on the day to people who still owe', async () => {
    const fw = await newPool(owner, { payBy: '2027-01-20' });
    await runAt(at(2027, 1, 17, 9));
    expect(titles(g.id.mari, 'money_due')).toEqual([]);
    // A pool started less than a day before skips the 2-day reminder: its alert had the date.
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
    // The 2-day reminder also covers the day after (in case the server was off), but Ice skipped
    // it for good: it isn't sent a day late.
    await runAt(at(2027, 1, 19, 9));
    expect(titles(g.id.theo, 'money_due')).toEqual(['Firewood is due Wed, Jan 20']);
    expect(titles(g.id.mari, 'money_due')).toEqual(['Firewood is due Wed, Jan 20']);
    expect(titles(g.id.owner, 'money_due')).toEqual([]);

    // Mari sends hers: what's waiting for Got it counts. The day itself counts for Ice too.
    await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    await runAt(at(2027, 1, 20, 9));
    expect(titles(g.id.mari, 'money_due')).toEqual([
      'Firewood is due Wed, Jan 20',
      'Ice is due today',
    ]);
    expect(titles(g.id.theo, 'money_due')).toEqual([
      'Firewood is due Wed, Jan 20',
      'Firewood is due today',
    ]);
    expect(alerts(t, g.id.owner, 'money_due').map((a) => a.data)).toMatchObject([
      { title: 'Ice is due today', body: 'Pay your $20 to Theo.' },
    ]);
    await runAt(at(2027, 1, 21, 9));
    expect(alerts(t, g.id.theo, 'money_due')).toHaveLength(2);
  });

  it('go out in the daytime at camp, not just after midnight (D5)', async () => {
    await newPool(owner, { payBy: '2027-01-20' });
    // Camp's date turns at midnight, but nothing goes out before 9 AM or from 9 PM on.
    for (const hour of [0, 3, 8, 21, 23]) await runAt(at(2027, 1, 18, hour) + 30 * MIN);
    await runAt(at(2027, 1, 19, 8) + 59 * MIN);
    expect(titles(g.id.mari, 'money_due')).toEqual([]);
    // Nothing was marked sent at night, so it goes out in the morning (the 2-day reminder also
    // covers the day after).
    await runAt(at(2027, 1, 19, 9));
    expect(titles(g.id.mari, 'money_due')).toEqual(['Firewood is due Wed, Jan 20']);
    // Camp's own time zone counts: 5:30 AM in California is 8:30 in New York.
    t.db.prepare('UPDATE trips SET time_zone = ? WHERE id = ?').run('America/New_York', g.trip.id);
    await runAt(at(2027, 1, 20, 5) + 30 * MIN);
    expect(titles(g.id.mari, 'money_due')).toHaveLength(1);
    await runAt(at(2027, 1, 20, 6) + 30 * MIN);
    expect(titles(g.id.mari, 'money_due')).toEqual([
      'Firewood is due Wed, Jan 20',
      'Firewood is due today',
    ]);
  });

  it('follow a pay-by or buy date that moves (D13)', async () => {
    const fw = await newPool(owner, { payBy: '2027-01-20' });
    const flag = await newPool(owner, {
      name: 'Camp flag',
      mode: 'pledge',
      goalCents: 20_000,
      buyOn: '2027-01-20',
    });
    await runAt(at(2027, 1, 18, 9));
    expect(titles(g.id.mari, 'money_due')).toEqual(['Firewood is due Wed, Jan 20']);
    expect(titles(g.id.mari, 'money_last_call')).toEqual(['Camp flag buys Wed']);
    // Moved and moved back: a date already reminded about isn't again.
    t.clock.t = at(2027, 1, 18, 10);
    await act(owner.patch(`/api/pools/${fw.id}`, { payBy: '2027-01-27' }));
    await act(owner.patch(`/api/pools/${fw.id}`, { payBy: '2027-01-20' }));
    await runAt(at(2027, 1, 19, 9));
    expect(titles(g.id.mari, 'money_due')).toHaveLength(1);

    // Moved later once reminded: the new dates get their own reminders.
    t.clock.t = at(2027, 1, 19, 10);
    await act(owner.patch(`/api/pools/${fw.id}`, { payBy: '2027-01-26' }));
    await act(owner.patch(`/api/pools/${flag.id}`, { buyOn: '2027-01-25' }));
    for (const day of [20, 21, 22]) await runAt(at(2027, 1, day, 9));
    expect(titles(g.id.mari, 'money_due')).toHaveLength(1);
    expect(titles(g.id.mari, 'money_last_call')).toHaveLength(1);
    await runAt(at(2027, 1, 23, 9));
    expect(titles(g.id.mari, 'money_last_call')).toEqual([
      'Camp flag buys Wed',
      'Camp flag buys Mon',
    ]);
    await runAt(at(2027, 1, 24, 9));
    await runAt(at(2027, 1, 26, 9));
    // Moved again after the day itself: that date gets them too.
    t.clock.t = at(2027, 1, 26, 10);
    await act(owner.patch(`/api/pools/${fw.id}`, { payBy: '2027-01-28' }));
    await runAt(at(2027, 1, 27, 9));
    await runAt(at(2027, 1, 28, 9));
    expect(titles(g.id.mari, 'money_due')).toEqual([
      'Firewood is due Wed, Jan 20',
      'Firewood is due Tue, Jan 26',
      'Firewood is due today',
      'Firewood is due Thu, Jan 28',
      'Firewood is due today',
    ]);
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

  it('skip a pool started less than a day before, for good: its announcement had the date (D11)', async () => {
    t.clock.t = at(2027, 1, 20, 8);
    await newPool(owner, { name: 'Tarp', mode: 'pledge', goalCents: 5000, buyOn: '2027-01-22' });
    expect(alerts(t, g.id.mari, 'pool_created').map((a) => a.data.body)).toEqual([
      'Pledge any amount toward the $50 goal. Dustin collects. Buys Fri, Jan 22.',
    ]);
    // Not 24 hours after the announcement either, nor on the day.
    for (const day of [20, 21, 22]) await runAt(at(2027, 1, day, 9));
    expect(titles(g.id.mari, 'money_last_call')).toEqual([]);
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

  it('wait for a pool’s own pay-by date, even one after the trip', async () => {
    // Gas gets settled at home: due Mon, Feb 15, after the trip (Jan 27–30).
    await newPool(owner, { name: 'Gas', payBy: '2027-02-15' });
    const got: string[] = [];
    for (let day = at(2027, 1, 26, 10); day <= at(2027, 2, 22, 10); day += DAY) {
      const before = alerts(t, g.id.mari).length;
      await runAt(day);
      for (const a of alerts(t, g.id.mari).slice(before)) {
        got.push(`${todayIn('America/Los_Angeles', day)} ${String(a.data.title)}`);
      }
    }
    expect(got).toEqual([
      '2027-02-13 Gas is due Mon, Feb 15',
      '2027-02-15 Gas is due today',
      '2027-02-16 You still owe $30 for Golden Hour',
    ]);
  });

  it('skip a pool started less than a day ago, for good: its announcement stands in (D11)', async () => {
    // Started with its pay-by date already past: no "still owe" right after "New pool", nor the
    // next day. The weekly reminder comes a week on.
    t.clock.t = at(2027, 1, 10, 10);
    await newPool(owner, { name: 'Ice', goalCents: 6000, payBy: '2027-01-08' });
    for (const day of [10, 11, 16]) await runAt(at(2027, 1, day, 11));
    expect(titles(g.id.mari, 'money_debt')).toEqual([]);
    await runAt(at(2027, 1, 17, 11));
    expect(titles(g.id.mari, 'money_debt')).toEqual(['You still owe $20 for Golden Hour']);
    expect(titles(g.id.theo, 'money_debt')).toEqual(['You still owe $20 for Golden Hour']);
    await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 2000 });

    // Gas, added once the trip is over. For Marisol it's all she owes, so its announcement is
    // this week's reminder. Theo still owes for Ice: he's reminded of that, without Gas yet.
    t.clock.t = at(2027, 2, 2, 10);
    await newPool(owner, { name: 'Gas', bought: true });
    await runAt(at(2027, 2, 2, 11));
    expect(titles(g.id.mari, 'money_debt')).toHaveLength(1);
    expect(alerts(t, g.id.theo, 'money_debt').map((a) => a.data.body)).toEqual([
      'Dustin $20.',
      'Dustin $20.',
    ]);
    for (const day of [3, 4, 8]) await runAt(at(2027, 2, day, 11));
    expect(titles(g.id.mari, 'money_debt')).toHaveLength(1);
    expect(titles(g.id.theo, 'money_debt')).toHaveLength(2);
    await runAt(at(2027, 2, 9, 11));
    expect(titles(g.id.mari, 'money_debt')).toEqual([
      'You still owe $20 for Golden Hour',
      'You still owe $30 for Golden Hour',
    ]);
    expect(titles(g.id.theo, 'money_debt').at(-1)).toBe('You still owe $50 for Golden Hour');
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

  it('count the 3 days from when a payment last went back to waiting', async () => {
    const fw = await newPool(owner);
    const ice = await newPool(owner, { name: 'Ice', goalCents: 6000 });
    const start = t.clock.t;
    const part = (poolId: string, cents: number) => ({ parts: [{ poolId, cents }] });
    const trip = { tripId: g.trip.id, to: g.id.owner };
    const resent = await paid(mari, { ...trip, cents: 3000, ...part(fw.id, 3000) });
    const undone = await paid(theo, { ...trip, cents: 3000, ...part(fw.id, 3000) });
    const takenBack = await paid(mari, { ...trip, cents: 2000, ...part(ice.id, 2000) });
    await owner.post(`/api/payments/${undone.id}/confirm`);
    t.clock.t = start + DAY;
    await owner.post(`/api/payments/${resent.id}/dispute`);
    await owner.post(`/api/payments/${takenBack.id}/dispute`);
    await runAt(start + 3 * DAY);
    expect(titles(g.id.owner, 'money_confirm_nudge')).toEqual([]);

    // Day 5: "I did send it", an Undo of Got it and an Undo of "Didn't get it". None of them is
    // followed by a nudge straight away: Dustin just heard, or just did it himself.
    t.clock.t = start + 5 * DAY;
    await mari.post(`/api/payments/${resent.id}/resend`);
    await owner.post(`/api/payments/${undone.id}/undo`);
    await owner.post(`/api/payments/${takenBack.id}/undo`);
    await runAt(start + 5 * DAY + 30 * MIN);
    await runAt(start + 8 * DAY - MIN);
    expect(titles(g.id.owner, 'money_confirm_nudge')).toEqual([]);
    await runAt(start + 8 * DAY);
    expect(alerts(t, g.id.owner, 'money_confirm_nudge').map((a) => a.data)).toMatchObject([
      { title: '3 payments are waiting for your Got it', count: 3, cents: 8000 },
    ]);
  });

  it('aren’t put off when a deleted pool takes part of a payment', async () => {
    const fw = await newPool(owner);
    const ice = await newPool(owner, { name: 'Ice', goalCents: 6000 });
    const start = t.clock.t;
    const both = await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 5000 });
    expect(both.parts.map((x) => x.poolId).sort()).toEqual([fw.id, ice.id].sort());
    t.clock.t = start + 2 * DAY;
    expect((await owner.del(`/api/pools/${ice.id}`)).status).toBe(200);
    await runAt(start + 3 * DAY);
    expect(alerts(t, g.id.owner, 'money_confirm_nudge').map((a) => a.data)).toMatchObject([
      { title: 'Marisol’s $30 is waiting for your Got it', paymentIds: [both.id] },
    ]);
  });
});

describe('at night at camp', () => {
  it('nothing goes out or is marked sent: it waits for the morning (D5)', async () => {
    await newPool(owner, { payBy: '2027-01-20' });
    await newPool(owner, { name: 'Tarp', mode: 'pledge', goalCents: 5000, buyOn: '2027-01-22' });
    const p = await paid(theo, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    // From 9 PM on Jan 20 to 9 AM on Jan 21: Firewood's pay-by date passes, Tarp buys in 2 days
    // and Theo's payment has waited for Got it for over 2 weeks.
    const night = [
      at(2027, 1, 20, 21),
      at(2027, 1, 20, 23),
      at(2027, 1, 21, 0),
      at(2027, 1, 21, 4),
    ];
    for (const when of [...night, at(2027, 1, 21, 8) + 59 * MIN]) await runAt(when);
    expect(alerts(t, g.id.mari).filter((a) => a.type.startsWith('money_'))).toEqual([]);
    expect(titles(g.id.owner, 'money_confirm_nudge')).toEqual([]);
    expect(t.db.prepare('SELECT nudged_at FROM payments WHERE id = ?').get(p.id)).toEqual({
      nudged_at: null,
    });
    expect(count('SELECT count(*) AS n FROM money_reminders')).toBe(0);

    await runAt(at(2027, 1, 21, 9));
    expect(titles(g.id.mari, 'money_debt')).toEqual(['You still owe $30 for Golden Hour']);
    expect(titles(g.id.mari, 'money_last_call')).toEqual(['Tarp buys Fri']);
    expect(titles(g.id.owner, 'money_confirm_nudge')).toEqual([
      'Theo’s $30 is waiting for your Got it',
    ]);
  });
});

describe('“Didn’t get it” reminders', () => {
  const again = (userId: string) =>
    alerts(t, userId, 'money_disputed').filter((a) => a.data.again === true);

  it('go weekly to the payer until they answer, in the daytime at camp (D4, D5)', async () => {
    await newPool(owner, { payBy: '2027-01-20' });
    t.clock.t = at(2027, 1, 16, 10);
    const p = await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    await owner.post(`/api/payments/${p.id}/dispute`);
    await runAt(at(2027, 1, 22, 12));
    expect(again(g.id.mari)).toEqual([]);
    // A week on, but at night: it waits for the morning.
    await runAt(at(2027, 1, 23, 22));
    await runAt(at(2027, 1, 24, 8));
    expect(again(g.id.mari)).toEqual([]);
    await runAt(at(2027, 1, 24, 9));
    expect(alerts(t, g.id.mari, 'money_disputed').map((a) => a.data)).toMatchObject([
      { title: 'Dustin didn’t get your $30' },
      {
        title: 'Dustin still hasn’t got your $30',
        body: 'Check your payment app, then tell them it’s sent or cancel it.',
        url: `/money?trip=${g.trip.id}`,
        paymentId: p.id,
        cents: 3000,
        again: true,
      },
    ]);
    // Only the payer hears.
    expect(again(g.id.owner)).toEqual([]);
    await runAt(at(2027, 1, 30, 12));
    expect(again(g.id.mari)).toHaveLength(1);
    await runAt(at(2027, 1, 31, 9));
    expect(again(g.id.mari)).toHaveLength(2);

    // She cancels it: it's a debt again, with the usual reminders.
    t.clock.t = at(2027, 2, 1, 11);
    expect((await mari.del(`/api/payments/${p.id}`)).status).toBe(200);
    await runAt(at(2027, 2, 1, 12));
    expect(titles(g.id.mari, 'money_debt')).toEqual(['You still owe $30 for Golden Hour']);
    await runAt(at(2027, 2, 14, 12));
    expect(again(g.id.mari)).toHaveLength(2);
  });

  it('stop once the payer says it was sent', async () => {
    const phone = await subscribePush(mari);
    await newPool(owner);
    const p = await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    await owner.post(`/api/payments/${p.id}/dispute`);
    await runAt(t.clock.t + 7 * DAY);
    expect(again(g.id.mari)).toHaveLength(1);
    expect(t.pushes.filter((x) => x.endpoint === phone).map((x) => x.message.title)).toEqual([
      'New pool: Firewood',
      'Dustin didn’t get your $30',
      'Dustin still hasn’t got your $30',
    ]);
    await mari.post(`/api/payments/${p.id}/resend`);
    await runAt(t.clock.t + 7 * DAY);
    await runAt(t.clock.t + 7 * DAY);
    expect(again(g.id.mari)).toHaveLength(1);
  });
});

describe('a collector who can’t take payments anymore', () => {
  const told = (userId: string) => alerts(t, userId, 'money_collector').map((a) => a.data);

  it('isn’t who anyone is reminded to pay: whoever can hand off collecting hears instead', async () => {
    const kai = await addMember(t, owner, KAI);
    await going(t, g.trip.id, kai.client);
    // Kai collects Firewood (due Wed, Jan 20) and the Camp flag Marisol started (buys Fri, Jan 22).
    const fw = await newPool(owner, { collectorId: kai.me.id, payBy: '2027-01-20' });
    const flag = await newPool(mari, {
      name: 'Camp flag',
      mode: 'pledge',
      goalCents: 20_000,
      buyOn: '2027-01-22',
      collectorId: kai.me.id,
    });
    await act(theo.put(`/api/pools/${flag.id}/pledge`, { cents: 5000 }));
    // He's removed from the group before the trip: Firewood is $30 each for the other three, and
    // paying him is refused.
    t.clock.t = at(2027, 1, 10);
    expect((await owner.post(`/api/admin/members/${kai.me.id}/remove`)).status).toBe(200);
    expect((await pay(mari, { tripId: g.trip.id, to: kai.me.id, cents: 3000 })).status).toBe(409);

    // So nobody is reminded to pay him: not 2 days before, on the day, at the last call or after.
    for (const day of [10, 18, 19, 20]) await runAt(at(2027, 1, day, 11));
    for (const id of [g.id.owner, g.id.mari, g.id.theo]) {
      const todo = ['money_due', 'money_last_call', 'money_debt'];
      expect(alerts(t, id).filter((a) => todo.includes(a.type))).toEqual([]);
    }
    // Whoever can hand off collecting hears, once per pool: Dustin organizes the trip (and started
    // Firewood), Marisol started the flag.
    expect(told(g.id.owner)).toMatchObject([
      {
        title: 'Kai can’t take payments for Camp flag anymore',
        body: 'Kai can’t see this trip anymore. Hand off collecting so people can settle up.',
        url: `/money/pools/${flag.id}`,
        poolId: flag.id,
        collector: 'Kai',
        reason: 'collector_away',
      },
      {
        title: 'Kai can’t take payments for Firewood anymore',
        url: `/money/pools/${fw.id}`,
        poolId: fw.id,
      },
    ]);
    expect(told(g.id.mari).map((a) => a.title)).toEqual([
      'Kai can’t take payments for Camp flag anymore',
    ]);
    expect(told(g.id.theo)).toEqual([]);

    // Dustin takes over Firewood on the day it's due, and Marisol the flag: the reminders pick up
    // from there, to pay whoever collects now.
    t.clock.t = at(2027, 1, 20, 12);
    await act(owner.post(`/api/pools/${fw.id}/collector`, { userId: g.id.owner }));
    await act(mari.post(`/api/pools/${flag.id}/collector`, { userId: g.id.mari }));
    await runAt(at(2027, 1, 20, 13));
    expect(alerts(t, g.id.mari, 'money_due').map((a) => a.data)).toMatchObject([
      { title: 'Firewood is due today', body: 'Pay your $30 to Dustin.', poolId: fw.id },
    ]);
    expect(titles(g.id.theo, 'money_due')).toEqual(['Firewood is due today']);
    expect(titles(g.id.owner, 'money_last_call')).toEqual(['Camp flag buys Fri']);
    await runAt(at(2027, 1, 21, 9));
    expect(alerts(t, g.id.theo, 'money_debt').map((a) => a.data)).toMatchObject([
      { title: 'You still owe $30 for Golden Hour', body: 'Dustin $30.' },
    ]);
    expect(told(g.id.owner)).toHaveLength(2);
    expect(told(g.id.mari)).toHaveLength(1);
  });

  it('is told again if they lose access again after being restored', async () => {
    const kai = await addMember(t, owner, KAI);
    await going(t, g.trip.id, kai.client);
    const fw = await newPool(owner, { collectorId: kai.me.id, payBy: '2027-01-20' });
    t.clock.t = at(2027, 1, 10);
    expect((await owner.post(`/api/admin/members/${kai.me.id}/remove`)).status).toBe(200);
    await runAt(at(2027, 1, 10, 11));
    t.clock.t = at(2027, 1, 11, 10);
    expect((await owner.post(`/api/admin/members/${kai.me.id}/restore`)).status).toBe(200);
    await runAt(at(2027, 1, 11, 11));
    expect(told(g.id.owner)).toHaveLength(1);
    t.clock.t = at(2027, 1, 12, 10);
    expect((await owner.post(`/api/admin/members/${kai.me.id}/remove`)).status).toBe(200);
    await runAt(at(2027, 1, 12, 11));
    await runAt(at(2027, 1, 12, 12));
    expect(told(g.id.owner)).toMatchObject([{ poolId: fw.id }, { poolId: fw.id }]);
  });

  it('is told to the admins when nobody else who could hand it off can open the trip', async () => {
    const kai = await addMember(t, owner, KAI);
    // Kai organizes Golden Hour on his own, and started Firewood, which he collects.
    const org = await owner.patch(`/api/trips/${g.trip.id}`, { organizerIds: [kai.me.id] });
    expect(org.status).toBe(200);
    const fw = await newPool(kai.client, { payBy: '2027-01-20' });
    t.clock.t = at(2027, 1, 10);
    expect((await owner.post(`/api/admin/members/${kai.me.id}/remove`)).status).toBe(200);
    await runAt(at(2027, 1, 10, 11));
    // Dustin is an admin.
    expect(told(g.id.owner)).toMatchObject([
      { title: 'Kai can’t take payments for Firewood anymore', poolId: fw.id },
    ]);
    expect(told(g.id.mari)).toEqual([]);
    expect(told(g.id.theo)).toEqual([]);
  });

  it('leaves payments sent to them to their payers, reminded weekly to cancel them (D5)', async () => {
    const kai = await addMember(t, owner, KAI);
    // Kai collects Firewood without going: $30 each for Dustin, Marisol and Theo.
    await newPool(owner, { collectorId: kai.me.id });
    t.clock.t = at(2027, 1, 8);
    const fromMari = await paid(mari, { tripId: g.trip.id, to: kai.me.id, cents: 3000 });
    const fromTheo = await paid(theo, { tripId: g.trip.id, to: kai.me.id, cents: 3000 });
    expect((await kai.client.post(`/api/payments/${fromTheo.id}/dispute`)).status).toBe(200);
    // Then he's removed from the group, so nobody can tap Got it on them.
    t.clock.t = at(2027, 1, 10, 20);
    expect((await owner.post(`/api/admin/members/${kai.me.id}/remove`)).status).toBe(200);
    const stuck = (userId: string) =>
      alerts(t, userId, 'money_disputed')
        .filter((a) => a.data.reason === 'no_access')
        .map((a) => a.data);
    // Not at night at camp: the first run in the daytime.
    await runAt(at(2027, 1, 10, 22));
    await runAt(at(2027, 1, 11, 8) + 59 * MIN);
    expect(stuck(g.id.mari)).toEqual([]);
    await runAt(at(2027, 1, 11, 9));
    expect(stuck(g.id.mari)).toMatchObject([
      {
        title: 'Kai can’t tap Got it on your $30',
        body: 'Kai can’t see this trip anymore. Cancel it in Money, then pay whoever collects now.',
        url: `/money?trip=${g.trip.id}`,
        paymentId: fromMari.id,
        cents: 3000,
      },
    ]);
    // Theo's, marked "Didn't get it", gets the same, and not "still hasn't got your $30" a week
    // after it was marked: "I did send it" couldn't help.
    await runAt(at(2027, 1, 15, 12));
    await runAt(at(2027, 1, 17, 20));
    expect(alerts(t, g.id.theo, 'money_disputed').map((a) => a.data.title)).toEqual([
      'Kai didn’t get your $30',
      'Kai can’t tap Got it on your $30',
    ]);
    expect(stuck(g.id.mari)).toHaveLength(1);
    // Weekly, until it's cancelled. Only the payers hear.
    await runAt(at(2027, 1, 18, 9));
    expect(stuck(g.id.mari)).toHaveLength(2);
    expect(stuck(g.id.theo)).toMatchObject([
      { paymentId: fromTheo.id },
      { paymentId: fromTheo.id },
    ]);
    expect(alerts(t, g.id.owner, 'money_disputed')).toEqual([]);
    t.clock.t = at(2027, 1, 18, 10);
    expect((await mari.del(`/api/payments/${fromMari.id}`)).status).toBe(200);
    await runAt(at(2027, 1, 25, 9));
    expect(stuck(g.id.mari)).toHaveLength(2);
    expect(stuck(g.id.theo)).toHaveLength(3);
  });
});

describe('money alerts', () => {
  it('don’t push account alerts out of their list (?kind=account)', async () => {
    t.clock.advance(2 * HOUR);
    const laptop = new Client(t, { userAgent: MAC_CHROME });
    expect((await laptop.signInWithPassword(OWNER.username)).status).toBe(200);
    for (let i = 0; i < 60; i++) {
      t.clock.advance(MIN);
      t.s.notifier.notify(g.id.owner, 'money_paid', { title: `Payment ${i}` }, undefined, {
        category: 'money',
      });
    }
    type List = { notifications: AppNotification[] };
    const all = (await owner.get<List>('/api/notifications')).body.notifications;
    expect(all).toHaveLength(50);
    expect(all.some((n) => n.type === 'new_device')).toBe(false);
    const account = (await owner.get<List>('/api/notifications?kind=account')).body;
    expect(account.notifications).toMatchObject([{ type: 'new_device', readAt: null }]);
    // Marking them read leaves the rest alone.
    const read = await owner.post<List>('/api/notifications/read?kind=account', {});
    expect(read.body.notifications).toMatchObject([{ type: 'new_device', readAt: t.clock.now() }]);
    const after = (await owner.get<List>('/api/notifications')).body.notifications;
    expect(after.every((n) => n.readAt === null)).toBe(true);
    expect((await owner.get('/api/notifications?kind=nope')).status).toBe(400);
  });

  it('have their own list too (?kind=money), so other alerts can’t push them out', async () => {
    t.s.notifier.notify(g.id.owner, 'money_due', { title: 'Firewood is due today' }, undefined, {
      category: 'money',
    });
    for (let i = 0; i < 60; i++) {
      t.clock.advance(MIN);
      t.s.notifier.notify(g.id.owner, 'trip_changed', { name: 'Golden Hour' });
    }
    type List = { notifications: AppNotification[] };
    const all = (await owner.get<List>('/api/notifications')).body.notifications;
    expect(all.some((n) => n.type === 'money_due')).toBe(false);
    const money = (await owner.get<List>('/api/notifications?kind=money')).body.notifications;
    expect(money).toMatchObject([{ type: 'money_due', readAt: null }]);
    // Marking them read leaves the rest alone.
    const read = await owner.post<List>('/api/notifications/read?kind=money', {});
    expect(read.body.notifications).toMatchObject([{ type: 'money_due', readAt: t.clock.now() }]);
    const after = (await owner.get<List>('/api/notifications')).body.notifications;
    expect(after.every((n) => n.readAt === null)).toBe(true);
  });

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

  it('show only who they’re from on a lock screen set to names only (D12)', async () => {
    const phone = await subscribePush(mari);
    expect((await mari.patch('/api/me', { lockScreenPreview: 'name' })).status).toBe(200);
    const fw = await newPool(owner, { payBy: '2027-01-20' });
    const ice = await newPool(theo, { name: 'Ice', goalCents: 6000, payBy: '2027-01-20' });
    const p = await paid(mari, { tripId: g.trip.id, to: g.id.owner, cents: 3000 });
    await owner.post(`/api/payments/${p.id}/dispute`);
    await runAt(at(2027, 1, 18, 10));
    await settle();
    const shown = (title: string, url: string) => ({
      title,
      body: 'New notification',
      url,
      tag: expect.any(String),
    });
    const tab = `/money?trip=${g.trip.id}`;
    expect(t.pushes.filter((x) => x.endpoint === phone).map((x) => x.message)).toEqual([
      shown('Dustin', `/money/pools/${fw.id}`),
      shown('Theo', `/money/pools/${ice.id}`),
      // "Dustin didn't get your $30": private, and an amount.
      shown('Dustin', tab),
      // "Ice is due Wed, Jan 20": reminders are from Money.
      shown('Money', `/money/pools/${ice.id}`),
      // "Dustin still hasn't got your $30".
      shown('Dustin', tab),
    ]);
    // The app shows them in full.
    expect(titles(g.id.mari, 'money_disputed')).toEqual([
      'Dustin didn’t get your $30',
      'Dustin still hasn’t got your $30',
    ]);
    expect(titles(g.id.mari, 'money_due')).toEqual(['Ice is due Wed, Jan 20']);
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
