import { describe, expect, it } from 'vitest';
import { checkCategoryEmoji, leaderboard, type Trophy } from './prizes';
import type { PersonLite } from './trips';

describe('checkCategoryEmoji', () => {
  it('takes one emoji, including joined sequences, skin tones and flags', () => {
    for (const e of ['🎉', '👨‍👩‍👧', '👍🏽', '🇺🇸', '❤️', ' 🔥 ']) {
      expect(checkCategoryEmoji(e)).toEqual({ ok: true, value: e.trim() });
    }
  });

  it('refuses more than one emoji, letters and nothing', () => {
    for (const e of ['🔥😂', '🎉🎉🎉', '🇺🇸🇨🇦', '🎉 🎉', 'a', '🎉a', '']) {
      expect(checkCategoryEmoji(e).ok).toBe(false);
    }
  });
});

describe('leaderboard', () => {
  const person = (id: string, nickname: string): PersonLite => ({
    id,
    nickname,
    firstName: nickname,
    lastName: '',
    color: '#bf5522',
    avatarUrl: null,
    kind: 'member',
  });
  const trophy = (categoryName: string, year: number, loser = false): Trophy => ({
    categoryId: `${categoryName}-${year}`,
    categoryName,
    emoji: '🏆',
    loser,
    tripId: `trip-${year}`,
    tripName: `Trip ${year}`,
    year,
    shared: false,
    reigning: false,
  });

  it('orders by wins, then fewer loser awards, then nickname, and groups repeat wins', () => {
    const a = person('a', 'Smokey');
    const b = person('b', 'Ash');
    const c = person('c', 'Cactus');
    const rows = leaderboard([
      // Ash comes first in the input and by name: only the loser award puts Smokey ahead.
      { person: b, trophy: trophy('Camp Chef', 2027) },
      { person: b, trophy: trophy('Worst Sunburn', 2028, true) },
      { person: c, trophy: trophy('Funniest', 2028) },
      { person: a, trophy: trophy('Camp Chef', 2027) },
      { person: a, trophy: trophy('Camp Chef', 2028) },
    ]);
    expect(rows.map((r) => [r.person.nickname, r.wins, r.losers, r.summary])).toEqual([
      ['Smokey', 2, 0, 'Camp Chef ×2'],
      ['Ash', 2, 1, 'Worst Sunburn 2028 · Camp Chef 2027'],
      ['Cactus', 1, 0, 'Funniest 2028'],
    ]);
    expect(rows[1]!.trophies.map((t) => [t.categoryName, t.loser])).toEqual([
      ['Worst Sunburn', true],
      ['Camp Chef', false],
    ]);
  });

  it('breaks equal wins and loser awards by nickname, ignoring case', () => {
    const rows = leaderboard([
      { person: person('z', 'zed'), trophy: trophy('Funniest', 2027) },
      { person: person('y', 'Bea'), trophy: trophy('Camp Chef', 2027) },
      { person: person('x', 'ace'), trophy: trophy('Drunk King', 2027) },
    ]);
    expect(rows.map((r) => r.person.nickname)).toEqual(['ace', 'Bea', 'zed']);
  });
});
