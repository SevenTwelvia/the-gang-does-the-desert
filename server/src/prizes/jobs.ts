import { zonedParts, zonedTime } from '@dg/shared';
import { postSystemSafely } from '../chat/posts';
import type { JobDef } from '../jobs/runner';
import type { Services } from '../services';
import { tripAudience } from '../trips/alerts';
import { dates, daytimeAt, tz, type TripRow } from '../trips/repo';
import { prizeTrip, type PrizeTrip } from './access';
import { prizesChanged } from './events';
import { closesLabel, closesShort, markSent, notifyPrize } from './notify';
import { turnout } from './repo';
import { purgeTvSessions } from './tv';

// The prize-reminders job (hourly, the light lane, like trip-reminders): the Desert Olympics
// opening (an alert to everyone going and a chat post, at 9 AM camp time on the trip's first
// day; someone going later gets the alert at the next run between 9 AM and 9 PM), the
// closing-day post (9 AM on the day voting closes, if it closes after 9 on a later day than the
// first), and the post once voting has closed (within the hour). Each goes out
// once: alerts through prize_sent, posts through postSystemOnce keys, and the closing and
// closed keys carry the close time, so a moved close gets its own. Nothing here names a pick, a
// count per nominee or a winner. There's no reminder to people who haven't voted (nudging
// non-voters wasn't chosen): the badge is the nudge.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Morning posts and the opening alert go out at or after this time, camp time. */
export const PRIZE_MORNING_MINUTES = 9 * 60;

const yearOf = (t: Pick<TripRow, 'start_date'>) => Number(t.start_date.slice(0, 4));

/** Trips with categories whose results aren't out yet. */
function pendingTrips(s: Services): TripRow[] {
  return s.db
    .prepare(
      `SELECT t.* FROM trips t
       WHERE EXISTS (SELECT 1 FROM prize_categories c WHERE c.trip_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM prize_ceremonies p WHERE p.trip_id = t.id AND p.status = 'done')`,
    )
    .all() as TripRow[];
}

function remindTrip(s: Services, trip: TripRow, pt: PrizeTrip): void {
  const { now } = pt;
  const zone = tz(trip);
  const year = yearOf(trip);
  // Only before a ceremony: once it starts, its own post and alerts say what's happening.
  if (pt.status !== 'none' || pt.categoryCount === 0) return;
  const label = closesLabel(pt.closesAt, zone);

  // Voting opens and closes by the clock: open apps that missed the moment (the badge, Home)
  // refetch, once per crossing (a moved close is its own).
  if (now >= pt.opensAt && now < pt.closesAt && markSent(s, `prizes-phase:open:${trip.id}`)) {
    prizesChanged(s, trip.id);
  }
  if (now >= pt.closesAt && markSent(s, `prizes-phase:closed:${trip.id}:${pt.closesAt}`)) {
    prizesChanged(s, trip.id);
  }

  const opening = zonedTime(dates(trip).startDate, PRIZE_MORNING_MINUTES, zone);
  if (now >= opening && now < pt.closesAt) {
    postSystemSafely(
      s,
      {
        type: 'prizes_open',
        tripId: trip.id,
        year,
        categories: pt.categoryCount,
        closesLabel: label,
      },
      trip.id,
      `prizes:open:${trip.id}`,
    );
    const what = `${pt.categoryCount} ${pt.categoryCount === 1 ? 'category' : 'categories'}`;
    // Someone going who missed the 9 AM alert (an RSVP later on, a server that was down) gets it
    // at the next daytime run, not in the middle of the night: unsent, their key stays free.
    const audience = daytimeAt(trip, now) ? tripAudience(s, trip, 'going') : [];
    for (const u of audience) {
      if (!markSent(s, `voting-open:${trip.id}:${u.id}`)) continue;
      notifyPrize(
        s,
        u.id,
        trip,
        'prize_voting_open',
        { year, categories: pt.categoryCount, closesAt: pt.closesAt },
        {
          title: 'The Desert Olympics are open',
          body: `${what} · vote by ${closesShort(pt.closesAt, zone)}`,
          tag: `prize-open-${trip.id}`,
        },
      );
    }
  }

  // The closing day's morning, only if voting is still open then (a close before 9 AM has no
  // morning to warn in), and not when it closes on the trip's first day (a 1- or 2-day trip):
  // that morning is the opening post's, which already says when voting closes.
  const closingMorning = zonedTime(zonedParts(pt.closesAt, zone).date, PRIZE_MORNING_MINUTES, zone);
  if (
    closingMorning > opening &&
    pt.closesAt > closingMorning &&
    now >= closingMorning &&
    now >= pt.opensAt &&
    now < pt.closesAt
  ) {
    const t = turnout(s.db, trip.id);
    postSystemSafely(
      s,
      {
        type: 'prizes_closing',
        tripId: trip.id,
        year,
        closesLabel: label,
        voted: t.voted,
        going: t.going,
      },
      trip.id,
      `prizes:closing:${trip.id}:${pt.closesAt}`,
    );
  }

  // Closed: within the hour.
  postClosed(s, trip, pt);
}

/**
 * The "voting closed" post, once per close, within a day of it (a server that was down longer
 * than a day lets it go). The job sends it within the hour; starting the ceremony or revealing
 * every result sends it first if the job hasn't yet, so the chat never skips it.
 */
export function postClosed(s: Services, trip: TripRow, pt: PrizeTrip): void {
  const { now } = pt;
  if (now < pt.opensAt || now < pt.closesAt || now >= pt.closesAt + DAY) return;
  postSystemSafely(
    s,
    { type: 'prizes_closed', tripId: trip.id, year: yearOf(trip) },
    trip.id,
    `prizes:closed:${trip.id}:${pt.closesAt}`,
  );
}

export function sendPrizeReminders(s: Services): void {
  const now = s.now();
  for (const trip of pendingTrips(s)) {
    try {
      remindTrip(s, trip, prizeTrip(s, trip, now));
    } catch (err) {
      s.log.error({ err, tripId: trip.id }, 'Prize reminders failed for a trip');
    }
  }
  purgeTvSessions(s);
}

/** Registered with the other recurring jobs (maintenance.ts). */
export function prizeRemindersJob(s: Services): JobDef {
  return { name: 'prize-reminders', everyMs: HOUR, run: () => sendPrizeReminders(s) };
}
