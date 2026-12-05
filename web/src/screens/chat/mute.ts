// Muting the chat (requirements §8): for 1 hour, 8 hours, until tomorrow (8 AM the next morning,
// the phone's own time) or until turned back on. Tested in chatMute.test.ts.

import type { ChatMute } from '@dg/shared/client';
import { timeText } from './layout';

export type MuteChoice = '1h' | '8h' | 'tomorrow' | 'forever';

export const MUTE_CHOICES: ReadonlyArray<{ value: MuteChoice; label: string }> = [
  { value: '1h', label: 'For 1 hour' },
  { value: '8h', label: 'For 8 hours' },
  { value: 'tomorrow', label: 'Until tomorrow' },
  { value: 'forever', label: 'Until I turn it back on' },
];

/** When a choice ends, worked out on the phone ("tomorrow" is 8 AM the next local morning). */
export function muteUntil(choice: MuteChoice, now: number): number | 'forever' {
  switch (choice) {
    case '1h':
      return now + 3_600_000;
    case '8h':
      return now + 8 * 3_600_000;
    case 'tomorrow': {
      const d = new Date(now);
      d.setDate(d.getDate() + 1);
      d.setHours(8, 0, 0, 0);
      return d.getTime();
    }
    default:
      return 'forever';
  }
}

export function isMuted(mute: ChatMute, now: number): boolean {
  return mute.until === 'forever' || (typeof mute.until === 'number' && mute.until > now);
}

/** "Muted until 3:40 PM", "Muted until tomorrow, 8:00 AM", "Not muted · every message notifies you". */
export function muteStatus(mute: ChatMute, now: number): string {
  if (mute.until === 'forever') return 'Muted until you turn it back on';
  if (typeof mute.until === 'number' && mute.until > now) {
    const until = new Date(mute.until);
    const today = new Date(now);
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
    const time = timeText(mute.until);
    if (same(until, today)) return `Muted until ${time}`;
    if (same(until, tomorrow)) return `Muted until tomorrow, ${time}`;
    return `Muted until ${until.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
  }
  return mute.mentionsOnly
    ? 'Not muted · only @mentions notify you'
    : 'Not muted · every message notifies you';
}

/** Settings' "Chat mute" row: "Not muted", "Muted until 4:40 PM", "Muted", "Mentions only". */
export function muteRowText(mute: ChatMute, now: number): string {
  if (mute.until === 'forever') return 'Muted';
  if (typeof mute.until === 'number' && mute.until > now) return muteStatus(mute, now);
  return mute.mentionsOnly ? 'Mentions only' : 'Not muted';
}
