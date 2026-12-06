import { describe, expect, it } from 'vitest';
import { zonedTime } from '@dg/shared/client';
import {
  campClock,
  closeLabel,
  fromCampInputs,
  inDays,
  mineText,
  moveId,
  myVoteText,
  nomineeSub,
  progressSegments,
  progressText,
  toCampInputs,
  winnersText,
  writtenLabel,
} from './text';

const TZ = 'America/Los_Angeles';
// Sat, Jan 29 2028, 10 PM at camp.
const close = zonedTime('2028-01-29', 22 * 60, TZ);

describe('close times at camp', () => {
  it('says the day and time in camp time', () => {
    expect(closeLabel(close, TZ)).toBe('Sat 10:00 PM');
    expect(closeLabel(close, TZ, true)).toBe('Sat 10 PM');
    expect(campClock(close + 30 * 60_000, TZ)).toBe('10:30 PM');
    expect(campClock(zonedTime('2028-01-29', 0, TZ), TZ)).toBe('12 AM');
  });

  it('counts camp days to voting opening', () => {
    const opens = zonedTime('2028-01-27', 0, TZ);
    expect(inDays(opens, TZ, zonedTime('2028-01-17', 9 * 60, TZ))).toBe('in 10 days');
    expect(inDays(opens, TZ, zonedTime('2028-01-26', 23 * 60, TZ))).toBe('tomorrow');
    expect(inDays(opens, TZ, opens + 60_000)).toBe('today');
  });

  it('round-trips the close-time form through camp time', () => {
    expect(toCampInputs(close, TZ)).toEqual({ date: '2028-01-29', time: '22:00' });
    expect(fromCampInputs('2028-01-29', '22:00', TZ)).toBe(close);
    expect(fromCampInputs('2028-01-29', '', TZ)).toBeNull();
    expect(fromCampInputs('', '22:00', TZ)).toBeNull();
    expect(fromCampInputs('2028-01-29', '25:00', TZ)).toBeNull();
  });

  it('labels a quoted message with its camp weekday and time', () => {
    expect(writtenLabel(zonedTime('2028-01-28', 13 * 60 + 15, TZ), TZ)).toBe('Fri 1:15 PM');
  });
});

describe('the ballot', () => {
  it('says the pick, a skip, or what the category takes', () => {
    expect(
      myVoteText({ myVote: { nomineeId: 'n', title: 'Big Mike + Chef' }, kinds: 'any' }),
    ).toEqual({ text: 'Your pick: ', pick: 'Big Mike + Chef' });
    expect(myVoteText({ myVote: 'skipped', kinds: 'any' }).text).toBe(
      'Skipped · you can still vote',
    );
    expect(myVoteText({ myVote: null, kinds: 'message' }).text).toBe(
      'Not voted · chat messages only',
    );
    expect(myVoteText({ myVote: null, kinds: 'media' }).text).toBe(
      'Not voted · photos and videos only',
    );
    expect(myVoteText({ myVote: null, kinds: 'people' }).text).toBe('Not voted');
    expect(myVoteText({ myVote: null, kinds: 'any', nomineeCount: 0 }).text).toBe(
      'No nominees yet',
    );
  });

  it('shows progress like the mockup', () => {
    const p = { voted: 6, skipped: 1, waiting: 3 };
    expect(progressText(p)).toEqual({
      title: 'You’ve voted in 6 of 10',
      sub: '1 skipped · 3 to go',
      label: '6 voted, 1 skipped, 3 not voted yet',
    });
    expect(progressText({ voted: 10, skipped: 0, waiting: 0 }).sub).toBe('All done');
    expect(progressText({ voted: 0, skipped: 0, waiting: 0 }).title).toBe('Nothing to vote on yet');
    expect(progressSegments({ voted: 2, skipped: 1, waiting: 1 })).toEqual([
      'voted',
      'voted',
      'skipped',
      'waiting',
    ]);
  });
});

describe('nominees', () => {
  it('describes a nominee in one line', () => {
    expect(nomineeSub({ kind: 'team', forText: 'the taco bar', media: null })).toBe(
      'the taco bar · Team',
    );
    expect(nomineeSub({ kind: 'writein', forText: '', media: null })).toBe('Write-in');
    expect(nomineeSub({ kind: 'person', forText: 'solar fairy lights', media: null })).toBe(
      'solar fairy lights',
    );
    expect(
      nomineeSub({
        kind: 'media',
        forText: '',
        media: {
          id: 'm',
          type: 'photo',
          thumb: null,
          caption: 'Tent city is up',
          uploader: {
            id: 'u',
            nickname: 'T',
            firstName: 'T',
            lastName: 'W',
            color: '#000',
            avatarUrl: null,
            kind: 'member',
          },
          durationMs: null,
        },
      }),
    ).toBe('Tent city is up');
  });

  it('says why a nominee the viewer is part of can’t get their vote', () => {
    expect(mineText('team')).toEqual({
      strong: 'You’re on this team,',
      rest: 'so you can’t vote for it.',
    });
    expect(mineText('person').rest).toBe('so you can’t vote for yourself.');
  });

  it('joins co-winners and says when nobody voted', () => {
    expect(winnersText([{ title: 'Sunny' }, { title: 'Rattler' }])).toBe('Sunny and Rattler');
    expect(winnersText([])).toBe('No votes');
  });
});

describe('reordering', () => {
  it('moves one id up or down, and stays put at the ends', () => {
    expect(moveId(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveId(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(moveId(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c']);
    expect(moveId(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c']);
    expect(moveId(['a'], 'x', 1)).toEqual(['a']);
  });
});
