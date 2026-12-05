import { describe, expect, it } from 'vitest';
import type { MediaTile } from '@dg/shared/client';
import {
  NO_FILTER,
  bestOfList,
  addHashtag,
  dayCountLabel,
  filterFromParams,
  filterToParams,
  formatBytes,
  hashtagProblem,
  hashtagSuggestions,
  isFiltered,
  matchesFilter,
  neighbours,
  parseHashtags,
  peopleFilterLabel,
  positionLabel,
  swipeDirection,
  trashDaysLeft,
  trashLeftLabel,
  daysLeftLabel,
  withPickedTag,
} from './timeline';
import { playsHlsNatively } from './video';

const person = (id: string, nickname: string) => ({
  id,
  nickname,
  firstName: nickname,
  lastName: 'X',
  color: '#123456',
  avatarUrl: null,
  kind: 'member' as const,
});

function tile(over: Partial<MediaTile> = {}): MediaTile {
  return {
    id: 'a',
    tripId: 't',
    type: 'photo',
    status: 'ready',
    thumb: '/api/files/x',
    width: 640,
    height: 480,
    durationMs: null,
    takenAt: 0,
    day: '2028-01-27',
    caption: 'Golden hour from the ridge',
    uploader: person('sandy', 'Sandy'),
    hashtags: ['firstnight'],
    tagged: ['dusty', 'mike'],
    favorites: 3,
    favorited: false,
    comments: 0,
    hidden: false,
    fromChat: false,
    mine: false,
    ...over,
  };
}

const names = new Map([
  ['dusty', 'Dusty'],
  ['mike', 'Big Mike'],
  ['sandy', 'Sandy'],
]);

describe('filters', () => {
  it('passes everything with no filter', () => {
    expect(isFiltered(NO_FILTER)).toBe(false);
    expect(matchesFilter(tile(), NO_FILTER, names, 'dusty')).toBe(true);
  });

  it('filters by uploader, person, hashtag, favorites and type', () => {
    const t = tile();
    expect(matchesFilter(t, { ...NO_FILTER, by: 'sandy' }, names, 'dusty')).toBe(true);
    expect(matchesFilter(t, { ...NO_FILTER, by: 'mike' }, names, 'dusty')).toBe(false);
    expect(matchesFilter(t, { ...NO_FILTER, who: 'mike' }, names, 'dusty')).toBe(true);
    expect(matchesFilter(t, { ...NO_FILTER, who: 'sandy' }, names, 'dusty')).toBe(false);
    expect(matchesFilter(t, { ...NO_FILTER, tag: 'firstnight' }, names, 'dusty')).toBe(true);
    expect(matchesFilter(t, { ...NO_FILTER, tag: 'stars' }, names, 'dusty')).toBe(false);
    expect(matchesFilter(t, { ...NO_FILTER, favOnly: true }, names, 'dusty')).toBe(false);
    expect(
      matchesFilter(tile({ favorited: true }), { ...NO_FILTER, favOnly: true }, names, 'd'),
    ).toBe(true);
    expect(matchesFilter(t, { ...NO_FILTER, type: 'video' }, names, 'dusty')).toBe(false);
    expect(matchesFilter(t, { ...NO_FILTER, type: 'photo' }, names, 'dusty')).toBe(true);
    expect(isFiltered({ ...NO_FILTER, type: 'video' })).toBe(true);
  });

  it('searches captions, people, hashtags and "you"', () => {
    const t = tile();
    const q = (s: string) => matchesFilter(t, { ...NO_FILTER, q: s }, names, 'dusty');
    expect(q('ridge')).toBe(true);
    expect(q('SANDY ridge')).toBe(true);
    expect(q('big mike')).toBe(true);
    expect(q('#firstnight')).toBe(true);
    expect(q('you')).toBe(true);
    expect(q('stars')).toBe(false);
    expect(q('   ')).toBe(true);
  });

  it('round-trips through the URL, keeping the trip', () => {
    const f = {
      by: 'sandy',
      who: null,
      tag: 'stars',
      favOnly: true,
      type: 'video' as const,
      q: 'x',
    };
    const p = filterToParams(f, new URLSearchParams('trip=t1'));
    expect(p.get('trip')).toBe('t1');
    expect(filterFromParams(p)).toEqual(f);
    expect(filterFromParams(filterToParams(NO_FILTER, p)).by).toBeNull();
    expect(filterToParams(NO_FILTER, new URLSearchParams('trip=t1')).toString()).toBe('trip=t1');
  });

  it('labels the people filter', () => {
    expect(peopleFilterLabel({ by: null, who: null }, names, 'dusty')).toBe('Everyone');
    expect(peopleFilterLabel({ by: 'sandy', who: null }, names, 'dusty')).toBe('By Sandy');
    expect(peopleFilterLabel({ by: null, who: 'dusty' }, names, 'dusty')).toBe('With you');
    expect(peopleFilterLabel({ by: 'sandy', who: 'mike' }, names, 'dusty')).toBe(
      'By Sandy · with Big Mike',
    );
  });

  it('counts a day as "3 of 9" when filtered', () => {
    expect(dayCountLabel(3, 9, '9 photos', true)).toBe('3 of 9');
    expect(dayCountLabel(9, 9, '9 photos', false)).toBe('9 photos');
  });
});

describe('stepping through a list', () => {
  it('finds the neighbours', () => {
    expect(neighbours(['a', 'b', 'c'], 'b')).toEqual({ index: 1, prev: 'a', next: 'c' });
    expect(neighbours(['a', 'b', 'c'], 'a')).toEqual({ index: 0, prev: null, next: 'b' });
    expect(neighbours(['a', 'b', 'c'], 'c')).toEqual({ index: 2, prev: 'b', next: null });
    expect(neighbours(['a'], 'z')).toEqual({ index: -1, prev: null, next: null });
  });

  it('labels the place in the list', () => {
    const tiles = new Map([
      ['a', { day: '2028-01-27' }],
      ['b', { day: '2028-01-27' }],
      ['c', { day: '2028-01-28' }],
    ]);
    const dayName = (d: string) => (d === '2028-01-27' ? 'Day 1' : 'Day 2');
    const list = { ids: ['a', 'b', 'c'], kind: 'timeline' as const, from: '/media' };
    expect(positionLabel(list, 'b', tiles, dayName)).toBe('Day 1 · 2 of 2');
    expect(positionLabel(list, 'c', tiles, dayName)).toBe('Day 2 · 1 of 1');
    expect(positionLabel({ ...list, kind: 'best' }, 'c', tiles, dayName)).toBe('Best of · 3 of 3');
    expect(positionLabel(list, 'z', tiles, dayName)).toBeNull();
  });

  it('tells a swipe from a scroll', () => {
    expect(swipeDirection(-80, 5)).toBe('next');
    expect(swipeDirection(80, 5)).toBe('prev');
    expect(swipeDirection(30, 0)).toBeNull();
    expect(swipeDirection(60, 80)).toBeNull();
  });
});

describe('hashtags as typed', () => {
  it('cleans and de-duplicates them', () => {
    expect(parseHashtags('#Stars dust, #stars  ##drylake')).toEqual({
      tags: ['stars', 'dust', 'drylake'],
      bad: [],
    });
    expect(parseHashtags('# ok no-way')).toEqual({ tags: ['ok'], bad: ['no-way'] });
    expect(hashtagProblem('#fine')).toBeNull();
    expect(hashtagProblem('bad-one')).toMatch(/can’t be a hashtag/);
    expect(hashtagProblem(Array.from({ length: 11 }, (_, i) => `t${i}`).join(' '))).toBe(
      'Up to 10 hashtags.',
    );
  });

  it('suggests the trip’s tags for the word being typed', () => {
    const trip = [{ tag: 'stars' }, { tag: 'dust' }, { tag: 'drylake' }];
    expect(hashtagSuggestions('', trip)).toEqual(['stars', 'dust', 'drylake']);
    expect(hashtagSuggestions('#st', trip)).toEqual(['stars']);
    expect(hashtagSuggestions('#stars d', trip)).toEqual(['dust', 'drylake']);
    expect(hashtagSuggestions('#dust ', trip)).toEqual(['stars', 'drylake']);
    expect(addHashtag('#stars d', 'dust')).toBe('#stars #dust ');
    expect(addHashtag('', 'dust')).toBe('#dust ');
    expect(addHashtag('#stars ', 'dust')).toBe('#stars #dust ');
  });
});

describe('sizes and days', () => {
  it('formats sizes', () => {
    expect(formatBytes(2_400_000_000)).toBe('2.4 GB');
    expect(formatBytes(830_000_000)).toBe('830 MB');
    expect(formatBytes(12_345)).toBe('12 KB');
    expect(formatBytes(1)).toBe('1 byte');
  });

  it('counts the trash’s days left', () => {
    const day = 24 * 60 * 60 * 1000;
    expect(trashDaysLeft(0, 0)).toBe(30);
    expect(trashDaysLeft(0, 29.5 * day)).toBe(1);
    expect(trashDaysLeft(0, 31 * day)).toBe(0);
    expect(trashLeftLabel(0, day)).toBe('Erased in 29 days');
    expect(trashLeftLabel(0, 29.5 * day)).toBe('Erased tomorrow');
  });
});

describe('review fixes', () => {
  it('labels a trash tile with its days left', () => {
    const day = 24 * 60 * 60 * 1000;
    const deleted = Date.UTC(2028, 0, 1, 12);
    expect(daysLeftLabel(deleted, deleted + 1000)).toBe('30 days left');
    expect(daysLeftLabel(deleted, deleted + 29 * day + 1000)).toBe('1 day left');
    expect(daysLeftLabel(deleted, deleted + 30 * day)).toBe('Last day');
    expect(daysLeftLabel(deleted, deleted + 40 * day)).toBe('Last day');
  });

  it('keeps the hashtag being filtered on, so its chip can turn it off', () => {
    const tags = [
      { tag: 'stars', count: 3 },
      { tag: 'dust', count: 1 },
    ];
    expect(withPickedTag(tags, null)).toBe(tags);
    expect(withPickedTag(tags, 'dust')).toBe(tags);
    expect(withPickedTag(tags, 'gone').map((t) => t.tag)).toEqual(['gone', 'stars', 'dust']);
  });

  it('plays HLS natively only on Apple’s browsers or without MediaSource', () => {
    // Chrome answers canPlayType "maybe" but has MediaSource: hls.js.
    expect(
      playsHlsNatively({ vendor: 'Google Inc.', hasMediaSource: true, canPlayHls: true }),
    ).toBe(false);
    expect(
      playsHlsNatively({ vendor: 'Google Inc.', hasMediaSource: true, canPlayHls: false }),
    ).toBe(false);
    // Safari on a Mac (has MediaSource) and iPhone (ManagedMediaSource or none): natively.
    expect(
      playsHlsNatively({ vendor: 'Apple Computer, Inc.', hasMediaSource: true, canPlayHls: true }),
    ).toBe(true);
    expect(playsHlsNatively({ vendor: '', hasMediaSource: false, canPlayHls: true })).toBe(true);
    // Nothing plays it: hls.js decides (and falls back to the MP4).
    expect(playsHlsNatively({ vendor: 'Apple', hasMediaSource: false, canPlayHls: false })).toBe(
      false,
    );
  });
});

describe('Best of strips', () => {
  it('step through Best of and close back to where they were opened', () => {
    const tiles = [
      { id: 'b1', status: 'ready' as const },
      { id: 'b2', status: 'ready' as const },
      { id: 'b3', status: 'ready' as const },
    ];
    expect(bestOfList(tiles, '/')).toEqual({ ids: ['b1', 'b2', 'b3'], kind: 'best', from: '/' });
  });
});
