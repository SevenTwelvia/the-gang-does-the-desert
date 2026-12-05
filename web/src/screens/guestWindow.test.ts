import { describe, expect, it } from 'vitest';
import type { GuestWindow } from '@dg/shared/client';
import { person } from './chat/testMessages';
import {
  canEndEarlier,
  defaultLastDay,
  guestEndDate,
  guestEndRelative,
  guestWindowLine,
  memberChatLine,
} from './guestWindow';

const JESS = { ...person('p-jess', 'Jess'), kind: 'guest' as const };

function win(over: Partial<GuestWindow> = {}): GuestWindow {
  return {
    person: JESS,
    tripId: 't28',
    tripName: 'Golden Hour',
    going: true,
    from: new Date(2028, 0, 9, 14).getTime(),
    to: new Date(2028, 1, 6, 23, 59).getTime(),
    lastDay: '2028-02-06',
    ...over,
  };
}

describe('the guest chat window', () => {
  it('ends a week after the trip unless an admin moves it', () => {
    expect(defaultLastDay('2028-01-30')).toBe('2028-02-06');
    expect(guestEndRelative('2028-02-06', '2028-01-30')).toBe('Ends · 1 week after the trip');
    expect(guestEndRelative('2028-02-05', '2028-01-30')).toBe('Ends · 6 days after the trip');
    expect(guestEndRelative('2028-01-31', '2028-01-30')).toBe('Ends · 1 day after the trip');
    expect(guestEndRelative('2028-01-30', '2028-01-30')).toBe('Ends · the trip’s last day');
    expect(guestEndRelative('2028-01-29', '2028-01-30')).toBe('Ends · 1 day before the trip ends');
    expect(guestEndRelative('2028-02-13', '2028-01-30')).toBe('Ends · 14 days after the trip');
    expect(guestEndDate('2028-02-06')).toBe('Sun, Feb 6');
  });

  it('can’t end before the trip starts', () => {
    expect(canEndEarlier('2028-01-28', '2028-01-27')).toBe(true);
    expect(canEndEarlier('2028-01-27', '2028-01-27')).toBe(false);
  });

  it('says what each guest sees', () => {
    expect(guestWindowLine(win())).toBe('Sees the chat Jan 9 – Feb 6');
    expect(guestWindowLine(win({ going: false, from: 0 }))).toBe('Hasn’t RSVP’d going yet');
    expect(memberChatLine(win())).toBe('chat Jan 9 – Feb 6');
    expect(memberChatLine(win({ going: false }))).toBeNull();
    expect(memberChatLine(undefined)).toBeNull();
  });
});
