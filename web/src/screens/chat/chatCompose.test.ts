import { describe, expect, it } from 'vitest';
import { POLL_OPTIONS_MAX } from '@dg/shared/client';
import { pickedSummary, readyText } from './attach';
import { emojiName, emojiNameProblem } from './assets';
import { checkPoll } from './ComposeSheets';

describe('writing a poll', () => {
  it('cleans the question and options and drops empty ones', () => {
    expect(checkPoll('  Dinner Friday? ', [' Tacos ', '', 'Chili'])).toEqual({
      ok: true,
      question: 'Dinner Friday?',
      options: ['Tacos', 'Chili'],
    });
  });

  it('says what to fix', () => {
    expect(checkPoll('', ['a', 'b'])).toEqual({ ok: false, error: 'Write the question.' });
    expect(checkPoll('Q', ['only one', ' '])).toEqual({
      ok: false,
      error: 'Add at least two options.',
    });
    expect(checkPoll('Q', ['Tacos', 'tacos'])).toEqual({
      ok: false,
      error: 'Two options are the same.',
    });
    const many = Array.from({ length: POLL_OPTIONS_MAX + 1 }, (_, i) => `o${i}`);
    expect(checkPoll('Q', many).ok).toBe(false);
  });
});

describe('attached files', () => {
  it('sums up what is being sent', () => {
    expect(pickedSummary([{ type: 'photo' }])).toBe('Photo');
    expect(pickedSummary([{ type: 'photo' }, { type: 'photo' }, { type: 'photo' }])).toBe(
      '3 photos',
    );
    expect(pickedSummary([{ type: 'photo' }, { type: 'photo' }, { type: 'video' }])).toBe(
      '2 photos and a video',
    );
    expect(pickedSummary([{ type: 'video' }, { type: 'video' }])).toBe('2 videos');
    expect(readyText(3)).toBe('3 files ready to send');
    expect(readyText(1)).toBe('1 file ready to send');
  });
});

describe('custom emoji names', () => {
  it('turns a file name into a shortcode and checks it', () => {
    expect(emojiName(':Tumble Weed:')).toBe('tumble_weed');
    expect(emojiNameProblem('tumbleweed', [])).toBeNull();
    expect(emojiNameProblem('tumbleweed', [{ name: 'tumbleweed' }])).toBe(
      'There’s already a :tumbleweed: emoji.',
    );
    expect(emojiNameProblem('x', [])).toMatch(/^Use 2 to 32/);
  });
});
