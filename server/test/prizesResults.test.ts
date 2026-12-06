import { afterEach, describe, expect, it } from 'vitest';
import type { ChatState, HallOfFame, HomeData, PersonProfile, SearchResults } from '@dg/shared';
import { connect } from './chatKit';
import { createTrip, going } from './moneyKit';
import {
  CLOSES,
  addCategory,
  category,
  goLive,
  nominate,
  ok,
  openVoting,
  otherGuest,
  prizeGang,
  pt,
  reveal,
  say,
  setClock,
  view,
  vote,
  type PrizeGang,
} from './prizesKit';

// After the reveal: results with co-winners and notes, the Hall of Fame, trophies, crowns, and
// Prizes elsewhere (Home, profiles, the chat, search, live events). Only done ceremonies count.

let g: PrizeGang;
afterEach(async () => {
  await g?.t.close();
});

/**
 * A voted Golden Hour: Dustin wins Drunk King (a crown) and Quote of the Trip, Tumbleweed (a
 * write-in) wins Funniest, and Camp Chef is a tie between Marisol and Jess.
 */
async function voted() {
  g = await prizeGang();
  const king = await addCategory(g.owner, g.trip.id, {
    name: 'Drunk King',
    emoji: '👑',
    crown: true,
  });
  const funny = await addCategory(g.owner, g.trip.id);
  const quote = await addCategory(g.owner, g.trip.id, {
    name: 'Quote of the Trip',
    emoji: '💬',
    kinds: 'message',
  });
  const chef = await addCategory(g.owner, g.trip.id, {
    name: 'Camp Chef',
    emoji: '🌮',
    kinds: 'people',
    loser: false,
  });
  openVoting(g);
  const line = await say(g.owner, 'Nobody touches the hot sauce');
  const dusty = await nominate(g.mari, king, { kind: 'person', userIds: [g.id.owner] });
  const jessKing = await nominate(g.owner, king, { kind: 'person', userIds: [g.jessId] });
  const team = await nominate(g.jess, funny, { kind: 'team', userIds: [g.id.mari, g.id.owner] });
  const wind = await nominate(g.owner, funny, {
    kind: 'writein',
    name: 'Tumbleweed',
    forText: 'the tent escape',
  });
  await ok(
    g.mari.post(`/api/prizes/nominees/${wind.id}/evidence`, {
      reason: 'the hot tub made of a stock tank',
    }),
    201,
  );
  const q = await nominate(g.mari, quote, { kind: 'message', messageId: line.id });
  const mari = await nominate(g.owner, chef, { kind: 'person', userIds: [g.id.mari] });
  const jess = await nominate(g.owner, chef, { kind: 'person', userIds: [g.jessId] });
  await ok(vote(g.mari, king, { nomineeId: dusty.id }));
  await ok(vote(g.jess, king, { nomineeId: dusty.id }));
  await ok(vote(g.owner, king, { nomineeId: jessKing.id }));
  await ok(vote(g.jess, funny, { nomineeId: team.id }));
  await ok(vote(g.owner, funny, { nomineeId: wind.id }));
  await ok(vote(g.mari, funny, { nomineeId: wind.id }));
  await ok(vote(g.mari, quote, { nomineeId: q.id }));
  await ok(vote(g.jess, quote, { skip: true }));
  await ok(vote(g.owner, chef, { nomineeId: mari.id }));
  await ok(vote(g.mari, chef, { nomineeId: jess.id }));
  setClock(g.t, CLOSES + 60_000);
  return { king, funny, quote, chef, dusty, wind, team };
}

describe('results', () => {
  it('stays secret while the ceremony is live, then shows winners, ballots and notes', async () => {
    const c = await voted();
    goLive(g.t, g.trip.id, g.id.owner);
    expect((await view(g.mari)).results).toBeNull();
    expect((await category(g.mari, c.funny)).result).toBeNull();
    expect((await ok(g.mari.get<HallOfFame>('/api/prizes/hall'))).years).toEqual([]);
    const live = await ok(g.mari.get<{ person: PersonProfile }>(`/api/people/${g.id.owner}`));
    expect(live.person.trophies).toEqual([]);

    reveal(g.t, g.trip.id, g.id.owner);
    const v = await view(g.mari);
    expect(v.phase).toBe('done');
    const r = v.results!;
    expect(r.map((x) => [x.name, x.winners.map((w) => w.name), x.ballots, x.note])).toEqual([
      ['Drunk King', ['Dustin'], 3, '2 votes'],
      ['Funniest', ['Tumbleweed'], 3, 'the tent escape'],
      ['Quote of the Trip', ['Dustin'], 2, '“Nobody touches the hot sauce”'],
      ['Camp Chef', ['Marisol', 'Jess'], 2, 'Co-winners · a tie'],
    ]);
    const funny = r[1]!;
    expect(
      // Voters in the same millisecond come back in either order: compare them sorted.
      funny.rows.map((x) => [x.nominee.name, x.votes, x.voters.map((p) => p.nickname).sort()]),
    ).toEqual([
      ['Tumbleweed', 2, ['Dustin', 'Marisol']],
      [c.team.name, 1, ['Jess']],
    ]);
    expect(r[2]!.skipped.map((p) => p.nickname)).toEqual(['Jess']);
    const one = await category(g.mari, c.chef);
    expect(one.result?.winners).toHaveLength(2);
  });

  it('builds the Hall of Fame, trophies, votes cast and the crown', async () => {
    await voted();
    reveal(g.t, g.trip.id, g.id.owner);
    const hall = await ok(g.mari.get<HallOfFame>('/api/prizes/hall'));
    expect(hall.since).toBe(2027);
    expect(hall.years.map((y) => [y.trip.name, y.trip.year, y.results.length])).toEqual([
      ['Golden Hour', 2027, 4],
    ]);
    // Write-ins aren't people; a quote counts for its writer; a tie is one each.
    expect(
      hall.leaderboard.map((row) => [row.person.nickname, row.wins, row.reigning, row.summary]),
    ).toEqual([
      ['Dustin', 2, true, 'Drunk King 2027 · Quote of the Trip 2027'],
      ['Jess', 1, false, 'Camp Chef 2027'],
      ['Marisol', 1, false, 'Camp Chef 2027'],
    ]);

    const p = (await ok(g.jess.get<{ person: PersonProfile }>(`/api/people/${g.id.owner}`))).person;
    expect(p.votesCast).toBe(3);
    expect(p.trophies.map((t) => [t.categoryName, t.year, t.reigning, t.shared])).toEqual([
      ['Drunk King', 2027, true, false],
      ['Quote of the Trip', 2027, false, false],
    ]);
    expect(p.reigning).toEqual({
      userId: g.id.owner,
      emoji: '👑',
      title: 'Drunk King 2027',
      until: 'Reigning until the next ceremony',
    });
    const jess = (await ok(g.mari.get<{ person: PersonProfile }>(`/api/people/${g.jessId}`)))
      .person;
    expect(jess).toMatchObject({ votesCast: 2, reigning: null });
    expect(jess.trophies[0]).toMatchObject({ categoryName: 'Camp Chef', shared: true });

    const chat = await ok(g.mari.get<ChatState>('/api/chat'));
    expect(chat.reigning).toEqual([
      expect.objectContaining({ userId: g.id.owner, title: 'Drunk King 2027' }),
    ]);

    // After the trip, Home shows the winners.
    setClock(g.t, pt(1, 31, 10));
    const home = await ok(g.mari.get<HomeData>('/api/home'));
    expect(home.prizes).toMatchObject({ phase: 'done', progress: null });
    expect(home.prizes!.results).toHaveLength(4);
  });

  it('passes the crown on, and notes repeat winners the next year', async () => {
    const c = await voted();
    reveal(g.t, g.trip.id, g.id.owner);
    const next = await createTrip(g.owner, [g.id.owner], {
      name: 'Starfall',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    // Until the 2028 results are out, Dustin reigns ("until the 2028 ceremony").
    const chat = await ok(g.mari.get<ChatState>('/api/chat'));
    expect(chat.reigning[0]!.until).toBe('Reigning until the 2028 ceremony');
    let v = await view(g.mari, next.id);
    const king = v.categories.find((x) => x.name === 'Drunk King')!;
    expect(king.reigning.map((p) => p.nickname)).toEqual(['Dustin']);

    await going(g.t, next.id, g.owner, g.mari);
    setClock(g.t, pt(1, 27, 10, 0, 2028));
    const funny = v.categories.find((x) => x.name === 'Funniest')!;
    const dusty = await nominate(g.mari, king.id, { kind: 'person', userIds: [g.id.owner] });
    const wind = await nominate(g.owner, funny.id, { kind: 'writein', name: 'tumbleweed' });
    await ok(vote(g.mari, king.id, { nomineeId: dusty.id }));
    await ok(vote(g.mari, funny.id, { nomineeId: wind.id }));
    setClock(g.t, pt(1, 29, 10, 0, 2028));
    reveal(g.t, next.id, g.id.owner);
    v = await view(g.mari, next.id);
    expect(v.results!.map((r) => [r.name, r.note])).toEqual([
      ['Drunk King', 'Keeps the crown'],
      ['Funniest', 'Again. Two years running'],
      ['Quote of the Trip', 'No nominees'],
      ['Camp Chef', 'No nominees'],
    ]);
    const now = await ok(g.mari.get<ChatState>('/api/chat'));
    expect(now.reigning).toEqual([
      expect.objectContaining({
        title: 'Drunk King 2028',
        until: 'Reigning until the next ceremony',
      }),
    ]);
    const hall = await ok(g.mari.get<HallOfFame>('/api/prizes/hall'));
    expect(hall.years.map((y) => y.trip.year)).toEqual([2028, 2027]);
    expect(c.king).toBeTruthy();
  });

  it('takes the crown from last year’s winner', async () => {
    await voted();
    reveal(g.t, g.trip.id, g.id.owner);
    const next = await createTrip(g.owner, [g.id.owner], {
      name: 'Starfall',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    await going(g.t, next.id, g.owner, g.mari);
    setClock(g.t, pt(1, 27, 10, 0, 2028));
    const king = (await view(g.mari, next.id)).categories[0]!;
    const mari = await nominate(g.owner, king.id, { kind: 'person', userIds: [g.id.mari] });
    await ok(vote(g.owner, king.id, { nomineeId: mari.id }));
    setClock(g.t, pt(1, 29, 10, 0, 2028));
    reveal(g.t, next.id, g.id.owner);
    const r = (await view(g.mari, next.id)).results![0]!;
    expect(r.note).toBe('Takes the crown from Dustin');
  });

  it('shows a guest of another trip none of it', async () => {
    await voted();
    reveal(g.t, g.trip.id, g.id.owner);
    const kai = await otherGuest(g);
    const hall = await ok(kai.client.get<HallOfFame>('/api/prizes/hall'));
    expect(hall).toEqual({ years: [], leaderboard: [], since: null });
    const chat = await ok(kai.client.get<ChatState>('/api/chat'));
    expect(chat.reigning).toEqual([]);
    const p = await ok(kai.client.get<{ person: PersonProfile }>(`/api/people/${g.id.owner}`));
    expect(p.person).toMatchObject({ trophies: [], reigning: null });
  });
});

describe('Prizes elsewhere', () => {
  it('finds write-ins, “for” lines and reasons in search, on trips the searcher can see', async () => {
    await voted();
    const search = (c: typeof g.owner, q: string, kind = 'all') =>
      ok(c.get<SearchResults>(`/api/search?q=${encodeURIComponent(q)}&kind=${kind}`));
    let r = await search(g.mari, 'tumbleweed');
    expect(r.prizes).toEqual([
      expect.objectContaining({
        title: 'Nominee: Tumbleweed',
        text: 'Tumbleweed · the tent escape',
        categoryName: 'Funniest',
        matchedIn: 'nominee',
      }),
    ]);
    r = await search(g.jess, 'stock tank', 'prizes');
    expect(r.prizes).toEqual([
      expect.objectContaining({
        title: 'Evidence for Tumbleweed',
        text: 'the hot tub made of a stock tank',
        detail: 'By Marisol',
        matchedIn: 'reason',
        emoji: '😂',
      }),
    ]);
    expect(r.chat).toEqual([]);
    expect((await search(g.mari, 'tent escape', 'chat')).prizes).toEqual([]);
    const kai = await otherGuest(g);
    expect((await search(kai.client, 'tumbleweed')).prizes).toEqual([]);
  });

  it('tells open apps that can see the trip when Prizes change', async () => {
    g = await prizeGang();
    const kai = await otherGuest(g);
    const mari = await connect(g.t, g.mari);
    const k = await connect(g.t, kai.client);
    await addCategory(g.owner, g.trip.id);
    expect(await mari.next('prizes-changed')).toEqual({
      type: 'prizes-changed',
      tripId: g.trip.id,
    });
    await addCategory(g.owner, kai.trip.id, { name: 'Sunrise Champion', emoji: '🌅' });
    expect(await k.next('prizes-changed')).toEqual({ type: 'prizes-changed', tripId: kai.trip.id });
    expect(k.events.filter((e) => e.type === 'prizes-changed' && e.tripId === g.trip.id)).toEqual(
      [],
    );
    mari.close();
    k.close();
  });
});
