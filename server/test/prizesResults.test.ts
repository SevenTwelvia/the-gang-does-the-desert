import { afterEach, describe, expect, it } from 'vitest';
import type {
  CeremonyView,
  ChatState,
  HallOfFame,
  HomeData,
  PersonProfile,
  SearchResults,
  Trip,
} from '@dg/shared';
import { connect } from './chatKit';
import type { Client } from './helpers';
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
  photo,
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
    expect(p.reigning).toEqual([
      {
        userId: g.id.owner,
        emoji: '👑',
        title: 'Drunk King 2027',
        until: 'Reigning until the next ceremony',
      },
    ]);
    const jess = (await ok(g.mari.get<{ person: PersonProfile }>(`/api/people/${g.jessId}`)))
      .person;
    expect(jess).toMatchObject({ votesCast: 2, reigning: [] });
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

  it('wears every crown someone won', async () => {
    const c = await voted();
    // Quote of the Trip has a crown too: Dustin wins both.
    g.t.db.prepare('UPDATE prize_categories SET crown = 1 WHERE id = ?').run(c.quote);
    reveal(g.t, g.trip.id, g.id.owner);
    const p = (await ok(g.mari.get<{ person: PersonProfile }>(`/api/people/${g.id.owner}`))).person;
    expect(p.reigning.map((r) => r.title)).toEqual(['Drunk King 2027', 'Quote of the Trip 2027']);
    const chat = await ok(g.mari.get<ChatState>('/api/chat'));
    expect(chat.reigning.filter((r) => r.userId === g.id.owner)).toHaveLength(2);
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

  it('says “two years running” only about the trip right before', async () => {
    await voted();
    reveal(g.t, g.trip.id, g.id.owner);
    // 2028 copies the list, and its results never come out; 2029 copies from 2028.
    const skipped = await createTrip(g.owner, [g.id.owner], {
      name: 'Starfall',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    const next = await createTrip(g.owner, [g.id.owner], {
      name: 'Moonrise',
      startDate: '2029-01-24',
      endDate: '2029-01-27',
    });
    const copiedFrom = (tripId: string) =>
      g.t.db
        .prepare(
          "SELECT copied_from AS id FROM prize_categories WHERE trip_id = ? AND name = 'Funniest'",
        )
        .get(tripId) as { id: string };
    const skippedFunny = g.t.db
      .prepare("SELECT id FROM prize_categories WHERE trip_id = ? AND name = 'Funniest'")
      .get(skipped.id) as { id: string };
    expect(copiedFrom(next.id).id).toBe(skippedFunny.id);
    await going(g.t, next.id, g.owner, g.mari);
    // Everyone opens the app now and then, so nobody's session runs out between trips.
    for (const at of [pt(7, 1), pt(1, 10, 10, 0, 2028), pt(7, 1, 10, 0, 2028)]) {
      setClock(g.t, at);
      for (const c of [g.owner, g.mari]) await ok(c.get('/api/me'));
    }
    setClock(g.t, pt(1, 25, 10, 0, 2029));
    const cats = (await view(g.mari, next.id)).categories;
    const king = cats.find((x) => x.name === 'Drunk King')!;
    const funny = cats.find((x) => x.name === 'Funniest')!;
    const dusty = await nominate(g.mari, king.id, { kind: 'person', userIds: [g.id.owner] });
    const wind = await nominate(g.owner, funny.id, { kind: 'writein', name: 'Tumbleweed' });
    await ok(vote(g.mari, king.id, { nomineeId: dusty.id }));
    await ok(vote(g.mari, funny.id, { nomineeId: wind.id }));
    setClock(g.t, pt(1, 27, 10, 0, 2029));
    reveal(g.t, next.id, g.id.owner);
    // The crown still comes from 2027 (the latest results), but Tumbleweed's 2027 win was two
    // trips back.
    const v = await view(g.mari, next.id);
    expect(v.results!.slice(0, 2).map((r) => [r.name, r.note])).toEqual([
      ['Drunk King', 'Keeps the crown'],
      ['Funniest', '1 vote'],
    ]);
  });

  it('notes a guest who wins, before any “for” line, but not on a guest’s photo or quote', async () => {
    g = await prizeGang();
    const funny = await addCategory(g.owner, g.trip.id);
    const duo = await addCategory(g.owner, g.trip.id, { name: 'Best Duo', emoji: '👯' });
    const shot = await addCategory(g.owner, g.trip.id, {
      name: 'Photo of the Trip',
      emoji: '📸',
      kinds: 'media',
    });
    const quote = await addCategory(g.owner, g.trip.id, {
      name: 'Quote of the Trip',
      emoji: '💬',
      kinds: 'message',
    });
    const chef = await addCategory(g.owner, g.trip.id, { name: 'Camp Chef', emoji: '🌮' });
    const dawn = await photo(g.t, g.jess, g.trip.id, 'Sunrise over the playa');
    openVoting(g);
    const line = await say(g.jess, 'Who packed the hot sauce');
    // Jess is a guest going: she wins Funniest alone (with a "for" line), Best Duo with Marisol,
    // her photo and her quote, and ties Marisol for Camp Chef.
    const ballots: Array<[string, Record<string, unknown>]> = [
      [funny, { kind: 'person', userIds: [g.jessId], forText: 'the tent escape' }],
      [duo, { kind: 'team', userIds: [g.id.mari, g.jessId] }],
      [shot, { kind: 'media', mediaId: dawn.id }],
      [quote, { kind: 'message', messageId: line.id }],
    ];
    for (const [cat, body] of ballots) {
      const n = await nominate(g.owner, cat, body);
      await ok(vote(g.owner, cat, { nomineeId: n.id }));
    }
    const mari = await nominate(g.owner, chef, { kind: 'person', userIds: [g.id.mari] });
    const jess = await nominate(g.owner, chef, { kind: 'person', userIds: [g.jessId] });
    await ok(vote(g.owner, chef, { nomineeId: mari.id }));
    await ok(vote(g.mari, chef, { nomineeId: jess.id }));
    setClock(g.t, CLOSES + 60_000);
    reveal(g.t, g.trip.id, g.id.owner);
    expect((await view(g.mari)).results!.map((r) => [r.name, r.note])).toEqual([
      ['Funniest', 'Our guest. Guests can win too'],
      ['Best Duo', 'Our guest. Guests can win too'],
      ['Photo of the Trip', 'Sunrise over the playa'],
      ['Quote of the Trip', '“Who packed the hot sauce”'],
      ['Camp Chef', 'Co-winners · a tie'],
    ]);
    // Each result says what its category takes, so Best of marks only a Photo of the Trip.
    expect((await view(g.mari)).results!.map((r) => r.kinds)).toEqual([
      'any',
      'any',
      'media',
      'message',
      'any',
    ]);
  });

  it('counts and marks a loser award a person won on the leaderboard', async () => {
    const c = await voted();
    // Camp Chef is a loser award: Marisol and Jess each won one.
    g.t.db.prepare('UPDATE prize_categories SET loser = 1 WHERE id = ?').run(c.chef);
    reveal(g.t, g.trip.id, g.id.owner);
    const hall = await ok(g.mari.get<HallOfFame>('/api/prizes/hall'));
    expect(hall.leaderboard.map((row) => [row.person.nickname, row.wins, row.losers])).toEqual([
      ['Dustin', 2, 0],
      ['Jess', 1, 1],
      ['Marisol', 1, 1],
    ]);
    const mari = hall.leaderboard.find((row) => row.person.id === g.id.mari)!;
    expect(mari.trophies).toEqual([
      expect.objectContaining({ categoryId: c.chef, categoryName: 'Camp Chef', loser: true }),
    ]);
    const dustin = hall.leaderboard.find((row) => row.person.id === g.id.owner)!;
    expect(dustin.trophies.every((t) => !t.loser)).toBe(true);
  });

  it('counts a past trip’s awards (revealed categories with a winner) on its summary', async () => {
    const c = await voted();
    const awards = async () =>
      (await ok(g.mari.get<{ trip: Trip }>(`/api/trips/${g.trip.id}`))).trip.awardsCount;
    expect(await awards()).toBe(0);
    // Mid-ceremony: only what's been revealed.
    goLive(g.t, g.trip.id, g.id.owner);
    g.t.db
      .prepare('UPDATE prize_ceremonies SET revealed = ? WHERE trip_id = ?')
      .run(JSON.stringify([c.king, c.funny]), g.trip.id);
    expect(await awards()).toBe(2);
    // Done: four categories, every one with a winner.
    reveal(g.t, g.trip.id, g.id.owner);
    expect(await awards()).toBe(4);
    // A category with nominees but no votes isn't an award.
    g.t.db.prepare('DELETE FROM prize_votes WHERE category_id = ?').run(c.quote);
    expect(await awards()).toBe(3);
    const next = await createTrip(g.owner, [g.id.owner], {
      name: 'Starfall',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    // Home's past-trip cards ("13 went · 10 awards").
    const home = await ok(g.mari.get<HomeData>('/api/home'));
    expect(home.current?.id).toBe(next.id);
    expect(home.current?.awardsCount).toBe(0);
    expect(home.past.find((x) => x.id === g.trip.id)?.awardsCount).toBe(3);
  });

  it('names the next ceremony’s year only to people who can see that trip', async () => {
    await voted();
    reveal(g.t, g.trip.id, g.id.owner);
    // Jess (a guest) went to Golden Hour, but isn't on the 2028 trip.
    await createTrip(g.owner, [g.id.owner], {
      name: 'Starfall',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    const until = async (c: typeof g.mari) => [
      (await ok(c.get<{ person: PersonProfile }>(`/api/people/${g.id.owner}`))).person.reigning[0]
        ?.until,
      (await ok(c.get<ChatState>('/api/chat'))).reigning[0]?.until,
    ];
    expect(await until(g.mari)).toEqual([
      'Reigning until the 2028 ceremony',
      'Reigning until the 2028 ceremony',
    ]);
    expect(await until(g.jess)).toEqual([
      'Reigning until the next ceremony',
      'Reigning until the next ceremony',
    ]);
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

  it('passes the crown on in a crown category added again (no copied_from)', async () => {
    await voted();
    reveal(g.t, g.trip.id, g.id.owner);
    const next = await createTrip(g.owner, [g.id.owner], {
      name: 'Starfall',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    await going(g.t, next.id, g.owner, g.mari);
    // The organizer deletes the copied Drunk King and adds it again: same name, crown on.
    const copied = (await view(g.mari, next.id)).categories.find((x) => x.name === 'Drunk King')!;
    await ok(g.owner.del(`/api/prizes/categories/${copied.id}`));
    const king = await addCategory(g.owner, next.id, {
      name: 'drunk king',
      emoji: '👑',
      crown: true,
    });
    expect(
      g.t.db.prepare('SELECT copied_from FROM prize_categories WHERE id = ?').get(king),
    ).toEqual({ copied_from: null });
    // The ballot already says who reigns (by name)…
    let v = await view(g.mari, next.id);
    expect(v.categories.find((x) => x.id === king)!.reigning.map((p) => p.nickname)).toEqual([
      'Dustin',
    ]);
    setClock(g.t, pt(1, 27, 10, 0, 2028));
    const mari = await nominate(g.owner, king, { kind: 'person', userIds: [g.id.mari] });
    await ok(vote(g.owner, king, { nomineeId: mari.id }));
    setClock(g.t, pt(1, 29, 10, 0, 2028));
    reveal(g.t, next.id, g.id.owner);
    // …and the winner note agrees.
    v = await view(g.mari, next.id);
    expect(v.results!.find((r) => r.categoryId === king)!.note).toBe('Takes the crown from Dustin');
    const hall = await ok(g.mari.get<HallOfFame>('/api/prizes/hall'));
    expect(JSON.stringify(hall.years[0])).toContain('Takes the crown from Dustin');
  });

  it('takes the crown only from earlier winners with no share of a tie', async () => {
    await voted();
    reveal(g.t, g.trip.id, g.id.owner);
    /** The Drunk King of a new year: each [voter, nominee] pair a ballot; returns the note. */
    // Everyone opens the app twice a year, so nobody's session runs out between trips.
    const seen = async () => {
      for (const c of [g.owner, g.mari, g.theo]) await ok(c.get('/api/me'));
    };
    const year = async (y: number, ballots: [Client, string][]) => {
      setClock(g.t, pt(7, 1, 10, 0, y - 1));
      await seen();
      const trip = await createTrip(g.owner, [g.id.owner], {
        name: `Year ${y}`,
        startDate: `${y}-01-26`,
        endDate: `${y}-01-29`,
      });
      await going(g.t, trip.id, g.owner, g.mari, g.theo);
      setClock(g.t, pt(1, 27, 10, 0, y));
      await seen();
      const king = (await view(g.mari, trip.id)).categories[0]!;
      const ids = new Map<string, string>();
      for (const [voter, who] of ballots) {
        if (!ids.has(who)) {
          const by = who === g.id.owner ? g.mari : g.owner;
          ids.set(who, (await nominate(by, king.id, { kind: 'person', userIds: [who] })).id);
        }
        await ok(vote(voter, king.id, { nomineeId: ids.get(who)! }));
      }
      setClock(g.t, pt(1, 29, 23, 0, y));
      reveal(g.t, trip.id, g.id.owner);
      return (await view(g.mari, trip.id)).results![0]!;
    };
    // 2027: Dustin. 2028: Dustin ties with Marisol, so he hasn't lost it: a tie.
    const tie = await year(2028, [
      [g.owner, g.id.mari],
      [g.mari, g.id.owner],
    ]);
    expect(tie.winners.map((w) => w.name).sort()).toEqual(['Dustin', 'Marisol']);
    expect(tie.note).toBe('Co-winners · a tie');
    // 2029: Dustin alone. Only Marisol lost it.
    const alone = await year(2029, [
      [g.owner, g.id.mari],
      [g.mari, g.id.owner],
      [g.theo, g.id.owner],
    ]);
    expect(alone.note).toBe('Takes the crown from Marisol');
    // 2030: Marisol and Theo tie; Dustin had no share of it.
    const theirs = await year(2030, [
      [g.owner, g.id.mari],
      [g.mari, g.id.theo],
    ]);
    expect(theirs.note).toBe('Takes the crown from Dustin');
  });

  it('counts votes cast only once their category is revealed, on trips the viewer sees', async () => {
    g = await prizeGang();
    const funny = await addCategory(g.owner, g.trip.id);
    const chef = await addCategory(g.owner, g.trip.id, { name: 'Camp Chef', emoji: '🌮' });
    openVoting(g);
    const wind = await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    const dust = await nominate(g.owner, funny, { kind: 'writein', name: 'Dust Devil' });
    const mari = await nominate(g.owner, chef, { kind: 'person', userIds: [g.id.mari] });
    const counts = async (by = g.owner) => {
      const out: number[] = [];
      for (const id of [g.id.owner, g.id.mari, g.jessId]) {
        out.push(
          (await ok(by.get<{ person: PersonProfile }>(`/api/people/${id}`))).person.votesCast,
        );
      }
      return out;
    };
    // A vote while voting is open doesn't move anyone's count (the ballot is secret).
    await ok(vote(g.mari, funny, { nomineeId: wind.id }));
    await ok(vote(g.jess, funny, { nomineeId: dust.id }));
    await ok(vote(g.jess, chef, { nomineeId: mari.id }));
    expect(await counts()).toEqual([0, 0, 0]);
    // Removing a nominee drops its votes, but nobody's count moves: it can't name its voters.
    await ok(g.owner.del(`/api/prizes/nominees/${wind.id}`));
    expect(await counts()).toEqual([0, 0, 0]);

    // Closed, not revealed: still nothing. Mid-ceremony: only revealed categories.
    setClock(g.t, CLOSES + 60_000);
    expect(await counts()).toEqual([0, 0, 0]);
    goLive(g.t, g.trip.id, g.id.owner);
    g.t.db
      .prepare('UPDATE prize_ceremonies SET revealed = ? WHERE trip_id = ?')
      .run(JSON.stringify([chef]), g.trip.id);
    expect(await counts()).toEqual([0, 0, 1]);
    reveal(g.t, g.trip.id, g.id.owner);
    expect(await counts()).toEqual([0, 0, 2]);
    // A guest of another trip doesn't count votes on a trip they can't see.
    const kai = await otherGuest(g);
    expect(await counts(kai.client)).toEqual([0, 0, 0]);
  });

  it('names an earlier trip’s winners in notes only to people who can see that trip', async () => {
    await voted();
    reveal(g.t, g.trip.id, g.id.owner);
    // Kai is a guest on Starfall (2028) only: Golden Hour is none of his business.
    const kai = await otherGuest(g);
    const next = kai.trip;
    await going(g.t, next.id, g.owner, g.mari, kai.client);
    setClock(g.t, pt(1, 27, 10, 0, 2028));
    const cats = (await view(g.mari, next.id)).categories;
    const king = cats.find((x) => x.name === 'Drunk King')!;
    const funny = cats.find((x) => x.name === 'Funniest')!;
    const dusty = await nominate(g.mari, king.id, { kind: 'person', userIds: [g.id.owner] });
    const wind = await nominate(g.owner, funny.id, { kind: 'writein', name: 'Tumbleweed' });
    await ok(vote(g.mari, king.id, { nomineeId: dusty.id }));
    await ok(vote(g.mari, funny.id, { nomineeId: wind.id }));
    setClock(g.t, pt(1, 29, 10, 0, 2028));
    reveal(g.t, next.id, g.id.owner);
    const notes = async (c: typeof g.mari) =>
      (await view(c, next.id)).results!.slice(0, 2).map((r) => [r.name, r.note]);
    expect(await notes(g.mari)).toEqual([
      ['Drunk King', 'Keeps the crown'],
      ['Funniest', 'Again. Two years running'],
    ]);
    expect(await notes(kai.client)).toEqual([
      ['Drunk King', '1 vote'],
      ['Funniest', '1 vote'],
    ]);
    const hall = await ok(kai.client.get<HallOfFame>('/api/prizes/hall'));
    expect(hall.years.map((y) => y.trip.year)).toEqual([2028]);
    expect(JSON.stringify(hall)).not.toContain('Keeps the crown');
    expect(JSON.stringify(hall)).not.toContain('Golden Hour');
  });

  it('names no earlier winners on the host’s screen when a guest in the room can’t see them', async () => {
    await voted();
    reveal(g.t, g.trip.id, g.id.owner);
    const kai = await otherGuest(g);
    const next = kai.trip;
    await going(g.t, next.id, g.owner, g.mari, kai.client);
    setClock(g.t, pt(1, 27, 10, 0, 2028));
    const cats = (await view(g.mari, next.id)).categories;
    const king = cats.find((x) => x.name === 'Drunk King')!;
    const funny = cats.find((x) => x.name === 'Funniest')!;
    const dusty = await nominate(g.mari, king.id, { kind: 'person', userIds: [g.id.owner] });
    const wind = await nominate(g.owner, funny.id, { kind: 'writein', name: 'Tumbleweed' });
    await ok(vote(g.mari, king.id, { nomineeId: dusty.id }));
    await ok(vote(g.mari, funny.id, { nomineeId: wind.id }));
    setClock(g.t, pt(1, 29, 10, 0, 2028));
    // Dustin (a member, who sees 2027) presents to a room with Kai in it.
    const base = `/api/prizes/trips/${next.id}/ceremony`;
    await ok(g.owner.post<CeremonyView>(`${base}/start`));
    const notes: Array<[string, string]> = [];
    for (let i = 0; i < 6; i++) {
      for (const who of [g.owner, kai.client]) {
        const res = await who.get<CeremonyView>(`/api/prizes/ceremony?trip=${next.id}`);
        expect(res.status).toBe(200);
        if (who === g.owner && res.body.result) {
          notes.push([res.body.category!.name, res.body.result.note]);
        }
        expect(res.text).not.toContain('Keeps the crown');
        expect(res.text).not.toContain('Takes the crown');
        expect(res.text).not.toContain('Again');
      }
      await ok(g.owner.post<CeremonyView>(`${base}/step`, { action: 'next' }));
    }
    expect(notes).toContainEqual(['Drunk King', '1 vote']);
    expect(notes).toContainEqual(['Funniest', '1 vote']);
  });

  it('keeps the crown chain when a trip in between is deleted', async () => {
    await voted();
    reveal(g.t, g.trip.id, g.id.owner);
    // A spring trip is planned (copied from Golden Hour), then a fall one (copied from spring);
    // spring falls through.
    const mid = await createTrip(g.owner, [g.id.owner], {
      name: 'Starfall',
      startDate: '2027-04-07',
      endDate: '2027-04-10',
    });
    const last = await createTrip(g.owner, [g.id.owner], {
      name: 'Moonrise',
      startDate: '2027-10-06',
      endDate: '2027-10-09',
    });
    expect((await g.owner.del(`/api/trips/${mid.id}`)).status).toBe(200);
    const was = (
      g.t.db
        .prepare("SELECT id FROM prize_categories WHERE trip_id = ? AND name = 'Drunk King'")
        .get(g.trip.id) as { id: string }
    ).id;
    expect(
      g.t.db
        .prepare(
          "SELECT copied_from FROM prize_categories WHERE trip_id = ? AND name = 'Drunk King'",
        )
        .get(last.id),
    ).toEqual({ copied_from: was });
    await going(g.t, last.id, g.owner, g.mari);
    setClock(g.t, pt(10, 6, 10));
    const king = (await view(g.mari, last.id)).categories[0]!;
    const mari = await nominate(g.owner, king.id, { kind: 'person', userIds: [g.id.mari] });
    await ok(vote(g.owner, king.id, { nomineeId: mari.id }));
    setClock(g.t, pt(10, 8, 10));
    reveal(g.t, last.id, g.id.owner);
    expect((await view(g.mari, last.id)).results![0]!.note).toBe('Takes the crown from Dustin');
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
    expect(p.person).toMatchObject({ trophies: [], reigning: [] });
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

  it('returns the newest 50 reasons, each with its writer’s photos', async () => {
    const c = await voted();
    const pic = await photo(g.t, g.owner, g.trip.id);
    setClock(g.t, pt(1, 28, 11));
    await ok(
      g.mari.post(`/api/prizes/nominees/${c.wind.id}/evidence`, { mediaIds: [pic.id] }),
      201,
    );
    const add = g.t.db.prepare(
      `INSERT INTO prize_evidence (id, nominee_id, kind, body, created_by, created_at)
       VALUES (?, ?, 'reason', ?, ?, ?)`,
    );
    for (let i = 0; i < 70; i++) {
      add.run(`r${i}`, c.wind.id, `needle ${i}`, i % 2 ? g.id.mari : g.id.owner, 1_000 + i);
    }
    const r = await ok(g.mari.get<SearchResults>('/api/search?q=needle&kind=prizes'));
    expect(r.prizes).toHaveLength(50);
    expect(r.prizes.map((h) => h.text)).toEqual(
      Array.from({ length: 50 }, (_, i) => `needle ${69 - i}`),
    );
    expect(r.prizes[0]).toMatchObject({ detail: '1 photo by Marisol' });
    expect(r.prizes[0]!.thumb).toMatch(/^\/api\/files\//);
    expect(r.prizes[1]).toMatchObject({ detail: 'By Dustin', thumb: null });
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
