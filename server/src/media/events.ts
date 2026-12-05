import type { Services } from '../services';
import { canSeeTrip, getTrip } from '../trips/repo';
import { getUser } from '../users/repo';

/**
 * Tells open apps that a trip's Media changed (requirements: every new kind of change needs a
 * live event). Only people still in the group who can see that trip get it. Call it after the
 * change commits.
 */
export function mediaChanged(s: Services, tripId: string): void {
  const trip = getTrip(s.db, tripId);
  if (!trip) return;
  const now = s.now();
  s.hub.sendWhere(
    (id) => {
      const u = getUser(s.db, id);
      return !!u && u.status === 'active' && canSeeTrip(s.db, u, trip, now);
    },
    { type: 'media-changed', tripId },
  );
}
