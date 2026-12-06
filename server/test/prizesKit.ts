import { expect } from 'vitest';
import type { PrizeCategoryView, PrizesView, PrizeNominee, Trip } from '@dg/shared';
import { gang as chatGang, ok, say } from './chatKit';
import type { Client, TestApp } from './helpers';
import { guest, readyItem } from './mediaKit';
import { createTrip, going, joinAsGuest, KAI, type Gang } from './moneyKit';

// Shared setup for the Prizes tests: the Chat gang (Dustin the owner, an admin and Golden Hour's
// organizer; Marisol and Theo; Golden Hour, Wed, Jan 27 – Sat, Jan 30, 2027, the current trip),
// with an empty chat and the clock on Tue, Jan 5, 10 AM Pacific. Dustin and Marisol are going,
// Jess is a guest who's going, and Theo is a member who isn't. Voting opens at midnight Pacific
// on Jan 27 and closes at 10 PM on Fri, Jan 29 (the night before the trip ends).

export { ok, say };

export interface PrizeGang extends Gang {
  jess: Client;
  jessId: string;
}

/** A moment in California in winter (UTC−8). */
export const pt = (m: number, d: number, hour = 10, minute = 0, y = 2027) =>
  Date.UTC(y, m - 1, d, hour + 8, minute);

export const OPENS = pt(1, 27, 0);
export const CLOSES = pt(1, 29, 22);

export async function prizeGang(): Promise<PrizeGang> {
  const g = await chatGang();
  await going(g.t, g.trip.id, g.owner, g.mari);
  const j = await guest(g);
  const res = await g.theo.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'not_going' });
  expect(res.status).toBe(200);
  return { ...g, jess: j.client, jessId: j.id };
}

/** Moves the fake clock to a moment. */
export function setClock(t: TestApp, ms: number): void {
  t.clock.t = ms;
}

/** Thu, Jan 28, 10 AM: voting is open. */
export const openVoting = (g: Gang) => setClock(g.t, pt(1, 28, 10));

export const view = (c: Client, tripId?: string) =>
  ok(c.get<PrizesView>(`/api/prizes${tripId ? `?trip=${tripId}` : ''}`));

export const category = (c: Client, id: string) =>
  ok(c.get<PrizeCategoryView>(`/api/prizes/categories/${id}`));

/** Adds a category (Dustin, before voting opens); returns its id. */
export async function addCategory(
  c: Client,
  tripId: string,
  body: Record<string, unknown> = {},
): Promise<string> {
  const v = await ok(
    c.post<PrizesView>('/api/prizes/categories', {
      tripId,
      name: 'Funniest',
      emoji: '😂',
      ...body,
    }),
  );
  return v.categories.at(-1)!.id;
}

/** Adds a nominee (has to work); returns it. */
export async function nominate(
  c: Client,
  categoryId: string,
  body: Record<string, unknown>,
): Promise<PrizeNominee> {
  const v = await ok(
    c.post<PrizeCategoryView>(`/api/prizes/categories/${categoryId}/nominees`, body),
    201,
  );
  const n = v.nominees.at(-1)!;
  return n;
}

export const vote = (c: Client, categoryId: string, body: Record<string, unknown>) =>
  c.put<PrizeCategoryView>(`/api/prizes/categories/${categoryId}/vote`, body);

/** Marks a trip's results revealed (the ceremony's own code and tests live in prizesCeremony). */
export function reveal(t: TestApp, tripId: string, hostId: string, at = t.clock.now()): void {
  t.db
    .prepare(
      `INSERT INTO prize_ceremonies (trip_id, status, host_id, started_at, finished_at, revealed_all)
       VALUES (?, 'done', ?, ?, ?, 1)
       ON CONFLICT (trip_id) DO UPDATE SET status = 'done', finished_at = excluded.finished_at`,
    )
    .run(tripId, hostId, at, at);
}

/** Starts a ceremony (live, nothing revealed yet). */
export function goLive(t: TestApp, tripId: string, hostId: string): void {
  t.db
    .prepare(
      `INSERT INTO prize_ceremonies (trip_id, status, host_id, started_at) VALUES (?, 'live', ?, ?)`,
    )
    .run(tripId, hostId, t.clock.now());
}

/** A ready photo uploaded by someone to a trip's Media. */
export const photo = (t: TestApp, c: Client, tripId: string, caption = '') =>
  readyItem(t, c, tripId, caption ? { caption } : {});

/** Kai: a guest on another trip (the 2028 one), who can't see Golden Hour. */
export async function otherGuest(g: Gang): Promise<{ client: Client; id: string; trip: Trip }> {
  const trip = await createTrip(g.owner, [g.id.owner], {
    name: 'Starfall',
    startDate: '2028-01-26',
    endDate: '2028-01-29',
  });
  const { client, me } = await joinAsGuest(g.t, g.owner, trip.id, KAI);
  return { client, id: me.id, trip };
}

/** Prize alerts someone has, newest first. */
export function prizeAlerts(t: TestApp, userId: string, type?: string) {
  return (
    t.db
      .prepare(
        `SELECT type, data FROM notifications WHERE user_id = ? AND type LIKE 'prize%'
         ${type ? 'AND type = ?' : ''} ORDER BY created_at DESC, rowid DESC`,
      )
      .all(userId, ...(type ? [type] : [])) as { type: string; data: string }[]
  ).map((r) => ({ type: r.type, ...(JSON.parse(r.data) as Record<string, unknown>) }));
}

/**
 * Best Quote, voted and closed: Marisol's line (written Thu, Jan 28, 10 AM) nominated by Dustin
 * and voted for, and Tumbleweed with that line as message evidence. Jess RSVP'd going an hour
 * after the line, so it's outside her window: she can't see it, and neither can a room she's in.
 */
export async function quoteBeforeGuest(g: PrizeGang) {
  const quote = await addCategory(g.owner, g.trip.id, { name: 'Best Quote', emoji: '💬' });
  openVoting(g);
  const text = 'Nobody touches the hot sauce';
  const line = await say(g.mari, text);
  g.t.db
    .prepare('UPDATE rsvps SET going_at = ? WHERE trip_id = ? AND user_id = ?')
    .run(g.t.clock.now() + 60 * 60 * 1000, g.trip.id, g.jessId);
  const n = await nominate(g.owner, quote, { kind: 'message', messageId: line.id });
  const wind = await nominate(g.owner, quote, { kind: 'writein', name: 'Tumbleweed' });
  await ok(
    g.owner.post(`/api/prizes/nominees/${wind.id}/evidence`, { messageIds: [line.id] }),
    201,
  );
  await ok(vote(g.owner, quote, { nomineeId: n.id }));
  setClock(g.t, CLOSES + 60_000);
  return { quote, line, text, n, wind };
}
