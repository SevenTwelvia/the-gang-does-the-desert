import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  CATEGORIES_MAX,
  EVIDENCE_PER_NOMINEE_MAX,
  NOMINEES_PER_CATEGORY_MAX,
  SUGGESTIONS_MAX,
  SUGGESTIONS_PER_PERSON_MAX,
  TEAM_MAX,
  TEAM_MIN,
  categoryOrderSchema,
  categorySchema,
  editCategorySchema,
  evidenceSchema,
  finalizeSchema,
  isPartOf,
  kindAllowed,
  nomineeSchema,
  nomineeTitle,
  plusOneSchema,
  prizePickQuerySchema,
  prizeTargetsQuerySchema,
  prizeVoteSchema,
  prizesQuerySchema,
  suggestionSchema,
  votingCloseSchema,
  type CategoryKinds,
  type HallOfFame,
  type NomineeKind,
  type PrizeCategoryView,
  type PrizePickList,
  type PrizesBadge,
  type PrizesView,
  type PrizeTargets,
  type TripChange,
} from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { canSeeMessage, visibleSql as chatVisibleSql } from '../chat/access';
import { getMessage, type MessageRow } from '../chat/repo';
import { tx } from '../db';
import { badRequest, conflict, forbidden, notFound, parse, tooMany } from '../http/errors';
import {
  canSeeItem,
  getMediaItem,
  visibleSql as mediaVisibleSql,
  type MediaRow,
} from '../media/access';
import { byIds, IN_IDS, peopleById } from '../media/repo';
import type { Services } from '../services';
import { getTrip, toLite, tz, type TripRow } from '../trips/repo';
import type { UserRow } from '../users/repo';
import { newId } from '../util/crypto';
import {
  beforeVoting,
  prizeCan,
  prizeTrip,
  prizeViewer,
  requireOrganizer,
  tripFor,
  votingOpen,
  type PrizeCan,
  type PrizeTrip,
  type PrizeViewer,
} from './access';
import { prizeUseChanged, prizesChanged } from './events';
import { closeText, notifyNominated, notifyVoteRemoved } from './notify';
import {
  categoriesOf,
  categoryView,
  copyCategories,
  currentFor,
  getNominee,
  hallOfFame,
  markTurnout,
  prizesBadge,
  prizesView,
  quoteOf,
  requireCategory,
  type CategoryRow,
  type EvidenceRow,
  type NomineeRow,
  type SuggestionRow,
  unmarkTurnout,
} from './repo';

const MINUTE = 60_000;
/** Votes, nominees, evidence and list edits: each one refreshes every open app. */
const CHANGES_PER_MINUTE = 120;

const idParam = (req: FastifyRequest) => (req.params as { id: string }).id;

/** Why something can't change now, by phase. */
function phaseRefusal(pt: PrizeTrip): string {
  if (pt.status !== 'none') return 'The ceremony has started, so this is final.';
  if (pt.now < pt.opensAt) return 'Voting hasn’t opened yet. It opens on the trip’s first day.';
  return 'Voting has closed.';
}

function kindsRefusal(kinds: CategoryKinds): string {
  if (kinds === 'media') return 'This category takes only photos and videos.';
  if (kinds === 'message') return 'This category takes only chat messages.';
  return 'This category takes people, teams and write-ins.';
}

/** People going who are still in the group: who can be nominated. */
function goingActive(s: Services, tripId: string): UserRow[] {
  return s.db
    .prepare(
      `SELECT u.* FROM rsvps r JOIN users u ON u.id = r.user_id
       WHERE r.trip_id = ? AND r.status = 'going' AND u.status = 'active'
       ORDER BY u.nickname COLLATE NOCASE`,
    )
    .all(tripId) as UserRow[];
}

/** A photo or video of this trip's Media the viewer can use (ready, not hidden). */
function usableMedia(s: Services, v: PrizeViewer, trip: TripRow, id: string): MediaRow {
  const row = getMediaItem(s, id);
  if (!row || row.trip_id !== trip.id || !canSeeItem(s, v, row)) {
    throw notFound('We couldn’t find that photo or video in this trip’s Media.');
  }
  if (row.status !== 'ready' || row.hidden_at !== null) {
    throw conflict('That photo or video isn’t available.');
  }
  return row;
}

/**
 * A chat message the viewer can use: one they can see, written from the trip's first day until
 * voting closes, not an automatic post, not deleted, with words (or a voice note's transcript).
 */
function usableMessage(
  s: Services,
  v: PrizeViewer,
  pt: PrizeTrip,
  id: string,
): { row: MessageRow; quote: string } {
  const row = getMessage(s.db, id);
  if (!row || !canSeeMessage(v, row)) throw notFound('We couldn’t find that message.');
  if (row.deleted || row.erased_at) throw conflict('That message was deleted.');
  if (row.kind === 'system' || !row.author_id) {
    throw conflict('Automatic posts can’t be used in Prizes.');
  }
  if (row.written_at < pt.opensAt || row.written_at >= pt.closesAt) {
    throw conflict('Only messages from the trip’s first day until voting closes count.');
  }
  const quote = quoteOf(row);
  if (!quote) throw conflict('Only messages with words (or a voice note’s transcript) count.');
  return { row, quote };
}

function nomineePeopleIds(s: Services, nomineeId: string): string[] {
  return (
    s.db
      .prepare('SELECT user_id FROM prize_nominee_people WHERE nominee_id = ?')
      .all(nomineeId) as {
      user_id: string;
    }[]
  ).map((r) => r.user_id);
}

function partOfRefusal(kind: NomineeKind, what: 'vote' | 'evidence'): string {
  if (what === 'evidence') return 'You can’t add evidence to a nominee you’re part of.';
  if (kind === 'team') return 'You can’t vote for a team you’re on.';
  if (kind === 'media') return 'You can’t vote for your own photo or video.';
  if (kind === 'message') return 'You can’t vote for your own message.';
  return 'You can’t vote for yourself.';
}

export function registerPrizeRoutes(app: FastifyInstance, s: Services): void {
  const viewer = (req: FastifyRequest) => prizeViewer(s, requireAuth(req).user);

  const limit = (v: PrizeViewer) => {
    if (s.limits.hit(`prizes:${v.user.id}`, MINUTE) > CHANGES_PER_MINUTE) {
      throw tooMany('That’s a lot of changes. Take a breather and try again.');
    }
  };

  /** The trip's state and what the viewer may do. */
  const stateOf = (v: PrizeViewer, trip: TripRow): { pt: PrizeTrip; can: PrizeCan } => {
    const pt = prizeTrip(s, trip, v.now);
    return { pt, can: prizeCan(s, v, pt) };
  };

  /** Organizer tools that change the list: organizers and admins, before voting opens. */
  const listEditor = (v: PrizeViewer, trip: TripRow) => {
    const st = stateOf(v, trip);
    requireOrganizer(st.can);
    if (!beforeVoting(st.pt)) throw conflict('The list locks when voting opens.');
    return st;
  };

  /** Voting, nominating and evidence: people going, while voting is open. */
  const voter = (v: PrizeViewer, trip: TripRow, what: string) => {
    const st = stateOf(v, trip);
    if (!votingOpen(st.pt)) throw conflict(phaseRefusal(st.pt));
    if (!st.can.going) throw forbidden(`Only people going ${what}. You can still cheer.`);
    return st;
  };

  // Read the trip again: the change may have been to the trip itself (the close time).
  const view = (v: PrizeViewer, trip: TripRow) => prizesView(s, v, getTrip(s.db, trip.id) ?? trip);

  // ---- Reading ----

  app.get('/api/prizes', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const { trip } = parse(prizesQuerySchema, req.query);
    return view(v, tripFor(s, v, trip));
  });

  app.get('/api/prizes/badge', async (req): Promise<PrizesBadge> => {
    const v = viewer(req);
    return prizesBadge(s, v, currentFor(s, v));
  });

  app.get('/api/prizes/categories/:id', async (req): Promise<PrizeCategoryView> => {
    const v = viewer(req);
    return categoryView(s, v, idParam(req));
  });

  app.get('/api/prizes/hall', async (req): Promise<HallOfFame> => {
    const v = viewer(req);
    return hallOfFame(s, v);
  });

  // ---- The list (organizers and admins, before voting opens) ----

  app.post('/api/prizes/categories', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const input = parse(categorySchema, req.body);
    const trip = tripFor(s, v, input.tripId);
    listEditor(v, trip);
    limit(v);
    const now = s.now();
    tx(s.db, () => {
      const cats = categoriesOf(s.db, trip.id);
      if (cats.length >= CATEGORIES_MAX) {
        throw conflict(`That’s ${CATEGORIES_MAX} categories, the most a list can have.`);
      }
      const id = newId();
      if (input.suggestionId) {
        const sug = s.db
          .prepare(
            "SELECT * FROM prize_suggestions WHERE id = ? AND trip_id = ? AND status = 'open'",
          )
          .get(input.suggestionId, trip.id) as SuggestionRow | undefined;
        if (!sug) throw notFound('We couldn’t find that suggestion.');
        s.db
          .prepare("UPDATE prize_suggestions SET status = 'added', category_id = ? WHERE id = ?")
          .run(id, sug.id);
      }
      s.db
        .prepare(
          `INSERT INTO prize_categories (id, trip_id, position, name, description, emoji, loser,
             kinds, crown, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          trip.id,
          (cats.at(-1)?.position ?? -1) + 1,
          input.name,
          input.description,
          input.emoji,
          input.loser ? 1 : 0,
          input.kinds,
          input.crown ? 1 : 0,
          v.user.id,
          now,
        );
    });
    prizesChanged(s, trip.id);
    return view(v, trip);
  });

  /** A category on a list the viewer may edit now. */
  const editableCategory = (v: PrizeViewer, id: string) => {
    const { cat, trip } = requireCategory(s, v, id);
    listEditor(v, trip);
    limit(v);
    return { cat, trip };
  };

  app.patch('/api/prizes/categories/:id', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const { cat, trip } = editableCategory(v, idParam(req));
    const input = parse(editCategorySchema, req.body);
    const next = {
      name: input.name ?? cat.name,
      description: input.description ?? cat.description,
      emoji: input.emoji ?? cat.emoji,
      loser: input.loser === undefined ? cat.loser : input.loser ? 1 : 0,
      kinds: input.kinds ?? cat.kinds,
      crown: input.crown === undefined ? cat.crown : input.crown ? 1 : 0,
    };
    s.db
      .prepare(
        `UPDATE prize_categories SET name = ?, description = ?, emoji = ?, loser = ?, kinds = ?,
           crown = ? WHERE id = ?`,
      )
      .run(next.name, next.description, next.emoji, next.loser, next.kinds, next.crown, cat.id);
    prizesChanged(s, trip.id);
    return view(v, trip);
  });

  app.delete('/api/prizes/categories/:id', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const { cat, trip } = editableCategory(v, idParam(req));
    tx(s.db, () => {
      // Nothing can be nominated or voted on before voting opens, but leave nothing behind.
      const voters = (
        s.db.prepare('SELECT user_id FROM prize_votes WHERE category_id = ?').all(cat.id) as {
          user_id: string;
        }[]
      ).map((r) => r.user_id);
      s.db.prepare('DELETE FROM prize_votes WHERE category_id = ?').run(cat.id);
      unmarkTurnout(s.db, trip.id, voters);
      s.db
        .prepare(
          `DELETE FROM prize_evidence WHERE nominee_id IN
             (SELECT id FROM prize_nominees WHERE category_id = ?)`,
        )
        .run(cat.id);
      s.db.prepare('DELETE FROM prize_nominees WHERE category_id = ?').run(cat.id);
      s.db.prepare('DELETE FROM prize_categories WHERE id = ?').run(cat.id);
      const left = categoriesOf(s.db, trip.id);
      const move = s.db.prepare('UPDATE prize_categories SET position = ? WHERE id = ?');
      left.forEach((c, i) => move.run(i, c.id));
    });
    prizesChanged(s, trip.id);
    return view(v, trip);
  });

  app.put('/api/prizes/order', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const input = parse(categoryOrderSchema, req.body);
    const trip = tripFor(s, v, input.tripId);
    listEditor(v, trip);
    limit(v);
    const cats = categoriesOf(s.db, trip.id);
    const ids = new Set(input.ids);
    if (
      ids.size !== input.ids.length ||
      ids.size !== cats.length ||
      cats.some((c) => !ids.has(c.id))
    ) {
      throw badRequest('The order must list every category once.', 'ids');
    }
    tx(s.db, () => {
      const move = s.db.prepare('UPDATE prize_categories SET position = ? WHERE id = ?');
      input.ids.forEach((id, i) => move.run(i, id));
    });
    prizesChanged(s, trip.id);
    return view(v, trip);
  });

  app.post('/api/prizes/trips/:id/copy-categories', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const trip = tripFor(s, v, idParam(req));
    listEditor(v, trip);
    limit(v);
    if (categoriesOf(s.db, trip.id).length) throw conflict('The list already has categories.');
    const copied = tx(s.db, () => copyCategories(s.db, trip, v.user.id, s.now()));
    if (!copied) throw conflict('No earlier trip has categories to copy.');
    prizesChanged(s, trip.id);
    return view(v, trip);
  });

  app.put('/api/prizes/trips/:id/finalized', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const trip = tripFor(s, v, idParam(req));
    listEditor(v, trip);
    const { finalized } = parse(finalizeSchema, req.body);
    s.db
      .prepare('UPDATE trips SET prizes_finalized_at = ? WHERE id = ?')
      .run(finalized ? s.now() : null, trip.id);
    prizesChanged(s, trip.id);
    return view(v, trip);
  });

  // ---- Suggestions (members and people going, until the list is final) ----

  /** May suggest and +1 now, or why not. */
  const suggester = (v: PrizeViewer, trip: TripRow) => {
    const st = stateOf(v, trip);
    if (!beforeVoting(st.pt)) throw conflict('The list locks when voting opens.');
    if (st.pt.finalized) throw conflict('The list is final, so suggestions are closed.');
    if (!st.can.suggest) throw forbidden('Members and people going suggest categories.');
    limit(v);
    return st;
  };

  /** An open suggestion on a trip the viewer can see (else 404). */
  const openSuggestion = (v: PrizeViewer, id: string) => {
    const sug = s.db.prepare('SELECT * FROM prize_suggestions WHERE id = ?').get(id) as
      SuggestionRow | undefined;
    if (!sug || sug.status !== 'open') throw notFound('We couldn’t find that suggestion.');
    return { sug, trip: tripFor(s, v, sug.trip_id) };
  };

  app.post('/api/prizes/suggestions', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const input = parse(suggestionSchema, req.body);
    const trip = tripFor(s, v, input.tripId);
    suggester(v, trip);
    tx(s.db, () => {
      const counts = s.db
        .prepare(
          `SELECT count(*) AS total, coalesce(sum(created_by = ?), 0) AS mine FROM prize_suggestions
           WHERE trip_id = ? AND status = 'open'`,
        )
        .get(v.user.id, trip.id) as { total: number; mine: number };
      if (counts.mine >= SUGGESTIONS_PER_PERSON_MAX) {
        throw conflict(`You have ${SUGGESTIONS_PER_PERSON_MAX} open suggestions. That’s plenty.`);
      }
      if (counts.total >= SUGGESTIONS_MAX) {
        throw conflict('That’s a lot of suggestions already. +1 one instead.');
      }
      s.db
        .prepare(
          `INSERT INTO prize_suggestions (id, trip_id, name, description, emoji, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(newId(), trip.id, input.name, input.description, input.emoji, v.user.id, s.now());
    });
    prizesChanged(s, trip.id);
    return view(v, trip);
  });

  app.put('/api/prizes/suggestions/:id/plus', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const { sug, trip } = openSuggestion(v, idParam(req));
    suggester(v, trip);
    if (sug.created_by === v.user.id) throw forbidden('That’s your own suggestion.');
    const { on } = parse(plusOneSchema, req.body);
    if (on) {
      s.db
        .prepare(
          'INSERT OR IGNORE INTO prize_suggestion_plus (suggestion_id, user_id, created_at) VALUES (?, ?, ?)',
        )
        .run(sug.id, v.user.id, s.now());
    } else {
      s.db
        .prepare('DELETE FROM prize_suggestion_plus WHERE suggestion_id = ? AND user_id = ?')
        .run(sug.id, v.user.id);
    }
    prizesChanged(s, trip.id);
    return view(v, trip);
  });

  app.delete('/api/prizes/suggestions/:id', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const { sug, trip } = openSuggestion(v, idParam(req));
    const { pt, can } = stateOf(v, trip);
    if (!beforeVoting(pt)) throw conflict('The list locks when voting opens.');
    const mine = sug.created_by === v.user.id;
    if (!can.organizer && !(mine && can.suggest)) {
      throw forbidden('Only its writer, organizers and admins can remove a suggestion.');
    }
    s.db.prepare("UPDATE prize_suggestions SET status = 'removed' WHERE id = ?").run(sug.id);
    prizesChanged(s, trip.id);
    return view(v, trip);
  });

  // ---- The close time (organizers and admins, until the ceremony starts) ----

  app.put('/api/prizes/trips/:id/close', async (req): Promise<PrizesView> => {
    const v = viewer(req);
    const trip = tripFor(s, v, idParam(req));
    const { pt, can } = stateOf(v, trip);
    requireOrganizer(can);
    if (!can.moveClose) throw conflict('The ceremony has started, so the close time stays.');
    const { closesAt } = parse(votingCloseSchema, req.body);
    let next = closesAt ?? pt.defaultClose;
    if (closesAt !== null) {
      if (closesAt <= pt.opensAt) {
        throw badRequest('Voting can’t close before it opens.', 'closesAt');
      }
      if (closesAt > pt.latest) {
        throw badRequest('Voting has to close within a week after the trip.', 'closesAt');
      }
    }
    // A time in the past, picked or the default ("Back to 10 PM the night before" once that's
    // gone by): once voting has closed it changes nothing (no change log, no second "Voting
    // closed" post); while voting is open, voting closes now.
    // The request's own clock throughout, so the answer (built with it) shows voting closed.
    if (next <= pt.now) {
      if (pt.now >= pt.closesAt) return view(v, trip);
      next = Math.min(pt.now, pt.latest);
    }
    const stored = next === pt.defaultClose ? null : next;
    const now = s.now();
    if (next !== pt.closesAt || pt.moved !== (stored !== null)) {
      tx(s.db, () => {
        s.db.prepare('UPDATE trips SET voting_closes_at = ? WHERE id = ?').run(stored, trip.id);
        if (next !== pt.closesAt) {
          const change: TripChange = {
            field: 'Voting closes',
            from: closeText(pt.closesAt, tz(trip)),
            to: closeText(next, tz(trip)),
          };
          s.db
            .prepare(
              'INSERT INTO trip_edits (id, trip_id, actor_id, changes, created_at) VALUES (?, ?, ?, ?, ?)',
            )
            .run(newId(), trip.id, v.user.id, JSON.stringify([change]), now);
        }
      });
      prizesChanged(s, trip.id);
      // Trip setup shows the close time and its change log.
      s.hub.broadcast({ type: 'trips-changed' });
    }
    return view(v, trip);
  });

  // ---- Voting (people going, while voting is open) ----

  app.put('/api/prizes/categories/:id/vote', async (req): Promise<PrizeCategoryView> => {
    const v = viewer(req);
    const { cat, trip } = requireCategory(s, v, idParam(req));
    voter(v, trip, 'vote');
    const input = parse(prizeVoteSchema, req.body);
    limit(v);
    const now = s.now();
    if ('clear' in input) {
      tx(s.db, () => {
        s.db
          .prepare('DELETE FROM prize_votes WHERE category_id = ? AND user_id = ?')
          .run(cat.id, v.user.id);
        unmarkTurnout(s.db, trip.id, [v.user.id]);
      });
    } else {
      let nomineeId: string | null = null;
      if ('nomineeId' in input) {
        const n = getNominee(s.db, input.nomineeId);
        if (!n || n.category_id !== cat.id) throw notFound('We couldn’t find that nominee.');
        const people = nomineePeopleIds(s, n.id).map((id) => ({ id }));
        if (isPartOf({ kind: n.kind, people }, v.user.id)) {
          throw conflict(partOfRefusal(n.kind, 'vote'));
        }
        nomineeId = n.id;
      }
      tx(s.db, () => {
        s.db
          .prepare(
            `INSERT INTO prize_votes (category_id, user_id, nominee_id, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (category_id, user_id) DO UPDATE SET nominee_id = excluded.nominee_id,
               updated_at = excluded.updated_at`,
          )
          .run(cat.id, v.user.id, nomineeId, now);
        markTurnout(s.db, trip.id, v.user.id);
      });
    }
    // Turnout and the viewer's own ballot changed (nothing about the pick itself is sent).
    prizesChanged(s, trip.id);
    return categoryView(s, v, cat.id);
  });

  // ---- Nominees and evidence (people going, while voting is open) ----

  /**
   * Adds evidence to a nominee: a reason, photos and videos from this trip's Media (any
   * uploader), chat messages (as for nominees, own included). Inside the caller's transaction.
   */
  const addEvidence = (
    v: PrizeViewer,
    pt: PrizeTrip,
    nominee: NomineeRow,
    input: { reason?: string | undefined; mediaIds: string[]; messageIds: string[] },
  ): number => {
    const existing = s.db
      .prepare('SELECT * FROM prize_evidence WHERE nominee_id = ?')
      .all(nominee.id) as EvidenceRow[];
    const now = s.now();
    const rows: Array<Pick<EvidenceRow, 'kind' | 'body' | 'media_id' | 'message_id'>> = [];
    if (input.reason)
      rows.push({ kind: 'reason', body: input.reason, media_id: null, message_id: null });
    for (const id of new Set(input.mediaIds)) {
      const m = usableMedia(s, v, pt.row, id);
      // Already there (or the nominee itself): nothing to add.
      if (nominee.media_id === m.id || existing.some((e) => e.media_id === m.id)) continue;
      rows.push({ kind: 'media', body: '', media_id: m.id, message_id: null });
    }
    for (const id of new Set(input.messageIds)) {
      const m = usableMessage(s, v, pt, id);
      if (nominee.message_id === m.row.id || existing.some((e) => e.message_id === m.row.id))
        continue;
      rows.push({ kind: 'message', body: m.quote, media_id: null, message_id: m.row.id });
    }
    if (existing.length + rows.length > EVIDENCE_PER_NOMINEE_MAX) {
      throw conflict(`A nominee can have up to ${EVIDENCE_PER_NOMINEE_MAX} pieces of evidence.`);
    }
    const add = s.db.prepare(
      `INSERT INTO prize_evidence (id, nominee_id, kind, body, media_id, message_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    rows.forEach((r, i) =>
      add.run(newId(), nominee.id, r.kind, r.body, r.media_id, r.message_id, v.user.id, now + i),
    );
    return rows.length;
  };

  app.post(
    '/api/prizes/categories/:id/nominees',
    async (req, reply): Promise<PrizeCategoryView> => {
      const v = viewer(req);
      const { cat, trip } = requireCategory(s, v, idParam(req));
      const { pt } = voter(v, trip, 'nominate');
      const input = parse(nomineeSchema, req.body);
      if (!kindAllowed(cat.kinds, input.kind)) throw conflict(kindsRefusal(cat.kinds));
      limit(v);
      const me = v.user.id;
      let people: string[] = [];
      let name = '';
      let mediaId: string | null = null;
      let messageId: string | null = null;
      let quote = '';
      let key: string;
      if (input.kind === 'person' || input.kind === 'team') {
        const ids = [...new Set(input.userIds)];
        if (input.kind === 'person' && ids.length !== 1)
          throw badRequest('Pick one person.', 'userIds');
        if (input.kind === 'team' && (ids.length < TEAM_MIN || ids.length > TEAM_MAX)) {
          throw badRequest(`A team is ${TEAM_MIN} to ${TEAM_MAX} people.`, 'userIds');
        }
        if (ids.includes(me)) throw conflict('You can’t nominate yourself, or a team you’re on.');
        const going = new Set(goingActive(s, trip.id).map((u) => u.id));
        if (ids.some((id) => !going.has(id))) {
          throw conflict('Only people going to this trip can be nominated.');
        }
        people = ids;
        key = input.kind === 'person' ? `p:${ids[0]}` : `t:${[...ids].sort().join(',')}`;
      } else if (input.kind === 'writein') {
        if (!input.name) throw badRequest('Add who or what.', 'name');
        name = input.name;
        key = `w:${name.toLocaleLowerCase('en')}`;
      } else if (input.kind === 'media') {
        if (!input.mediaId) throw badRequest('Pick a photo or video.', 'mediaId');
        const m = usableMedia(s, v, trip, input.mediaId);
        if (m.uploader_id === me) throw conflict('You can’t nominate your own photo or video.');
        mediaId = m.id;
        people = [m.uploader_id];
        key = `m:${m.id}`;
      } else {
        if (!input.messageId) throw badRequest('Pick a message.', 'messageId');
        const m = usableMessage(s, v, pt, input.messageId);
        if (m.row.author_id === me) throw conflict('You can’t nominate your own message.');
        messageId = m.row.id;
        quote = m.quote;
        people = [m.row.author_id!];
        key = `q:${m.row.id}`;
      }
      const id = newId();
      tx(s.db, () => {
        if (
          s.db
            .prepare('SELECT 1 FROM prize_nominees WHERE category_id = ? AND dedupe_key = ?')
            .get(cat.id, key)
        ) {
          throw conflict('Already nominated: add evidence instead.');
        }
        const count = s.db
          .prepare('SELECT count(*) AS n FROM prize_nominees WHERE category_id = ?')
          .get(cat.id) as { n: number };
        if (count.n >= NOMINEES_PER_CATEGORY_MAX) {
          throw conflict(
            `That’s ${NOMINEES_PER_CATEGORY_MAX} nominees, the most a category can have.`,
          );
        }
        s.db
          .prepare(
            `INSERT INTO prize_nominees (id, category_id, trip_id, kind, name, for_text, media_id,
             message_id, quote, dedupe_key, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            cat.id,
            trip.id,
            input.kind,
            name,
            input.forText,
            mediaId,
            messageId,
            quote,
            key,
            me,
            s.now(),
          );
        const addPerson = s.db.prepare(
          'INSERT INTO prize_nominee_people (nominee_id, user_id) VALUES (?, ?)',
        );
        for (const p of people) addPerson.run(id, p);
        if (input.evidence) addEvidence(v, pt, getNominee(s.db, id)!, input.evidence);
      });
      prizesChanged(s, trip.id);
      prizeUseChanged(s, {
        messageIds: [messageId, ...(input.evidence?.messageIds ?? [])],
        mediaIds: [mediaId, ...(input.evidence?.mediaIds ?? [])],
      });
      notifyNominated(
        s,
        trip,
        { id, categoryId: cat.id, categoryName: cat.name, forText: input.forText },
        people,
        me,
      );
      reply.code(201);
      return categoryView(s, v, cat.id);
    },
  );

  /** A nominee (with its category and trip) on a trip the viewer can see (else 404). */
  const seeNominee = (v: PrizeViewer, id: string) => {
    const n = getNominee(s.db, id);
    if (!n) throw notFound('We couldn’t find that nominee.');
    const { cat, trip } = requireCategory(s, v, n.category_id);
    return { n, cat, trip };
  };

  app.delete('/api/prizes/nominees/:id', async (req): Promise<PrizeCategoryView> => {
    const v = viewer(req);
    const { n, cat, trip } = seeNominee(v, idParam(req));
    const { pt, can } = stateOf(v, trip);
    if (!votingOpen(pt)) throw conflict('Voting has closed, so nominees stay.');
    if (n.created_by !== v.user.id && !can.organizer) {
      throw forbidden('Only whoever added it, organizers and admins can remove a nominee.');
    }
    limit(v);
    let voters: string[] = [];
    const used = s.db
      .prepare('SELECT media_id, message_id FROM prize_evidence WHERE nominee_id = ?')
      .all(n.id) as Array<{ media_id: string | null; message_id: string | null }>;
    tx(s.db, () => {
      voters = (
        s.db.prepare('SELECT user_id FROM prize_votes WHERE nominee_id = ?').all(n.id) as {
          user_id: string;
        }[]
      ).map((r) => r.user_id);
      // Their ballots in this category are cleared, but they stay counted in the turnout: a
      // lower count would tell the remover someone had voted for it (ballots are secret, §9).
      s.db.prepare('DELETE FROM prize_votes WHERE nominee_id = ?').run(n.id);
      s.db.prepare('DELETE FROM prize_evidence WHERE nominee_id = ?').run(n.id);
      s.db.prepare('DELETE FROM prize_nominee_people WHERE nominee_id = ?').run(n.id);
      s.db.prepare('DELETE FROM prize_nominees WHERE id = ?').run(n.id);
    });
    prizesChanged(s, trip.id);
    prizeUseChanged(s, {
      messageIds: [n.message_id, ...used.map((u) => u.message_id)],
      mediaIds: [n.media_id, ...used.map((u) => u.media_id)],
    });
    // Those voters vote again (whoever removed it already knows).
    notifyVoteRemoved(
      s,
      trip,
      { id: cat.id, name: cat.name },
      pt.closesAt,
      voters.filter((id) => id !== v.user.id),
    );
    return categoryView(s, v, cat.id);
  });

  app.post('/api/prizes/nominees/:id/evidence', async (req, reply): Promise<PrizeCategoryView> => {
    const v = viewer(req);
    const { n, cat, trip } = seeNominee(v, idParam(req));
    const { pt } = voter(v, trip, 'add evidence');
    const input = parse(evidenceSchema, req.body);
    if (!input.reason && !input.mediaIds.length && !input.messageIds.length) {
      throw badRequest('Add a reason, a photo or video, or a message.');
    }
    const people = nomineePeopleIds(s, n.id).map((id) => ({ id }));
    if (isPartOf({ kind: n.kind, people }, v.user.id)) {
      throw conflict(partOfRefusal(n.kind, 'evidence'));
    }
    limit(v);
    const added = tx(s.db, () => addEvidence(v, pt, n, input));
    // Every pick was already there (or is the nominee itself): say so rather than "Added".
    if (!added) throw conflict('That’s already evidence for this nominee.');
    prizesChanged(s, trip.id);
    prizeUseChanged(s, { messageIds: input.messageIds, mediaIds: input.mediaIds });
    reply.code(201);
    return categoryView(s, v, cat.id);
  });

  app.delete('/api/prizes/evidence/:id', async (req): Promise<PrizeCategoryView> => {
    const v = viewer(req);
    const e = s.db.prepare('SELECT * FROM prize_evidence WHERE id = ?').get(idParam(req)) as
      EvidenceRow | undefined;
    if (!e) throw notFound('We couldn’t find that evidence.');
    const { cat, trip } = seeNominee(v, e.nominee_id);
    const { pt, can } = stateOf(v, trip);
    if (!votingOpen(pt)) throw conflict('Voting has closed, so evidence stays.');
    if (e.created_by !== v.user.id && !can.organizer) {
      throw forbidden('Only whoever added it, organizers and admins can remove evidence.');
    }
    limit(v);
    s.db.prepare('DELETE FROM prize_evidence WHERE id = ?').run(e.id);
    prizesChanged(s, trip.id);
    prizeUseChanged(s, { messageIds: [e.message_id], mediaIds: [e.media_id] });
    return categoryView(s, v, cat.id);
  });

  // ---- Pickers and "what can I do with this" ----

  app.get('/api/prizes/pick', async (req): Promise<PrizePickList> => {
    const v = viewer(req);
    const input = parse(prizePickQuerySchema, req.query);
    const trip = tripFor(s, v, input.trip);
    const pt = prizeTrip(s, trip, v.now);
    const out: PrizePickList = { media: [], messages: [], people: [] };
    const own = input.purpose === 'evidence';
    const q = (input.q ?? '').toLocaleLowerCase('en');
    const has = (text: string) => !q || text.toLocaleLowerCase('en').includes(q);
    // Without a search, the newest few (a cap on the work); with one, the whole trip is searched
    // newest first until enough match, so an old quote or caption is still found. The match is
    // done here, not with SQL's LIKE (ASCII-only case folding; voice notes match on transcripts).
    const cap = (n: number) => (q ? '' : `LIMIT ${n}`);
    const users = peopleById(s.db);
    const lite = (id: string | null) => {
      const u = id ? users.get(id) : undefined;
      return u ? toLite(u) : null;
    };
    if (input.kind === 'people') {
      out.people = goingActive(s, trip.id)
        .filter((u) => has(`${u.nickname} ${u.first_name} ${u.last_name}`))
        .map(toLite);
    } else if (input.kind === 'media') {
      const vis = mediaVisibleSql(v, 'm');
      const rows = s.db
        .prepare(
          `SELECT m.* FROM media_items m WHERE m.trip_id = ? AND ${vis.sql} AND m.hidden_at IS NULL
           ${own ? '' : 'AND m.uploader_id != ?'} ORDER BY m.taken_at DESC, m.id DESC ${cap(500)}`,
        )
        .iterate(trip.id, ...vis.params, ...(own ? [] : [v.user.id])) as IterableIterator<MediaRow>;
      const picked: MediaRow[] = [];
      for (const r of rows) {
        if (!has(r.caption)) continue;
        picked.push(r);
        if (picked.length >= 200) break;
      }
      const files = byIds<{ media_id: string; role: string; file_id: string }>(
        s.db,
        `SELECT media_id, role, file_id FROM media_files WHERE media_id ${IN_IDS}
           AND role IN ('thumb', 'display', 'poster')`,
        picked.map((r) => r.id),
      );
      out.media = picked.map((r) => {
        const f = ['thumb', 'display', 'poster']
          .map((role) => files.find((x) => x.media_id === r.id && x.role === role))
          .find((x) => !!x);
        return {
          id: r.id,
          type: r.type,
          thumb: f ? `/api/files/${f.file_id}` : null,
          caption: r.caption,
          uploader: lite(r.uploader_id)!,
          durationMs: r.duration_ms,
        };
      });
    } else {
      const vis = chatVisibleSql(v, 'm');
      const until = Math.min(pt.closesAt, v.now + 1);
      const rows = s.db
        .prepare(
          `SELECT m.* FROM messages m WHERE ${vis.sql} AND m.kind != 'system' AND m.author_id IS NOT NULL
             AND m.deleted IS NULL AND m.erased_at IS NULL AND m.written_at >= ? AND m.written_at < ?
             ${own ? '' : 'AND m.author_id != ?'}
           ORDER BY m.written_at DESC, m.seq DESC ${cap(2000)}`,
        )
        .iterate(
          ...vis.params,
          pt.opensAt,
          until,
          ...(own ? [] : [v.user.id]),
        ) as IterableIterator<MessageRow>;
      for (const m of rows) {
        const quote = quoteOf(m);
        if (!quote || !has(quote)) continue;
        out.messages.push({
          id: m.id,
          author: lite(m.author_id)!,
          text: quote,
          note: m.kind === 'voice' ? 'voice note' : null,
          writtenAt: m.written_at,
          unavailable: false,
        });
        if (out.messages.length >= 100) break;
      }
    }
    return out;
  });

  app.get('/api/prizes/targets', async (req): Promise<PrizeTargets> => {
    const v = viewer(req);
    const input = parse(prizeTargetsQuerySchema, req.query);
    const mediaIds = input.mediaId ? [input.mediaId] : input.mediaIds;
    if ((input.mediaId && input.mediaIds.length) || !mediaIds.length === !input.messageId) {
      throw badRequest('Ask about one photo, video or message, or a few photos and videos.');
    }
    let trip: TripRow | undefined;
    // What's asked about: one message, or one or more photos and videos (all usable, or none).
    let item: { kind: 'media' | 'message'; ids: string[]; owner: string | null } | null = null;
    if (mediaIds.length) {
      const rows = mediaIds.map((id) => {
        const row = getMediaItem(s, id);
        if (!row || !canSeeItem(s, v, row)) throw notFound('We couldn’t find that photo or video.');
        return row;
      });
      trip = tripFor(s, v, rows[0]!.trip_id);
      // Evidence takes the whole batch or none of it, so one that isn't usable (another trip's,
      // processing or hidden) leaves nothing to add to.
      if (
        rows.every((r) => r.trip_id === trip!.id && r.status === 'ready' && r.hidden_at === null)
      ) {
        item = {
          kind: 'media',
          ids: rows.map((r) => r.id),
          owner: rows.length === 1 ? rows[0]!.uploader_id : null,
        };
      }
    } else {
      const row = getMessage(s.db, input.messageId!);
      if (!row || !canSeeMessage(v, row)) throw notFound('We couldn’t find that message.');
      trip = currentFor(s, v);
      if (trip) {
        const pt = prizeTrip(s, trip, v.now);
        try {
          usableMessage(s, v, pt, row.id);
          item = { kind: 'message', ids: [row.id], owner: row.author_id };
        } catch {
          item = null;
        }
      }
    }
    const empty: PrizeTargets = { tripId: trip?.id ?? null, nominate: [], evidence: [] };
    if (!trip || !item) return empty;
    const { pt, can } = stateOf(v, trip);
    if (!can.nominate || !votingOpen(pt)) return empty;
    const cats = categoriesOf(s.db, trip.id);
    const col = item.kind === 'media' ? 'media_id' : 'message_id';
    const nominees = byIds<NomineeRow>(
      s.db,
      `SELECT * FROM prize_nominees WHERE category_id ${IN_IDS} ORDER BY created_at, rowid`,
      cats.map((c) => c.id),
    );
    // Which of the asked-about items each nominee already has as evidence.
    const used = new Map<string, Set<string>>();
    for (const r of byIds<{ nominee_id: string; item: string }>(
      s.db,
      `SELECT nominee_id, ${col} AS item FROM prize_evidence WHERE ${col} ${IN_IDS}`,
      item.ids,
    )) {
      used.set(r.nominee_id, (used.get(r.nominee_id) ?? new Set()).add(r.item));
    }
    const itemOf = (n: NomineeRow) => (item!.kind === 'media' ? n.media_id : n.message_id);
    // Already there when every asked-about item is the nominee itself or already its evidence.
    const already = (n: NomineeRow) =>
      item!.ids.every((id) => itemOf(n) === id || !!used.get(n.id)?.has(id));
    const peopleOf = new Map<string, string[]>();
    for (const r of byIds<{ nominee_id: string; user_id: string }>(
      s.db,
      `SELECT nominee_id, user_id FROM prize_nominee_people WHERE nominee_id ${IN_IDS}`,
      nominees.map((n) => n.id),
    )) {
      peopleOf.set(r.nominee_id, [...(peopleOf.get(r.nominee_id) ?? []), r.user_id]);
    }
    const users = peopleById(s.db);
    const out: PrizeTargets = { tripId: trip.id, nominate: [], evidence: [] };
    const kind = item.kind;
    // Nominating is one item at a time, never the viewer's own.
    const single = item.ids.length === 1 ? item.ids[0]! : null;
    const mineItem = item.owner === v.user.id;
    for (const c of cats as CategoryRow[]) {
      if (single && !mineItem && kindAllowed(c.kinds, kind)) {
        out.nominate.push({
          categoryId: c.id,
          name: c.name,
          emoji: c.emoji,
          already: nominees.some((n) => n.category_id === c.id && itemOf(n) === single),
        });
      }
      const list = nominees
        .filter((n) => n.category_id === c.id)
        .filter((n) => {
          const ps = (peopleOf.get(n.id) ?? []).map((id) => ({ id }));
          return !isPartOf({ kind: n.kind, people: ps }, v.user.id);
        })
        .map((n) => ({
          id: n.id,
          title: nomineeTitle({
            kind: n.kind,
            name: n.name,
            people: (peopleOf.get(n.id) ?? []).map((id) => ({
              nickname: users.get(id)?.nickname ?? 'Someone',
            })),
          }),
          forText: n.for_text,
          already: already(n),
        }));
      if (list.length)
        out.evidence.push({ categoryId: c.id, name: c.name, emoji: c.emoji, nominees: list });
    }
    return out;
  });
}
