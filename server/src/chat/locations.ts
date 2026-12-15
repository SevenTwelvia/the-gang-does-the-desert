import type { FastifyInstance } from 'fastify';
import { locationUpdateSchema, milesBetween, type ChatBadge, type ChatMessage } from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { conflict, forbidden, parse, tooMany } from '../http/errors';
import type { Services } from '../services';
import { currentTrip, toLite } from '../trips/repo';
import type { UserRow } from '../users/repo';
import { canPost, chatViewer, visibleSql, type Viewer } from './access';
import {
  announce,
  endLocation,
  getMessage,
  locationActive,
  toMessage,
  touch,
  type LocationRow,
} from './repo';
import { seeMessage } from './send';
import { tx } from '../db';

/** The app sends a position at most every 20 seconds; a little slack for timers. */
const UPDATE_MIN_MS = 10_000;

function shareOf(s: Services, messageId: string): LocationRow | undefined {
  return s.db.prepare('SELECT * FROM live_locations WHERE message_id = ?').get(messageId) as
    LocationRow | undefined;
}

/** Live locations shared now that the viewer can see (Home during the trip, the badge). */
export function liveShares(s: Services, v: Viewer): ChatBadge['live'] {
  // Guests see where people are only while their window is open.
  if (!canPost(v)) return [];
  const now = s.now();
  const vis = visibleSql(v, 'm');
  const rows = s.db
    .prepare(
      `SELECT l.* FROM live_locations l JOIN messages m ON m.id = l.message_id
       JOIN users u ON u.id = l.user_id
       WHERE l.stopped_at IS NULL AND m.deleted IS NULL AND u.status = 'active' AND ${vis.sql}
       ORDER BY l.updated_at DESC`,
    )
    .all(...vis.params) as LocationRow[];
  const trip = currentTrip(s.db, s.now());
  const offRamp =
    trip && trip.offramp_lat !== null && trip.offramp_lon !== null
      ? { lat: trip.offramp_lat, lon: trip.offramp_lon }
      : null;
  const user = s.db.prepare('SELECT * FROM users WHERE id = ?');
  return rows
    .filter((l) => locationActive(l, now))
    .flatMap((l) => {
      const u = user.get(l.user_id) as UserRow | undefined;
      if (!u) return [];
      const here = l.lat !== null && l.lon !== null ? { lat: l.lat, lon: l.lon } : null;
      return [
        {
          messageId: l.message_id,
          person: toLite(u),
          milesToOffRamp:
            here && offRamp ? Math.round(milesBetween(here, offRamp) * 10) / 10 : null,
          updatedAt: l.updated_at,
        },
      ];
    });
}

/**
 * The sharer's position updates (while their app is open) and Stop sharing. Once a share has
 * ended its position is erased, and updates get a 409.
 */
export function registerLocationRoutes(app: FastifyInstance, s: Services): void {
  const own = (v: Viewer, id: string) => {
    const m = seeMessage(s, v, id);
    const share = shareOf(s, m.id);
    if (!share || m.kind !== 'location') throw conflict('That isn’t a live location.');
    if (share.user_id !== v.user.id) throw forbidden('Only the person sharing can change it.');
    return { m, share };
  };

  app.put('/api/chat/locations/:messageId', async (req): Promise<ChatMessage> => {
    const v = chatViewer(s, requireAuth(req).user);
    const { m, share } = own(v, (req.params as { messageId: string }).messageId);
    const now = s.now();
    if (m.deleted || !locationActive(share, now)) {
      if (share.stopped_at === null) endLocation(s, m.id, now);
      throw conflict('Sharing has ended.');
    }
    const input = parse(locationUpdateSchema, req.body);
    if (s.limits.hit(`location:${m.id}`, UPDATE_MIN_MS) > 2) {
      throw tooMany('Position updates come every 20 seconds at most.', 10);
    }
    const rev = tx(s.db, () => {
      s.db
        .prepare(
          'UPDATE live_locations SET lat = ?, lon = ?, accuracy_m = ?, updated_at = ? WHERE message_id = ?',
        )
        .run(input.lat, input.lon, input.accuracyM, now, m.id);
      return touch(s.db, m.id);
    });
    // The new position goes only to people who may see it now.
    announce(s, m, rev, undefined, true);
    return toMessage(s, v, getMessage(s.db, m.id)!);
  });

  app.post('/api/chat/locations/:messageId/stop', async (req): Promise<ChatMessage> => {
    const v = chatViewer(s, requireAuth(req).user);
    const { m } = own(v, (req.params as { messageId: string }).messageId);
    endLocation(s, m.id, s.now());
    return toMessage(s, v, getMessage(s.db, m.id)!);
  });
}
