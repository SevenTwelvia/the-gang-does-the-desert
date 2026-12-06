import { announce, getMessage, touch } from '../chat/repo';
import { tx } from '../db';
import { mediaChanged } from '../media/events';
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

/**
 * A chat message started or stopped being used in Prizes (as a nominee or evidence, itself or
 * through a chat photo or video in Media): its writer's Edit and Unsend change, so the message
 * gets a new change number and open chats catch up. A Media item's Delete changes too, so Media
 * hears of it. Call it after the change commits.
 */
export function prizeUseChanged(
  s: Services,
  refs: { messageIds?: Array<string | null>; mediaIds?: Array<string | null> },
): void {
  const ids = new Set<string>();
  for (const id of refs.messageIds ?? []) if (id) ids.add(id);
  const media = (refs.mediaIds ?? []).filter((id): id is string => !!id);
  const mediaTrips = new Set<string>();
  if (media.length) {
    const row = s.db.prepare('SELECT message_id, trip_id FROM media_items WHERE id = ?');
    for (const id of media) {
      const m = row.get(id) as { message_id: string | null; trip_id: string } | undefined;
      if (!m) continue;
      mediaTrips.add(m.trip_id);
      if (m.message_id) ids.add(m.message_id);
    }
  }
  for (const id of ids) {
    const msg = getMessage(s.db, id);
    if (!msg) continue;
    const rev = tx(s.db, () => touch(s.db, id));
    announce(s, msg, rev);
  }
  // A Media item in use can't be deleted ("Prize nominee" / "Prize evidence"): open Media
  // screens catch up on every device.
  for (const tripId of mediaTrips) mediaChanged(s, tripId);
}
