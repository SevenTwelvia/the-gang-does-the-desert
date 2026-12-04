import { tripDates, type NotifyCategory } from '@dg/shared';
import type { NotificationType } from '../notifications/notifier';
import type { PushMessage } from '../notifications/push';
import type { Services } from '../services';
import type { UserRow } from '../users/repo';
import { goingPeople, invitedPeople, type TripRow } from './repo';

/**
 * Trip alerts. Guests only ever hear about the trip they're going to; "new trip" announcements
 * go to members only (requirements §14a).
 */
export function tripAudience(
  s: Services,
  trip: TripRow,
  who: 'members' | 'invited' | 'going',
): UserRow[] {
  if (who === 'going') return goingPeople(s.db, trip.id).filter((u) => u.status === 'active');
  const invited = invitedPeople(s.db, trip.id);
  return who === 'members' ? invited.filter((u) => u.kind === 'member') : invited;
}

export function notifyPeople(
  s: Services,
  people: UserRow[],
  type: NotificationType,
  data: Record<string, unknown>,
  push: PushMessage,
  opts: { except?: string; category?: NotifyCategory } = {},
): number {
  let n = 0;
  for (const u of people) {
    if (u.id === opts.except) continue;
    s.notifier.notify(u.id, type, data, push, { category: opts.category ?? 'trip' });
    n++;
  }
  return n;
}

export function announceTrip(s: Services, trip: TripRow, by: UserRow): void {
  const when = tripDates(trip.start_date, trip.end_date, { year: true });
  notifyPeople(
    s,
    tripAudience(s, trip, 'members'),
    'trip_created',
    { tripId: trip.id, name: trip.name, by: by.nickname, startDate: trip.start_date },
    {
      title: `New trip: ${trip.name}`,
      body: `${when}. Are you going? Tap to answer.`,
      url: '/',
      tag: `trip-${trip.id}`,
    },
    { except: by.id },
  );
}

/** Attendees hear about new dates, a new off-ramp or a new name (not description edits). */
export function announceChange(s: Services, trip: TripRow, by: UserRow, what: string[]): void {
  if (!what.length) return;
  notifyPeople(
    s,
    tripAudience(s, trip, 'going'),
    'trip_changed',
    { tripId: trip.id, name: trip.name, by: by.nickname, what },
    {
      title: `${trip.name}: details changed`,
      body: `${by.nickname} changed the ${what.join(' and ')}. Tap to see.`,
      url: '/',
      tag: `trip-${trip.id}-changed`,
    },
    { except: by.id },
  );
}

export function announceOrganizer(s: Services, trip: TripRow, by: UserRow, user: UserRow): void {
  if (user.id === by.id) return;
  s.notifier.notify(
    user.id,
    'trip_organizer',
    { tripId: trip.id, name: trip.name, by: by.nickname },
    {
      title: `You’re organizing ${trip.name}`,
      body: `${by.nickname} made you an organizer. You can edit the trip from Home.`,
      url: `/trips/${trip.id}/setup`,
    },
    { category: 'trip' },
  );
}
