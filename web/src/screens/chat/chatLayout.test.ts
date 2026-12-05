import { describe, expect, it } from 'vitest';
import type { ShownMessage } from '../../api/chat';
import {
  buildRows,
  dayLabel,
  dropNote,
  firstUnread,
  guestBanner,
  lateText,
  memberCountText,
  messageSummary,
  newArrivals,
  readUpTo,
  seenTarget,
  typingText,
  type Row,
} from './layout';
import { DUSTY, MIKE, SANDY, msg, person } from './testMessages';

// Local times, so the tests read the same in any time zone.
const at = (day: number, h: number, m: number, s = 0) => new Date(2028, 0, day, h, m, s).getTime();
const NOW = at(28, 15, 0);

const shown = (...ms: ReturnType<typeof msg>[]): ShownMessage[] =>
  ms.map((m) => ({ m, pending: null }));

const describeRows = (rows: Row[]) =>
  rows.map((r) =>
    r.type === 'msg'
      ? `${r.shown.m.id}${r.head ? '^' : ''}${r.tail ? '$' : ''}`
      : r.type === 'day'
        ? r.label
        : 'NEW',
  );

describe('the message list layout', () => {
  it('labels days in the viewer’s calendar', () => {
    expect(dayLabel(at(28, 9, 0), NOW)).toBe('Today · Fri, Jan 28');
    expect(dayLabel(at(27, 23, 59), NOW)).toBe('Yesterday · Thu, Jan 27');
    expect(dayLabel(at(20, 12, 0), NOW)).toBe('Thu, Jan 20');
    expect(dayLabel(new Date(2027, 11, 31, 12).getTime(), NOW)).toBe('Fri, Dec 31, 2027');
  });

  it('groups one person’s messages within a minute and splits at days and the unread line', () => {
    const list = shown(
      msg({ id: 'a', author: MIKE, writtenAt: at(27, 22, 0), seq: 1 }),
      msg({ id: 'b', author: MIKE, writtenAt: at(28, 11, 40, 5), seq: 2 }),
      msg({ id: 'c', author: MIKE, writtenAt: at(28, 11, 40, 50), seq: 3 }),
      msg({ id: 'd', author: MIKE, writtenAt: at(28, 11, 41, 10), seq: 4 }),
      msg({ id: 'e', author: SANDY, writtenAt: at(28, 11, 41, 20), seq: 5 }),
      msg({ id: 'f', author: SANDY, writtenAt: at(28, 11, 41, 30), seq: 6 }),
      msg({ id: 'sys', author: null, kind: 'system', writtenAt: at(28, 11, 41, 40), seq: 7 }),
    );
    const rows = buildRows(list, { readSeq: 4, meId: DUSTY.id, now: NOW });
    expect(describeRows(rows)).toEqual([
      'Yesterday · Thu, Jan 27',
      'a^$',
      'Today · Fri, Jan 28',
      'b^',
      'c$',
      'd^$',
      'NEW',
      'e^',
      'f$',
      'sys^$',
    ]);
  });

  it('puts "New messages" above the first arrival after the read point, late ones included', () => {
    const list = shown(
      msg({ id: 'old', seq: 1, writtenAt: 100 }),
      msg({ id: 'late', seq: 9, writtenAt: 200, late: true }),
      msg({ id: 'mine', seq: 10, writtenAt: 300, author: DUSTY }),
      msg({ id: 'next', seq: 11, writtenAt: 400 }),
    );
    expect(firstUnread(list, 5, DUSTY.id)).toBe('late');
    expect(firstUnread(list, 9, DUSTY.id)).toBe('next');
    expect(firstUnread(list, 11, DUSTY.id)).toBeNull();
    // Nothing unread: no line at all.
    expect(
      buildRows(list, { readSeq: 11, meId: DUSTY.id, now: NOW }).some((r) => r.type === 'new'),
    ).toBe(false);
  });

  it('says when a late message was written and when it arrived', () => {
    expect(lateText({ writtenAt: at(28, 12, 58), createdAt: at(28, 14, 9) })).toBe(
      'Written offline at 12:58 PM · arrived 2:09 PM',
    );
    expect(lateText({ writtenAt: at(27, 23, 50), createdAt: at(28, 6, 5) })).toBe(
      'Written offline at 11:50 PM · arrived Jan 28, 6:05 AM',
    );
  });

  it('puts "Seen by" under the viewer’s newest message the server has', () => {
    const list: ShownMessage[] = [
      ...shown(
        msg({ id: 'mine1', author: DUSTY, seq: 1 }),
        msg({ id: 'mine2', author: DUSTY, seq: 2, writtenAt: 2_000_000 }),
        msg({ id: 'theirs', author: MIKE, seq: 3, writtenAt: 3_000_000 }),
      ),
      { m: msg({ id: 'pending:x', author: DUSTY, writtenAt: 4_000_000 }), pending: {} as never },
    ];
    expect(seenTarget(list, DUSTY.id)).toBe('mine2');
    expect(seenTarget(list, SANDY.id)).toBeNull();
  });

  it('names who is typing', () => {
    expect(typingText([])).toBe('');
    expect(typingText(['Sandy'])).toBe('Sandy is typing…');
    expect(typingText(['Sandy', 'Chef'])).toBe('Sandy and Chef are typing…');
    expect(typingText(['Sandy', 'Chef', 'Mo'])).toBe('Several people are typing…');
  });

  it('counts members and guests who can see the chat now', () => {
    expect(memberCountText({ memberCount: 16, guestCount: 1 })).toBe('16 members + 1 guest');
    expect(memberCountText({ memberCount: 1, guestCount: 0 })).toBe('1 member');
  });

  it('tells members which guests can see the chat, and guests their own window', () => {
    const jess = person('p-jess', 'Jess');
    const sam = person('p-sam', 'Sam');
    const w = (p: typeof jess, from = at(9, 10, 0), lastDay = '2028-02-06') => ({
      person: p,
      tripId: 't',
      tripName: 'Golden Hour',
      going: true,
      from,
      to: 0,
      lastDay,
    });
    expect(guestBanner({ isGuest: false, guestWindows: [] })).toBeNull();
    expect(guestBanner({ isGuest: false, guestWindows: [w(jess)] })).toEqual({
      who: 'Jess (guest)',
      rest: 'can see the chat Jan 9 – Feb 6',
    });
    expect(guestBanner({ isGuest: false, guestWindows: [w(jess), w(sam)] })).toEqual({
      who: 'Jess and Sam (guests)',
      rest: 'can see the chat Jan 9 – Feb 6',
    });
    expect(guestBanner({ isGuest: false, guestWindows: [w(jess), w(sam, at(12, 9, 0))] })).toEqual({
      who: 'Jess and Sam (guests)',
      rest: 'can see the chat',
    });
    expect(guestBanner({ isGuest: true, guestWindows: [w(jess)] })).toEqual({
      who: 'You',
      rest: 'can see the chat Jan 9 – Feb 6',
    });
  });

  it('sums up each kind of message in a line', () => {
    expect(messageSummary(msg({ id: 'a', text: '*Meet* at the _gas station_' }))).toBe(
      'Meet at the gas station',
    );
    expect(messageSummary(msg({ id: 'a', deleted: 'unsent', text: '' }))).toBe('Message deleted');
    expect(messageSummary(msg({ id: 'a', deleted: 'removed', text: '' }))).toBe('Removed by admin');
    const video = {
      id: 'v',
      type: 'video' as const,
      status: 'ready' as const,
      file: null,
      poster: null,
      width: null,
      height: null,
      durationMs: 42_000,
      caption: 'Dust wall incoming',
      addToMedia: true,
      mediaId: null,
    };
    expect(messageSummary(msg({ id: 'a', kind: 'media', text: '', attachments: [video] }))).toBe(
      'Video · Dust wall incoming',
    );
    expect(
      messageSummary(
        msg({
          id: 'a',
          kind: 'media',
          text: 'camp',
          attachments: [
            { ...video, type: 'photo', caption: '' },
            { ...video, type: 'photo', caption: '' },
            { ...video, caption: '' },
          ],
        }),
      ),
    ).toBe('2 photos and video · camp');
    expect(
      messageSummary(
        msg({
          id: 'a',
          kind: 'voice',
          text: '',
          voice: {
            status: 'ready',
            file: null,
            durationMs: 18_000,
            peaks: [],
            transcript: { status: 'pending' },
          },
        }),
      ),
    ).toBe('Voice note · 0:18');
    expect(
      messageSummary(
        msg({
          id: 'a',
          kind: 'poll',
          text: '',
          poll: {
            question: 'Ceremony start time Sat?',
            options: [],
            total: 0,
            myVote: null,
            closedAt: null,
            canClose: false,
          },
        }),
      ),
    ).toBe('Poll: Ceremony start time Sat?');
  });
});

describe('marking the chat read', () => {
  // Dusty last read at seq 110. Mike's 111–115 arrived, then Sandy's phone delivered a message
  // written two hours earlier (seq 150): it sits above them in the chat.
  const late = msg({ id: 'late', seq: 150, author: SANDY, writtenAt: at(28, 12, 0), late: true });
  const after = [111, 112, 113, 114, 115].map((seq, i) =>
    msg({ id: `m${seq}`, seq, author: MIKE, writtenAt: at(28, 14, i) }),
  );
  const list = shown(msg({ id: 'old', seq: 110, writtenAt: at(28, 11, 0) }), late, ...after);
  const opts = (seen: string[], hasAfter = false) => ({
    readSeq: 110,
    seen: new Set(seen),
    meId: DUSTY.id,
    hasAfter,
  });

  it('doesn’t let a late message mark the unseen ones below it read', () => {
    // Opened at the late message: only it (and the one above) is on screen.
    expect(readUpTo(list, opts(['old', 'late']))).toBe(0);
    // Read down to 113: up to 113, but not the late one's 150 yet.
    expect(readUpTo(list, opts(['old', 'late', 'm111', 'm112', 'm113']))).toBe(113);
    // Everything seen: up to the late one.
    expect(readUpTo(list, opts(['old', 'late', ...after.map((m) => m.id)]))).toBe(150);
  });

  it('skips your own and deleted messages, and stays within what’s loaded', () => {
    const mine = msg({ id: 'mine', seq: 116, author: DUSTY, writtenAt: at(28, 14, 6) });
    const gone = msg({ id: 'gone', seq: 117, writtenAt: at(28, 14, 7), deleted: 'unsent' });
    const next = msg({ id: 'm118', seq: 118, writtenAt: at(28, 14, 9) });
    const all = [...list, ...shown(mine, gone, next)];
    const seenAll = ['old', 'late', ...after.map((m) => m.id), 'm118'];
    expect(readUpTo(all, opts(seenAll))).toBe(150);
    // More to load below: the late message's seq doesn't reach past what's loaded.
    expect(readUpTo(all, opts(seenAll, true))).toBe(118);
    // Nothing new seen: nothing to send.
    expect(readUpTo(all, { ...opts(['old']), readSeq: 150 })).toBe(0);
  });
});

describe('the "earlier message arrived" chip', () => {
  const a = msg({ id: 'a', seq: 10, writtenAt: at(28, 10, 0) });
  const b = msg({ id: 'b', seq: 11, writtenAt: at(28, 11, 0) });
  const older = [1, 2, 3].map((seq) => msg({ id: `o${seq}`, seq, writtenAt: at(27, 9, seq) }));

  it('doesn’t count an older page loaded by scrolling up', () => {
    const list = shown(...older, a, b);
    const top = { first: a, hasBefore: true };
    expect(newArrivals(list, { known: new Set(['a', 'b']), top, meId: DUSTY.id })).toEqual([]);
  });

  it('counts a late message from someone else, not yours or an automatic post', () => {
    const lateOne = msg({ id: 'late', seq: 12, author: SANDY, writtenAt: at(28, 10, 30) });
    const mine = msg({ id: 'mine', seq: 13, author: DUSTY, writtenAt: at(28, 10, 40) });
    const auto = msg({
      id: 'auto',
      seq: 14,
      author: null,
      kind: 'system',
      writtenAt: at(28, 10, 50),
    });
    const list = shown(a, lateOne, mine, auto, b);
    const top = { first: a, hasBefore: true };
    expect(
      newArrivals(list, { known: new Set(['a', 'b']), top, meId: DUSTY.id }).map((s) => s.m.id),
    ).toEqual(['late']);
    // With the whole chat loaded, one above the first message is news too.
    const early = msg({ id: 'early', seq: 15, author: SANDY, writtenAt: at(27, 8, 0) });
    expect(
      newArrivals(shown(early, a, b), {
        known: new Set(['a', 'b']),
        top: { first: a, hasBefore: false },
        meId: DUSTY.id,
      }).map((s) => s.m.id),
    ).toEqual(['early']);
  });
});

describe('the chat’s drop overlay', () => {
  it('says where dropped photos go, from Also add to Media', () => {
    expect(dropNote(true)).toBe(
      'Photos and videos also go to Media · switch that off in the + menu',
    );
    expect(dropNote(false)).toBe('Chat only · Also add to Media is off');
  });
});
