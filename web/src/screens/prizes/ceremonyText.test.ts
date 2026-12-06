import { describe, expect, it } from 'vitest';
import {
  zonedTime,
  type CeremonyView,
  type LeaderboardRow,
  type PersonLite,
  type PrizeNominee,
  type PrizeResult,
} from '@dg/shared/client';
import {
  announcement,
  ballotsLine,
  canGoBack,
  cleanTvCode,
  drumLine,
  hostAction,
  initialYear,
  leaderSummary,
  leaderboardRows,
  noCeremonyComing,
  nomineeLine,
  presenterNextLabel,
  reignLabel,
  resultNote,
  resultQuote,
  resultTitle,
  revealedDay,
  votesText,
  winnersTitle,
  yearLabel,
} from './ceremonyText';

const person = (id: string, nickname: string): PersonLite => ({
  id,
  nickname,
  firstName: nickname,
  lastName: 'X',
  color: '#123456',
  avatarUrl: null,
  kind: 'member',
});

const mike = person('u1', 'Big Mike');
const chef = person('u2', 'Chef');

function nominee(over: Partial<PrizeNominee> = {}): PrizeNominee {
  return {
    id: 'n1',
    categoryId: 'c1',
    kind: 'team',
    people: [mike, chef],
    name: '',
    forText: 'the taco bar',
    media: null,
    message: null,
    addedBy: mike,
    addedAt: 0,
    evidence: [],
    mine: false,
    can: { vote: false, addEvidence: false, remove: false },
    ...over,
  };
}

function view(over: Partial<CeremonyView> = {}): CeremonyView {
  return {
    trip: { id: 't1', name: 'Golden Hour', year: 2028 },
    status: 'live',
    host: mike,
    isHost: true,
    canHost: true,
    closesAt: 0,
    award: 1,
    awards: 10,
    stage: 'drum',
    category: {
      id: 'c1',
      name: 'Best Camp Addition',
      description: '',
      emoji: '🏕️',
      loser: false,
    },
    nominees: [nominee(), nominee({ id: 'n2', kind: 'writein', people: [], name: 'Tumbleweed' })],
    ballots: 14,
    winners: null,
    winnerVotes: null,
    result: null,
    last: false,
    ...over,
  };
}

function result(over: Partial<PrizeResult> = {}): PrizeResult {
  return {
    categoryId: 'c1',
    name: 'Best Camp Addition',
    emoji: '🏕️',
    loser: false,
    kinds: 'any',
    crown: false,
    winners: [nominee()],
    rows: [{ nominee: nominee(), votes: 7, voters: [] }],
    skipped: [],
    ballots: 14,
    note: 'the taco bar',
    ...over,
  };
}

describe('a ceremony with nothing to reveal', () => {
  const none = { status: 'none' as const, closesAt: 1_000 };

  it('never comes once voting closed with no nominees', () => {
    expect(noCeremonyComing(view({ ...none, awards: 0 }), 1_000)).toBe(true);
  });

  it('is still to come before the close, or with a nominee, or once started', () => {
    expect(noCeremonyComing(view({ ...none, awards: 0 }), 999)).toBe(false);
    expect(noCeremonyComing(view({ ...none, awards: 2 }), 5_000)).toBe(false);
    expect(noCeremonyComing(view({ status: 'live', closesAt: 1_000, awards: 0 }), 5_000)).toBe(
      false,
    );
  });
});

describe('the host’s button', () => {
  it('walks drum, winner, ballots, then the next award', () => {
    expect(hostAction(view())).toEqual({ label: 'Reveal the winner', action: 'next' });
    expect(hostAction(view({ stage: 'winner' })).label).toBe('Reveal the ballots');
    expect(hostAction(view({ stage: 'ballots' })).label).toBe('Next award');
  });

  it('finishes at the last ballots, or right away with no awards', () => {
    expect(hostAction(view({ stage: 'ballots', last: true }))).toEqual({
      label: 'Finish the ceremony',
      action: 'next',
    });
    expect(hostAction(view({ category: null, last: true }))).toEqual({
      label: 'Finish the ceremony',
      action: 'finish',
    });
  });

  it('has nowhere to go back to at the first drumroll', () => {
    expect(canGoBack(view())).toBe(false);
    expect(canGoBack(view({ stage: 'winner' }))).toBe(true);
    expect(canGoBack(view({ award: 2 }))).toBe(true);
    expect(canGoBack(view({ category: null }))).toBe(false);
  });

  it('labels the presenter’s button', () => {
    expect(presenterNextLabel(view())).toBe('Host: press for next, reveal the winner');
  });
});

describe('ceremony words', () => {
  it('counts the drumroll', () => {
    expect(drumLine(view())).toBe('2 nominees. 14 ballots. One winner.');
    expect(drumLine(view({ nominees: [nominee()], ballots: 1 }))).toBe(
      '1 nominee. 1 ballot. One winner.',
    );
    expect(votesText(1)).toBe('1 vote');
    expect(votesText(7)).toBe('7 votes');
  });

  it('names winners and co-winners', () => {
    expect(winnersTitle([nominee()])).toBe('Big Mike + Chef');
    expect(winnersTitle([nominee(), nominee({ kind: 'person', people: [chef] })])).toBe(
      'Big Mike + Chef and Chef',
    );
  });

  it('gives each nominee a second line', () => {
    expect(nomineeLine(nominee())).toBe('the taco bar');
    expect(nomineeLine(nominee({ kind: 'writein', forText: '' }))).toBe('a write-in');
    expect(
      nomineeLine(
        nominee({
          kind: 'message',
          forText: '',
          message: {
            id: 'm',
            author: chef,
            text: 'It’s not lost',
            note: null,
            writtenAt: 0,
            unavailable: false,
          },
        }),
      ),
    ).toBe('“It’s not lost”');
    expect(nomineeLine(nominee({ kind: 'person', forText: '' }))).toBe('');
  });

  it('announces each step', () => {
    expect(announcement(view())).toBe(
      'Award 1 of 10: Best Camp Addition. Drumroll. 2 nominees. 14 ballots. One winner.',
    );
    expect(announcement(view({ stage: 'winner', winners: [nominee()], winnerVotes: 7 }))).toBe(
      'Award 1 of 10: Best Camp Addition. And the winner is Big Mike + Chef, with 7 votes.',
    );
    expect(announcement(view({ stage: 'winner', winners: [] }))).toContain('No votes');
    expect(announcement(view({ stage: 'ballots' }))).toContain('Ballots revealed');
    expect(announcement(view({ status: 'none' }))).toBe('The ceremony hasn’t started yet.');
    expect(announcement(view({ status: 'done' }))).toContain('The winners are in');
  });
});

describe('the Hall of Fame', () => {
  const year = {
    trip: {
      id: 't1',
      name: 'Golden Hour',
      year: 2028,
      startDate: '2028-01-27',
      endDate: '2028-01-30',
      timeZone: 'America/Los_Angeles',
    },
    // 9 PM Saturday at camp: still Saturday there, Sunday in UTC.
    revealedAt: zonedTime('2028-01-29', 21 * 60, 'America/Los_Angeles'),
    results: [],
  };

  it('labels the year and when it was revealed, at camp', () => {
    expect(yearLabel(year)).toBe('2028 · Golden Hour');
    expect(revealedDay(year)).toBe('Sat, Jan 29');
    expect(ballotsLine(result(), 'Sat, Jan 29')).toBe(
      '14 ballots, no self-votes · revealed Sat, Jan 29',
    );
  });

  it('opens the year asked for, else the newest', () => {
    const older = { trip: { ...year.trip, id: 't0' } };
    expect(initialYear([year, older], 't0')).toBe('t0');
    expect(initialYear([year, older], 'nope')).toBe('t1');
    expect(initialYear([], 't0')).toBeNull();
  });

  it('says why a category has no winner', () => {
    expect(resultTitle(result())).toBe('Big Mike + Chef');
    expect(resultTitle(result({ winners: [] }))).toBe('No votes');
    expect(resultTitle(result({ winners: [], rows: [] }))).toBe('No nominees');
  });

  it('shows a quote once, on its own line', () => {
    const quote = nominee({
      kind: 'message',
      people: [chef],
      forText: '',
      message: {
        id: 'm',
        author: chef,
        text: 'I just want my beer',
        note: null,
        writtenAt: 0,
        unavailable: false,
      },
    });
    const r = result({ winners: [quote], note: '“I just want my beer”' });
    expect(resultQuote(r)).toBe('“I just want my beer”');
    expect(resultNote(r)).toBe('');
    expect(resultNote(result({ note: 'Again. Two years running' }))).toBe(
      'Again. Two years running',
    );
    expect(resultQuote(result())).toBeNull();
    expect(resultNote(result({ winners: [], rows: [], note: 'No nominees' }))).toBe('');
  });

  it('shows the top five, the crown and loser awards', () => {
    const row = (n: number): LeaderboardRow => ({
      person: person(`p${n}`, `P${n}`),
      wins: 1,
      losers: 0,
      summary: 'Funniest 2028',
      trophies: [],
      reigning: false,
    });
    const rows = Array.from({ length: 8 }, (_, i) => row(i));
    expect(leaderboardRows(rows, false)).toHaveLength(5);
    expect(leaderboardRows(rows, true)).toHaveLength(8);
    const king: LeaderboardRow = {
      ...row(9),
      reigning: true,
      trophies: [
        {
          categoryId: 'c',
          categoryName: 'Drunk King',
          emoji: '👑',
          loser: false,
          tripId: 't1',
          tripName: 'Golden Hour',
          year: 2028,
          shared: false,
          reigning: true,
        },
      ],
    };
    expect(reignLabel(king)).toBe('reigning Drunk King');
    expect(reignLabel(row(1))).toBeNull();
    expect(leaderSummary({ summary: 'First to Bed ×2', losers: 2 })).toBe(
      'First to Bed ×2 · 2 loser awards',
    );
    expect(leaderSummary({ summary: 'Funniest 2028', losers: 0 })).toBe('Funniest 2028');
  });
});

describe('the TV code box', () => {
  it('keeps only the code’s characters, uppercased, six at most', () => {
    expect(cleanTvCode('7hq2k9')).toBe('7HQ2K9');
    expect(cleanTvCode('7HQ-2K9')).toBe('7HQ2K9');
    expect(cleanTvCode('ol!u 7hq2k9md')).toBe('017HQ2');
    expect(cleanTvCode('')).toBe('');
  });
});
