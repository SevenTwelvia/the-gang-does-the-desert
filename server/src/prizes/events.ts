import type { Services } from '../services';
import { canSeeTrip, getTrip } from '../trips/repo';
import { getUser } from '../users/repo';

/**
 * Tells open apps that a trip's Desert Olympics changed (the list, suggestions, nominees,
 * evidence, the close time, turnout, the viewer's own votes, or a ceremony step). It only says
 * "refetch": what each person may see is decided when they ask, so nothing secret travels here.
 * Only people still in the group who can see the trip get it. Call it after the change commits.
 */
export function prizesChanged(s: Services, tripId: string): void {
  const trip = getTrip(s.db, tripId);
  if (!trip) return;
  const now = s.now();
  s.hub.sendWhere(
    (id) => {
      const u = getUser(s.db, id);
      return !!u && u.status === 'active' && canSeeTrip(s.db, u, trip, now);
    },
    { type: 'prizes-changed', tripId },
  );
}
