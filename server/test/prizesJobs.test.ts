import { afterEach, describe, expect, it } from 'vitest';
import { sendPrizeReminders } from '../src/prizes/jobs';
import {
  addCategory,
  nominate,
  ok,
  prizeAlerts,
  prizeGang,
  pt,
  setClock,
  vote,
  type PrizeGang,
} from './prizesKit';

// The prize-reminders job (hourly, on a fake clock): voting opens at 9 AM camp time on the
// first day (an alert to everyone going and a chat post), the closing day's 9 AM post with the
// turnout, and the post once voting has closed. Each once; a moved close time gets its own
// closing and closed posts; nothing at all for a trip with no categories.

let g: PrizeGang;
afterEach(async () => {
  await g?.t.close();
});

/** Prize posts in the chat, oldest first. */
function posts() {
  return (
    g.t.db
      .prepare(
        `SELECT data FROM messages WHERE kind = 'system' AND data LIKE '%"type":"prizes_%'
         ORDER BY seq`,
      )
      .all() as { data: string }[]
  ).map((r) => (JSON.parse(r.data) as { system: Record<string, unknown> }).system);
}

/** Runs the job at a moment (camp time, Pacific). */
function runAt(m: number, d: number, hour: number, minute = 0) {
  setClock(g.t, pt(m, d, hour, minute));
  sendPrizeReminders(g.t.s);
}

async function withCategories() {
  g = await prizeGang();
  const funny = await addCategory(g.owner, g.trip.id);
  await addCategory(g.owner, g.trip.id, { name: 'Camp Chef', emoji: '🌮' });
  return { funny };
}

describe('prize reminders', () => {
  it('opens at 9 AM on the first day, posts on the closing morning and once closed', async () => {
    const { funny } = await withCategories();
    runAt(1, 26, 10);
    runAt(1, 27, 8);
    expect(posts()).toEqual([]);
    expect(prizeAlerts(g.t, g.id.mari)).toEqual([]);

    runAt(1, 27, 9);
    expect(posts()).toEqual([
      {
        type: 'prizes_open',
        tripId: g.trip.id,
        year: 2027,
        categories: 2,
        closesLabel: 'Fri at 10 PM',
      },
    ]);
    for (const id of [g.id.owner, g.id.mari, g.jessId]) {
      expect(prizeAlerts(g.t, id, 'prize_voting_open')).toEqual([
        expect.objectContaining({
          title: 'The Desert Olympics are open',
          body: '2 categories · vote by Fri 10 PM',
          url: `/prizes?trip=${encodeURIComponent(g.trip.id)}`,
        }),
      ]);
    }
    // Theo isn't going.
    expect(prizeAlerts(g.t, g.id.theo)).toEqual([]);
    runAt(1, 27, 10);
    runAt(1, 28, 9);
    expect(posts()).toHaveLength(1);
    expect(prizeAlerts(g.t, g.id.mari, 'prize_voting_open')).toHaveLength(1);

    // Marisol votes: 1 of 3 going.
    const wind = await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    await ok(vote(g.mari, funny, { nomineeId: wind.id }));
    runAt(1, 29, 8);
    expect(posts()).toHaveLength(1);
    runAt(1, 29, 9, 5);
    expect(posts()[1]).toEqual({
      type: 'prizes_closing',
      tripId: g.trip.id,
      year: 2027,
      closesLabel: 'Fri at 10 PM',
      voted: 1,
      going: 3,
    });
    runAt(1, 29, 21, 59);
    expect(posts().map((p) => p.type)).toEqual(['prizes_open', 'prizes_closing']);
    runAt(1, 29, 22, 30);
    runAt(1, 29, 23, 30);
    expect(posts().map((p) => p.type)).toEqual(['prizes_open', 'prizes_closing', 'prizes_closed']);
    expect(posts()[2]).toEqual({ type: 'prizes_closed', tripId: g.trip.id, year: 2027 });
    // The chat says it as the app does.
    const body = g.t.db
      .prepare(`SELECT body FROM messages WHERE data LIKE '%prizes_closing%'`)
      .get() as { body: string };
    expect(body.body).toBe(
      'Voting for the Desert Olympics closes Fri at 10 PM — 1 of 3 have voted',
    );
  });

  it('gives a moved close time its own closing and closed posts', async () => {
    await withCategories();
    // Missed: the server was down through the closing morning.
    runAt(1, 29, 22, 30);
    expect(posts().map((p) => p.type)).toEqual(['prizes_closed']);
    // Reopened until Saturday 6 PM.
    await ok(g.owner.put(`/api/prizes/trips/${g.trip.id}/close`, { closesAt: pt(1, 30, 18) }));
    runAt(1, 29, 23, 30);
    runAt(1, 30, 9);
    runAt(1, 30, 10);
    // The opening post it never made catches up while voting is open again.
    expect(posts().map((p) => p.type)).toEqual(['prizes_closed', 'prizes_open', 'prizes_closing']);
    expect(posts()[2]).toMatchObject({ closesLabel: 'Sat at 6 PM' });
    runAt(1, 30, 18, 10);
    runAt(1, 30, 19, 10);
    expect(posts().map((p) => p.type)).toEqual([
      'prizes_closed',
      'prizes_open',
      'prizes_closing',
      'prizes_closed',
    ]);
  });

  it('skips the closing post when voting closes before 9 AM', async () => {
    await withCategories();
    await ok(g.owner.put(`/api/prizes/trips/${g.trip.id}/close`, { closesAt: pt(1, 30, 8) }));
    runAt(1, 27, 9);
    runAt(1, 29, 22, 30);
    runAt(1, 30, 7);
    runAt(1, 30, 8, 30);
    runAt(1, 30, 9, 30);
    expect(posts().map((p) => p.type)).toEqual(['prizes_open', 'prizes_closed']);
    expect(posts()[0]).toMatchObject({ closesLabel: 'Sat at 8 AM' });
  });

  it('leaves the closed post to the ceremony when it starts first', async () => {
    const { funny } = await withCategories();
    setClock(g.t, pt(1, 28, 10));
    await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    setClock(g.t, pt(1, 29, 22, 5));
    await ok(g.owner.post(`/api/prizes/trips/${g.trip.id}/ceremony/start`));
    runAt(1, 29, 22, 30);
    expect(posts().map((p) => p.type)).toEqual(['prizes_ceremony']);
  });

  it('stays quiet for a trip with no categories', async () => {
    g = await prizeGang();
    for (const [d, h] of [
      [27, 9],
      [28, 9],
      [29, 9],
      [29, 23],
      [30, 9],
    ] as const) {
      runAt(1, d, h);
    }
    expect(posts()).toEqual([]);
    for (const id of [g.id.owner, g.id.mari, g.jessId]) expect(prizeAlerts(g.t, id)).toEqual([]);
  });

  it('is registered as an hourly job', async () => {
    g = await prizeGang();
    const row = g.t.db.prepare("SELECT name FROM jobs WHERE name = 'prize-reminders'").get();
    expect(row).toBeTruthy();
  });
});
