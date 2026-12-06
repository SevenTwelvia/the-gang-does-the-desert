import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  CODE_ALPHABET,
  TV_CODE_HOURS,
  TV_CODE_LENGTH,
  normalizeCode,
  tvJoinSchema,
  type CeremonyView,
} from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { sendRanged } from '../chat/files';
import { conflict, HttpError, notFound, parse, tooMany } from '../http/errors';
import { requestOrigin } from '../http/origin';
import { addressKey } from '../security/addresses';
import type { Services } from '../services';
import { getTrip } from '../trips/repo';
import { hmac, randomFrom, randomToken } from '../util/crypto';
import { getCeremony, prizeCan, prizeTrip, prizeViewer, requireOrganizer, tripFor } from './access';
import { ceremonyView } from './ceremony';

// The TV (owner, Dec 6): the host shows the ceremony on a TV, or anything with a browser,
// without an account there. Organizers and admins get a 6-character code; entering it at /tv
// gives that browser its own read-only TV sign-in (an HttpOnly cookie, separate from accounts)
// for that trip's ceremony only, until the code would expire. Codes and TV sign-ins are stored
// as HMACs with the app's token key, like invite links, so a copy of the database can't be
// used to watch. The TV cookie opens /api/tv/* and nothing else: the auth loader never reads it.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Wrong codes: this many from one address in WRONG_WINDOW, then refused for LOCK_MS. */
export const TV_WRONG_TRIES = 5;
const WRONG_WINDOW = 15 * MINUTE;
const LOCK_MS = 15 * MINUTE;
/** Codes made per organizer per hour (each is a fresh way in). */
const CODES_PER_HOUR = 30;

interface TvCodeRow {
  code_hash: string;
  trip_id: string;
  expires_at: number;
}

interface TvSessionRow {
  token_hash: string;
  trip_id: string;
  expires_at: number;
}

const codeHash = (s: Services, code: string) => hmac(s.keys.tokens, `tv-code:${code}`);
const sessionHash = (s: Services, token: string) => hmac(s.keys.tokens, `tv-session:${token}`);

/** __Host-dg_tv over https (Secure, host-only, Path=/), dg_tv on plain http (local use). */
export function tvCookieName(https: boolean): string {
  return https ? '__Host-dg_tv' : 'dg_tv';
}

/**
 * When a code or TV sign-in stops working: its own expiry, or an hour after the ceremony ends,
 * whichever comes first.
 */
function until(s: Services, tripId: string, expiresAt: number): number {
  const c = getCeremony(s.db, tripId);
  return c?.status === 'done' && c.finished_at !== null
    ? Math.min(expiresAt, c.finished_at + HOUR)
    : expiresAt;
}

function setTvCookie(req: FastifyRequest, reply: FastifyReply, token: string, ms: number) {
  const { https } = requestOrigin(req);
  reply.setCookie(tvCookieName(https), token, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: https,
    maxAge: Math.max(1, Math.floor(ms / 1000)),
  });
}

function clearTvCookie(req: FastifyRequest, reply: FastifyReply) {
  const { https } = requestOrigin(req);
  reply.clearCookie(tvCookieName(https), {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: https,
  });
}

/** The TV sign-in on this request, if it's still good (else null). */
function tvSession(s: Services, req: FastifyRequest): TvSessionRow | null {
  const token = req.cookies[tvCookieName(requestOrigin(req).https)];
  if (!token) return null;
  const row = s.db
    .prepare('SELECT * FROM prize_tv_sessions WHERE token_hash = ?')
    .get(sessionHash(s, token)) as TvSessionRow | undefined;
  if (!row || until(s, row.trip_id, row.expires_at) <= s.now()) return null;
  if (!getTrip(s.db, row.trip_id)) return null;
  return row;
}

const SIGNED_OUT = 'This TV isn’t showing a ceremony. Enter a new code.';

/**
 * The TV's view: the ceremony as nobody in particular sees it (only what's revealed, only what
 * the whole group can see), with its photo links pointed at /api/tv/files.
 */
function tvView(s: Services, tripId: string): CeremonyView {
  const view = ceremonyView(s, null, getTrip(s.db, tripId)!);
  return JSON.parse(
    JSON.stringify(view).replaceAll('"/api/files/', '"/api/tv/files/'),
  ) as CeremonyView;
}

/** Drops codes and TV sign-ins that can't be used anymore (the hourly tidy-up). */
export function purgeTvSessions(s: Services): void {
  const now = s.now();
  s.db.prepare('DELETE FROM prize_tv_codes WHERE expires_at <= ?').run(now);
  s.db.prepare('DELETE FROM prize_tv_sessions WHERE expires_at <= ?').run(now);
  // An hour after a ceremony ends, its TVs are done too.
  const ended = `(SELECT trip_id FROM prize_ceremonies WHERE status = 'done' AND finished_at <= ?)`;
  s.db.prepare(`DELETE FROM prize_tv_codes WHERE trip_id IN ${ended}`).run(now - HOUR);
  s.db.prepare(`DELETE FROM prize_tv_sessions WHERE trip_id IN ${ended}`).run(now - HOUR);
}

export function registerTvRoutes(app: FastifyInstance, s: Services): void {
  // ---- Organizers and admins ----

  app.post('/api/prizes/trips/:id/tv-code', async (req) => {
    const v = prizeViewer(s, requireAuth(req).user);
    const trip = tripFor(s, v, (req.params as { id: string }).id);
    const pt = prizeTrip(s, trip, v.now);
    const can = prizeCan(s, v, pt);
    requireOrganizer(can);
    if (!can.runCeremony) {
      throw conflict(
        pt.status === 'done' ? 'The ceremony is over.' : 'Present on TV once voting has closed.',
      );
    }
    if (s.limits.hit(`tv-codes:${v.user.id}`, HOUR) > CODES_PER_HOUR) {
      throw tooMany('That’s a lot of codes. Use one you already have.');
    }
    const now = s.now();
    const expiresAt = now + TV_CODE_HOURS * HOUR;
    let code = '';
    // A clash with a live code is all but impossible, but never hand out someone else's.
    for (let i = 0; i < 5 && !code; i++) {
      const c = randomFrom(CODE_ALPHABET, TV_CODE_LENGTH);
      const r = s.db
        .prepare(
          `INSERT OR IGNORE INTO prize_tv_codes (code_hash, trip_id, created_by, created_at,
             expires_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(codeHash(s, c), trip.id, v.user.id, now, expiresAt);
      if (r.changes) code = c;
    }
    if (!code) throw conflict('Couldn’t make a code. Try again.');
    return { code, expiresAt };
  });

  // "Stop showing on TVs": every code and TV sign-in for the trip stops working.
  app.delete('/api/prizes/trips/:id/tv', async (req, reply) => {
    const v = prizeViewer(s, requireAuth(req).user);
    const trip = tripFor(s, v, (req.params as { id: string }).id);
    requireOrganizer(prizeCan(s, v, prizeTrip(s, trip, v.now)));
    s.db.prepare('DELETE FROM prize_tv_codes WHERE trip_id = ?').run(trip.id);
    s.db.prepare('DELETE FROM prize_tv_sessions WHERE trip_id = ?').run(trip.id);
    return reply.code(204).send();
  });

  // ---- The TV (no account; signed in or out, it makes no difference) ----

  app.post('/api/tv/join', async (req, reply): Promise<CeremonyView> => {
    const address = addressKey(req.ip);
    const locked = `tv-locked:${address}`;
    if (s.limits.count(locked, LOCK_MS) > 0) {
      const wait = Math.ceil(s.limits.retryAfter(locked, LOCK_MS) / 1000);
      throw tooMany(
        `Too many wrong codes. Wait ${Math.max(1, Math.ceil(wait / 60))} min and try again.`,
        wait,
      );
    }
    const raw = parse(tvJoinSchema, req.body).code;
    const code = normalizeCode(raw);
    const row =
      code.length === TV_CODE_LENGTH
        ? (s.db
            .prepare('SELECT * FROM prize_tv_codes WHERE code_hash = ?')
            .get(codeHash(s, code)) as TvCodeRow | undefined)
        : undefined;
    const now = s.now();
    const expiresAt = row ? until(s, row.trip_id, row.expires_at) : 0;
    if (!row || expiresAt <= now || !getTrip(s.db, row.trip_id)) {
      // Guessing counts like guessing invite links (and blocks the address in the end).
      s.blocker.strike('invite', req.ip, 'tv code');
      if (s.limits.hit(`tv-wrong:${address}`, WRONG_WINDOW) >= TV_WRONG_TRIES) {
        s.limits.clear(`tv-wrong:${address}`);
        s.limits.hit(locked, LOCK_MS);
      }
      throw new HttpError(
        400,
        'bad_request',
        'That code doesn’t work. Check it, or ask for a new one.',
        {
          field: 'code',
        },
      );
    }
    const token = randomToken();
    s.db
      .prepare(
        `INSERT INTO prize_tv_sessions (token_hash, trip_id, created_by, created_at, expires_at)
         SELECT ?, trip_id, created_by, ?, ? FROM prize_tv_codes WHERE code_hash = ?`,
      )
      .run(sessionHash(s, token), now, expiresAt, row.code_hash);
    setTvCookie(req, reply, token, expiresAt - now);
    return tvView(s, row.trip_id);
  });

  app.get('/api/tv/ceremony', async (req, reply): Promise<CeremonyView> => {
    const tv = tvSession(s, req);
    if (!tv) {
      clearTvCookie(req, reply);
      throw new HttpError(401, 'unauthorized', SIGNED_OUT);
    }
    return tvView(s, tv.trip_id);
  });

  /**
   * Photos and videos' pictures on the TV: only files the TV's current view shows (a revealed
   * or presented nominee or its evidence, seen by the whole group).
   */
  app.get('/api/tv/files/:id', async (req, reply) => {
    const tv = tvSession(s, req);
    if (!tv) throw notFound();
    const { id } = req.params as { id: string };
    const shown = new Set(
      [...JSON.stringify(tvView(s, tv.trip_id)).matchAll(/"\/api\/tv\/files\/([\w-]+)"/g)].map(
        (m) => m[1],
      ),
    );
    if (!shown.has(id)) throw notFound();
    return sendRanged(s, req, reply, id);
  });

  app.delete('/api/tv/session', async (req, reply) => {
    const token = req.cookies[tvCookieName(requestOrigin(req).https)];
    if (token) {
      s.db.prepare('DELETE FROM prize_tv_sessions WHERE token_hash = ?').run(sessionHash(s, token));
    }
    clearTvCookie(req, reply);
    return reply.code(204).send();
  });
}
