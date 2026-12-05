import { describe, expect, it } from 'vitest';
import { isMuted, muteRowText, muteStatus, muteUntil } from './mute';

const at = (day: number, h: number, m = 0) => new Date(2028, 0, day, h, m).getTime();

describe('muting the chat', () => {
  it('works out when each choice ends on the phone', () => {
    const now = at(28, 15, 40);
    expect(muteUntil('1h', now)).toBe(at(28, 16, 40));
    expect(muteUntil('8h', now)).toBe(at(28, 23, 40));
    expect(muteUntil('tomorrow', now)).toBe(at(29, 8));
    // Just after midnight, "tomorrow" is still the next morning.
    expect(muteUntil('tomorrow', at(29, 0, 30))).toBe(at(30, 8));
    expect(muteUntil('forever', now)).toBe('forever');
  });

  it('says how it stands', () => {
    const now = at(28, 15, 40);
    expect(muteStatus({ until: null, mentionsOnly: false }, now)).toBe(
      'Not muted · every message notifies you',
    );
    expect(muteStatus({ until: null, mentionsOnly: true }, now)).toBe(
      'Not muted · only @mentions notify you',
    );
    expect(muteStatus({ until: at(28, 16, 40), mentionsOnly: false }, now)).toBe(
      'Muted until 4:40 PM',
    );
    expect(muteStatus({ until: at(29, 8), mentionsOnly: false }, now)).toBe(
      'Muted until tomorrow, 8:00 AM',
    );
    expect(muteStatus({ until: 'forever', mentionsOnly: false }, now)).toBe(
      'Muted until you turn it back on',
    );
    // A mute that ran out is no mute.
    expect(isMuted({ until: at(28, 15), mentionsOnly: false }, now)).toBe(false);
    expect(isMuted({ until: 'forever', mentionsOnly: false }, now)).toBe(true);
  });
});

describe('the Settings “Chat mute” row', () => {
  const now = new Date(2028, 0, 28, 15, 40).getTime();
  it('says how the chat is muted, briefly', () => {
    expect(muteRowText({ until: null, mentionsOnly: false }, now)).toBe('Not muted');
    expect(muteRowText({ until: null, mentionsOnly: true }, now)).toBe('Mentions only');
    expect(muteRowText({ until: now + 3_600_000, mentionsOnly: false }, now)).toBe(
      'Muted until 4:40 PM',
    );
    expect(muteRowText({ until: 'forever', mentionsOnly: false }, now)).toBe('Muted');
    // A mute that ran out is just the usual setting again.
    expect(muteRowText({ until: now - 1000, mentionsOnly: true }, now)).toBe('Mentions only');
  });
});
