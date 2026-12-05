// The guest chat window's wording (design/mockups/Trip-Setup.dc.html, Admin-Members.dc.html):
// when it ends, how that sits against the trip, and each guest's dates. Tested in
// guestWindow.test.ts.

import {
  GUEST_CHAT_DAYS_AFTER,
  addDays,
  dayLabel,
  daysBetween,
  type GuestWindow,
} from '@dg/shared/client';
import { windowDates } from './chat/layout';

/** The last day when nobody moved it: a week after the trip. */
export function defaultLastDay(endDate: string): string {
  return addDays(endDate, GUEST_CHAT_DAYS_AFTER);
}

/** "Ends · 1 week after the trip", "Ends · 3 days after the trip", "Ends · the trip’s last day". */
export function guestEndRelative(lastDay: string, endDate: string): string {
  const after = daysBetween(endDate, lastDay);
  if (after === GUEST_CHAT_DAYS_AFTER) return 'Ends · 1 week after the trip';
  if (after === 0) return 'Ends · the trip’s last day';
  if (after > 0) return `Ends · ${after} ${after === 1 ? 'day' : 'days'} after the trip`;
  const before = -after;
  return `Ends · ${before} ${before === 1 ? 'day' : 'days'} before the trip ends`;
}

/** "Sun, Feb 6". */
export function guestEndDate(lastDay: string): string {
  return dayLabel(lastDay);
}

/** The window can't end before the trip starts. */
export function canEndEarlier(lastDay: string, startDate: string): boolean {
  return lastDay > startDate;
}

/** "Sees the chat Jan 9 – Feb 6", or "Hasn’t RSVP’d going yet". */
export function guestWindowLine(w: GuestWindow): string {
  return w.going ? `Sees the chat ${windowDates(w)}` : 'Hasn’t RSVP’d going yet';
}

/** Members admin: "chat Jan 9 – Feb 6" (nothing until they RSVP going). */
export function memberChatLine(w: GuestWindow | undefined): string | null {
  return w?.going ? `chat ${windowDates(w)}` : null;
}
