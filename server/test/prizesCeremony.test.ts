import { afterEach, describe, expect, it } from 'vitest';
import type {
  CeremonyView,
  ChatState,
  HallOfFame,
  HomeData,
  PersonProfile,
  PrizesView,
} from '@dg/shared';
import { awardsCount } from '../src/trips/repo';
import { createTrip, going } from './moneyKit';
import type { Client } from './helpers';
import {
  CLOSES,
  addCategory,
  category,
  nominate,
  ok,
  openVoting,
  otherGuest,
  photo,
  prizeAlerts,
  prizeGang,
  pt,
  quoteBeforeGuest,
  setClock,
  view,
  vote,
  type PrizeGang,
} from './prizesKit';

// The ceremony: starting it, the host's steps, taking over, back, what each step shows to whom
// (checked in the raw JSON), ties, categories with no nominees, "Reveal all", and what follows
// (the Hall of Fame, trophies, crowns, notes, alerts and chat posts).

let g: PrizeGang;
afterEach(async () => {
  await g?.t.close();
});

/**
 * A voted Golden Hour: Drunk King (a crown; Dustin wins 2–1 over Jess), Best Camp Addition (no
 * nominees), Funniest (Tumbleweed, a write-in, wins 2–1 over Marisol + Dustin) and Camp Chef (a
 * tie between Marisol and Jess). Voting has just closed.
 */
async function voted() {
  g = await prizeGang();
  const king = await addCategory(g.owner, g.trip.id, {
    name: 'Drunk King',
    emoji: '👑',
    crown: true,
  });
  const empty = await addCategory(g.owner, g.trip.id, { name: 'Best Camp Addition', emoji: '🏕️' });
  const funny = await addCategory(g.owner, g.trip.id);
  const chef = await addCategory(g.owner, g.trip.id, { name: 'Camp Chef', emoji: '🌮' });
  openVoting(g);
  const dusty = await nominate(g.mari, king, { kind: 'person', userIds: [g.id.owner] });
  const jessKing = await nominate(g.owner, king, { kind: 'person', userIds: [g.jessId] });
  const team = await nominate(g.jess, funny, { kind: 'team', userIds: [g.id.mari, g.id.owner] });
  const wind = await nominate(g.owner, funny, {
    kind: 'writein',
    name: 'Tumbleweed',
    forText: 'the tent escape',
  });
  const mari = await nominate(g.owner, chef, { kind: 'person', userIds: [g.id.mari] });
  const jess = await nominate(g.owner, chef, { kind: 'person', userIds: [g.jessId] });
  await ok(vote(g.mari, king, { nomineeId: dusty.id }));
  await ok(vote(g.jess, king, { nomineeId: dusty.id }));
  await ok(vote(g.owner, king, { nomineeId: jessKing.id }));
  await ok(vote(g.jess, funny, { nomineeId: team.id }));
  await ok(vote(g.owner, funny, { nomineeId: wind.id }));
  await ok(vote(g.mari, funny, { nomineeId: wind.id }));
  await ok(vote(g.owner, chef, { nomineeId: mari.id }));
  await ok(vote(g.mari, chef, { nomineeId: jess.id }));
  await ok(vote(g.jess, chef, { skip: true }));
  setClock(g.t, CLOSES + 60_000);
  return { king, empty, funny, chef, dusty, wind, team };
}

const base = () => `/api/prizes/trips/${g.trip.id}`;
const start = (c: Client) => c.post<CeremonyView>(`${base()}/ceremony/start`);
const step = (c: Client, action: 'next' | 'back' | 'finish' = 'next') =>
  c.post<CeremonyView>(`${base()}/ceremony/step`, { action });
const takeOver = (c: Client) => c.post<CeremonyView>(`${base()}/ceremony/host`);
const follow = (c: Client) => c.get<CeremonyView>(`/api/prizes/ceremony?trip=${g.trip.id}`);
const revealed = () =>
  JSON.parse(
    (
      g.t.db.prepare('SELECT revealed FROM prize_ceremonies WHERE trip_id = ?').get(g.trip.id) as {
        revealed: string;
      }
    ).revealed,
  ) as string[];

/** Prize posts in the chat, oldest first. */
function prizePosts() {
  return (
    g.t.db
      .prepare(
        `SELECT data FROM messages WHERE kind = 'system' AND data LIKE '%"type":"prizes_%'
         ORDER BY seq`,
      )
      .all() as { data: string }[]
  ).map((r) => (JSON.parse(r.data) as { system: Record<string, unknown> }).system);
}

/** Theo becomes one of Golden Hour's organizers (not an admin, not going). */
function makeTheoOrganizer() {
  g.t.db
    .prepare('INSERT INTO trip_organizers (trip_id, user_id, added_at) VALUES (?, ?, ?)')
    .run(g.trip.id, g.id.theo, g.t.clock.now());
}

describe('starting and hosting', () => {
  it('starts only once voting has closed, and only for organizers and admins', async () => {
    await voted();
    setClock(g.t, CLOSES - 60_000);
    expect((await start(g.owner)).status).toBe(409);
    setClock(g.t, CLOSES + 60_000);
    expect((await start(g.mari)).status).toBe(403);
    expect((await start(g.jess)).status).toBe(403);
    expect((await step(g.owner)).status).toBe(409);

    let before = await ok(follow(g.mari));
    expect(before).toMatchObject({ status: 'none', category: null, isHost: false });
    expect((await ok(follow(g.owner))).canHost).toBe(true);

    const v = await ok(start(g.owner));
    expect(v).toMatchObject({
      status: 'live',
      isHost: true,
      canHost: true,
      award: 1,
      awards: 3,
      stage: 'drum',
      category: { name: 'Drunk King', emoji: '👑' },
      ballots: 3,
      winners: null,
      winnerVotes: null,
      result: null,
      last: false,
    });
    expect(v.host?.nickname).toBe('Dustin');
    expect(v.nominees.map((n) => n.name)).toEqual(['Dustin', 'Jess']);
    expect((await start(g.owner)).status).toBe(409);
    before = await ok(follow(g.mari));
    expect(before).toMatchObject({ status: 'live', isHost: false, canHost: false, award: 1 });
    expect((await view(g.mari)).phase).toBe('live');
  });

  it('says when voting closes, so a screen open before then knows when to look again', async () => {
    await voted();
    openVoting(g);
    let v = await ok(follow(g.owner));
    // No Start ceremony yet: the screen refetches at closesAt.
    expect(v).toMatchObject({ status: 'none', closesAt: CLOSES, canHost: false });
    // An organizer moves the close: the ceremony screen follows it.
    await ok(g.owner.put(`${base()}/close`, { closesAt: CLOSES + 30 * 60_000 }));
    v = await ok(follow(g.mari));
    expect(v).toMatchObject({ status: 'none', closesAt: CLOSES + 30 * 60_000 });
    await ok(g.owner.put(`${base()}/close`, { closesAt: null }));
    expect((await ok(follow(g.owner))).closesAt).toBe(CLOSES);
    setClock(g.t, CLOSES);
    expect(await ok(follow(g.owner))).toMatchObject({ status: 'none', canHost: true });
  });

  it('lets only the host step, and another organizer take over', async () => {
    await voted();
    makeTheoOrganizer();
    await ok(start(g.owner));
    expect((await step(g.mari)).status).toBe(403);
    const refused = await step(g.theo);
    expect(refused.status).toBe(403);
    expect((refused.body as unknown as { error: { message: string } }).error.message).toBe(
      'Only the host can do that. Take over hosting first.',
    );
    expect((await takeOver(g.mari)).status).toBe(403);

    const theo = await ok(takeOver(g.theo));
    expect(theo).toMatchObject({ isHost: true, host: { nickname: 'Theo' } });
    expect((await ok(follow(g.owner))).isHost).toBe(false);
    expect((await step(g.owner)).status).toBe(403);
    expect((await ok(step(g.theo))).stage).toBe('winner');
    // Dustin takes it back.
    await ok(takeOver(g.owner));
    expect((await ok(step(g.owner))).stage).toBe('ballots');
  });

  it('stops a host who’s no longer an organizer; another takes over', async () => {
    await voted();
    makeTheoOrganizer();
    await ok(start(g.theo));
    expect((await ok(follow(g.theo))).isHost).toBe(true);
    g.t.db
      .prepare('DELETE FROM trip_organizers WHERE trip_id = ? AND user_id = ?')
      .run(g.trip.id, g.id.theo);
    const v = await ok(follow(g.theo));
    expect(v).toMatchObject({ isHost: false, canHost: false, host: { nickname: 'Theo' } });
    for (const action of ['next', 'back', 'finish'] as const) {
      expect((await step(g.theo, action)).status).toBe(403);
    }
    expect((await ok(follow(g.mari))).stage).toBe('drum');
    expect(revealed()).toEqual([]);
    await ok(takeOver(g.owner));
    expect((await ok(step(g.owner))).stage).toBe('winner');
  });

  it('steps through drum, winner and ballots; back keeps what was revealed', async () => {
    const c = await voted();
    await ok(start(g.owner));
    expect(revealed()).toEqual([]);
    let v = await ok(step(g.owner));
    expect(v).toMatchObject({ stage: 'winner', winnerVotes: 2, result: null });
    expect(v.winners!.map((w) => w.name)).toEqual(['Dustin']);
    expect(revealed()).toEqual([c.king]);
    v = await ok(step(g.owner));
    expect(v.stage).toBe('ballots');
    expect(v.result!.rows.map((r) => [r.nominee.name, r.votes])).toEqual([
      ['Dustin', 2],
      ['Jess', 1],
    ]);

    v = await ok(step(g.owner, 'back'));
    expect(v).toMatchObject({ stage: 'winner', result: null });
    v = await ok(step(g.owner, 'back'));
    expect(v).toMatchObject({ stage: 'drum', winners: null, winnerVotes: null, award: 1 });
    expect(revealed()).toEqual([c.king]);
    // Back on the first drumroll stays there.
    v = await ok(step(g.owner, 'back'));
    expect(v).toMatchObject({ stage: 'drum', award: 1 });

    // Best Camp Addition has no nominees: the second award is Funniest.
    await ok(step(g.owner));
    await ok(step(g.owner));
    v = await ok(step(g.owner));
    expect(v).toMatchObject({ award: 2, stage: 'drum', category: { name: 'Funniest' } });
    v = await ok(step(g.owner, 'back'));
    expect(v).toMatchObject({ award: 1, stage: 'ballots' });
    expect(v.result?.categoryId).toBe(c.king);
  });

  it('shows co-winners together, and finishes with every category revealed', async () => {
    const c = await voted();
    await ok(start(g.owner));
    for (let i = 0; i < 5; i++) await ok(step(g.owner));
    let v = await ok(step(g.owner));
    expect(v).toMatchObject({
      award: 3,
      awards: 3,
      stage: 'drum',
      category: { name: 'Camp Chef' },
    });
    v = await ok(step(g.owner));
    expect(v.winners!.map((w) => w.name)).toEqual(['Marisol', 'Jess']);
    expect(v.winnerVotes).toBe(1);
    v = await ok(step(g.owner));
    expect(v.last).toBe(true);
    expect(v.result!.skipped.map((p) => p.nickname)).toEqual(['Jess']);
    expect(v.result!.note).toBe('Co-winners · a tie');
    expect(revealed()).toEqual([c.king, c.funny, c.chef]);

    v = await ok(step(g.owner));
    expect(v).toMatchObject({ status: 'done', category: null, isHost: false, canHost: false });
    expect((await step(g.owner)).status).toBe(409);
    const p = await view(g.mari);
    expect(p.phase).toBe('done');
    expect(p.can.runCeremony).toBe(false);
    expect(p.results!.map((r) => [r.name, r.note])).toEqual([
      ['Drunk King', '2 votes'],
      ['Best Camp Addition', 'No nominees'],
      ['Funniest', 'the tent escape'],
      ['Camp Chef', 'Co-winners · a tie'],
    ]);
    expect((await category(g.mari, c.empty)).result?.note).toBe('No nominees');
  });

  it('finishes early on “finish”, revealing the rest', async () => {
    const c = await voted();
    await ok(start(g.owner));
    const v = await ok(step(g.owner, 'finish'));
    expect(v.status).toBe('done');
    expect((await view(g.mari)).results).toHaveLength(4);
    expect(revealed()).toEqual([c.king, c.empty, c.funny, c.chef]);
  });
});

describe('secrecy', () => {
  /** What a member, a guest and a TV-like nobody get, as raw JSON. */
  const raw = async (c: Client) => (await follow(c)).text;

  it('sends no counts or ballots before their step, to anyone', async () => {
    const c = await voted();
    await ok(start(g.owner));
    for (const who of [g.mari, g.jess, g.owner]) {
      const text = await raw(who);
      expect(text).not.toContain('"voters"');
      expect(text).not.toContain('"votes"');
      expect(text).not.toContain('"rows"');
      expect(text).toContain('"winners":null');
      expect(text).toContain('"ballots":3');
      // Prizes itself shows nothing either while live.
      const p = await who.get<PrizesView>(`/api/prizes?trip=${g.trip.id}`);
      expect(p.text).not.toContain('"voters"');
      expect(p.body.results).toBeNull();
      expect((await category(who, c.king)).result).toBeNull();
      expect((await ok(who.get<HallOfFame>('/api/prizes/hall'))).years).toEqual([]);
    }

    await ok(step(g.owner));
    for (const who of [g.mari, g.jess]) {
      const text = await raw(who);
      expect(text).not.toContain('"voters"');
      expect(text).not.toContain('"rows"');
      expect(text).toContain('"winnerVotes":2');
      // Revealed in the ceremony, but Prizes waits for the end.
      expect((await view(who)).results).toBeNull();
      expect((await category(who, c.king)).result).toBeNull();
    }

    await ok(step(g.owner));
    const text = await raw(g.jess);
    expect(text).toContain('"voters"');
    // Only Drunk King's ballots: Funniest's voters aren't in it.
    const v = JSON.parse(text) as CeremonyView;
    expect(v.result!.rows.map((r) => r.voters.map((p) => p.nickname).sort())).toEqual([
      ['Jess', 'Marisol'],
      ['Dustin'],
    ]);
    expect(text).not.toContain('Tumbleweed');

    // The next drumroll: back to no counts.
    await ok(step(g.owner));
    const next = await raw(g.mari);
    expect(next).not.toContain('"voters"');
    expect(next).toContain('"winners":null');
  });

  it('shows a hidden photo as unavailable, even when an admin or its uploader hosts', async () => {
    g = await prizeGang();
    const pic = await addCategory(g.owner, g.trip.id, {
      name: 'Photo of the Trip',
      emoji: '📸',
      kinds: 'media',
    });
    openVoting(g);
    // Dustin's photo, nominated by Marisol, then hidden by Dustin (an admin, hosting).
    const item = await photo(g.t, g.owner, g.trip.id, 'Not my best angle');
    const n = await nominate(g.mari, pic, { kind: 'media', mediaId: item.id });
    const more = await photo(g.t, g.owner, g.trip.id, 'Another one');
    await ok(g.mari.post(`/api/prizes/nominees/${n.id}/evidence`, { mediaIds: [more.id] }), 201);
    await ok(vote(g.mari, pic, { nomineeId: n.id }));
    for (const id of [item.id, more.id]) {
      await ok(g.owner.put(`/api/media/items/${id}/hidden`, { hidden: true }));
    }
    setClock(g.t, CLOSES + 60_000);
    await ok(start(g.owner));
    const unavailable = (x: { media: { thumb: string | null; caption: string } | null }) => {
      expect(x.media).toMatchObject({ thumb: null, caption: '' });
    };
    for (let i = 0; i < 3; i++) {
      const v = await ok(follow(g.owner));
      expect(JSON.stringify(v)).not.toContain('/api/files/');
      unavailable(v.nominees[0]!);
      expect(v.nominees[0]!.evidence).toHaveLength(1);
      unavailable(v.nominees[0]!.evidence[0]!);
      for (const e of v.nominees[0]!.evidence) if (e.media) unavailable(e);
      for (const w of v.winners ?? []) unavailable(w);
      for (const r of v.result?.rows ?? []) unavailable(r.nominee);
      if (i < 2) await ok(step(g.owner));
    }
    // Prizes itself, outside the ceremony, still shows it to the admin who can see it.
    expect((await category(g.owner, pic)).nominees[0]!.media!.thumb).toMatch(/^\/api\/files\//);
  });

  it('hides a quote a guest going can’t see from the host’s screen, but not from a member', async () => {
    g = await prizeGang();
    const q = await quoteBeforeGuest(g);
    await ok(start(g.owner));
    const unavailable = { unavailable: true, text: '' };
    for (let i = 0; i < 3; i++) {
      // The host's (presenter) view and Jess's phone alike.
      for (const who of [g.owner, g.jess]) {
        const res = await follow(who);
        expect(res.status).toBe(200);
        expect(res.text).not.toContain(q.text);
        const v = res.body;
        const quoted = v.nominees.find((n) => n.id === q.n.id)!;
        expect(quoted.message).toMatchObject(unavailable);
        const wind = v.nominees.find((n) => n.id === q.wind.id)!;
        expect(wind.evidence[0]!.message).toMatchObject(unavailable);
        for (const w of v.winners ?? []) expect(w.message).toMatchObject(unavailable);
        for (const r of v.result?.rows ?? []) {
          if (r.nominee.message) expect(r.nominee.message).toMatchObject(unavailable);
        }
        if (v.result) expect(v.result.note).toBe('1 vote');
      }
      if (i < 2) await ok(step(g.owner));
    }
    // A member's own view, outside the ceremony, still shows it.
    const own = await category(g.mari, q.quote);
    expect(own.nominees.find((n) => n.id === q.n.id)!.message).toMatchObject({
      unavailable: false,
      text: q.text,
    });
    await ok(step(g.owner, 'finish'));
    const done = (await view(g.owner)).results!.find((r) => r.categoryId === q.quote)!;
    expect(done.winners[0]!.message).toMatchObject({ unavailable: false, text: q.text });
    expect(done.note).toBe(`“${q.text}”`);
  });

  it('answers 404 to someone who can’t see the trip', async () => {
    await voted();
    await ok(start(g.owner));
    const kai = await otherGuest(g);
    expect((await follow(kai.client)).status).toBe(404);
    expect((await kai.client.post(`${base()}/ceremony/host`)).status).toBe(404);
  });
});

describe('reveal all', () => {
  it('reveals everything at once, before or during a ceremony, for organizers and admins', async () => {
    await voted();
    setClock(g.t, CLOSES - 60_000);
    expect((await g.owner.post(`${base()}/reveal`)).status).toBe(409);
    setClock(g.t, CLOSES + 60_000);
    expect((await g.mari.post(`${base()}/reveal`)).status).toBe(403);
    const v = await ok(g.owner.post<PrizesView>(`${base()}/reveal`));
    expect(v.phase).toBe('done');
    expect(v.results).toHaveLength(4);
    expect((await g.owner.post(`${base()}/reveal`)).status).toBe(409);
    expect((await start(g.owner)).status).toBe(409);
  });

  it('ends a live ceremony', async () => {
    await voted();
    await ok(start(g.owner));
    await ok(step(g.owner));
    await ok(g.owner.post<PrizesView>(`${base()}/reveal`));
    expect((await ok(follow(g.mari))).status).toBe('done');
    const row = g.t.db
      .prepare('SELECT revealed_all FROM prize_ceremonies WHERE trip_id = ?')
      .get(g.trip.id) as { revealed_all: number };
    expect(row.revealed_all).toBe(1);
  });
});

describe('after the ceremony', () => {
  it('fills the Hall of Fame, trophies and crowns, and notes the next year', async () => {
    await voted();
    await ok(start(g.owner));
    await ok(step(g.owner, 'finish'));
    const hall = await ok(g.mari.get<HallOfFame>('/api/prizes/hall'));
    expect(hall.years.map((y) => [y.trip.year, y.results.length])).toEqual([[2027, 4]]);
    expect(hall.leaderboard.map((r) => [r.person.nickname, r.wins, r.reigning])).toEqual([
      ['Dustin', 1, true],
      ['Jess', 1, false],
      ['Marisol', 1, false],
    ]);
    const p = (await ok(g.mari.get<{ person: PersonProfile }>(`/api/people/${g.id.owner}`))).person;
    expect(p.trophies.map((t) => t.categoryName)).toEqual(['Drunk King']);
    expect(p.reigning.map((r) => r.title)).toEqual(['Drunk King 2027']);
    expect((await ok(g.jess.get<ChatState>('/api/chat'))).reigning).toEqual([
      expect.objectContaining({ userId: g.id.owner, emoji: '👑' }),
    ]);

    // 2028: Marisol takes the crown, Tumbleweed wins Funniest again.
    const next = await createTrip(g.owner, [g.id.owner], {
      name: 'Starfall',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    await going(g.t, next.id, g.owner, g.mari);
    setClock(g.t, pt(1, 26, 10, 0, 2028));
    const cats = (await view(g.mari, next.id)).categories;
    const king = cats.find((x) => x.name === 'Drunk King')!;
    const funny = cats.find((x) => x.name === 'Funniest')!;
    const mari = await nominate(g.owner, king.id, { kind: 'person', userIds: [g.id.mari] });
    const wind = await nominate(g.mari, funny.id, { kind: 'writein', name: 'tumbleweed' });
    await ok(vote(g.owner, king.id, { nomineeId: mari.id }));
    await ok(vote(g.owner, funny.id, { nomineeId: wind.id }));
    setClock(g.t, pt(1, 28, 22, 1, 2028));
    const url = `/api/prizes/trips/${next.id}`;
    await ok(g.owner.post(`${url}/ceremony/start`));
    let v = await ok(g.owner.post<CeremonyView>(`${url}/ceremony/step`, { action: 'next' }));
    expect(v.winners!.map((w) => w.name)).toEqual(['Marisol']);
    v = await ok(g.owner.post<CeremonyView>(`${url}/ceremony/step`, { action: 'next' }));
    expect(v.result!.note).toBe('Takes the crown from Dustin');
    await ok(g.owner.post(`${url}/ceremony/step`, { action: 'next' }));
    await ok(g.owner.post(`${url}/ceremony/step`, { action: 'next' }));
    v = await ok(g.owner.post<CeremonyView>(`${url}/ceremony/step`, { action: 'next' }));
    expect(v.result!.note).toBe('Again. Two years running');
    expect(v.last).toBe(true);
    await ok(g.owner.post(`${url}/ceremony/step`, { action: 'next' }));
    expect((await ok(g.jess.get<ChatState>('/api/chat'))).reigning).toEqual([]);
    expect((await ok(g.mari.get<ChatState>('/api/chat'))).reigning).toEqual([
      expect.objectContaining({ userId: g.id.mari, title: 'Drunk King 2028' }),
    ]);
  });

  it('posts and alerts once each: the start, then the winners and everyone else', async () => {
    await voted();
    await ok(start(g.owner));
    // "Voting closed" first: the hourly job hadn't run since the close.
    expect(prizePosts()).toEqual([
      { type: 'prizes_closed', tripId: g.trip.id, year: 2027 },
      { type: 'prizes_ceremony', tripId: g.trip.id, year: 2027, hostId: g.id.owner },
    ]);
    const chat = await ok(
      g.mari.get<{ messages: Array<{ system: { type: string } | null }> }>('/api/chat/messages'),
    );
    expect(chat.messages.at(-1)!.system).toMatchObject({
      type: 'prizes_ceremony',
      host: { nickname: 'Dustin' },
    });
    const body = g.t.db
      .prepare(`SELECT body FROM messages WHERE data LIKE '%prizes_ceremony%'`)
      .get() as { body: string };
    expect(body.body).toBe(
      'The 2027 ceremony is starting. Dustin is hosting: follow along in Prizes',
    );
    for (const id of [g.id.mari, g.jessId, g.id.theo]) {
      expect(prizeAlerts(g.t, id, 'prize_ceremony')).toEqual([
        expect.objectContaining({ title: 'The 2027 ceremony is starting', year: 2027 }),
      ]);
    }
    expect(prizeAlerts(g.t, g.id.owner, 'prize_ceremony')).toEqual([]);
    // Taking over or stepping doesn't announce again.
    makeTheoOrganizer();
    await ok(takeOver(g.theo));
    await ok(step(g.theo, 'finish'));
    await g.owner.post(`${base()}/reveal`);

    expect(prizePosts().map((p) => p.type)).toEqual([
      'prizes_closed',
      'prizes_ceremony',
      'prizes_done',
    ]);
    expect(prizePosts()[2]).toMatchObject({ year: 2027, awards: 3 });
    expect(
      prizeAlerts(g.t, g.id.owner)
        .filter((a) => a.type !== 'prize_nominated')
        .map((a) => [a.type, (a as Record<string, unknown>).title]),
    ).toEqual([['prize_won', 'You won Drunk King 2027!']]);
    expect(
      prizeAlerts(g.t, g.id.mari, 'prize_won').map((a) => (a as Record<string, unknown>).title),
    ).toEqual(['You and Jess won Camp Chef 2027!']);
    expect(
      prizeAlerts(g.t, g.jessId, 'prize_won').map((a) => (a as Record<string, unknown>).title),
    ).toEqual(['You and Marisol won Camp Chef 2027!']);
    expect(prizeAlerts(g.t, g.id.mari, 'prize_results')).toEqual([]);
    expect(prizeAlerts(g.t, g.id.theo, 'prize_results')).toEqual([
      expect.objectContaining({ title: 'The 2027 winners are in' }),
    ]);
    // Nothing in an alert named a winner before the end.
    expect(JSON.stringify(prizeAlerts(g.t, g.id.theo, 'prize_ceremony'))).not.toContain('Jess');
  });
  it('counts only categories with a winner in "The winners are in"', async () => {
    g = await prizeGang();
    const king = await addCategory(g.owner, g.trip.id, { name: 'Drunk King', emoji: '👑' });
    const funny = await addCategory(g.owner, g.trip.id);
    const chef = await addCategory(g.owner, g.trip.id, { name: 'Camp Chef', emoji: '🌮' });
    openVoting(g);
    const dusty = await nominate(g.mari, king, { kind: 'person', userIds: [g.id.owner] });
    // Funniest has a nominee but only a skip; Camp Chef has a nominee and no ballots at all.
    await nominate(g.owner, funny, { kind: 'person', userIds: [g.id.mari] });
    await nominate(g.owner, chef, { kind: 'person', userIds: [g.jessId] });
    await ok(vote(g.mari, king, { nomineeId: dusty.id }));
    await ok(vote(g.jess, funny, { skip: true }));
    setClock(g.t, CLOSES + 60_000);
    await ok(g.owner.post<PrizesView>(`${base()}/reveal`));

    expect(prizePosts().find((p) => p.type === 'prizes_done')).toMatchObject({
      year: 2027,
      awards: 1,
    });
    expect(awardsCount(g.t.db, g.trip.id)).toBe(1);
    const body = g.t.db
      .prepare(`SELECT body FROM messages WHERE data LIKE '%prizes_done%'`)
      .get() as { body: string };
    expect(body.body).toContain('1 award');
    expect(body.body).not.toContain('3 awards');
  });
});

describe('a trip that closed with no nominees', () => {
  it('has no ceremony and no results, and last year’s crown stays', async () => {
    await voted();
    await ok(g.owner.post<PrizesView>(`${base()}/reveal`));
    // 2028 copies the list, and closes with nobody nominated.
    const next = await createTrip(g.owner, [g.id.owner], {
      name: 'Starfall',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    await going(g.t, next.id, g.owner, g.mari);
    setClock(g.t, pt(1, 28, 22, 1, 2028));
    const v = await view(g.owner, next.id);
    expect(v.phase).toBe('closed');
    expect(v.categories.length).toBeGreaterThan(0);
    expect(v.can.runCeremony).toBe(false);
    expect(
      (await ok(g.owner.get<CeremonyView>(`/api/prizes/ceremony?trip=${next.id}`))).canHost,
    ).toBe(false);
    // Home says no ceremony is coming.
    const home = await ok(g.mari.get<HomeData>('/api/home'));
    expect(home.prizes).toMatchObject({ tripId: next.id, phase: 'closed', nothingToReveal: true });

    const url = `/api/prizes/trips/${next.id}`;
    const posts = prizePosts().length;
    for (const path of ['ceremony/start', 'reveal']) {
      const res = await g.owner.post(`${url}/${path}`);
      expect(res.status).toBe(409);
      expect(res.text).toContain('Nobody was nominated, so there’s nothing to reveal.');
    }
    expect(
      g.t.db.prepare('SELECT 1 FROM prize_ceremonies WHERE trip_id = ?').get(next.id),
    ).toBeUndefined();
    expect(prizePosts().slice(posts)).toEqual([]);
    for (const id of [g.id.mari, g.jessId, g.id.theo]) {
      expect(prizeAlerts(g.t, id).filter((a) => (a as { year?: number }).year === 2028)).toEqual(
        [],
      );
    }
    // Dustin still wears the 2027 crown, until a ceremony that awards something.
    const reign = async () => (await ok(g.mari.get<ChatState>('/api/chat'))).reigning;
    expect(await reign()).toEqual([
      expect.objectContaining({ userId: g.id.owner, title: 'Drunk King 2027' }),
    ]);

    // Older data may hold one marked done anyway: it isn't a Hall of Fame year, and the crown
    // stays where it was.
    g.t.db
      .prepare(
        `INSERT INTO prize_ceremonies (trip_id, status, host_id, started_at, finished_at)
         VALUES (?, 'done', ?, ?, ?)`,
      )
      .run(next.id, g.id.owner, g.t.clock.now(), g.t.clock.now());
    expect(await reign()).toEqual([
      expect.objectContaining({ userId: g.id.owner, title: 'Drunk King 2027' }),
    ]);
    const hall = await ok(g.mari.get<HallOfFame>('/api/prizes/hall'));
    expect(hall.years.map((y) => y.trip.year)).toEqual([2027]);
    const p = (await ok(g.mari.get<{ person: PersonProfile }>(`/api/people/${g.id.owner}`))).person;
    expect(p.trophies.find((t) => t.categoryName === 'Drunk King')).toMatchObject({
      year: 2027,
      reigning: true,
    });
  });
});
