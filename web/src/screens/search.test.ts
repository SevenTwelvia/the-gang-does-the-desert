import { describe, expect, it } from 'vitest';
import type { SearchResults } from '@dg/shared/client';
import { DUSTY, MIKE, msg, person } from './chat/testMessages';
import {
  RECENT_MAX,
  SEARCH_PLACEHOLDER,
  addRecent,
  chatResultLine,
  chatResultPath,
  excerpt,
  highlight,
  loadRecent,
  mediaResultLine,
  mediaResultTitle,
  personResultLine,
  planSection,
  poolResultLines,
  prizeResultLines,
  resultWhen,
  saveRecent,
  searchTabs,
  searchWordsOf,
  totalResults,
  type RecentStore,
} from './search';

const SUNNY = person('p-sunny', 'Sunny');
const TUMBLE = person('p-tumble', 'Tumbleweed');

const at = (day: number, h: number, m = 0) => new Date(2028, 0, day, h, m).getTime();
const NOW = at(29, 9);

function results(over: Partial<SearchResults> = {}): SearchResults {
  return {
    query: 'tumbleweed',
    media: [],
    prizes: [],
    chat: [
      {
        message: msg({
          id: 'm1',
          author: SUNNY,
          text: 'Tumbleweed, your tent is making a run for it',
          writtenAt: at(27, 17, 12),
        }),
        matchedIn: 'text',
      },
      {
        message: msg({ id: 'm2', author: MIKE, kind: 'gif', text: '', writtenAt: at(28, 11, 44) }),
        matchedIn: 'gif',
      },
      {
        message: msg({ id: 'm3', author: DUSTY, writtenAt: at(26, 18, 31) }),
        matchedIn: 'text',
      },
    ],
    pools: [
      {
        tripId: 't28',
        poolId: 'pool1',
        name: 'Shade canopy',
        collector: TUMBLE,
        mode: 'optin',
        goalCents: 2000,
        tripName: 'Golden Hour',
      },
    ],
    people: [TUMBLE],
    ...over,
  };
}

describe('search tabs and sections', () => {
  it('labels the tabs with their counts', () => {
    expect(searchTabs(results()).map((t) => t.label)).toEqual([
      'All 5',
      'Chat 3',
      'Media 0',
      'Money 1',
      'Games 0',
      'People 1',
    ]);
    expect(totalResults(results({ chat: [], pools: [], people: [] }))).toBe(0);
  });

  it('shows the first few on All with See all, and everything on a section’s own tab', () => {
    const many = Array.from({ length: 5 }, (_, i) => i);
    expect(planSection(many, 'all', 'chat')).toEqual({ shown: [0, 1, 2], total: 5, seeAll: true });
    expect(planSection(many, 'chat', 'chat')).toEqual({
      shown: [0, 1, 2, 3, 4],
      total: 5,
      seeAll: false,
    });
    expect(planSection([1, 2], 'all', 'chat')).toEqual({ shown: [1, 2], total: 2, seeAll: false });
    expect(planSection(many, 'money', 'chat')).toBeNull();
    expect(planSection([], 'all', 'chat')).toBeNull();
  });
});

describe('result lines', () => {
  it('says who and when, and where the words were found', () => {
    const r = results();
    expect(chatResultLine(r.chat[0]!, 'p-me', NOW)).toBe('Sunny · Thu 5:12 PM');
    expect(chatResultLine(r.chat[1]!, 'p-me', NOW)).toBe('Big Mike · Fri 11:44 AM · GIF title');
    expect(chatResultLine({ ...r.chat[0]!, matchedIn: 'transcript' }, 'p-sunny', NOW)).toBe(
      'You · Thu 5:12 PM · voice-note transcript',
    );
    expect(
      chatResultLine(
        {
          message: msg({ id: 'm9', author: null, kind: 'system', writtenAt: at(28, 9) }),
          matchedIn: 'post',
        },
        'p-me',
        NOW,
      ),
    ).toBe('Auto post · Fri 9:00 AM');
    expect(chatResultLine({ ...r.chat[0]!, matchedIn: 'thread_title' }, 'p-me', NOW)).toBe(
      'Sunny · Thu 5:12 PM · thread title',
    );
    expect(chatResultLine({ ...r.chat[0]!, matchedIn: 'pin_title' }, 'p-me', NOW)).toBe(
      'Sunny · Thu 5:12 PM · pin title',
    );
    expect(chatResultLine({ ...r.chat[0]!, matchedIn: 'bookmark_title' }, 'p-me', NOW)).toBe(
      'Sunny · Thu 5:12 PM · your bookmark',
    );
  });

  it('opens threads directly for thread-title matches and jumps to messages otherwise', () => {
    const root = msg({ id: 'm1', author: SUNNY, title: 'Firewood plan' });
    const reply = msg({ id: 'm2', author: MIKE, threadId: 'm1', alsoInChat: false });
    expect(chatResultPath({ message: root, matchedIn: 'thread_title' })).toBe('/chat/thread/m1');
    expect(chatResultPath({ message: root, matchedIn: 'pin_title' })).toBe('/chat?m=m1');
    expect(chatResultPath({ message: root, matchedIn: 'bookmark_title' })).toBe('/chat?m=m1');
    expect(chatResultPath({ message: reply, matchedIn: 'bookmark_title' })).toBe(
      '/chat/thread/m1?m=m2',
    );
  });

  it('gives older results a date', () => {
    expect(resultWhen(at(10, 9), NOW)).toBe('Jan 10');
    expect(resultWhen(new Date(2027, 0, 29, 9).getTime(), NOW)).toBe('Jan 29, 2027');
  });

  it('describes pools and people', () => {
    const pool = results().pools[0]!;
    expect(poolResultLines(pool, 'p-me', 't28')).toEqual({
      amount: '$20.00',
      sub: 'Tumbleweed collects · opt-in',
    });
    expect(poolResultLines({ ...pool, mode: 'pledge', goalCents: 0 }, 'p-tumble', 't29')).toEqual({
      amount: '',
      sub: 'You collect · pledges · Golden Hour',
    });
    expect(personResultLine(TUMBLE, 'p-me')).toBe('Member');
    expect(personResultLine({ ...TUMBLE, kind: 'guest' }, 'p-me')).toBe('Guest');
    expect(personResultLine(TUMBLE, 'p-tumble')).toBe('You');
  });
});

describe('media results', () => {
  const tile = {
    id: 'i1',
    tripId: 't28',
    type: 'photo',
    caption: 'Golden hour from the ridge\nwith everyone',
    uploader: SUNNY,
    day: '2028-01-27',
    tagged: ['p-tumble'],
    hashtags: ['sunset', 'ridge'],
  } as unknown as SearchResults['media'][number]['item'];

  it('says who, which day and what matched', () => {
    const hit = { item: tile, tripName: 'Golden Hour', matchedIn: 'person' as const };
    expect(mediaResultLine(hit, 'p-me', 't28', [TUMBLE], ['tumbleweed'])).toBe(
      'Sunny · Thu, Jan 27 · tagged Tumbleweed',
    );
    expect(mediaResultLine({ ...hit, matchedIn: 'hashtag' }, 'p-sunny', 't29', [], ['#sun'])).toBe(
      'You · Thu, Jan 27 · Golden Hour · #sunset',
    );
    expect(mediaResultLine({ ...hit, matchedIn: 'caption' }, 'p-me', 't28', [], ['ridge'])).toBe(
      'Sunny · Thu, Jan 27',
    );
    expect(mediaResultTitle(hit)).toBe('Golden hour from the ridge');
    expect(mediaResultTitle({ ...hit, item: { ...tile, caption: '', type: 'video' } })).toBe(
      'Video',
    );
  });

  it('counts media in All', () => {
    const r = results({ media: [{ item: tile, tripName: 'Golden Hour', matchedIn: 'caption' }] });
    expect(searchTabs(r)[0]!.label).toBe('All 6');
    expect(totalResults(r)).toBe(6);
  });
});

describe('highlighting', () => {
  it('marks each word wherever it appears, ignoring case', () => {
    expect(highlight('Tumbleweed, your tent', ['tumbleweed'])).toEqual([
      { s: 'Tumbleweed', hit: true },
      { s: ', your tent', hit: false },
    ]);
    expect(highlight('shade canopy shade', searchWordsOf('Shade "can'))).toEqual([
      { s: 'shade', hit: true },
      { s: ' ', hit: false },
      { s: 'can', hit: true },
      { s: 'opy ', hit: false },
      { s: 'shade', hit: true },
    ]);
    expect(highlight('nothing here', [])).toEqual([{ s: 'nothing here', hit: false }]);
  });

  it('cuts long text so the match shows', () => {
    const t = 'We packed the car and drove for hours until finally the tumbleweed rolled by';
    expect(excerpt(t, ['tumbleweed'])).toBe('…hours until finally the tumbleweed rolled by');
    expect(excerpt('the tumbleweed', ['tumbleweed'])).toBe('the tumbleweed');
  });
});

describe('recent searches', () => {
  function store(): RecentStore & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    };
  }

  it('keeps the newest 8, once each, per person', () => {
    let list: string[] = [];
    for (const q of ['firewood', 'Exit 42', 'tumbleweed', ' FIREWOOD ']) list = addRecent(list, q);
    expect(list).toEqual(['FIREWOOD', 'tumbleweed', 'Exit 42']);
    for (let i = 0; i < 10; i++) list = addRecent(list, `q${i}`);
    expect(list).toHaveLength(RECENT_MAX);
    expect(list[0]).toBe('q9');
    expect(addRecent(list, '   ')).toEqual(list);

    const s = store();
    saveRecent('me', ['tumbleweed', 'firewood'], s);
    expect(loadRecent('me', s)).toEqual(['tumbleweed', 'firewood']);
    expect(loadRecent('someone-else', s)).toEqual([]);
    saveRecent('me', [], s);
    expect(s.data.size).toBe(0);
  });

  it('ignores anything odd saved on the phone', () => {
    const s = store();
    s.setItem('dg.recentSearches.me', '{nope');
    expect(loadRecent('me', s)).toEqual([]);
    s.setItem('dg.recentSearches.me', JSON.stringify(['ok', 3, '', null]));
    expect(loadRecent('me', s)).toEqual(['ok']);
  });
});

describe('the search field', () => {
  it('says photos are searchable too, like the mockup', () => {
    expect(SEARCH_PLACEHOLDER).toBe('Chat, photos, pools, people…');
  });
});

describe('Prizes results', () => {
  const hit = {
    tripId: 't28',
    tripName: 'Golden Hour',
    categoryId: 'c-camp',
    categoryName: 'Best Camp Addition',
    emoji: '🏕️',
    nomineeId: 'n1',
    title: 'Evidence for Tumbleweed',
    text: 'the hot tub made of a stock tank',
    detail: '2 photos by Sparky',
    thumb: null,
    matchedIn: 'reason' as const,
  };

  it('counts them in the tabs', () => {
    const r = results({ prizes: [hit] });
    expect(searchTabs(r).map((t) => t.label)).toEqual([
      'All 6',
      'Chat 3',
      'Media 0',
      'Money 1',
      'Games 1',
      'People 1',
    ]);
    expect(totalResults(r)).toBe(6);
  });

  it('quotes the match, names the category and opens it', () => {
    expect(prizeResultLines(hit, 't28')).toEqual({
      title: 'Evidence for Tumbleweed',
      quote: '“the hot tub made of a stock tank”',
      sub: '🏕️ Best Camp Addition · 2 photos by Sparky',
      to: '/games/c/c-camp?trip=t28',
    });
    expect(prizeResultLines({ ...hit, text: '' }, 't29').sub).toBe(
      '🏕️ Best Camp Addition · 2 photos by Sparky · Golden Hour',
    );
    expect(prizeResultLines({ ...hit, text: '' }, 't29').quote).toBe('');
  });
});
