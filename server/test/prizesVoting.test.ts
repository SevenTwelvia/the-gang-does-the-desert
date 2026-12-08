import { afterEach, describe, expect, it } from 'vitest';
import type {
  ChatMessage,
  HomeData,
  MediaItem,
  PrizeCategoryView,
  PrizePickList,
  PrizesBadge,
  PrizeTargets,
} from '@dg/shared';
import { connect, messages } from './chatKit';
import { addMember, type Client } from './helpers';
import { going } from './moneyKit';
import {
  CLOSES,
  OPENS,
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
  say,
  setClock,
  view,
  vote,
  type PrizeGang,
} from './prizesKit';

// Nominees, evidence and votes while voting is open: the self rules, duplicates, any kind in
// any category, secrecy, removing nominees, and Media items and chat messages in use.

let g: PrizeGang;
afterEach(async () => {
  await g?.t.close();
});

/** Funniest (anything), Photo of the Trip (media) and Quote of the Trip (messages). */
async function setup() {
  g = await prizeGang();
  const funny = await addCategory(g.owner, g.trip.id);
  const photoCat = await addCategory(g.owner, g.trip.id, {
    name: 'Photo of the Trip',
    emoji: '📸',
  });
  const quote = await addCategory(g.owner, g.trip.id, {
    name: 'Quote of the Trip',
    emoji: '💬',
  });
  const people = await addCategory(g.owner, g.trip.id, {
    name: 'Camp Chef',
    emoji: '🌮',
  });
  return { funny, photoCat, quote, people };
}

const add = (c: typeof g.owner, id: string, body: Record<string, unknown>) =>
  c.post<PrizeCategoryView>(`/api/prizes/categories/${id}/nominees`, body);

describe('nominees', () => {
  it('takes people, teams and write-ins, never yourself or a team you’re on', async () => {
    const { funny } = await setup();
    // Not before voting opens.
    expect((await add(g.mari, funny, { kind: 'writein', name: 'The wind' })).status).toBe(409);
    openVoting(g);
    expect((await add(g.mari, funny, { kind: 'person', userIds: [g.id.mari] })).status).toBe(409);
    expect(
      (await add(g.mari, funny, { kind: 'team', userIds: [g.id.owner, g.id.mari] })).status,
    ).toBe(409);
    // Theo isn't going: can't be nominated, and can't nominate.
    expect((await add(g.mari, funny, { kind: 'person', userIds: [g.id.theo] })).status).toBe(409);
    expect((await add(g.theo, funny, { kind: 'writein', name: 'The wind' })).status).toBe(403);
    expect((await add(g.mari, funny, { kind: 'team', userIds: [g.id.owner] })).status).toBe(400);

    const dusty = await nominate(g.mari, funny, {
      kind: 'person',
      userIds: [g.id.owner],
      forText: 'the taco bar',
    });
    expect(dusty).toMatchObject({ kind: 'person', name: 'Dustin', forText: 'the taco bar' });
    // Jess (a guest going) nominates a team, and can be on one.
    const team = await nominate(g.jess, funny, {
      kind: 'team',
      userIds: [g.id.mari, g.id.owner],
    });
    expect(team.people.map((p) => p.id).sort()).toEqual([g.id.owner, g.id.mari].sort());
    const wind = await nominate(g.owner, funny, { kind: 'writein', name: 'The Wind' });
    expect(wind).toMatchObject({ kind: 'writein', name: 'The Wind', people: [] });

    // The same nominee twice: the same person, the team in any order, the write-in in any case.
    for (const body of [
      { kind: 'person', userIds: [g.id.owner] },
      { kind: 'team', userIds: [g.id.owner, g.id.mari] },
      { kind: 'writein', name: 'the wind' },
    ]) {
      const res = await add(g.jess, funny, body);
      expect(res.status).toBe(409);
      expect(res.text).toContain('Already nominated: add evidence instead');
    }

    // Each person sees what they're part of.
    const asMari = await category(g.mari, funny);
    expect(asMari.nominees.map((n) => [n.name, n.mine, n.can.vote])).toEqual([
      ['Dustin', false, true],
      [team.name, true, false],
      ['The Wind', false, true],
    ]);
    // Theo (not going) sees the ballot read-only.
    const asTheo = await category(g.theo, funny);
    expect(asTheo.can).toEqual({ vote: false, nominate: false });

    // After close: no more.
    setClock(g.t, CLOSES);
    expect((await add(g.jess, funny, { kind: 'writein', name: 'Sunburn' })).status).toBe(409);
  });

  it('caps a category at 40 nominees, each category on its own', async () => {
    const { funny, people } = await setup();
    openVoting(g);
    for (let i = 1; i <= 40; i++)
      await nominate(g.owner, funny, { kind: 'writein', name: `Thing ${i}` });
    const res = await add(g.mari, funny, { kind: 'writein', name: 'Thing 41' });
    expect(res.status).toBe(409);
    expect(res.text).toContain('That’s 40 nominees, the most a category can have.');
    expect((await category(g.mari, funny)).nominees).toHaveLength(40);
    // Another category of the trip still takes them.
    await nominate(g.owner, people, { kind: 'person', userIds: [g.id.mari] });
  });

  it('takes teams of up to 10 people going', async () => {
    const { funny } = await setup();
    const more: Client[] = [];
    for (let i = 1; i <= 9; i++) {
      const who = { firstName: `Camper${i}`, lastName: 'Test', username: `camper${i}` };
      more.push((await addMember(g.t, g.owner, who)).client);
    }
    await going(g.t, g.trip.id, ...more);
    const ids = [g.id.owner, g.id.mari];
    for (const c of more) ids.push((await ok(c.get<{ me: { id: string } }>('/api/me'))).me.id);
    openVoting(g);
    // Jess nominates: 11 people is too many, 10 is a team, and a repeat isn't another person.
    expect((await add(g.jess, funny, { kind: 'team', userIds: ids })).status).toBe(400);
    const ten = ids.slice(0, 10);
    const nine = await ok(
      add(g.jess, funny, { kind: 'team', userIds: [...ten.slice(0, 9), ten[0]] }),
      201,
    );
    expect(nine.nominees.map((n) => n.people.length)).toEqual([9]);
    const all = await ok(add(g.jess, funny, { kind: 'team', userIds: ten }), 201);
    expect(all.nominees.map((n) => n.people.length).sort((a, b) => a - b)).toEqual([9, 10]);
  });

  it('takes every kind of nominee in every category', async () => {
    const { photoCat, quote, people } = await setup();
    openVoting(g);
    expect((await add(g.mari, photoCat, { kind: 'person', userIds: [g.id.owner] })).status).toBe(
      201,
    );
    expect((await add(g.mari, quote, { kind: 'writein', name: 'x' })).status).toBe(201);
    const item = await photo(g.t, g.owner, g.trip.id);
    expect((await add(g.mari, people, { kind: 'media', mediaId: item.id })).status).toBe(201);
    const line = await say(g.owner, 'Who brought the ice');
    expect((await add(g.mari, people, { kind: 'message', messageId: line.id })).status).toBe(201);
  });

  it('takes others’ ready photos of this trip, not your own or hidden ones', async () => {
    const { photoCat } = await setup();
    const mine = await photo(g.t, g.mari, g.trip.id, 'sunset over camp');
    const dustys = await photo(g.t, g.owner, g.trip.id, 'the hammock tower');
    const hidden = await photo(g.t, g.owner, g.trip.id);
    await ok(g.owner.put(`/api/media/items/${hidden.id}/hidden`, { hidden: true }));
    openVoting(g);
    expect((await add(g.mari, photoCat, { kind: 'media', mediaId: mine.id })).status).toBe(409);
    expect((await add(g.mari, photoCat, { kind: 'media', mediaId: hidden.id })).status).toBe(404);
    expect((await add(g.jess, photoCat, { kind: 'media', mediaId: hidden.id })).status).toBe(404);
    const n = await nominate(g.mari, photoCat, { kind: 'media', mediaId: dustys.id });
    expect(n).toMatchObject({ kind: 'media', name: 'Dustin', people: [{ id: g.id.owner }] });
    expect(n.media).toMatchObject({ id: dustys.id, caption: 'the hammock tower' });
    expect(n.media!.thumb).toMatch(/^\/api\/files\//);
    expect((await add(g.jess, photoCat, { kind: 'media', mediaId: dustys.id })).status).toBe(409);

    // The pickers: nominating lists only others' photos; evidence lists everyone's.
    const pick = await ok(
      g.mari.get<PrizePickList>(`/api/prizes/pick?trip=${g.trip.id}&kind=media`),
    );
    expect(pick.media.map((m) => m.id)).toEqual([dustys.id]);
    const all = await ok(
      g.mari.get<PrizePickList>(`/api/prizes/pick?trip=${g.trip.id}&kind=media&purpose=evidence`),
    );
    expect(all.media.map((m) => m.id).sort()).toEqual([dustys.id, mine.id].sort());
    const people = await ok(
      g.mari.get<PrizePickList>(`/api/prizes/pick?trip=${g.trip.id}&kind=people`),
    );
    expect(people.people.map((p) => p.nickname)).toEqual(['Dustin', 'Jess', 'Marisol']);
  });

  it('takes others’ messages from the trip’s days, keeping their words', async () => {
    const { quote } = await setup();
    const early = await say(g.owner, 'Packing the cooler');
    openVoting(g);
    const mine = await say(g.mari, 'I am one with the dust');
    const line = await say(g.owner, 'Nobody touches the hot sauce');
    expect((await add(g.mari, quote, { kind: 'message', messageId: early.id })).status).toBe(409);
    expect((await add(g.mari, quote, { kind: 'message', messageId: mine.id })).status).toBe(409);
    const n = await nominate(g.mari, quote, { kind: 'message', messageId: line.id });
    expect(n.message).toMatchObject({
      id: line.id,
      text: 'Nobody touches the hot sauce',
      author: { id: g.id.owner },
      unavailable: false,
    });
    expect(n.people.map((p) => p.id)).toEqual([g.id.owner]);
    const pick = await ok(
      g.mari.get<PrizePickList>(`/api/prizes/pick?trip=${g.trip.id}&kind=message&q=hot`),
    );
    expect(pick.messages.map((m) => m.id)).toEqual([line.id]);

    // What the chat offers on a message: nominate others' (not your own), evidence anywhere.
    const targets = await ok(g.mari.get<PrizeTargets>(`/api/prizes/targets?messageId=${line.id}`));
    expect(targets.nominate).toEqual([
      expect.objectContaining({ name: 'Funniest', already: false }),
      expect.objectContaining({ name: 'Photo of the Trip', already: false }),
      expect.objectContaining({ name: 'Quote of the Trip', already: true }),
      expect.objectContaining({ name: 'Camp Chef', already: false }),
    ]);
    const own = await ok(g.mari.get<PrizeTargets>(`/api/prizes/targets?messageId=${mine.id}`));
    expect(own.nominate).toEqual([]);
    // Theo isn't going: nothing to offer.
    const theo = await ok(g.theo.get<PrizeTargets>(`/api/prizes/targets?messageId=${line.id}`));
    expect(theo).toMatchObject({ nominate: [], evidence: [] });
  });

  it('quotes a message without its formatting marks, keeping a spoiler hidden', async () => {
    const { quote, funny } = await setup();
    openVoting(g);
    const line = await say(g.owner, 'Who ate the cake? ||it was Chef||\n*obviously*');
    const plain = 'Who ate the cake? ▒▒▒ obviously';
    const n = await nominate(g.mari, quote, { kind: 'message', messageId: line.id });
    expect(n.message!.text).toBe(plain);
    // As evidence too.
    const wind = await nominate(g.mari, funny, { kind: 'writein', name: 'Tumbleweed' });
    const v = await ok(
      g.mari.post<PrizeCategoryView>(`/api/prizes/nominees/${wind.id}/evidence`, {
        messageIds: [line.id],
      }),
      201,
    );
    expect(v.nominees.find((x) => x.id === wind.id)!.evidence[0]!.message!.text).toBe(plain);
    const pick = await ok(
      g.mari.get<PrizePickList>(`/api/prizes/pick?trip=${g.trip.id}&kind=message`),
    );
    expect(pick.messages.find((m) => m.id === line.id)!.text).toBe(plain);
    // The hidden words don't match a search, and nowhere in Prizes gives them away.
    const found = await ok(
      g.mari.get<PrizePickList>(`/api/prizes/pick?trip=${g.trip.id}&kind=message&q=chef`),
    );
    expect(found.messages).toEqual([]);
    const ballot = await category(g.jess, quote);
    expect(JSON.stringify(ballot)).not.toContain('it was Chef');
    expect(ballot.nominees[0]!.message!.text).toBe(plain);
  });

  it('searches the whole trip in the pickers, not only the newest', async () => {
    await setup();
    openVoting(g);
    const old = await say(g.owner, 'Day one: the van smells like sunscreen forever');
    const item = await photo(g.t, g.owner, g.trip.id, 'Day one sunscreen sunrise');
    // Then a busy chat and a full camera roll, all newer.
    const { n: seq } = g.t.db.prepare('SELECT max(seq) AS n FROM messages').get() as { n: number };
    const said = g.t.db.prepare(
      `INSERT INTO messages (id, seq, rev, author_id, kind, body, written_at, created_at)
       VALUES (?, ?, ?, ?, 'text', ?, ?, ?)`,
    );
    const row = g.t.db.prepare('SELECT * FROM media_items WHERE id = ?').get(item.id) as Record<
      string,
      unknown
    >;
    const cols = Object.keys(row);
    const shot = g.t.db.prepare(
      `INSERT INTO media_items (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    );
    const later = (i: number) => old.writtenAt + 1000 + i;
    g.t.db.transaction(() => {
      for (let i = 0; i < 2100; i++) {
        said.run(
          `busy-${i}`,
          seq + 1 + i,
          seq + 1 + i,
          g.id.owner,
          `Chatter ${i}`,
          later(i),
          later(i),
        );
      }
      for (let i = 0; i < 600; i++) {
        const copy: Record<string, unknown> = {
          ...row,
          id: `shot-${i}`,
          caption: `Shot ${i}`,
          upload_id: null,
          taken_at: Number(row.taken_at) + 1000 + i,
        };
        shot.run(...cols.map((c) => copy[c]));
      }
    })();
    setClock(g.t, pt(1, 28, 12));
    const pick = (kind: string, q: string) =>
      ok(g.mari.get<PrizePickList>(`/api/prizes/pick?trip=${g.trip.id}&kind=${kind}&q=${q}`));
    expect((await pick('message', 'sunscreen')).messages.map((m) => m.id)).toEqual([old.id]);
    expect((await pick('media', 'sunscreen')).media.map((m) => m.id)).toEqual([item.id]);
    // With no search, the newest; with a broad one, still capped.
    const all = await ok(
      g.mari.get<PrizePickList>(`/api/prizes/pick?trip=${g.trip.id}&kind=message`),
    );
    expect(all.messages).toHaveLength(100);
    expect(all.messages[0]!.text).toBe('Chatter 2099');
    expect((await pick('media', 'shot')).media).toHaveLength(200);
  });

  it('tells the people nominated once, not whoever added it', async () => {
    const { funny } = await setup();
    openVoting(g);
    const team = await nominate(g.jess, funny, { kind: 'team', userIds: [g.id.mari, g.id.owner] });
    expect(prizeAlerts(g.t, g.id.mari, 'prize_nominated')).toEqual([
      expect.objectContaining({
        title: 'Jess nominated you for Funniest',
        nomineeId: team.id,
        url: `/games?trip=${g.trip.id}`,
      }),
    ]);
    expect(prizeAlerts(g.t, g.id.owner, 'prize_nominated')).toHaveLength(1);
    expect(prizeAlerts(g.t, g.jessId)).toEqual([]);
    const list = await ok(
      g.mari.get<{ notifications: { type: string }[] }>('/api/notifications?kind=prizes'),
    );
    expect(list.notifications.map((n) => n.type)).toEqual(['prize_nominated']);
  });
});

describe('evidence', () => {
  it('adds reasons, photos and messages, never on a nominee you’re part of', async () => {
    const { funny } = await setup();
    const mine = await photo(g.t, g.mari, g.trip.id);
    openVoting(g);
    const msg = await say(g.jess, 'Did you see that tent fly away');
    const wind = await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    const dusty = await nominate(g.mari, funny, { kind: 'person', userIds: [g.id.owner] });
    const ev = (c: typeof g.owner, id: string, body: Record<string, unknown>) =>
      c.post<PrizeCategoryView>(`/api/prizes/nominees/${id}/evidence`, body);

    expect((await ev(g.mari, wind.id, {})).status).toBe(400);
    // Your own photo is fine as evidence.
    const v = await ok(
      ev(g.mari, wind.id, {
        reason: 'the hot tub made of a stock tank',
        mediaIds: [mine.id],
        messageIds: [msg.id],
      }),
      201,
    );
    const evidence = v.nominees.find((n) => n.id === wind.id)!.evidence;
    expect(evidence.map((e) => e.kind)).toEqual(['reason', 'media', 'message']);
    expect(evidence[0]).toMatchObject({
      body: 'the hot tub made of a stock tank',
      canRemove: true,
    });
    expect(evidence[2]!.message).toMatchObject({ text: 'Did you see that tent fly away' });
    // The same photo (or message) again adds nothing, and says so rather than "Added".
    for (const body of [{ mediaIds: [mine.id] }, { messageIds: [msg.id] }]) {
      const again = await ev(g.jess, wind.id, body);
      expect(again.status).toBe(409);
      expect(again.text).toContain('That’s already evidence for this nominee.');
    }
    // With something new beside it, only the new piece is added.
    const more = await ok(ev(g.jess, wind.id, { reason: 'it rolled', mediaIds: [mine.id] }), 201);
    expect(more.nominees.find((n) => n.id === wind.id)!.evidence).toHaveLength(4);

    // Dustin is the nominee: no evidence from him. Theo isn't going.
    expect((await ev(g.owner, dusty.id, { reason: 'trust me' })).status).toBe(409);
    expect((await ev(g.theo, wind.id, { reason: 'go wind' })).status).toBe(403);

    // Removed by whoever added it, organizers and admins.
    const reasonId = evidence[0]!.id;
    expect((await g.jess.del(`/api/prizes/evidence/${reasonId}`)).status).toBe(403);
    await ok(g.owner.del(`/api/prizes/evidence/${reasonId}`));
    setClock(g.t, CLOSES);
    expect((await g.mari.del(`/api/prizes/evidence/${evidence[1]!.id}`)).status).toBe(409);
  });

  it('offers several photos at once as evidence (Media’s select mode)', async () => {
    const { funny, photoCat } = await setup();
    const a = await photo(g.t, g.owner, g.trip.id);
    const b = await photo(g.t, g.owner, g.trip.id);
    const c = await photo(g.t, g.owner, g.trip.id);
    const hidden = await photo(g.t, g.owner, g.trip.id);
    openVoting(g);
    await ok(g.owner.put(`/api/media/items/${hidden.id}/hidden`, { hidden: true }));
    const wind = await nominate(g.mari, funny, { kind: 'writein', name: 'Tumbleweed' });
    const shot = await nominate(g.mari, photoCat, { kind: 'media', mediaId: a.id });
    await ok(g.mari.post(`/api/prizes/nominees/${wind.id}/evidence`, { mediaIds: [a.id] }), 201);
    // A photo nominee isn't its own evidence: nothing to add.
    expect(
      (await g.jess.post(`/api/prizes/nominees/${shot.id}/evidence`, { mediaIds: [a.id] })).status,
    ).toBe(409);
    const targets = (ids: string[]) =>
      g.jess.get<PrizeTargets>(`/api/prizes/targets?mediaIds=${ids.join(',')}`);
    const already = (t: PrizeTargets) =>
      Object.fromEntries(t.evidence.flatMap((x) => x.nominees.map((n) => [n.id, n.already])));

    // A is already Tumbleweed's evidence and is the photo nominee, but B and C aren't: both
    // stay open, and a batch nominates nothing.
    const batch = await ok(targets([a.id, b.id, c.id]));
    expect(batch.nominate).toEqual([]);
    expect(already(batch)).toEqual({ [wind.id]: false, [shot.id]: false });
    // A alone is already there on both.
    const one = await ok(targets([a.id]));
    expect(already(one)).toEqual({ [wind.id]: true, [shot.id]: true });
    await ok(
      g.jess.post(`/api/prizes/nominees/${wind.id}/evidence`, { mediaIds: [a.id, b.id, c.id] }),
      201,
    );
    expect(already(await ok(targets([a.id, b.id, c.id])))[wind.id]).toBe(true);
    expect(already(await ok(targets([c.id, a.id])))[wind.id]).toBe(true);

    // One the batch can't use (hidden, so only its uploader sees it): nothing to add to, as
    // adding would refuse them all. To anyone else it isn't there.
    expect(
      await ok(g.owner.get<PrizeTargets>(`/api/prizes/targets?mediaIds=${b.id},${hidden.id}`)),
    ).toMatchObject({ nominate: [], evidence: [] });
    expect((await targets([b.id, hidden.id])).status).toBe(404);
    // Either one item or a batch, and never too many.
    expect((await g.jess.get(`/api/prizes/targets?mediaId=${a.id}&mediaIds=${b.id}`)).status).toBe(
      400,
    );
    const many = Array.from({ length: 21 }, (_, i) => `x${i}`).join(',');
    expect((await g.jess.get(`/api/prizes/targets?mediaIds=${many}`)).status).toBe(400);
  });

  it('caps evidence at 30 pieces per nominee', async () => {
    const { funny } = await setup();
    openVoting(g);
    const wind = await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    for (let i = 0; i < 30; i++) {
      await ok(
        g.mari.post(`/api/prizes/nominees/${wind.id}/evidence`, { reason: `No. ${i}` }),
        201,
      );
    }
    const res = await g.mari.post(`/api/prizes/nominees/${wind.id}/evidence`, { reason: 'More' });
    expect(res.status).toBe(409);
  });
});

describe('votes', () => {
  it('votes, skips, clears and changes, never for yourself or your team', async () => {
    const { funny, people } = await setup();
    openVoting(g);
    const dusty = await nominate(g.mari, funny, { kind: 'person', userIds: [g.id.owner] });
    const team = await nominate(g.jess, funny, { kind: 'team', userIds: [g.id.mari, g.id.owner] });
    const wind = await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    await nominate(g.owner, people, { kind: 'writein', name: 'The grill' });

    expect((await vote(g.owner, funny, { nomineeId: dusty.id })).status).toBe(409);
    const own = await vote(g.mari, funny, { nomineeId: team.id });
    expect(own.status).toBe(409);
    expect(own.text).toContain('You can’t vote for a team you’re on.');
    expect((await vote(g.theo, funny, { nomineeId: wind.id })).status).toBe(403);

    let v = await ok(vote(g.mari, funny, { nomineeId: dusty.id }));
    expect(v.category.myVote).toEqual({ nomineeId: dusty.id, title: 'Dustin' });
    v = await ok(vote(g.mari, funny, { nomineeId: wind.id }));
    expect(v.category.myVote).toEqual({ nomineeId: wind.id, title: 'Tumbleweed' });
    v = await ok(vote(g.mari, funny, { skip: true }));
    expect(v.category.myVote).toBe('skipped');
    let all = await view(g.mari);
    expect(all.progress).toEqual({ voted: 0, skipped: 1, waiting: 1 });
    expect(all.turnout).toEqual({ voted: 1, going: 3 });
    v = await ok(vote(g.mari, funny, { clear: true }));
    expect(v.category.myVote).toBeNull();
    // Clearing her only ballot takes her out of the turnout again.
    expect((await view(g.owner)).turnout).toEqual({ voted: 0, going: 3 });

    // The guest going votes too; turnout counts people going who voted or skipped.
    await ok(vote(g.jess, funny, { nomineeId: dusty.id }));
    await ok(vote(g.mari, people, { skip: true }));
    all = await view(g.owner);
    expect(all.turnout).toEqual({ voted: 2, going: 3 });
    expect(all.progress).toEqual({ voted: 0, skipped: 0, waiting: 2 });

    // The badge and Home: categories waiting for a vote or skip.
    expect(await ok(g.owner.get<PrizesBadge>('/api/prizes/badge'))).toEqual({
      waiting: 2,
      live: false,
      tripId: g.trip.id,
      opensAt: OPENS,
      closesAt: CLOSES,
    });
    expect((await ok(g.theo.get<PrizesBadge>('/api/prizes/badge'))).waiting).toBe(0);
    const home = await ok(g.mari.get<HomeData>('/api/home'));
    expect(home.prizes).toMatchObject({
      tripId: g.trip.id,
      phase: 'voting',
      closesAt: CLOSES,
      progress: { voted: 0, skipped: 1, waiting: 1 },
      results: null,
    });

    // Closed: no more changes, but the viewer still sees their own pick.
    setClock(g.t, CLOSES);
    expect((await vote(g.jess, funny, { nomineeId: wind.id })).status).toBe(409);
    expect((await category(g.jess, funny)).category.myVote).toEqual({
      nomineeId: dusty.id,
      title: 'Dustin',
    });
  });

  it('never sends votes, counts or voters before the reveal', async () => {
    const { funny, quote } = await setup();
    openVoting(g);
    const line = await say(g.owner, 'Nobody touches the hot sauce');
    const dusty = await nominate(g.mari, funny, { kind: 'person', userIds: [g.id.owner] });
    await nominate(g.mari, quote, { kind: 'message', messageId: line.id });
    await ok(vote(g.mari, funny, { nomineeId: dusty.id }));
    await ok(vote(g.jess, funny, { nomineeId: dusty.id }));
    for (const at of [pt(1, 28, 12), CLOSES + 60_000]) {
      setClock(g.t, at);
      for (const c of [g.owner, g.mari, g.theo, g.jess]) {
        for (const url of [
          '/api/prizes',
          `/api/prizes/categories/${funny}`,
          `/api/prizes/categories/${quote}`,
          '/api/prizes/badge',
          '/api/prizes/hall',
          '/api/home',
          `/api/prizes/targets?messageId=${line.id}`,
        ]) {
          const res = await c.get(url);
          expect(res.status).toBe(200);
          for (const key of ['"votes"', '"voters"', '"ballots"', '"winners"', '"skipped":[']) {
            expect(res.text, `${url} has ${key}`).not.toContain(key);
          }
        }
      }
      // Dustin (the nominee, who didn't vote) sees no pick; Marisol sees only her own.
      expect((await category(g.owner, funny)).category.myVote).toBeNull();
      expect((await category(g.theo, funny)).category.myVote).toBeNull();
    }
  });

  it('clears votes for a removed nominee and tells those voters', async () => {
    const { funny } = await setup();
    openVoting(g);
    const wind = await nominate(g.jess, funny, { kind: 'writein', name: 'Tumbleweed' });
    await ok(vote(g.mari, funny, { nomineeId: wind.id }));
    await ok(vote(g.owner, funny, { nomineeId: wind.id }));
    expect((await view(g.jess)).turnout).toEqual({ voted: 2, going: 3 });
    // Only whoever added it, organizers and admins.
    expect((await g.mari.del(`/api/prizes/nominees/${wind.id}`)).status).toBe(403);
    const v = await ok(g.jess.del<PrizeCategoryView>(`/api/prizes/nominees/${wind.id}`));
    expect(v.nominees).toEqual([]);
    expect((await category(g.mari, funny)).category.myVote).toBeNull();
    // They still count as having voted: a lower turnout would tell whoever removed it that
    // people had voted for it, while ballots are secret.
    expect((await view(g.jess)).turnout).toEqual({ voted: 2, going: 3 });
    expect(prizeAlerts(g.t, g.id.mari, 'prize_vote_removed')).toEqual([
      expect.objectContaining({
        title: 'Your vote in Funniest was for a nominee that was removed',
        body: 'Vote again before Fri 10 PM',
      }),
    ]);
    expect(prizeAlerts(g.t, g.id.owner, 'prize_vote_removed')).toHaveLength(1);
    expect(prizeAlerts(g.t, g.jessId, 'prize_vote_removed')).toEqual([]);

    // An organizer removes anyone's; after close, nobody does.
    const dusty = await nominate(g.mari, funny, { kind: 'person', userIds: [g.id.owner] });
    const grill = await nominate(g.mari, funny, { kind: 'writein', name: 'The grill' });
    await ok(g.owner.del(`/api/prizes/nominees/${grill.id}`));
    setClock(g.t, CLOSES);
    expect((await g.mari.del(`/api/prizes/nominees/${dusty.id}`)).status).toBe(409);
  });
});

describe('in use', () => {
  it('keeps a photo used in Prizes from being deleted (hiding is fine)', async () => {
    const { funny, photoCat } = await setup();
    const item = await photo(g.t, g.owner, g.trip.id);
    const other = await photo(g.t, g.owner, g.trip.id);
    openVoting(g);
    await nominate(g.mari, photoCat, { kind: 'media', mediaId: item.id });
    const wind = await nominate(g.mari, funny, { kind: 'writein', name: 'Tumbleweed' });
    await ok(
      g.jess.post(`/api/prizes/nominees/${wind.id}/evidence`, { mediaIds: [other.id] }),
      201,
    );

    const a = await ok(g.owner.get<MediaItem>(`/api/media/items/${item.id}`));
    expect(a.inUse).toEqual(['Prize nominee']);
    const b = await ok(g.owner.get<MediaItem>(`/api/media/items/${other.id}`));
    expect(b.inUse).toEqual(['Prize evidence']);
    const res = await g.owner.del(`/api/media/items/${other.id}`);
    expect(res.status).toBe(409);
    expect(res.text).toContain('Used as prize evidence · remove it there before deleting');
    expect((await g.owner.del(`/api/media/items/${item.id}`)).status).toBe(409);

    // Hidden: the nominee shows "Photo unavailable" to others.
    await ok(g.owner.put(`/api/media/items/${item.id}/hidden`, { hidden: true }));
    const n = (await category(g.mari, photoCat)).nominees[0]!;
    expect(n.media).toMatchObject({ id: item.id, thumb: null });
  });

  it('locks a nominated message from edits and unsending, but an admin can remove it', async () => {
    const { quote } = await setup();
    openVoting(g);
    const line = await say(g.mari, 'I am one with the dust');
    const other = await say(g.mari, 'Who took my hat');
    await nominate(g.jess, quote, { kind: 'message', messageId: line.id });

    const page = await messages(g.mari);
    const mine = page.messages.find((m) => m.id === line.id)!;
    expect(mine).toMatchObject({ canEdit: false, canUnsend: false });
    expect(page.messages.find((m) => m.id === other.id)).toMatchObject({
      canEdit: true,
      canUnsend: true,
    });
    const edit = await g.mari.patch(`/api/chat/messages/${line.id}`, { text: 'changed' });
    expect(edit.status).toBe(409);
    expect(edit.text).toContain('Nominated for a prize: it can’t be edited or unsent');
    expect((await g.mari.del(`/api/chat/messages/${line.id}`)).status).toBe(409);

    // An admin removes it; Prizes keeps the trace ("Message removed").
    const removed = await ok(g.owner.del<ChatMessage>(`/api/chat/messages/${line.id}`));
    expect(removed.deleted).toBe('removed');
    const n = (await category(g.mari, quote)).nominees[0]!;
    expect(n.message).toMatchObject({ id: line.id, unavailable: true, text: '' });
  });
});

describe('in use, live', () => {
  it('tells open Media screens when a photo starts or stops being used in Prizes', async () => {
    const { funny, photoCat } = await setup();
    const item = await photo(g.t, g.owner, g.trip.id);
    const other = await photo(g.t, g.owner, g.trip.id);
    openVoting(g);
    // Dustin has Media open on his phone while Marisol nominates from the ballot.
    const dustin = await connect(g.t, g.owner);
    const media = () => dustin.next('media-changed');
    const n = await nominate(g.mari, photoCat, { kind: 'media', mediaId: item.id });
    expect(await media()).toEqual({ type: 'media-changed', tripId: g.trip.id });
    const wind = await nominate(g.mari, funny, { kind: 'writein', name: 'Tumbleweed' });
    const ev = await ok(
      g.jess.post<PrizeCategoryView>(`/api/prizes/nominees/${wind.id}/evidence`, {
        mediaIds: [other.id],
      }),
      201,
    );
    expect(await media()).toEqual({ type: 'media-changed', tripId: g.trip.id });
    const evidence = ev.nominees.find((x) => x.id === wind.id)!.evidence[0]!;
    await ok(g.jess.del(`/api/prizes/evidence/${evidence.id}`));
    expect(await media()).toEqual({ type: 'media-changed', tripId: g.trip.id });
    await ok(g.mari.del(`/api/prizes/nominees/${n.id}`));
    expect(await media()).toEqual({ type: 'media-changed', tripId: g.trip.id });
    dustin.close();
    expect((await ok(g.owner.get<MediaItem>(`/api/media/items/${item.id}`))).inUse).toEqual([]);
  });

  it('tells open Prizes screens when a photo or message used there is hidden or removed', async () => {
    const { funny, photoCat, quote } = await setup();
    const item = await photo(g.t, g.owner, g.trip.id, 'the hammock tower');
    const other = await photo(g.t, g.owner, g.trip.id);
    const unused = await photo(g.t, g.owner, g.trip.id);
    openVoting(g);
    const line = await say(g.mari, 'I am one with the dust');
    const chatter = await say(g.mari, 'Who took my hat');
    await nominate(g.jess, photoCat, { kind: 'media', mediaId: item.id });
    await nominate(g.jess, quote, { kind: 'message', messageId: line.id });
    const wind = await nominate(g.mari, funny, { kind: 'writein', name: 'Tumbleweed' });
    await ok(
      g.jess.post(`/api/prizes/nominees/${wind.id}/evidence`, { mediaIds: [other.id] }),
      201,
    );
    // Marisol follows along on her phone (the ballot now, the ceremony later).
    const mari = await connect(g.t, g.mari);
    const changed = () => mari.events.filter((e) => e.type === 'prizes-changed').length;
    const prizes = async () =>
      expect(await mari.next('prizes-changed')).toEqual({
        type: 'prizes-changed',
        tripId: g.trip.id,
      });

    // A nominee hidden and shown again, evidence hidden, a new caption.
    await ok(g.owner.put(`/api/media/items/${item.id}/hidden`, { hidden: true }));
    await prizes();
    await ok(g.owner.put(`/api/media/items/${item.id}/hidden`, { hidden: false }));
    await prizes();
    await ok(g.owner.put(`/api/media/items/${other.id}/hidden`, { hidden: true }));
    await prizes();
    await ok(g.owner.patch(`/api/media/items/${item.id}`, { caption: 'the tower, at dawn' }));
    await prizes();
    // An admin removes the nominated quote, then restores it.
    await ok(g.owner.del(`/api/chat/messages/${line.id}`));
    await prizes();
    await ok(g.owner.post(`/api/chat/messages/${line.id}/restore`));
    await prizes();

    // Nothing used in Prizes: nothing said.
    const before = changed();
    await ok(g.owner.put(`/api/media/items/${unused.id}/hidden`, { hidden: true }));
    await ok(g.owner.patch(`/api/media/items/${item.id}`, { hashtags: ['camp'] }));
    await ok(g.owner.del(`/api/chat/messages/${chatter.id}`));
    await mari.next('chat');
    await new Promise((r) => setTimeout(r, 50));
    expect(changed()).toBe(before);
    mari.close();
  });

  it('keeps a nominated voice note’s transcript from being deleted', async () => {
    const { quote } = await setup();
    openVoting(g);
    const note = await say(g.mari, 'placeholder');
    // Stand in for the transcript the chat-media job writes.
    g.t.db
      .prepare(`UPDATE messages SET kind = 'voice', body = '', data = json(?) WHERE id = ?`)
      .run(
        JSON.stringify({
          voice: {
            durationMs: 5000,
            peaks: [],
            status: 'ready',
            fileId: null,
            sourceFileId: null,
            transcript: { status: 'done', text: 'The coyotes took the tortillas' },
          },
        }),
        note.id,
      );
    await nominate(g.owner, quote, { kind: 'message', messageId: note.id });
    const res = await g.mari.del(`/api/chat/messages/${note.id}/transcript`);
    expect(res.status).toBe(409);
    expect(res.text).toContain('Nominated for a prize: its transcript can’t be deleted');
    const mine = (await messages(g.mari)).messages.find((m) => m.id === note.id)!;
    expect(mine.voice!.transcript).toEqual({
      status: 'done',
      text: 'The coyotes took the tortillas',
    });
    expect(mine.canUnsend).toBe(false);
  });
});

describe('guests', () => {
  it('keeps a guest of another trip out', async () => {
    const { funny } = await setup();
    openVoting(g);
    const wind = await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    const kai = await otherGuest(g);
    expect((await kai.client.get(`/api/prizes/categories/${funny}`)).status).toBe(404);
    expect((await vote(kai.client, funny, { nomineeId: wind.id })).status).toBe(404);
    expect(
      (await kai.client.post(`/api/prizes/nominees/${wind.id}/evidence`, { reason: 'x' })).status,
    ).toBe(404);
    expect((await kai.client.del(`/api/prizes/nominees/${wind.id}`)).status).toBe(404);
    expect((await kai.client.get(`/api/prizes/pick?trip=${g.trip.id}&kind=people`)).status).toBe(
      404,
    );
  });
});
