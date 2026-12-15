import type { FastifyInstance } from 'fastify';
import {
  COVER_MAX_BYTES,
  coverFromMediaSchema,
  coverQuerySchema,
  createTripSchema,
  defaultVotingClose,
  latestVotingClose,
  votingOpensAt,
  formatCoordinates,
  rsvpSchema,
  tripDates,
  tripStatus,
  updateTripSchema,
  type HomeData,
  type Trip,
  type TripChange,
  type TripSetupData,
  type TripSummary,
} from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { chatFileAllowed, sendRanged } from '../chat/files';
import { postSystemSafely } from '../chat/posts';
import { tx } from '../db';
import { sniffImage } from '../files/store';
import { HttpError, badRequest, forbidden, notFound, parse } from '../http/errors';
import { logSecurityEvent } from '../security/events';
import type { Services } from '../services';
import { getUser, type UserRow } from '../users/repo';
import { newId } from '../util/crypto';
import { moneyChanged } from '../money/alerts';
import { canSeeItem, getMediaItem, mediaFileAllowed, mediaViewer } from '../media/access';
import { manyMediaRefsChanged } from '../media/chatLink';
import { mediaChanged } from '../media/events';
import { eraseMediaItems } from '../media/repo';
import { homeMedia } from '../media/routes';
import { homeMoney, poolFileIds, poolFileTrip } from '../money/repo';
import { getCeremony, prizesTrip, prizeViewer, type PrizeTripRow } from '../prizes/access';
import { prizesChanged } from '../prizes/events';
import { closeText } from '../prizes/notify';
import { copyCategories, deleteTripPrizes, homePrizes, setupVoting } from '../prizes/repo';
import { announceChange, announceTrip } from './alerts';
import {
  canCreateTrip,
  canEditTrip,
  canRsvp,
  canSeeTrip,
  dates,
  getTrip,
  pickCurrentTrip,
  toSummary,
  toTrip,
  tripEdits,
  tz,
  visibleTrips,
  type TripRow,
} from './repo';

const NOT_FOUND = 'We couldn’t find that trip.';
/** Changes posted in chat: the alert's words and the post's fields. */
const CHAT_FIELDS: Array<[string, 'name' | 'dates' | 'offRamp']> = [
  ['name', 'name'],
  ['dates', 'dates'],
  ['off-ramp', 'offRamp'],
];

/** A trip this person may see, or a 404. */
function seeTrip(s: Services, user: UserRow, id: string): TripRow {
  const trip = getTrip(s.db, id);
  if (!trip || !canSeeTrip(s.db, user, trip, s.now())) throw notFound(NOT_FOUND);
  return trip;
}

function editTrip(s: Services, user: UserRow, id: string): TripRow {
  const trip = seeTrip(s, user, id);
  if (!canEditTrip(s.db, user, trip)) {
    throw forbidden('Only admins can change a trip.');
  }
  return trip;
}

/** Trips can't overlap: the app has one current trip at a time. */
function checkNoOverlap(s: Services, start: string, end: string, exceptId?: string): void {
  const clash = s.db
    .prepare(
      `SELECT name, start_date, end_date FROM trips
       WHERE start_date <= ? AND end_date >= ? AND id IS NOT ?`,
    )
    .get(end, start, exceptId ?? null) as
    { name: string; start_date: string; end_date: string } | undefined;
  if (clash) {
    throw new HttpError(
      409,
      'conflict',
      `Those dates overlap ${clash.name} (${tripDates(clash.start_date, clash.end_date)}).`,
      { field: 'startDate' },
    );
  }
}

function logEdit(s: Services, tripId: string, actorId: string, changes: TripChange[], now: number) {
  if (!changes.length) return;
  s.db
    .prepare(
      'INSERT INTO trip_edits (id, trip_id, actor_id, changes, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(newId(), tripId, actorId, JSON.stringify(changes), now);
}

function offRampText(t: Pick<TripRow, 'offramp_name' | 'offramp_lat' | 'offramp_lon'>): string {
  if (t.offramp_name === null || t.offramp_lat === null || t.offramp_lon === null) return 'none';
  return `${t.offramp_name} (${formatCoordinates(t.offramp_lat, t.offramp_lon)})`;
}

/** The change "Voting closes" when new dates leave a moved close time outside its range. */
function votingCloseAfterDates(
  s: Services,
  t: TripRow,
  start: string,
  end: string,
): TripChange | null {
  const moved = (t as PrizeTripRow).voting_closes_at;
  if (moved === null || moved === undefined || getCeremony(s.db, t.id)) return null;
  const d = { startDate: start, endDate: end, timeZone: tz(t) };
  if (moved > votingOpensAt(d) && moved <= latestVotingClose(d)) return null;
  return {
    field: 'Voting closes',
    from: closeText(moved, tz(t)),
    to: closeText(defaultVotingClose(d), tz(t)),
  };
}

/**
 * Home's Prizes part: the current trip's, except before a trip, when the last trip's prizes may
 * still be pending (prizesTrip: the next trip can be created before its ceremony). During and
 * after a trip it's always that trip's.
 */
function homePrizesFor(
  s: Services,
  user: UserRow,
  current: TripRow,
  status: ReturnType<typeof tripStatus>,
) {
  const v = prizeViewer(s, user);
  const trip = status === 'upcoming' ? (prizesTrip(s, v) ?? current) : current;
  return homePrizes(s, v, trip);
}

export function registerTripRoutes(app: FastifyInstance, s: Services): void {
  const changed = () => s.hub.broadcast({ type: 'trips-changed' });

  app.get('/api/home', async (req): Promise<HomeData> => {
    const { user } = requireAuth(req);
    const now = s.now();
    const trips = visibleTrips(s.db, user, now);
    const current = pickCurrentTrip(trips, now);
    if (!current) {
      return {
        current: null,
        mode: 'none',
        upcoming: [],
        past: [],
        canCreateTrip: canCreateTrip(s.db, user, now),
        alerts: [],
        hiddenAlerts: [],
        money: null,
        media: null,
        prizes: null,
      };
    }
    const status = tripStatus(dates(current), now);
    const alerts = s.weather.alertsFor(user, current);
    const others = trips.filter((t) => t.id !== current.id);
    const upcoming = others
      .filter((t) => tripStatus(dates(t), now) !== 'past')
      .sort((a, b) => a.start_date.localeCompare(b.start_date) || a.created_at - b.created_at)
      .map((t) => toSummary(s.db, t, now));
    const past = others
      .filter((t) => tripStatus(dates(t), now) === 'past')
      .map((t) => toSummary(s.db, t, now));
    return {
      current: toTrip(s.db, current, user, now),
      mode: status === 'upcoming' ? 'before' : status === 'during' ? 'during' : 'after',
      upcoming,
      past,
      canCreateTrip: canCreateTrip(s.db, user, now),
      alerts: alerts.shown,
      hiddenAlerts: alerts.hidden,
      // The card is shown before and after the trip; the Money tab's badge always.
      money: homeMoney(s.db, user, trips, now),
      media: homeMedia(s, user, current),
      // Vote (during), "Ceremony is live", the winners strip (after). Before the next trip, the
      // last trip's while its prizes are still pending (voting, closed, a live ceremony).
      prizes: user.status === 'active' ? homePrizesFor(s, user, current, status) : null,
    };
  });

  app.get('/api/trips', async (req): Promise<{ trips: TripSummary[] }> => {
    const { user } = requireAuth(req);
    const now = s.now();
    return { trips: visibleTrips(s.db, user, now).map((t) => toSummary(s.db, t, now)) };
  });

  app.post('/api/trips', async (req): Promise<{ trip: Trip }> => {
    const { user } = requireAuth(req);
    const now = s.now();
    if (!canCreateTrip(s.db, user, now)) {
      throw forbidden('Only admins can create trips.');
    }
    const input = parse(createTripSchema, req.body);
    const id = newId();
    tx(s.db, () => {
      checkNoOverlap(s, input.startDate, input.endDate);
      s.db
        .prepare(
          `INSERT INTO trips (id, name, start_date, end_date, description, offramp_name, offramp_lat,
             offramp_lon, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name,
          input.startDate,
          input.endDate,
          input.description ?? '',
          input.offRamp?.name ?? null,
          input.offRamp?.lat ?? null,
          input.offRamp?.lon ?? null,
          user.id,
          now,
          now,
        );
      // The Desert Olympics' list carries over from the latest earlier trip.
      copyCategories(s.db, getTrip(s.db, id)!, user.id, now);
      logEdit(s, id, user.id, [{ field: 'Trip', from: '', to: `Created ${input.name}` }], now);
    });
    const trip = getTrip(s.db, id)!;
    if (tripStatus(dates(trip), now) !== 'past') {
      announceTrip(s, trip, user);
      postSystemSafely(
        s,
        {
          type: 'trip_created',
          tripId: trip.id,
          tripName: trip.name,
          startDate: trip.start_date,
          endDate: trip.end_date,
        },
        trip.id,
      );
    }
    if (trip.offramp_lat !== null) s.jobs.kick('weather');
    changed();
    return { trip: toTrip(s.db, trip, user, now) };
  });

  app.get('/api/trips/:id', async (req): Promise<{ trip: Trip }> => {
    const { user } = requireAuth(req);
    const trip = seeTrip(s, user, (req.params as { id: string }).id);
    return { trip: toTrip(s.db, trip, user, s.now()) };
  });

  app.get('/api/trips/:id/setup', async (req): Promise<TripSetupData> => {
    const { user } = requireAuth(req);
    const trip = editTrip(s, user, (req.params as { id: string }).id);
    return {
      trip: toTrip(s.db, trip, user, s.now()),
      edits: tripEdits(s.db, trip.id),
      candidates: [],
      // Deleting the trip erases these too (the confirmation says how many).
      mediaCount: (
        s.db
          .prepare(
            `SELECT count(*) AS n FROM media_items WHERE trip_id = ? AND deleted_at IS NULL
               AND status IN ('ready', 'processing')`,
          )
          .get(trip.id) as { n: number }
      ).n,
      voting: setupVoting(s, prizeViewer(s, user), trip),
    };
  });

  app.patch('/api/trips/:id', async (req): Promise<{ trip: Trip }> => {
    const { user } = requireAuth(req);
    const before = editTrip(s, user, (req.params as { id: string }).id);
    const input = parse(updateTripSchema, req.body);
    const now = s.now();
    const changes: TripChange[] = [];
    const announce: string[] = [];
    // An uploaded cover that was taken off: its file goes once the trip no longer points at it.
    let dropFile = null as string | null;
    tx(s.db, () => {
      const t = { ...before };
      if (input.name !== undefined && input.name !== t.name) {
        changes.push({ field: 'Name', from: t.name, to: input.name });
        announce.push('name');
        t.name = input.name;
      }
      const start = input.startDate ?? t.start_date;
      const end = input.endDate ?? t.end_date;
      if (start !== t.start_date || end !== t.end_date) {
        if (end < start) throw badRequest('The trip ends before it starts.', 'endDate');
        // Once a trip starts it stays for good (requirements §3): its dates can't move it back
        // before its start, which would reopen deleting it and Prizes' setup over live data.
        if (
          tripStatus(dates(t), now) !== 'upcoming' &&
          tripStatus(dates({ ...t, start_date: start, end_date: end }), now) === 'upcoming'
        ) {
          throw new HttpError(
            409,
            'conflict',
            'Trips that have started can’t be moved into the future.',
          );
        }
        checkNoOverlap(s, start, end, t.id);
        changes.push({
          field: 'Dates',
          from: tripDates(t.start_date, t.end_date, { year: true }),
          to: tripDates(start, end, { year: true }),
        });
        announce.push('dates');
        t.start_date = start;
        t.end_date = end;
        // A moved close time that no longer fits the new dates (before voting opens, or later
        // than a week after the trip) goes back to 10 PM the night before the end.
        const close = votingCloseAfterDates(s, t, start, end);
        if (close) changes.push(close);
      }
      if (input.description !== undefined && input.description !== t.description) {
        changes.push({ field: 'Description', from: t.description, to: input.description });
        t.description = input.description;
      }
      if (input.offRamp !== undefined) {
        const next = {
          offramp_name: input.offRamp?.name ?? null,
          offramp_lat: input.offRamp?.lat ?? null,
          offramp_lon: input.offRamp?.lon ?? null,
        };
        if (offRampText(next) !== offRampText(t)) {
          changes.push({ field: 'Off-ramp', from: offRampText(t), to: offRampText(next) });
          announce.push('off-ramp');
          Object.assign(t, next);
          // Warnings found for the old spot don't apply to the new one.
          s.db
            .prepare(
              'UPDATE weather_alerts SET ended_at = ? WHERE trip_id = ? AND ended_at IS NULL',
            )
            .run(now, t.id);
        }
      }
      if (input.removeCover && t.cover_file_id) {
        changes.push({ field: 'Cover', from: 'photo', to: 'none' });
        // A cover picked from Media is the item's own file: it stays with the item. An uploaded
        // one is removed after the trip stops pointing at it (its foreign key).
        if (!t.cover_media_id) dropFile = t.cover_file_id;
        t.cover_file_id = null;
        t.cover_media_id = null;
        t.accent = null;
      }
      if (!changes.length) return;
      if (changes.some((c) => c.field === 'Voting closes')) {
        s.db.prepare('UPDATE trips SET voting_closes_at = NULL WHERE id = ?').run(t.id);
      }
      s.db
        .prepare(
          `UPDATE trips SET name = ?, start_date = ?, end_date = ?,
             description = ?, offramp_name = ?, offramp_lat = ?, offramp_lon = ?,
             cover_file_id = ?, cover_media_id = ?, accent = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          t.name,
          t.start_date,
          t.end_date,
          t.description,
          t.offramp_name,
          t.offramp_lat,
          t.offramp_lon,
          t.cover_file_id,
          t.cover_media_id,
          t.accent,
          now,
          t.id,
        );
      logEdit(s, t.id, user.id, changes, now);
    });
    if (dropFile) s.files.remove(dropFile);
    const trip = getTrip(s.db, before.id)!;
    if (changes.length) {
      if (tripStatus(dates(trip), now) !== 'past') {
        announceChange(s, trip, user, announce);
        const fields = CHAT_FIELDS.filter(([word]) => announce.includes(word)).map(([, f]) => f);
        if (fields.length) {
          postSystemSafely(
            s,
            { type: 'trip_changed', tripId: trip.id, tripName: trip.name, fields, byId: user.id },
            trip.id,
          );
        }
      }
      if (announce.includes('off-ramp') || announce.includes('dates')) s.jobs.kick('weather');
      changed();
      // A cover picked from Media was taken off: that item isn't in use anymore.
      if (before.cover_media_id && !trip.cover_media_id) mediaChanged(s, trip.id);
      // New dates move the voting window.
      if (announce.includes('dates')) {
        prizesChanged(s, trip.id);
      }
    }
    return { trip: toTrip(s.db, trip, user, now) };
  });

  /**
   * Only a trip that hasn't started can be deleted (a mistake, or plans fell through), and only
   * while no payment on it is confirmed (decision D6): its pools and payments go with it.
   * Undoing Received on every confirmed payment allows it again.
   */
  app.delete('/api/trips/:id', async (req) => {
    const { user } = requireAuth(req);
    const trip = editTrip(s, user, (req.params as { id: string }).id);
    const now = s.now();
    if (tripStatus(dates(trip), now) !== 'upcoming') {
      throw new HttpError(409, 'conflict', 'Trips that have started stay in the app for good.');
    }
    const confirmed = s.db
      .prepare("SELECT 1 FROM payments WHERE trip_id = ? AND status = 'confirmed' LIMIT 1")
      .get(trip.id);
    if (confirmed) {
      throw new HttpError(
        409,
        'conflict',
        'Payments are confirmed on this trip, so it stays. Refund or forgive in Money instead.',
      );
    }
    // Its photos and videos are erased, trash included, with their own files (a cover picked
    // from Media is one of them).
    const media = s.db
      .prepare('SELECT id, message_id FROM media_items WHERE trip_id = ?')
      .all(trip.id) as { id: string; message_id: string | null }[];
    tx(s.db, () => {
      // Its Desert Olympics go first: they point at the trip, and a photo still used in Prizes
      // would be kept as a trace instead of erased (and then hold the trip in place).
      deleteTripPrizes(s.db, trip.id);
      eraseMediaItems(
        s,
        media.map((m) => m.id),
      );
      const left = getTrip(s.db, trip.id)!;
      // Its pools go with it (their rows by cascade); their receipts and photos are files.
      const poolFiles = poolFileIds(s.db, { tripId: trip.id });
      s.db.prepare('DELETE FROM trips WHERE id = ?').run(trip.id);
      if (left.cover_file_id && !left.cover_media_id) s.files.remove(left.cover_file_id);
      for (const id of poolFiles) s.files.remove(id);
    });
    logSecurityEvent(
      s.db,
      { type: 'trip_deleted', actorId: user.id, data: { name: trip.name } },
      now,
    );
    // Chat messages sharing those items, and the ones they came from ("Also in Media"), update.
    manyMediaRefsChanged(s, media);
    changed();
    return { ok: true };
  });

  // ---- RSVP: going or not going ----

  app.put('/api/trips/:id/rsvp', async (req): Promise<{ trip: Trip }> => {
    const { user } = requireAuth(req);
    const trip = seeTrip(s, user, (req.params as { id: string }).id);
    const input = parse(rsvpSchema, req.body);
    const now = s.now();
    let targetId = user.id;
    if (input.userId) {
      // Admins can fix anyone's answer (their own too), past trips included.
      if (!canEditTrip(s.db, user, trip)) {
        throw forbidden('Only admins can answer for someone else.');
      }
      const target = getUser(s.db, input.userId);
      if (!target) {
        throw notFound('We couldn’t find that person.');
      }
      targetId = target.id;
    } else if (!canRsvp(s.db, user, trip, now)) {
      throw new HttpError(409, 'conflict', 'This trip is over, so answers are final.');
    }
    s.db
      .prepare(
        `INSERT INTO rsvps (trip_id, user_id, status, first_at, updated_at, updated_by, going_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (trip_id, user_id) DO UPDATE SET status = excluded.status,
           updated_at = excluded.updated_at, updated_by = excluded.updated_by,
           going_at = CASE WHEN excluded.status = 'going'
             THEN coalesce(rsvps.going_at, excluded.going_at) ELSE NULL END`,
      )
      .run(
        trip.id,
        targetId,
        input.status,
        now,
        now,
        user.id,
        input.status === 'going' ? now : null,
      );
    changed();
    // Even splits follow who's going, and only people going pledge or opt in.
    moneyChanged(s, trip);
    // Only people going vote and nominate, and they're who turnout counts ("6 of 14").
    prizesChanged(s, trip.id);
    return { trip: toTrip(s.db, trip, user, now) };
  });

  // ---- Cover photo: resized on the phone, encrypted here ----

  void app.register(async (covers) => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      covers.addContentTypeParser(
        type,
        { parseAs: 'buffer', bodyLimit: COVER_MAX_BYTES },
        (_req, body, done) => done(null, body),
      );
    }
    covers.put(
      '/api/trips/:id/cover',
      { bodyLimit: COVER_MAX_BYTES },
      async (req): Promise<{ trip: Trip }> => {
        const { user } = requireAuth(req);
        const trip = editTrip(s, user, (req.params as { id: string }).id);
        const { accent } = parse(coverQuerySchema, req.query);
        const bytes = req.body;
        if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw badRequest('Choose a photo.');
        const mime = sniffImage(bytes);
        if (!mime) throw badRequest('Covers must be JPEG, PNG or WebP photos.');
        const now = s.now();
        const fileId = s.files.put({ kind: 'cover', mime, bytes, createdBy: user.id }, now);
        tx(s.db, () => {
          s.db
            .prepare(
              'UPDATE trips SET cover_file_id = ?, cover_media_id = NULL, accent = ?, updated_at = ? WHERE id = ?',
            )
            .run(fileId, accent.toLowerCase(), now, trip.id);
          logEdit(
            s,
            trip.id,
            user.id,
            [{ field: 'Cover', from: trip.cover_file_id ? 'photo' : 'none', to: 'new photo' }],
            now,
          );
        });
        // The old cover's file goes, unless it was a Media item's (that stays with the item).
        if (trip.cover_file_id && !trip.cover_media_id) s.files.remove(trip.cover_file_id);
        changed();
        if (trip.cover_media_id) mediaChanged(s, trip.id);
        return { trip: toTrip(s.db, getTrip(s.db, trip.id)!, user, now) };
      },
    );
  });

  /**
   * A cover picked from the trip's Media (admins): a ready photo everyone who can
   * see the trip sees (not hidden). The trip takes the photo's colour as its accent. The photo
   * can't be deleted while it's the cover.
   */
  app.put('/api/trips/:id/cover-media', async (req): Promise<{ trip: Trip }> => {
    const { user } = requireAuth(req);
    const trip = editTrip(s, user, (req.params as { id: string }).id);
    const input = parse(coverFromMediaSchema, req.body);
    const v = mediaViewer(s, user);
    const row = getMediaItem(s, input.mediaId);
    if (!row || row.trip_id !== trip.id || !canSeeItem(s, v, row)) {
      throw notFound('We couldn’t find that photo in this trip.');
    }
    if (row.type !== 'photo' || row.status !== 'ready' || row.hidden_at !== null) {
      throw badRequest('Pick a photo everyone can see.', 'mediaId');
    }
    const file = s.db
      .prepare(
        `SELECT file_id FROM media_files WHERE media_id = ? AND role IN ('display', 'thumb')
         ORDER BY role = 'display' DESC LIMIT 1`,
      )
      .get(row.id) as { file_id: string } | undefined;
    if (!file) throw badRequest('That photo isn’t ready yet.', 'mediaId');
    // The server's own colour for the photo wins; then the phone's; else the trip keeps its own.
    // (coverOf turns it into the trip's accent, the same way as for an uploaded cover.)
    const accent = (row.accent ?? input.accent ?? trip.accent)?.toLowerCase() ?? null;
    const now = s.now();
    if (trip.cover_media_id !== row.id) {
      tx(s.db, () => {
        s.db
          .prepare(
            'UPDATE trips SET cover_file_id = ?, cover_media_id = ?, accent = ?, updated_at = ? WHERE id = ?',
          )
          .run(file.file_id, row.id, accent, now, trip.id);
        logEdit(
          s,
          trip.id,
          user.id,
          [
            {
              field: 'Cover',
              from: trip.cover_file_id ? 'photo' : 'none',
              to: 'photo from Media',
            },
          ],
          now,
        );
      });
      // The old cover's file goes, unless it was a Media item's too.
      if (trip.cover_file_id && !trip.cover_media_id) s.files.remove(trip.cover_file_id);
      changed();
      // The item is now in use (and the one before isn't).
      mediaChanged(s, trip.id);
    }
    return { trip: toTrip(s.db, getTrip(s.db, trip.id)!, user, now) };
  });

  /**
   * Stored files, for people who can see the trip where they're used: trip covers, and pool
   * receipts and photos (not those of deleted pools); and chat files for people who can see
   * them. Everyone else gets a 404.
   */
  app.get('/api/files/:id', async (req, reply) => {
    const { user } = requireAuth(req);
    const { id } = req.params as { id: string };
    // Media's files and the chat's (photos, videos, voice notes, emoji, stickers, GIFs and
    // preview pictures), with Range. A chat photo in Media is both: either one allowing it is
    // enough.
    const media = mediaFileAllowed(s, user, id);
    const chat = media === true ? null : chatFileAllowed(s, user, id);
    if (media === true || chat === true) return sendRanged(s, req, reply, id);
    if (media === false || chat === false) throw notFound();
    const trip =
      (s.db.prepare('SELECT * FROM trips WHERE cover_file_id = ?').get(id) as
        TripRow | undefined) ?? poolFileTrip(s.db, id);
    if (!trip || !canSeeTrip(s.db, user, trip, s.now())) throw notFound();
    const file = s.files.read(id);
    if (!file) throw notFound();
    // A new cover, receipt or photo is a new file, so this one never changes.
    reply.header('cache-control', 'private, max-age=31536000, immutable');
    reply.type(file.row.mime);
    return reply.send(file.bytes);
  });
}
