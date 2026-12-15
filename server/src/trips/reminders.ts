import { addDays, dayLabel, daysBetween, todayIn, weekdayShort, zonedParts } from '@dg/shared';
import { postSystemSafely } from '../chat/posts';
import type { Services } from '../services';
import { FORECAST_DAYS_AHEAD } from '../weather/service';
import { tripAudience } from './alerts';
import { currentTrip, dates, rsvpOf, type TripRow } from './repo';

const DAY = 24 * 60 * 60 * 1000;

/** RSVP nudges go out this many days before a trip, to people who haven't answered. */
export const NUDGE_DAYS = [21, 7];
/** The get-ready reminder, to everyone going. */
export const READY_DAYS = 2;
/** The chat countdown posts this many days before a trip, */
export const COUNTDOWN_DAYS = [30, 14, 7, 3, 1];
/** at or after this hour at camp. */
export const COUNTDOWN_HOUR = 6;

function once(s: Services, trip: TripRow, kind: string, userId: string): boolean {
  const r = s.db
    .prepare(
      'INSERT OR IGNORE INTO trip_reminders_sent (trip_id, kind, user_id, sent_at) VALUES (?, ?, ?, ?)',
    )
    .run(trip.id, kind, userId, s.now());
  return r.changes === 1;
}

/**
 * The hourly reminders job: RSVP nudges three weeks and one week out, a get-ready reminder two
 * days before (also posted in chat), and the chat countdown. Each goes to each person once. A
 * trip created inside a window doesn't nudge straight away: its announcement just went out.
 */
export function sendTripReminders(s: Services): void {
  const now = s.now();
  const trip = currentTrip(s.db, now);
  if (!trip) return;
  const { startDate, timeZone } = dates(trip);
  const daysOut = daysBetween(todayIn(timeZone, now), startDate);
  if (daysOut < 0) return;
  const settled = now - trip.created_at >= 2 * DAY;
  postCountdown(s, trip, now);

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
    // The chat hears it too, once (a moved start date gets its own).
    postSystemSafely(
      s,
      { type: 'trip_starts_soon', tripId: trip.id, tripName: trip.name, startDate },
      trip.id,
      `starts-soon:${trip.id}:${startDate}`,
    );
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

/**
 * The chat countdown (requirements §8): at 6 AM camp time (or the first run after) 30, 14, 7, 3
 * and 1 day before the trip, once each. Each says whether the real forecast covers every day of
 * the trip yet; the morning it first does gets a countdown post of its own if it isn't one of
 * those days. Keys carry the date, so a moved trip counts down again.
 */
export function postCountdown(s: Services, trip: TripRow, now: number): void {
  const { startDate, endDate, timeZone } = dates(trip);
  const here = zonedParts(now, timeZone);
  if (here.hour < COUNTDOWN_HOUR) return;
  const today = here.date;
  const daysToGo = daysBetween(today, startDate);
  if (daysToGo < 1) return;
  // The forecast reaches FORECAST_DAYS_AHEAD days past today (what the weather uses).
  const forecastCoversTrip = endDate <= addDays(today, FORECAST_DAYS_AHEAD);
  const firstCovered = today === addDays(endDate, -FORECAST_DAYS_AHEAD);
  if (!COUNTDOWN_DAYS.includes(daysToGo) && !firstCovered) return;
  postSystemSafely(
    s,
    {
      type: 'countdown',
      tripId: trip.id,
      tripName: trip.name,
      daysToGo,
      forecastCoversTrip,
      tripDays: daysBetween(startDate, endDate) + 1,
    },
    trip.id,
    `countdown:${trip.id}:${today}:${startDate}`,
  );
}
