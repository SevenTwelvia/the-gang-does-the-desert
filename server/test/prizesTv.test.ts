import { afterEach, describe, expect, it, vi } from 'vitest';
import { CODE_ALPHABET, type CeremonyView } from '@dg/shared';
import { sendPrizeReminders } from '../src/prizes/jobs';
import { TV_JOINS_PER_HOUR } from '../src/prizes/tv';
import { Client, HOUR, MIN, makeApp, type TestApp } from './helpers';
import {
  CLOSES,
  addCategory,
  nominate,
  ok,
  openVoting,
  photo,
  prizeGang,
  quoteBeforeGuest,
  setClock,
  vote,
  type PrizeGang,
} from './prizesKit';

// The TV: a 6-character code from an organizer gives a browser with no account its own
// read-only TV sign-in (an HttpOnly cookie) for one trip's ceremony, until the code would
// expire. Wrong codes are limited per address and count toward blocking. The cookie opens
// /api/tv/* and nothing else.

let g: PrizeGang;
let extra: TestApp | null = null;
afterEach(async () => {
  await g?.t.close();
  g = undefined as unknown as PrizeGang;
  await extra?.close();
  extra = null;
});

/** Voted and closed: Photo of the Trip (Marisol's photo) and Funniest (Tumbleweed). */
async function closed() {
  g = await prizeGang();
  const pic = await addCategory(g.owner, g.trip.id, {
    name: 'Photo of the Trip',
    emoji: '📸',
    kinds: 'media',
  });
  const funny = await addCategory(g.owner, g.trip.id);
  openVoting(g);
  const item = await photo(g.t, g.mari, g.trip.id, 'Sunset over the dunes');
  const n = await nominate(g.owner, pic, { kind: 'media', mediaId: item.id });
  const wind = await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
  await ok(vote(g.owner, pic, { nomineeId: n.id }));
  await ok(vote(g.mari, funny, { nomineeId: wind.id }));
  await ok(vote(g.jess, funny, { nomineeId: wind.id }));
  setClock(g.t, CLOSES + MIN);
  return { pic, funny, item };
}

const base = () => `/api/prizes/trips/${g.trip.id}`;
const newCode = (c: Client) => c.post<{ code: string; expiresAt: number }>(`${base()}/tv-code`);
const join = (tv: Client, code: string) => tv.post<CeremonyView>('/api/tv/join', { code });
const watch = (tv: Client) => tv.get<CeremonyView>('/api/tv/ceremony');
const step = (c: Client, action = 'next') =>
  ok(c.post<CeremonyView>(`${base()}/ceremony/step`, { action }));

/** A TV on the living-room network, signed out. */
const tvAt = (ip = '203.0.113.9') => new Client(g.t, { ip });

describe('codes', () => {
  it('gives organizers a code once voting has closed, stored only as a fingerprint', async () => {
    await closed();
    expect((await newCode(g.mari)).status).toBe(403);
    setClock(g.t, CLOSES - MIN);
    expect((await newCode(g.owner)).status).toBe(409);
    setClock(g.t, CLOSES + MIN);
    const { code, expiresAt } = await ok(newCode(g.owner));
    expect(code).toHaveLength(6);
    expect([...code].every((ch) => CODE_ALPHABET.includes(ch))).toBe(true);
    expect(expiresAt).toBe(g.t.clock.now() + 12 * HOUR);
    const rows = g.t.db.prepare('SELECT * FROM prize_tv_codes').all();
    expect(JSON.stringify(rows)).not.toContain(code);
  });

  it('signs a TV in with a code, signed out, and shows only the ceremony', async () => {
    await closed();
    const { code } = await ok(newCode(g.owner));
    const tv = tvAt();
    // Typed loosely: lower case, a dash, look-alikes are fine.
    const typed = `${code.slice(0, 3)}-${code.slice(3)}`.toLowerCase();
    const res = await join(tv, typed);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'none', isHost: false, canHost: false });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toContain('__Host-dg_tv=');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Domain');
    expect(g.t.db.prepare('SELECT count(*) AS n FROM prize_tv_sessions').get()).toEqual({ n: 1 });
    expect((await ok(watch(tv))).status).toBe('none');

    // The TV cookie is no account: nothing else answers it.
    for (const url of [
      '/api/prizes',
      `/api/prizes/ceremony?trip=${g.trip.id}`,
      '/api/chat',
      '/api/home',
      `/api/media/items/x`,
    ]) {
      expect((await tv.get(url)).status).toBe(401);
    }
    expect(await tv.me()).toBeNull();
    expect((await tv.post(`${base()}/ceremony/step`, { action: 'next' })).status).toBe(401);
  });

  it('uses dg_tv on plain http', async () => {
    await closed();
    const { code } = await ok(newCode(g.owner));
    const tv = new Client(g.t, { https: false, host: 'localhost:3000' });
    const res = await join(tv, code);
    expect(res.status).toBe(200);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/^dg_tv=/);
    expect(cookie).not.toContain('Secure');
    expect((await ok(watch(tv))).trip.id).toBe(g.trip.id);
  });

  it('keeps same-origin rules', async () => {
    await closed();
    const { code } = await ok(newCode(g.owner));
    const tv = tvAt();
    const res = await tv.post('/api/tv/join', { code }, { origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });
});

describe('watching', () => {
  it('shows each step as phones see it, with no ballots before their step', async () => {
    const c = await closed();
    const { code } = await ok(newCode(g.owner));
    const tv = tvAt();
    await ok(join(tv, code));
    await ok(g.owner.post(`${base()}/ceremony/start`));

    let res = await watch(tv);
    let v = res.body;
    expect(v).toMatchObject({ status: 'live', stage: 'drum', award: 1, awards: 2, ballots: 1 });
    expect(res.text).not.toContain('"voters"');
    expect(res.text).toContain('"winners":null');
    // Its photo comes through the TV's own file route, and only while it's on screen.
    const thumb = v.nominees[0]!.media!.thumb!;
    expect(thumb).toMatch(/^\/api\/tv\/files\//);
    expect(res.text).not.toContain('"/api/files/');
    const file = await tv.get(thumb);
    expect(file.status).toBe(200);
    expect((await tvAt('203.0.113.10').get(thumb)).status).toBe(404);
    expect((await tv.get('/api/tv/files/someOtherFile')).status).toBe(404);
    expect(c.item.id).toBeTruthy();

    await step(g.owner);
    res = await watch(tv);
    expect(res.body.winnerVotes).toBe(1);
    expect(res.text).not.toContain('"voters"');
    await step(g.owner);
    expect((await ok(watch(tv))).result!.rows).toHaveLength(1);
    await step(g.owner);
    res = await watch(tv);
    v = res.body;
    expect(v).toMatchObject({ award: 2, stage: 'drum', category: { name: 'Funniest' } });
    expect(res.text).not.toContain('"voters"');
    // The earlier photo isn't on screen anymore.
    expect((await tv.get(thumb)).status).toBe(404);
  });

  it('hides a quote any guest going can’t see', async () => {
    g = await prizeGang();
    const q = await quoteBeforeGuest(g);
    const { code } = await ok(newCode(g.owner));
    const tv = tvAt();
    await ok(g.owner.post(`${base()}/ceremony/start`));
    const joined = await join(tv, code);
    expect(joined.status).toBe(200);
    expect(joined.text).not.toContain(q.text);
    const unavailable = { unavailable: true, text: '' };
    for (let i = 0; i < 3; i++) {
      const res = await watch(tv);
      expect(res.status).toBe(200);
      expect(res.text).not.toContain(q.text);
      const v = res.body;
      expect(v.nominees.find((n) => n.id === q.n.id)!.message).toMatchObject(unavailable);
      expect(v.nominees.find((n) => n.id === q.wind.id)!.evidence[0]!.message).toMatchObject(
        unavailable,
      );
      for (const w of v.winners ?? []) expect(w.message).toMatchObject(unavailable);
      if (v.result) expect(v.result.note).toBe('1 vote');
      if (i < 2) await step(g.owner);
    }
    // Once Jess isn't going, the room has no one who can't see it.
    g.t.db
      .prepare("UPDATE rsvps SET status = 'not_going' WHERE trip_id = ? AND user_id = ?")
      .run(g.trip.id, g.jessId);
    const v = await ok(watch(tv));
    expect(v.winners![0]!.message).toMatchObject({ unavailable: false, text: q.text });
  });

  it('serves only the photos on screen, whatever people wrote', async () => {
    g = await prizeGang();
    const funny = await addCategory(g.owner, g.trip.id);
    openVoting(g);
    // A file nobody put in Prizes (it could be a receipt or a hidden original)…
    const other = await photo(g.t, g.mari, g.trip.id);
    const file = (
      g.t.db
        .prepare("SELECT file_id FROM media_files WHERE media_id = ? AND role = 'thumb'")
        .get(other.id) as { file_id: string }
    ).file_id;
    // …named by a write-in and a "for" line.
    const name = `/api/files/${file}`;
    const n = await nominate(g.owner, funny, { kind: 'writein', name, forText: name });
    await ok(vote(g.mari, funny, { nomineeId: n.id }));
    setClock(g.t, CLOSES + MIN);
    const { code } = await ok(newCode(g.owner));
    const tv = tvAt();
    await ok(join(tv, code));
    await ok(g.owner.post(`${base()}/ceremony/start`));
    for (let i = 0; i < 3; i++) {
      const v = await ok(watch(tv));
      // What people wrote is shown as written, never as a link.
      expect(v.nominees[0]).toMatchObject({ name, forText: name });
      expect((await tv.get(`/api/tv/files/${file}`)).status).toBe(404);
      if (i < 2) await step(g.owner);
    }
  });

  it('ends with the code: 12 hours, or an hour after the ceremony', async () => {
    await closed();
    const first = await ok(newCode(g.owner));
    const tv = tvAt();
    await ok(join(tv, first.code));
    g.t.clock.advance(12 * HOUR + MIN);
    const gone = await watch(tv);
    expect(gone.status).toBe(401);
    expect(String(gone.headers['set-cookie'])).toContain('__Host-dg_tv=;');
    expect((await join(tvAt('203.0.113.11'), first.code)).status).toBe(400);

    const { code } = await ok(newCode(g.owner));
    const tv2 = tvAt();
    await ok(join(tv2, code));
    await ok(g.owner.post(`${base()}/ceremony/start`));
    await step(g.owner, 'finish');
    g.t.clock.advance(59 * MIN);
    expect((await ok(watch(tv2))).status).toBe('done');
    g.t.clock.advance(2 * MIN);
    expect((await watch(tv2)).status).toBe(401);
    expect((await join(tvAt('203.0.113.12'), code)).status).toBe(400);
    // The hourly job tidies them away.
    sendPrizeReminders(g.t.s);
    expect(g.t.db.prepare('SELECT count(*) AS n FROM prize_tv_sessions').get()).toEqual({ n: 0 });
    expect(g.t.db.prepare('SELECT count(*) AS n FROM prize_tv_codes').get()).toEqual({ n: 0 });
  });

  it('stops every TV when an organizer says so, and signs one out', async () => {
    await closed();
    const { code } = await ok(newCode(g.owner));
    const a = tvAt();
    const b = tvAt('203.0.113.20');
    await ok(join(a, code));
    await ok(join(b, code));

    const out = await a.del('/api/tv/session');
    expect(out.status).toBe(204);
    expect((await watch(a)).status).toBe(401);
    expect((await ok(watch(b))).status).toBe('none');

    expect((await g.mari.del(`${base()}/tv`)).status).toBe(403);
    expect((await g.owner.del(`${base()}/tv`)).status).toBe(204);
    expect((await watch(b)).status).toBe(401);
    expect((await join(tvAt('203.0.113.21'), code)).status).toBe(400);
  });
});

describe('guessing', () => {
  it('refuses an address for 15 minutes after 5 wrong codes, and counts toward blocking', async () => {
    await closed();
    const { code } = await ok(newCode(g.owner));
    const strike = vi.spyOn(g.t.s.blocker, 'strike');
    const tv = tvAt();
    for (let i = 0; i < 5; i++) {
      const res = await join(tv, 'ZZZZZZ');
      expect(res.status).toBe(400);
    }
    expect(strike).toHaveBeenCalledTimes(5);
    expect(strike).toHaveBeenCalledWith('invite', '203.0.113.9', 'tv code');
    const locked = await join(tv, code);
    expect(locked.status).toBe(429);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(14 * 60);
    // Another address isn't affected.
    expect((await join(tvAt('198.51.100.7'), code)).status).toBe(200);
    g.t.clock.advance(15 * MIN + 1000);
    expect((await join(tv, code)).status).toBe(200);
  });

  it('limits TV sign-ins made with a right code, per address and per code', async () => {
    await closed();
    const { code } = await ok(newCode(g.owner));
    const sessions = () =>
      (g.t.db.prepare('SELECT count(*) AS n FROM prize_tv_sessions').get() as { n: number }).n;
    const tv = tvAt();
    for (let i = 0; i < TV_JOINS_PER_HOUR; i++) await ok(join(tv, code));
    expect(sessions()).toBe(TV_JOINS_PER_HOUR);
    const over = await join(tv, code);
    expect(over.status).toBe(429);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(50 * 60);
    expect(sessions()).toBe(TV_JOINS_PER_HOUR);

    // The code itself: three times that across addresses, then no more from anywhere.
    for (const ip of ['198.51.100.1', '198.51.100.2']) {
      for (let i = 0; i < TV_JOINS_PER_HOUR; i++) await ok(join(tvAt(ip), code));
    }
    expect(sessions()).toBe(3 * TV_JOINS_PER_HOUR);
    expect((await join(tvAt('198.51.100.3'), code)).status).toBe(429);
    expect(sessions()).toBe(3 * TV_JOINS_PER_HOUR);
    // A fresh code works from a new address, and the hour passing lets the first one in again.
    const fresh = await ok(newCode(g.owner));
    expect((await join(tvAt('198.51.100.4'), fresh.code)).status).toBe(200);
    g.t.clock.advance(HOUR + 1000);
    expect((await join(tv, code)).status).toBe(200);
  });

  it('leaves unknown TV routes to the usual not-found blocking', async () => {
    await closed();
    const strike = vi.spyOn(g.t.s.blocker, 'strike');
    expect((await tvAt().get('/api/tv/nope')).status).toBe(404);
    expect(strike).toHaveBeenCalledWith('notFound', '203.0.113.9', '/api/tv/nope');
  });
});

describe('the /tv screen', () => {
  it('is served to a signed-out browser', async () => {
    extra = await makeApp({}, { web: true });
    const res = await new Client(extra).get('/tv');
    expect(res.status).toBe(200);
    expect(res.text).toContain('<title>Desert Gang</title>');
  });
});
