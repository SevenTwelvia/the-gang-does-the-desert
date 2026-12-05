import { describe, expect, it } from 'vitest';
import { person } from './chat/testMessages';
import { liveChip, milesOutText, shortAgo, unreadText } from './homeChat';

const MO = person('p-mo', 'Mojave Mo');
const NOW = 1_800_000_000_000;

describe('chat on Home', () => {
  it('counts unread messages', () => {
    expect(unreadText(13)).toBe('13 unread');
    expect(unreadText(250)).toBe('99+ unread');
    expect(unreadText(0)).toBe('All caught up');
  });

  it('words live locations', () => {
    expect(shortAgo(NOW - 20_000, NOW)).toBe('just now');
    expect(shortAgo(NOW - 2 * 60_000, NOW)).toBe('2 min ago');
    expect(shortAgo(NOW - 90 * 60_000, NOW)).toBe('1 h ago');
    expect(milesOutText(12.4)).toBe('12 mi out');
    expect(milesOutText(0.3)).toBe('Less than a mile out');
    expect(milesOutText(null)).toBeNull();
  });

  it('makes a chip that opens the share in the chat', () => {
    const live = { messageId: 'm42', person: MO, milesToOffRamp: 12, updatedAt: NOW - 120_000 };
    expect(liveChip(live, 'p-me', NOW)).toEqual({
      title: 'Mojave Mo · Live',
      sub: '12 mi out · 2 min ago',
      label: 'Mojave Mo · Live · 12 mi out · 2 min ago. Mojave Mo’s live location in chat',
      to: '/chat?m=m42',
    });
    expect(liveChip({ ...live, milesToOffRamp: null }, 'p-mo', NOW)).toMatchObject({
      title: 'You · Live',
      sub: '2 min ago',
      label: 'You · Live · 2 min ago. Your live location in chat',
    });
  });
});
