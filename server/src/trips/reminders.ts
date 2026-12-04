import { dayLabel, daysBetween, todayIn, weekdayShort } from '@dg/shared';
import type { Services } from '../services';
import { tripAudience } from './alerts';
import { currentTrip, dates, rsvpOf, type TripRow } from './repo';

const DAY = 24 * 60 * 60 * 1000;

/** RSVP nudges go out this many days before a trip, to people who haven't answered. */
export const NUDGE_DAYS = [21, 7];
/** The get-ready reminder, to everyone going. */
export const READY_DAYS = 2;

function once(s: Services, trip: TripRow, kind: string, userId: string): boolean {
  const r = s.db
    .prepare(
      'INSERT OR IGNORE INTO trip_reminders_sent (trip_id, kind, user_id, sent_at) VALUES (?, ?, ?, ?)',
    )
    .run(trip.id, kind, userId, s.now());
  return r.changes === 1;
}

/**
 * The hourly reminders job: RSVP nudges three weeks and one week out, and a get-ready reminder
 * two days before. Each goes to each person once. A trip created inside a window doesn't nudge
 * straight away: its announcement just went out.
 */
export function sendTripReminders(s: Services): void {
  const trip = currentTrip(s.db);
  if (!trip) return;
  const now = s.now();
  const { startDate, timeZone } = dates(trip);
  const daysOut = daysBetween(todayIn(timeZone, now), startDate);
  if (daysOut < 0) return;
  const settled = now - trip.created_at >= 2 * DAY;

  for (const days of NUDGE_DAYS) {
    if (!settled || daysOut > days || daysOut <= (days === 7 ? READY_DAYS : 7)) continue;
    for (const u of tripAudience(s, trip, 'invited')) {
      if (rsvpOf(s.db, trip.id, u.id) !== null) continue;
      if (!once(s, trip, `nudge-${days}`, u.id)) continue;
      s.notifier.notify(
        u.id,
        'rsvp_nudge',
        { tripId: trip.id, name: trip.name, startDate },
        {
          title: `${trip.name}: are you going?`,
          body: `It starts ${dayLabel(startDate)}. Tap to answer going or not going.`,
          url: '/',
          tag: `trip-${trip.id}-rsvp`,
        },
        { category: 'trip' },
      );
    }
  }

  if (daysOut <= READY_DAYS && daysOut >= 1) {
    for (const u of tripAudience(s, trip, 'going')) {
      if (!once(s, trip, 'ready', u.id)) continue;
      s.notifier.notify(
        u.id,
        'trip_reminder',
        { tripId: trip.id, name: trip.name, startDate },
        {
          title: `${trip.name} starts ${weekdayShort(startDate)}`,
          body: 'Check the forecast and grab directions before you lose signal on the drive.',
          url: '/',
          tag: `trip-${trip.id}-ready`,
        },
        { category: 'trip' },
      );
    }
  }
}
