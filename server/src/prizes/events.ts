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

/**
 * A photo, video or chat message changed in a way Prizes shows (hidden or shown again, removed or
 * restored by an admin, a new caption): what the group sees of it there changes too, so open
 * Prizes screens (the ballot, a category, the ceremony on phones and in presenter mode) catch
 * up. Only the trips that use it hear of it: as a nominee or evidence, itself or, for a message,
 * through one of its chat photos or videos. Call it after the change commits.
 */
export function prizeItemsChanged(
  s: Services,
  refs: { mediaIds?: string[]; messageIds?: string[] },
): void {
  const media = JSON.stringify(refs.mediaIds ?? []);
  const messages = JSON.stringify(refs.messageIds ?? []);
  if (media === '[]' && messages === '[]') return;
  const IN = 'IN (SELECT value FROM json_each(?))';
  const used = (col: string) =>
    `(${col}.media_id ${IN} OR ${col}.message_id ${IN}
      OR ${col}.media_id IN (SELECT id FROM media_items WHERE message_id ${IN}))`;
  const trips = s.db
    .prepare(
      `SELECT n.trip_id FROM prize_nominees n WHERE ${used('n')}
       UNION SELECT n.trip_id FROM prize_evidence e
         JOIN prize_nominees n ON n.id = e.nominee_id WHERE ${used('e')}`,
    )
    .all(media, messages, messages, media, messages, messages) as { trip_id: string }[];
  for (const t of trips) prizesChanged(s, t.trip_id);
}
