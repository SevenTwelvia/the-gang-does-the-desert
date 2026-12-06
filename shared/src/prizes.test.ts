import { describe, expect, it } from 'vitest';
import { checkCategoryEmoji } from './prizes';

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
