import { afterEach, describe, expect, it } from 'vitest';
import type { PrizesView, TripSetupData } from '@dg/shared';
import { createTrip } from './moneyKit';
import {
  CLOSES,
  OPENS,
  addCategory,
  goLive,
  ok,
  openVoting,
  otherGuest,
  prizeGang,
  pt,
  reveal,
  setClock,
  view,
  type PrizeGang,
} from './prizesKit';

// The Desert Olympics before and around voting: phases and the voting window, the close time,
// who sees and edits the list, suggestions, and categories carrying over.

let g: PrizeGang;
afterEach(async () => {
  await g?.t.close();
});

describe('phases and the voting window', () => {
  it('goes from none to setup, voting, closed, live and done', async () => {
    g = await prizeGang();
    let v = await view(g.mari);
    expect(v.phase).toBe('none');
    expect(v.trip).toMatchObject({ id: g.trip.id, name: 'Golden Hour', year: 2027 });
    expect(v.opensAt).toBe(OPENS);
    // 10 PM camp time the night before the trip ends.
    expect(v.closesAt).toBe(CLOSES);
    expect(v.closeMoved).toBe(false);

    await addCategory(g.owner, g.trip.id);
    expect((await view(g.mari)).phase).toBe('setup');
    setClock(g.t, OPENS - 1);
    expect((await view(g.mari)).phase).toBe('setup');
    setClock(g.t, OPENS);
    v = await view(g.mari);
    expect(v.phase).toBe('voting');
    expect(v.can).toMatchObject({ vote: true, nominate: true, suggest: false, editList: false });
    setClock(g.t, CLOSES);
    v = await view(g.owner);
    expect(v.phase).toBe('closed');
    expect(v.can).toMatchObject({ vote: false, runCeremony: true, moveClose: true });
    expect((await view(g.mari)).can.runCeremony).toBe(false);
    goLive(g.t, g.trip.id, g.id.owner);
    v = await view(g.owner);
    expect(v.phase).toBe('live');
    expect(v.ceremony).toMatchObject({ status: 'live', host: { id: g.id.owner } });
    expect(v.can.moveClose).toBe(false);
    reveal(g.t, g.trip.id, g.id.owner);
    v = await view(g.mari);
    expect(v.phase).toBe('done');
    expect(v.results).toEqual([expect.objectContaining({ name: 'Funniest', note: 'No nominees' })]);
  });

  it('closes a one-day trip at 10 PM on its only day', async () => {
    g = await prizeGang();
    const day = await createTrip(g.owner, [g.id.owner], {
      name: 'Day Trip',
      startDate: '2027-03-06',
      endDate: '2027-03-06',
    });
    const v = await view(g.mari, day.id);
    expect(v.opensAt).toBe(pt(3, 6, 0));
    expect(v.closesAt).toBe(pt(3, 6, 22));
  });

  it('lets organizers and admins move the close time, logged, until the ceremony', async () => {
    g = await prizeGang();
    await addCategory(g.owner, g.trip.id);
    const close = (c: typeof g.owner, closesAt: number | null) =>
      c.put<PrizesView>(`/api/prizes/trips/${g.trip.id}/close`, { closesAt });

    expect((await close(g.mari, CLOSES + 30 * 60_000)).status).toBe(403);
    // Not before voting opens, not later than a week after the trip.
    expect((await close(g.owner, OPENS - 60_000)).status).toBe(400);
    expect((await close(g.owner, pt(2, 7, 0))).status).toBe(400);
    expect((await close(g.owner, pt(2, 6, 23, 59))).status).toBe(200);

    let v = await ok(close(g.owner, CLOSES + 30 * 60_000));
    expect(v.closesAt).toBe(CLOSES + 30 * 60_000);
    expect(v.closeMoved).toBe(true);
    const setup = await ok(g.owner.get<TripSetupData>(`/api/trips/${g.trip.id}/setup`));
    expect(setup.voting).toMatchObject({
      opensAt: OPENS,
      closesAt: CLOSES + 30 * 60_000,
      moved: true,
      canMove: true,
    });
    expect(setup.edits[0]!.changes).toEqual([
      { field: 'Voting closes', from: 'Sat, Feb 6 at 11:59 PM', to: 'Fri, Jan 29 at 10:30 PM' },
    ]);

    // Back to the default: not "moved" anymore.
    v = await ok(close(g.owner, null));
    expect(v).toMatchObject({ closesAt: CLOSES, closeMoved: false });

    // Into the past during voting: it closes now. Later again: it reopens.
    setClock(g.t, pt(1, 28, 12));
    v = await ok(close(g.owner, pt(1, 28, 9)));
    expect(v.phase).toBe('closed');
    expect(v.closesAt).toBe(pt(1, 28, 12));
    v = await ok(close(g.owner, pt(1, 29, 20)));
    expect(v.phase).toBe('voting');
    expect(v.closesAt).toBe(pt(1, 29, 20));

    // Once the ceremony starts, it stays.
    setClock(g.t, pt(1, 29, 21));
    goLive(g.t, g.trip.id, g.id.owner);
    expect((await close(g.owner, pt(1, 29, 23))).status).toBe(409);
    const after = await ok(g.owner.get<TripSetupData>(`/api/trips/${g.trip.id}/setup`));
    expect(after.voting.canMove).toBe(false);
  });

  it('puts a moved close time back when new dates leave it out of range', async () => {
    g = await prizeGang();
    await ok(g.owner.put(`/api/prizes/trips/${g.trip.id}/close`, { closesAt: pt(2, 5, 12) }));
    const res = await g.owner.patch(`/api/trips/${g.trip.id}`, {
      startDate: '2027-01-20',
      endDate: '2027-01-23',
    });
    expect(res.status).toBe(200);
    const v = await view(g.mari);
    expect(v).toMatchObject({ closesAt: pt(1, 22, 22), closeMoved: false });
  });
});

describe('who sees and edits the list', () => {
  it('shows a trip only to people who can see it', async () => {
    g = await prizeGang();
    const cat = await addCategory(g.owner, g.trip.id);
    // Jess (a guest going) and Theo (a member not going) see it.
    expect((await view(g.jess, g.trip.id)).categories).toHaveLength(1);
    expect((await view(g.theo, g.trip.id)).can.vote).toBe(false);
    const kai = await otherGuest(g);
    expect((await kai.client.get(`/api/prizes?trip=${g.trip.id}`)).status).toBe(404);
    expect((await kai.client.get(`/api/prizes/categories/${cat}`)).status).toBe(404);
    // Without a trip: the current one (Starfall, which Kai can see).
    expect((await view(kai.client)).trip.id).toBe(kai.trip.id);
  });

  it('lets only organizers and admins change the list, before voting opens', async () => {
    g = await prizeGang();
    const add = (c: typeof g.owner, body: Record<string, unknown> = {}) =>
      c.post<PrizesView>('/api/prizes/categories', {
        tripId: g.trip.id,
        name: 'Worst Tent Setup',
        emoji: '⛺',
        loser: true,
        ...body,
      });
    expect((await add(g.mari)).status).toBe(403);
    expect((await add(g.jess)).status).toBe(403);
    expect((await add(g.owner, { emoji: 'ab' })).status).toBe(400);
    const a = await addCategory(g.owner, g.trip.id, {
      name: 'Drunk King',
      emoji: '👑',
      crown: true,
    });
    let v = await ok(add(g.owner));
    expect(v.categories.map((c) => [c.name, c.loser, c.crown, c.kinds])).toEqual([
      ['Drunk King', false, true, 'any'],
      ['Worst Tent Setup', true, false, 'any'],
    ]);
    const b = v.categories[1]!.id;
    expect(v.can).toMatchObject({ editList: true, finalize: true });

    v = await ok(
      g.owner.patch(`/api/prizes/categories/${b}`, { kinds: 'people', name: 'Worst Tent' }),
    );
    expect(v.categories[1]).toMatchObject({ name: 'Worst Tent', kinds: 'people', loser: true });
    expect((await g.mari.patch(`/api/prizes/categories/${b}`, { name: 'x' })).status).toBe(403);

    v = await ok(g.owner.put('/api/prizes/order', { tripId: g.trip.id, ids: [b, a] }));
    expect(v.categories.map((c) => c.id)).toEqual([b, a]);
    expect((await g.owner.put('/api/prizes/order', { tripId: g.trip.id, ids: [b] })).status).toBe(
      400,
    );

    v = await ok(g.owner.del(`/api/prizes/categories/${b}`));
    expect(v.categories.map((c) => [c.id, c.position])).toEqual([[a, 0]]);

    // The list locks when voting opens.
    openVoting(g);
    expect((await add(g.owner)).status).toBe(409);
    expect((await g.owner.patch(`/api/prizes/categories/${a}`, { name: 'x' })).status).toBe(409);
    expect((await g.owner.del(`/api/prizes/categories/${a}`)).status).toBe(409);
  });

  it('caps the list at 30 categories', async () => {
    g = await prizeGang();
    for (let i = 0; i < 30; i++) await addCategory(g.owner, g.trip.id, { name: `Award ${i}` });
    const res = await g.owner.post('/api/prizes/categories', {
      tripId: g.trip.id,
      name: 'One more',
      emoji: '🏆',
    });
    expect(res.status).toBe(409);
  });
});

describe('suggestions', () => {
  it('lets members and people going suggest and +1 until the list is final', async () => {
    g = await prizeGang();
    const suggest = (c: typeof g.owner, name: string) =>
      c.post<PrizesView>('/api/prizes/suggestions', { tripId: g.trip.id, name, emoji: '🌵' });
    await ok(suggest(g.mari, 'Best Camp Addition'));
    // Theo isn't going but is a member; Jess is a guest going.
    g.t.clock.advance(60_000);
    await ok(suggest(g.theo, 'Most Likely to Get Lost'));
    g.t.clock.advance(60_000);
    let v = await ok(suggest(g.jess, 'Sunrise Champion'));
    expect(v.suggestions.map((x) => x.name)).toEqual([
      'Best Camp Addition',
      'Most Likely to Get Lost',
      'Sunrise Champion',
    ]);
    const [camp, lost] = v.suggestions;

    expect(
      (await g.mari.put(`/api/prizes/suggestions/${camp!.id}/plus`, { on: true })).status,
    ).toBe(403);
    expect(
      (await g.theo.put(`/api/prizes/suggestions/${lost!.id}/plus`, { on: true })).status,
    ).toBe(403);
    await ok(g.mari.put(`/api/prizes/suggestions/${lost!.id}/plus`, { on: true }));
    v = await ok(g.jess.put(`/api/prizes/suggestions/${lost!.id}/plus`, { on: true }));
    // Most +1s first.
    expect(v.suggestions[0]).toMatchObject({
      name: 'Most Likely to Get Lost',
      plusOnes: 2,
      plussed: true,
    });
    expect(v.suggestions.find((x) => x.id === camp!.id)).toMatchObject({
      mine: false,
      canRemove: false,
    });

    // Others can't remove it; its writer can.
    expect((await g.jess.del(`/api/prizes/suggestions/${camp!.id}`)).status).toBe(403);
    // An organizer adds one to the list: it leaves the suggestions.
    v = await ok(
      g.owner.post('/api/prizes/categories', {
        tripId: g.trip.id,
        name: 'Most Likely to Get Lost',
        emoji: '🧭',
        suggestionId: lost!.id,
      }),
    );
    expect(v.categories.map((c) => c.name)).toEqual(['Most Likely to Get Lost']);
    expect(v.suggestions.map((x) => x.name)).toEqual(['Best Camp Addition', 'Sunrise Champion']);

    // Finalizing closes suggestions; reopening is allowed until voting opens.
    expect(
      (await g.mari.put(`/api/prizes/trips/${g.trip.id}/finalized`, { finalized: true })).status,
    ).toBe(403);
    v = await ok(g.owner.put(`/api/prizes/trips/${g.trip.id}/finalized`, { finalized: true }));
    expect(v.finalized).toBe(true);
    expect((await suggest(g.mari, 'Late idea')).status).toBe(409);
    expect((await view(g.mari)).can.suggest).toBe(false);
    await ok(g.owner.put(`/api/prizes/trips/${g.trip.id}/finalized`, { finalized: false }));
    await ok(suggest(g.mari, 'Late idea'));
    v = await ok(g.mari.del(`/api/prizes/suggestions/${camp!.id}`));
    expect(v.suggestions.map((x) => x.name)).not.toContain('Best Camp Addition');

    // Once voting opens, suggestions are gone from view and closed.
    openVoting(g);
    v = await view(g.mari);
    expect(v.suggestions).toEqual([]);
    expect((await suggest(g.mari, 'Too late')).status).toBe(409);
  });

  it('allows 10 open suggestions per person', async () => {
    g = await prizeGang();
    for (let i = 0; i < 10; i++) {
      await ok(
        g.mari.post('/api/prizes/suggestions', {
          tripId: g.trip.id,
          name: `Idea ${i}`,
          emoji: '💡',
        }),
      );
    }
    const res = await g.mari.post('/api/prizes/suggestions', {
      tripId: g.trip.id,
      name: 'Idea 11',
      emoji: '💡',
    });
    expect(res.status).toBe(409);
  });

  it('keeps a guest of another trip out of suggestions', async () => {
    g = await prizeGang();
    await ok(
      g.mari.post('/api/prizes/suggestions', { tripId: g.trip.id, name: 'Idea', emoji: '💡' }),
    );
    const id = (await view(g.mari)).suggestions[0]!.id;
    const kai = await otherGuest(g);
    expect((await kai.client.put(`/api/prizes/suggestions/${id}/plus`, { on: true })).status).toBe(
      404,
    );
    expect(
      (
        await kai.client.post('/api/prizes/suggestions', {
          tripId: g.trip.id,
          name: 'x',
          emoji: '💡',
        })
      ).status,
    ).toBe(404);
  });
});

describe('categories carry over', () => {
  it('copies the latest earlier trip’s list when a trip is created', async () => {
    g = await prizeGang();
    const king = await addCategory(g.owner, g.trip.id, {
      name: 'Drunk King',
      emoji: '👑',
      crown: true,
      description: 'Long live the king',
    });
    await addCategory(g.owner, g.trip.id, {
      name: 'Quote of the Trip',
      emoji: '💬',
      kinds: 'message',
    });
    const next = await createTrip(g.owner, [g.id.owner], {
      name: 'Starfall',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    const v = await view(g.mari, next.id);
    expect(v.categories.map((c) => [c.name, c.crown, c.kinds, c.description])).toEqual([
      ['Drunk King', true, 'any', 'Long live the king'],
      ['Quote of the Trip', false, 'message', ''],
    ]);
    const row = g.t.db
      .prepare('SELECT copied_from FROM prize_categories WHERE trip_id = ? AND name = ?')
      .get(next.id, 'Drunk King') as { copied_from: string };
    expect(row.copied_from).toBe(king);

    // An empty list can copy on request (once).
    expect((await g.owner.post(`/api/prizes/trips/${next.id}/copy-categories`)).status).toBe(409);
    for (const c of v.categories) await ok(g.owner.del(`/api/prizes/categories/${c.id}`));
    expect((await g.mari.post(`/api/prizes/trips/${next.id}/copy-categories`)).status).toBe(403);
    const copied = await ok(
      g.owner.post<PrizesView>(`/api/prizes/trips/${next.id}/copy-categories`),
    );
    expect(copied.categories).toHaveLength(2);
  });

  it('has nothing to copy for the first trip', async () => {
    g = await prizeGang();
    expect((await view(g.mari)).categories).toEqual([]);
    expect((await g.owner.post(`/api/prizes/trips/${g.trip.id}/copy-categories`)).status).toBe(409);
  });

  it('deletes a trip that has prizes', async () => {
    g = await prizeGang();
    await addCategory(g.owner, g.trip.id);
    const next = await createTrip(g.owner, [g.id.owner], {
      name: 'Starfall',
      startDate: '2028-01-26',
      endDate: '2028-01-29',
    });
    await ok(
      g.mari.post('/api/prizes/suggestions', { tripId: next.id, name: 'Idea', emoji: '💡' }),
    );
    const id = (await view(g.mari, next.id)).suggestions[0]!.id;
    await ok(g.theo.put(`/api/prizes/suggestions/${id}/plus`, { on: true }));
    await ok(g.owner.put(`/api/prizes/trips/${next.id}/finalized`, { finalized: true }));
    const res = await g.owner.del(`/api/trips/${next.id}`);
    expect(res.status).toBe(200);
    const left = g.t.db
      .prepare('SELECT count(*) AS n FROM prize_categories WHERE trip_id = ?')
      .get(next.id) as { n: number };
    expect(left.n).toBe(0);
    expect((await view(g.mari)).trip.id).toBe(g.trip.id);
  });
});
