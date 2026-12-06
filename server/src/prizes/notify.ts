import { dayLabel, weekdayShort, zonedParts } from '@dg/shared';
import type { NotificationType } from '../notifications/notifier';
import type { PushMessage } from '../notifications/push';
import type { Services } from '../services';
import { canSeeTrip, tz, type TripRow } from '../trips/repo';
import { getUser } from '../users/repo';

/**
 * Prize alerts (category `prizes`): stored, sent live and pushed, respecting the Prizes switch
 * and mutes. The data carries the push's title, text and link, so the app shows them as sent
 * (Prizes lists the newest unread ones at the top). With lock-screen previews set to names only,
 * a push shows just "Prizes". Nothing here ever names a vote or a count before the reveal.
 */

export const prizesUrl = (tripId: string) => `/prizes?trip=${encodeURIComponent(tripId)}`;

/** "10 PM", "10:30 PM" (camp time). */
export function campClock(ms: number, timeZone: string): string {
  const p = zonedParts(ms, timeZone);
  const h = p.hour % 12 === 0 ? 12 : p.hour % 12;
  const ampm = p.hour < 12 ? 'AM' : 'PM';
  return p.minute ? `${h}:${String(p.minute).padStart(2, '0')} ${ampm}` : `${h} ${ampm}`;
}

/** "Sat 10 PM": the close time in alerts. */
export function closesShort(ms: number, timeZone: string): string {
  return `${weekdayShort(zonedParts(ms, timeZone).date)} ${campClock(ms, timeZone)}`;
}

/** "Sat at 10 PM": the close time in chat posts (SystemPost closesLabel). */
export function closesLabel(ms: number, timeZone: string): string {
  return `${weekdayShort(zonedParts(ms, timeZone).date)} at ${campClock(ms, timeZone)}`;
}

/** "Sat, Jan 29 at 10 PM" (camp time), for the trip's change log ("Voting closes"). */
export function closeText(ms: number, timeZone: string): string {
  return `${dayLabel(zonedParts(ms, timeZone).date)} at ${campClock(ms, timeZone)}`;
}

/** Sends one prize alert to someone still in the group who can see the trip. */
export function notifyPrize(
  s: Services,
  userId: string,
  trip: TripRow,
  type: NotificationType,
  data: Record<string, unknown>,
  push: PushMessage,
): boolean {
  const user = getUser(s.db, userId);
  if (!user || user.status !== 'active' || !canSeeTrip(s.db, user, trip, s.now())) return false;
  const url = push.url ?? prizesUrl(trip.id);
  s.notifier.notify(
    userId,
    type,
    { tripId: trip.id, ...data, title: push.title, body: push.body, url },
    { name: 'Prizes', kind: 'alert', ...push, url },
    { category: 'prizes' },
  );
  return true;
}

/** Remembers a one-time alert or post (prize_sent); false if it was already sent. */
export function markSent(s: Pick<Services, 'db' | 'now'>, key: string): boolean {
  return (
    s.db.prepare('INSERT OR IGNORE INTO prize_sent (key, sent_at) VALUES (?, ?)').run(key, s.now())
      .changes > 0
  );
}

/**
 * "Sandy nominated you for Funniest": to each person the nominee is about, not whoever added it,
 * once per nominee per person.
 */
export function notifyNominated(
  s: Services,
  trip: TripRow,
  nominee: { id: string; categoryId: string; categoryName: string; forText: string },
  peopleIds: string[],
  byId: string,
): void {
  const by = getUser(s.db, byId);
  const name = by?.nickname ?? 'Someone';
  for (const id of new Set(peopleIds)) {
    if (id === byId) continue;
    if (!markSent(s, `nominated:${nominee.id}:${id}`)) continue;
    notifyPrize(
      s,
      id,
      trip,
      'prize_nominated',
      { categoryId: nominee.categoryId, nomineeId: nominee.id, by: name },
      {
        title: `${name} nominated you for ${nominee.categoryName}`,
        body: nominee.forText ? `For ${nominee.forText}` : `${trip.name} · Desert Olympics`,
        tag: `prize-nominated-${nominee.id}`,
      },
    );
  }
}

/**
 * "Your vote in Funniest was for a nominee that was removed. Vote again before Sat 10 PM": to
 * each person whose vote was cleared, once (only they learn it was their pick).
 */
export function notifyVoteRemoved(
  s: Services,
  trip: TripRow,
  category: { id: string; name: string },
  closesAt: number,
  voterIds: string[],
): void {
  for (const id of new Set(voterIds)) {
    notifyPrize(
      s,
      id,
      trip,
      'prize_vote_removed',
      { categoryId: category.id },
      {
        title: `Your vote in ${category.name} was for a nominee that was removed`,
        body: `Vote again before ${closesShort(closesAt, tz(trip))}`,
        tag: `prize-vote-removed-${category.id}`,
      },
    );
  }
}
