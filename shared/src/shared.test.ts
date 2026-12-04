import { describe, expect, it } from 'vitest';
import {
  AVATAR_COLORS,
  contrastRatio,
  formatCode,
  initials,
  nicknameSchema,
  normalizeCode,
  passwordSchema,
  payHandlesSchema,
  recoveryCodeSchema,
  usernameSchema,
} from './index';

describe('avatar colours', () => {
  it('all pass 4.5:1 with white initials', () => {
    for (const c of AVATAR_COLORS) expect(contrastRatio(c, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
  });
});

describe('usernames', () => {
  it('lowercases and trims', () => {
    expect(usernameSchema.parse('  Jess.Park ')).toBe('jess.park');
  });
  it('rejects bad shapes', () => {
    for (const bad of ['ab', '.jess', 'jess.', 'jess park', 'jéss', 'a'.repeat(33)]) {
      expect(usernameSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('nicknames', () => {
  it('collapses whitespace and rejects control and bidi characters', () => {
    expect(nicknameSchema.parse('  Big   Mike ')).toBe('Big Mike');
    expect(nicknameSchema.safeParse('Evil‮ekim').success).toBe(false);
    expect(nicknameSchema.safeParse('   ').success).toBe(false);
  });
});

describe('passwords', () => {
  it('counts characters, not UTF-16 units', () => {
    expect(passwordSchema.safeParse('🌵🌵🌵🌵🌵🌵🌵🌵🌵🌵🌵').success).toBe(false); // 11 cacti
    expect(passwordSchema.safeParse('tacos-at-sunset').success).toBe(true);
  });
});

describe('codes', () => {
  it('normalizes look-alikes and formatting', () => {
    expect(normalizeCode('7hq2 k9md')).toBe('7HQ2K9MD');
    expect(normalizeCode('O0-Il')).toBe('0011');
    expect(formatCode('7HQ2K9MD')).toBe('7HQ2-K9MD');
    expect(recoveryCodeSchema.parse('7hq2-k9md')).toBe('7HQ2K9MD');
    expect(recoveryCodeSchema.safeParse('7HQ2-K9M').success).toBe(false);
  });
});

describe('people', () => {
  it('makes initials', () => {
    expect(initials('Dustin', 'Hale')).toBe('DH');
    expect(initials('Prince', '')).toBe('P');
  });
  it('cleans pay handles', () => {
    expect(
      payHandlesSchema.parse({ venmo: '@bigmike-alvarez', cashapp: '$BigMikeA', paypal: '' }),
    ).toEqual({
      venmo: 'bigmike-alvarez',
      cashapp: 'BigMikeA',
    });
  });
});
