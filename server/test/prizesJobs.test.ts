import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HallOfFame, PrizesBadge, PrizesView } from '@dg/shared';
import { eraseChatTrash } from '../src/chat/trash';
import { runMediaMaintenance } from '../src/media/maintenance';
import { sendPrizeReminders } from '../src/prizes/jobs';
import { PNG, connect, upload } from './chatKit';
import { DAY, MIN } from './helpers';
import { markReady } from './mediaKit';
import { createTrip } from './moneyKit';
import {
  CLOSES,
  OPENS,
  addCategory,
  nominate,
  ok,
  prizeAlerts,
  prizeGang,
  pt,
  reveal,
  say,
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

/** Close-time changes logged for Golden Hour. */
function edits() {
  return (
    g.t.db.prepare('SELECT count(*) AS n FROM trip_edits WHERE trip_id = ?').get(g.trip.id) as {
      n: number;
    }
  ).n;
}

/** The newest change logged for Golden Hour. */
function lastEdit() {
  const row = g.t.db
    .prepare(
      'SELECT changes FROM trip_edits WHERE trip_id = ? ORDER BY created_at DESC, rowid DESC',
    )
    .get(g.trip.id) as { changes: string };
  return JSON.parse(row.changes) as unknown;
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

  it('alerts someone who says they’re going overnight at the next daytime run', async () => {
    await withCategories();
    runAt(1, 27, 9);
    expect(prizeAlerts(g.t, g.id.mari, 'prize_voting_open')).toHaveLength(1);
    // Theo says he's going at 1:10 AM on day 2: no alert in the night.
    setClock(g.t, pt(1, 28, 1, 10));
    await ok(g.theo.put(`/api/trips/${g.trip.id}/rsvp`, { status: 'going' }));
    runAt(1, 28, 1, 30);
    runAt(1, 28, 2, 30);
    runAt(1, 28, 8, 30);
    expect(prizeAlerts(g.t, g.id.theo, 'prize_voting_open')).toEqual([]);
    // 9 AM: now it goes, once, and nobody else gets theirs again.
    runAt(1, 28, 9);
    runAt(1, 28, 10);
    expect(prizeAlerts(g.t, g.id.theo, 'prize_voting_open')).toEqual([
      expect.objectContaining({
        title: 'The Desert Olympics are open',
        body: '2 categories · vote by Fri 10 PM',
      }),
    ]);
    expect(prizeAlerts(g.t, g.id.mari, 'prize_voting_open')).toHaveLength(1);
    expect(posts().map((p) => p.type)).toEqual(['prizes_open']);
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

  it('changes nothing when a past close time is sent after voting closed', async () => {
    await withCategories();
    runAt(1, 29, 22, 30);
    expect(posts().map((p) => p.type)).toEqual(['prizes_closed']);
    const before = edits();
    // The next afternoon an organizer taps "+30 minutes" from Fri 10 PM: still in the past.
    setClock(g.t, pt(1, 30, 14, 13));
    const v = await ok(
      g.owner.put<PrizesView>(`/api/prizes/trips/${g.trip.id}/close`, {
        closesAt: CLOSES + 30 * MIN,
      }),
    );
    expect(v).toMatchObject({ phase: 'closed', closesAt: CLOSES, closeMoved: false });
    expect(edits()).toBe(before);
    runAt(1, 30, 15, 10);
    expect(posts().map((p) => p.type)).toEqual(['prizes_closed']);
  });

  it('closes now when "Close voting now" sends a time before now, and says so in its answer', async () => {
    await withCategories();
    // The web sends a time it knows is past (just after voting opened), whatever its own clock.
    const now = pt(1, 29, 14, 7);
    setClock(g.t, now);
    const opensAt = (await ok(g.owner.get<PrizesView>(`/api/prizes?trip=${g.trip.id}`))).opensAt;
    const v = await ok(
      g.owner.put<PrizesView>(`/api/prizes/trips/${g.trip.id}/close`, { closesAt: opensAt + 1 }),
    );
    expect(v).toMatchObject({ phase: 'closed', closesAt: now, closeMoved: true });
  });

  it('makes no closing post when voting closes on the first day (a 1- or 2-day trip)', async () => {
    await withCategories();
    // Both copy Golden Hour's list. Sat, Mar 6 – Sun, Mar 7 closes Sat 10 PM; Thu, Mar 11
    // closes at 10 PM that day.
    const weekend = await createTrip(g.owner, [g.id.owner], {
      name: 'Weekend',
      startDate: '2027-03-06',
      endDate: '2027-03-07',
    });
    const day = await createTrip(g.owner, [g.id.owner], {
      name: 'Day Trip',
      startDate: '2027-03-11',
      endDate: '2027-03-11',
    });
    const of = (tripId: string) =>
      posts()
        .filter((p) => p.tripId === tripId)
        .map((p) => p.type);
    for (const [trip, d, label] of [
      [weekend, 6, 'Sat at 10 PM'],
      [day, 11, 'Thu at 10 PM'],
    ] as const) {
      runAt(3, d, 9);
      runAt(3, d, 10);
      runAt(3, d, 21);
      expect(of(trip.id)).toEqual(['prizes_open']);
      expect(posts().find((p) => p.tripId === trip.id)).toMatchObject({ closesLabel: label });
      runAt(3, d, 22, 30);
      expect(of(trip.id)).toEqual(['prizes_open', 'prizes_closed']);
    }
  });

  it('closes now when “back to 10 PM the night before” is already past during voting', async () => {
    await withCategories();
    // Extended to Thu, Feb 4; on Wed, Feb 3 at noon an organizer puts the default back.
    await ok(g.owner.put(`/api/prizes/trips/${g.trip.id}/close`, { closesAt: pt(2, 4, 22) }));
    runAt(1, 27, 9);
    setClock(g.t, pt(2, 3, 12));
    const v = await ok(
      g.owner.put<PrizesView>(`/api/prizes/trips/${g.trip.id}/close`, { closesAt: null }),
    );
    expect(v).toMatchObject({ phase: 'closed', closesAt: pt(2, 3, 12), closeMoved: true });
    expect(lastEdit()).toEqual([
      { field: 'Voting closes', from: 'Thu, Feb 4 at 10 PM', to: 'Wed, Feb 3 at 12 PM' },
    ]);
    runAt(2, 3, 12, 30);
    runAt(2, 3, 13, 30);
    expect(posts().map((p) => p.type)).toEqual(['prizes_open', 'prizes_closed']);
  });

  it('changes nothing when the default is put back after a moved close has passed', async () => {
    await withCategories();
    // Extended to Sat 2 AM, closed; at 3 AM an organizer taps "Back to 10 PM the night before".
    await ok(g.owner.put(`/api/prizes/trips/${g.trip.id}/close`, { closesAt: pt(1, 30, 2) }));
    runAt(1, 27, 9);
    runAt(1, 30, 2, 30);
    expect(posts().map((p) => p.type)).toEqual(['prizes_open', 'prizes_closed']);
    const before = edits();
    setClock(g.t, pt(1, 30, 3));
    const v = await ok(
      g.owner.put<PrizesView>(`/api/prizes/trips/${g.trip.id}/close`, { closesAt: null }),
    );
    expect(v).toMatchObject({ phase: 'closed', closesAt: pt(1, 30, 2), closeMoved: true });
    expect(edits()).toBe(before);
    runAt(1, 30, 3, 30);
    runAt(1, 30, 4, 30);
    expect(posts().map((p) => p.type)).toEqual(['prizes_open', 'prizes_closed']);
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

  it('posts “voting closed” before the ceremony when it starts first, once', async () => {
    const { funny } = await withCategories();
    setClock(g.t, pt(1, 28, 10));
    await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    setClock(g.t, pt(1, 29, 22, 5));
    await ok(g.owner.post(`/api/prizes/trips/${g.trip.id}/ceremony/start`));
    runAt(1, 29, 22, 30);
    expect(posts().map((p) => p.type)).toEqual(['prizes_closed', 'prizes_ceremony']);
    expect(posts()[0]).toEqual({ type: 'prizes_closed', tripId: g.trip.id, year: 2027 });
  });

  it('posts “voting closed” before the results when everything is revealed first, once', async () => {
    const { funny } = await withCategories();
    setClock(g.t, pt(1, 28, 10));
    await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    setClock(g.t, pt(1, 29, 22, 5));
    await ok(g.owner.post(`/api/prizes/trips/${g.trip.id}/reveal`));
    runAt(1, 29, 22, 30);
    expect(posts().map((p) => p.type)).toEqual(['prizes_closed', 'prizes_done']);
  });

  it('doesn’t post “voting closed” twice when the job already did', async () => {
    const { funny } = await withCategories();
    setClock(g.t, pt(1, 28, 10));
    await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    runAt(1, 29, 22, 1);
    setClock(g.t, pt(1, 29, 22, 5));
    await ok(g.owner.post(`/api/prizes/trips/${g.trip.id}/ceremony/start`));
    await ok(g.owner.post(`/api/prizes/trips/${g.trip.id}/reveal`));
    expect(posts().map((p) => p.type)).toEqual(['prizes_closed', 'prizes_ceremony', 'prizes_done']);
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

describe('by the clock', () => {
  it('tells open apps when voting opens and closes, once each', async () => {
    await withCategories();
    const mari = await connect(g.t, g.mari);
    const changed = () => mari.events.filter((e) => e.type === 'prizes-changed').length;
    runAt(1, 26, 23);
    expect(changed()).toBe(0);
    // Open at midnight: the next hourly run says so (the badge and Home refetch).
    runAt(1, 27, 0, 30);
    expect(await mari.next('prizes-changed')).toEqual({
      type: 'prizes-changed',
      tripId: g.trip.id,
    });
    runAt(1, 27, 1, 30);
    runAt(1, 28, 10);
    expect(changed()).toBe(1);
    // Closed at 10 PM.
    runAt(1, 29, 22, 30);
    await mari.next('prizes-changed');
    runAt(1, 29, 23, 30);
    expect(changed()).toBe(2);
    // The badge knows both times, for apps to refetch right on time.
    expect(await ok(g.mari.get<PrizesBadge>('/api/prizes/badge'))).toMatchObject({
      opensAt: OPENS,
      closesAt: CLOSES,
    });
    mari.close();
  });
});

describe('a chat photo in Prizes, removed and erased', () => {
  it('keeps a trace for the Hall of Fame through the chat trash and Media maintenance', async () => {
    g = await prizeGang();
    const pic = await addCategory(g.owner, g.trip.id, {
      name: 'Photo of the Trip',
      emoji: '📸',
      kinds: 'media',
    });
    const funny = await addCategory(g.owner, g.trip.id);
    setClock(g.t, pt(1, 28, 10));
    const msg = await say(g.mari, {
      uploads: [{ id: await upload(g.t, g.mari, PNG, { mime: 'image/png' }), caption: 'Dunes' }],
      addToMedia: true,
    });
    const { id } = g.t.db
      .prepare('SELECT id FROM media_items WHERE message_id = ?')
      .get(msg.id) as {
      id: string;
    };
    markReady(g.t, id);
    const n = await nominate(g.owner, pic, { kind: 'media', mediaId: id });
    const wind = await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    await ok(g.owner.post(`/api/prizes/nominees/${wind.id}/evidence`, { mediaIds: [id] }), 201);
    await ok(vote(g.owner, pic, { nomineeId: n.id }));
    // An admin removes the message; 30 days on, the chat trash erases it and its photo.
    await ok(g.owner.del(`/api/chat/messages/${msg.id}`));
    setClock(g.t, CLOSES + MIN);
    reveal(g.t, g.trip.id, g.id.owner);
    const files = g.t.db.prepare('SELECT file_id FROM media_files WHERE media_id = ?').all(id) as {
      file_id: string;
    }[];
    expect(files.length).toBeGreaterThan(0);
    const removed = vi.spyOn(g.t.s.files, 'remove');
    setClock(g.t, pt(1, 28, 10) + 31 * DAY);
    expect(eraseChatTrash(g.t.s)).toBe(1);
    runMediaMaintenance(g.t.s);
    setClock(g.t, g.t.clock.now() + 31 * DAY);
    runMediaMaintenance(g.t.s);

    const row = g.t.db
      .prepare('SELECT original_file_id, deleted_at FROM media_items WHERE id = ?')
      .get(id) as { original_file_id: string | null; deleted_at: number | null } | undefined;
    expect(row).toMatchObject({ original_file_id: null });
    expect(row!.deleted_at).not.toBeNull();
    for (const f of files) expect(removed).toHaveBeenCalledWith(f.file_id);
    expect(g.t.db.prepare('SELECT 1 FROM prize_nominees WHERE id = ?').get(n.id)).toBeTruthy();
    expect(g.t.db.prepare('SELECT 1 FROM prize_evidence WHERE media_id = ?').get(id)).toBeTruthy();

    const hall = await ok(g.mari.get<HallOfFame>('/api/prizes/hall'));
    const photoOf = hall.years[0]!.results.find((r) => r.categoryId === pic)!;
    expect(photoOf.winners.map((w) => w.id)).toEqual([n.id]);
    expect(photoOf.winners[0]!.media).toMatchObject({ id, thumb: null, caption: '' });
    expect(JSON.stringify(hall)).not.toContain('/api/files/');
  });

  it('erases the words and caption Prizes copied from a removed message', async () => {
    g = await prizeGang();
    const quote = await addCategory(g.owner, g.trip.id, {
      name: 'Quote of the Trip',
      emoji: '💬',
      kinds: 'message',
    });
    const funny = await addCategory(g.owner, g.trip.id);
    setClock(g.t, pt(1, 28, 10));
    const line = await say(g.mari, 'Something nobody should keep');
    const msg = await say(g.mari, {
      uploads: [
        { id: await upload(g.t, g.mari, PNG, { mime: 'image/png' }), caption: 'Regrettable' },
      ],
      addToMedia: true,
    });
    const { id } = g.t.db
      .prepare('SELECT id FROM media_items WHERE message_id = ?')
      .get(msg.id) as {
      id: string;
    };
    markReady(g.t, id);
    const q = await nominate(g.owner, quote, { kind: 'message', messageId: line.id });
    const wind = await nominate(g.owner, funny, { kind: 'writein', name: 'Tumbleweed' });
    await ok(
      g.owner.post(`/api/prizes/nominees/${wind.id}/evidence`, {
        messageIds: [line.id],
        mediaIds: [id],
      }),
      201,
    );
    const copies = () => ({
      quote: (
        g.t.db.prepare('SELECT quote FROM prize_nominees WHERE id = ?').get(q.id) as {
          quote: string;
        }
      ).quote,
      evidence: (
        g.t.db.prepare('SELECT body FROM prize_evidence WHERE message_id = ?').all(line.id) as {
          body: string;
        }[]
      ).map((r) => r.body),
      caption: (
        g.t.db.prepare('SELECT caption FROM media_items WHERE id = ?').get(id) as {
          caption: string;
        }
      ).caption,
    });
    expect(copies()).toEqual({
      quote: 'Something nobody should keep',
      evidence: ['Something nobody should keep'],
      caption: 'Regrettable',
    });
    // An admin removes both; 30 days on, the chat trash and Media maintenance erase them.
    await ok(g.owner.del(`/api/chat/messages/${line.id}`));
    await ok(g.owner.del(`/api/chat/messages/${msg.id}`));
    const events = await connect(g.t, g.mari);
    setClock(g.t, pt(1, 28, 10) + 31 * DAY);
    expect(eraseChatTrash(g.t.s)).toBe(2);
    runMediaMaintenance(g.t.s);
    expect(copies()).toEqual({ quote: '', evidence: [''], caption: '' });
    const row = g.t.db
      .prepare('SELECT original_name, sha256, accent FROM media_items WHERE id = ?')
      .get(id);
    expect(row).toEqual({ original_name: '', sha256: null, accent: null });
    expect(await events.next('prizes-changed')).toEqual({
      type: 'prizes-changed',
      tripId: g.trip.id,
    });
    events.close();
  });
});
