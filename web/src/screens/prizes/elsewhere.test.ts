import { describe, expect, it } from 'vitest';
import {
  zonedTime,
  type PersonLite,
  type PrizeNominee,
  type PrizeResult,
  type PrizeTargets,
  type Trophy,
} from '@dg/shared/client';
import {
  CLOSE_STEP_MS,
  awardsSummary,
  canUseAsEvidence,
  closesText,
  evidenceOptions,
  nominateLabel,
  nominateOptions,
  photoAwards,
  resultNote,
  stepClose,
  stripResults,
  trophyText,
  voteTileText,
  winnerNames,
  winnersHeading,
} from './elsewhere';

const TZ = 'America/Los_Angeles';
const close = zonedTime('2028-01-29', 22 * 60, TZ);

const who = (id: string, nickname: string): PersonLite =>
  ({
    id,
    nickname,
    firstName: nickname,
    lastName: '',
    color: '#000',
    avatarUrl: null,
    kind: 'member',
  }) as PersonLite;

function nominee(people: PersonLite[], over: Partial<PrizeNominee> = {}): PrizeNominee {
  return {
    id: `n-${people.map((p) => p.id).join('-')}`,
    categoryId: 'c',
    kind: people.length > 1 ? 'team' : 'person',
    people,
    name: '',
    forText: '',
    media: null,
    message: null,
    addedBy: people[0]!,
    addedAt: 0,
    evidence: [],
    mine: false,
    can: { vote: false, addEvidence: false, remove: false },
    ...over,
  };
}

function result(
  name: string,
  winners: PrizeNominee[],
  over: Partial<PrizeResult> = {},
): PrizeResult {
  return {
    categoryId: name,
    name,
    emoji: '🏕️',
    loser: false,
    crown: false,
    winners,
    rows: winners.map((n) => ({ nominee: n, votes: 7, voters: [] })),
    skipped: [],
    ballots: 14,
    note: '',
    ...over,
  };
}

const MIKE = who('mike', 'Big Mike');
const CHEF = who('chef', 'Chef');
const RATTLER = who('rattler', 'Rattler');
const SUNNY = who('sunny', 'Sunny');

describe('Home’s vote tile', () => {
  it('says what’s left, skipped and when it closes', () => {
    expect(voteTileText({ voted: 6, skipped: 1, waiting: 3 }, close, TZ)).toEqual({
      top: '3 left · 1 skipped',
      bottom: 'closes Sat 10 PM',
      label: 'Vote · 3 left · 1 skipped · closes Sat 10 PM',
      waiting: true,
    });
    expect(voteTileText({ voted: 9, skipped: 0, waiting: 1 }, close, TZ).top).toBe('1 left');
    expect(voteTileText({ voted: 9, skipped: 1, waiting: 0 }, close, TZ).top).toBe(
      'All done · 1 skipped',
    );
    expect(voteTileText({ voted: 10, skipped: 0, waiting: 0 }, close, TZ).top).toBe('All voted');
    expect(voteTileText({ voted: 0, skipped: 0, waiting: 0 }, close, TZ).top).toBe(
      'No nominees yet',
    );
  });
});

describe('winners', () => {
  it('names winners, co-winners and empty awards', () => {
    expect(winnerNames(result('Best Camp Addition', [nominee([MIKE, CHEF])]))).toBe(
      'Big Mike + Chef',
    );
    expect(winnerNames(result('Funniest', [nominee([RATTLER]), nominee([SUNNY])]))).toBe(
      'Rattler & Sunny',
    );
    const writein = nominee([], { kind: 'writein', name: 'The wind' });
    expect(winnerNames(result('Worst Weather', [writein]))).toBe('The wind');
    expect(winnerNames({ winners: [], rows: [{ nominee: writein, votes: 0, voters: [] }] })).toBe(
      'No votes',
    );
    expect(winnerNames({ winners: [], rows: [] })).toBe('No nominees');
  });

  it('heads the strip with the ceremony’s day at camp', () => {
    expect(winnersHeading(2028, zonedTime('2028-01-29', 21 * 60, TZ), TZ)).toEqual({
      title: '2028 winners',
      sub: 'Ceremony Sat, Jan 29 · ballots revealed',
    });
    expect(winnersHeading('2028', null, TZ).sub).toBe('Ballots revealed');
  });

  it('sums up the awards and the ties', () => {
    const won = result('Best Camp Addition', [nominee([MIKE])]);
    const tie = result('Funniest', [nominee([RATTLER]), nominee([SUNNY])]);
    const none = result('Most Likely to Get Lost', []);
    expect(awardsSummary([won, tie, none])).toBe('2 awards · Funniest was a tie');
    expect(awardsSummary([won])).toBe('1 award');
    expect(awardsSummary([none])).toBe('No winners this time');
    expect(awardsSummary([tie, tie, won])).toBe('3 awards · 2 ties');
    expect(stripResults([won, none, tie])).toEqual([won, tie]);
  });

  it('uses the server’s note, else the votes', () => {
    expect(
      resultNote(result('Drunk King', [nominee([RATTLER])], { note: 'Keeps the crown' })),
    ).toBe('Keeps the crown');
    expect(resultNote(result('Camp Chef', [nominee([CHEF])]))).toBe('7 votes');
    expect(resultNote(result('Nothing', []))).toBe('');
    expect(resultNote(result('Nothing', [], { note: 'No nominees' }))).toBe('');
  });
});

describe('Best of’s award chips', () => {
  const photo = (id: string) =>
    nominee([MIKE], {
      id: `n-${id}`,
      kind: 'media',
      media: {
        id,
        type: 'photo',
        thumb: null,
        caption: '',
        uploader: MIKE,
        durationMs: null,
      },
    });
  const results = [
    result('Camp Chef', [nominee([MIKE])]),
    result('Best Moment', [photo('m-moment')]),
    result('Photo of the Trip', [photo('m-stars'), photo('m-moment')]),
    result('Worst Photo', [photo('m-blur')], { loser: true }),
  ];

  it('marks photos that won a photo category, by media id', () => {
    const kinds = new Map([
      ['Camp Chef', 'people' as const],
      ['Best Moment', 'any' as const],
      ['Photo of the Trip', 'media' as const],
      ['Worst Photo', 'media' as const],
    ]);
    expect([...photoAwards(results, kinds)]).toEqual([
      ['m-stars', 'Photo of the Trip'],
      ['m-moment', 'Photo of the Trip'],
    ]);
  });

  it('takes any photo winner when the kinds aren’t known (Home), never a loser award', () => {
    expect([...photoAwards(results)]).toEqual([
      ['m-moment', 'Best Moment'],
      ['m-stars', 'Photo of the Trip'],
    ]);
    expect(photoAwards(null).size).toBe(0);
  });
});

describe('Trip setup’s close-time stepper', () => {
  const v = { opensAt: zonedTime('2028-01-27', 0, TZ), closesAt: close, latest: close + 3_600_000 };
  const before = zonedTime('2028-01-17', 9 * 60, TZ);

  it('moves half an hour at a time within the window', () => {
    expect(stepClose(v, -1, before)).toBe(close - CLOSE_STEP_MS);
    expect(stepClose(v, 1, before)).toBe(close + CLOSE_STEP_MS);
    expect(stepClose({ ...v, closesAt: v.latest }, 1, before)).toBeNull();
    expect(stepClose({ ...v, closesAt: v.opensAt + CLOSE_STEP_MS }, -1, before)).toBeNull();
  });

  it('never steps into the past (closing now is Prizes’ “Close voting now”)', () => {
    expect(stepClose(v, -1, close - 10 * 60_000)).toBeNull();
  });

  it('steps later from now once voting has closed, opening it again for half an hour', () => {
    const sunday = close + 2 * 86_400_000;
    const wide = { ...v, latest: close + 7 * 86_400_000 };
    expect(stepClose(wide, 1, sunday)).toBe(sunday + CLOSE_STEP_MS);
    expect(stepClose(v, 1, sunday)).toBeNull(); // past the latest
    expect(stepClose(wide, -1, sunday)).toBeNull();
  });

  it('words the close time at camp', () => {
    expect(closesText(close, TZ)).toBe('Sat, Jan 29 · 10:00 PM');
  });
});

describe('trophies', () => {
  const t: Trophy = {
    categoryId: 'c1',
    categoryName: 'Drunk King',
    emoji: '👑',
    loser: false,
    tripId: 't27',
    tripName: 'Mirage',
    year: 2027,
    shared: false,
    reigning: true,
  };
  it('names a trophy for screen readers', () => {
    expect(trophyText(t, { until: 'Reigning until the 2028 ceremony' })).toEqual({
      title: 'Drunk King',
      sub: '2027 · Mirage',
      label: 'Trophy: Drunk King 2027, Mirage. Reigning until the 2028 ceremony',
    });
    expect(
      trophyText({ ...t, reigning: false, loser: true, categoryName: 'First to Bed' }, null).label,
    ).toBe('Trophy: First to Bed 2027, Mirage. Loser award.');
  });
});

describe('what Chat and Media offer', () => {
  const targets = (over: Partial<PrizeTargets> = {}): PrizeTargets => ({
    tripId: 't28',
    nominate: [],
    evidence: [],
    ...over,
  });
  const photo = { categoryId: 'p', name: 'Photo of the Trip', emoji: '📸', already: false };
  const quote = { categoryId: 'q', name: 'Quote of the Trip', emoji: '💬', already: false };

  it('names the one category, or asks which of several', () => {
    expect(nominateLabel(undefined)).toBeNull();
    expect(nominateLabel(targets())).toBeNull();
    expect(nominateLabel(targets({ nominate: [photo] }))).toBe('Nominate for Photo of the Trip');
    expect(nominateLabel(targets({ nominate: [photo, quote] }))).toBe('Nominate for a prize');
    expect(nominateLabel(targets({ nominate: [{ ...photo, already: true }, quote] }))).toBe(
      'Nominate for Quote of the Trip',
    );
    expect(nominateOptions(targets({ nominate: [{ ...photo, already: true }] }))).toEqual([]);
  });

  it('offers evidence only when a nominee can still take it', () => {
    const cat = (already: boolean) => ({
      categoryId: 'b',
      name: 'Best Camp Addition',
      emoji: '🏕️',
      nominees: [{ id: 'n1', title: 'Tumbleweed', forText: 'the hot tub', already }],
    });
    expect(canUseAsEvidence(targets())).toBe(false);
    expect(canUseAsEvidence(targets({ evidence: [cat(true)] }))).toBe(false);
    expect(canUseAsEvidence(targets({ evidence: [cat(false)] }))).toBe(true);
    expect(evidenceOptions(targets({ evidence: [cat(true), cat(false)] }))).toHaveLength(1);
  });
});
