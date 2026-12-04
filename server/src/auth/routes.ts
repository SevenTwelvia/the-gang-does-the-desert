import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  RECOVERY_CODE_MAX_ATTEMPTS,
  fullName,
  newAccountSchema,
  passwordSignInSchema,
  reauthPasswordSchema,
  recoverySignInSchema,
  registerPasswordSchema,
  setupCodeSchema,
  usernameCheckSchema,
  type InvitePreview,
  type Me,
  type Ticket,
} from '@dg/shared';
import { z } from 'zod';
import { tx } from '../db';
import { HttpError, badRequest, parse, tooMany } from '../http/errors';
import { requestOrigin } from '../http/origin';
import { findInviteByToken, inviteStatus, type InviteRow } from '../invites/service';
import { addressKey } from '../security/addresses';
import { logSecurityEvent } from '../security/events';
import type { Services } from '../services';
import { getTrip } from '../trips/repo';
import {
  getUser,
  getUserByUsername,
  insertUser,
  toMe,
  toPerson,
  usernameTaken,
} from '../users/repo';
import { hmac, newId, safeEqual } from '../util/crypto';
import { requireAuth } from './guards';
import { burnPasswordCheck, hashPassword, passwordProblem, verifyPassword } from './passwords';
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  deleteUserSessions,
  markReauth,
  setSessionCookie,
} from './sessions';
import { deviceInfo, completeSignIn, recordDevice } from './signin';
import {
  defaultPasskeyName,
  finishAuthentication,
  finishRegistration,
  insertPasskey,
  startAuthentication,
  startRegistration,
  takeChallenge,
  userPasskeys,
  type NewPasskey,
} from './webauthn';

const MIN = 60_000;
/** Password and recovery-code tries per username before a pause (passkeys aren't limited). */
const USER_LIMIT = { tries: 5, windowMs: 15 * MIN };
/**
 * Passkey ceremonies started without a session, per network address. Each one stores a
 * challenge for a few minutes, so a flood shouldn't be able to fill the database.
 */
const CEREMONY_LIMIT = { tries: 60, windowMs: 10 * MIN };

const EXPIRED_INVITE = 'This invite has expired or was already used. Ask an admin for a new one.';

type CheckedTicket = { type: 'setup' } | { type: 'invite'; invite: InviteRow };

/** Checks a setup code or invite before any account details are accepted. */
function checkTicket(s: Services, req: FastifyRequest, ticket: Ticket): CheckedTicket {
  if (ticket.type === 'setup') {
    if (!s.setup.required)
      throw new HttpError(409, 'setup_done', 'Setup is already done. Sign in instead.');
    if (!s.setup.matches(ticket.code)) {
      s.blocker.strike('signIn', req.ip, 'setup code');
      throw new HttpError(
        400,
        'invalid_ticket',
        "That setup code doesn't match. Use the newest code in the app's logs.",
        { field: 'code' },
      );
    }
    return { type: 'setup' };
  }
  if (s.setup.required)
    throw new HttpError(409, 'setup_required', 'This app is still being set up.');
  const invite = findInviteByToken(s.db, s.keys, ticket.token);
  if (!invite || inviteStatus(invite, s.now()) !== 'pending') {
    if (!invite) s.blocker.strike('invite', req.ip);
    throw new HttpError(410, 'invalid_ticket', EXPIRED_INVITE);
  }
  return { type: 'invite', invite };
}

interface AccountInput {
  ticket: Ticket;
  firstName: string;
  lastName: string;
  username: string;
}

/**
 * Creates the account, all or nothing: re-checks the ticket and the username inside the
 * transaction, uses up the invite, saves the passkey or password and starts the session.
 */
function createAccount(
  s: Services,
  req: FastifyRequest,
  reply: FastifyReply,
  input: AccountInput,
  credential: { userId: string; passwordHash?: string; passkey?: NewPasskey },
): Me {
  const now = s.now();
  const origin = requestOrigin(req);
  const { label, device, deviceHash } = deviceInfo(s, req, reply);
  const result = tx(s.db, () => {
    const checked = checkTicket(s, req, input.ticket);
    if (
      checked.type === 'setup' &&
      (s.db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n > 0
    ) {
      throw new HttpError(409, 'setup_done', 'Setup is already done. Sign in instead.');
    }
    if (usernameTaken(s.db, input.username)) {
      throw new HttpError(409, 'username_taken', 'That username is taken. Try another.', {
        field: 'username',
      });
    }
    const isSetup = checked.type === 'setup';
    const invite = checked.type === 'invite' ? checked.invite : null;
    if (invite?.kind === 'guest' && !invite.trip_id)
      throw new HttpError(410, 'invalid_ticket', EXPIRED_INVITE);
    const user = insertUser(
      s.db,
      {
        id: credential.userId,
        username: input.username,
        firstName: input.firstName,
        lastName: input.lastName,
        kind: invite?.kind ?? 'member',
        isAdmin: isSetup,
        isOwner: isSetup,
        passwordHash: credential.passwordHash ?? null,
        invitedBy: invite?.created_by ?? null,
      },
      now,
    );
    if (credential.passkey) {
      insertPasskey(
        s.db,
        {
          ...credential.passkey,
          userId: user.id,
          rpId: origin.hostname,
          name: defaultPasskeyName(device),
        },
        now,
      );
    }
    if (invite?.kind === 'guest' && invite.trip_id) {
      // A guest joins the trip they were invited to (and only sees that trip).
      if (!getTrip(s.db, invite.trip_id))
        throw new HttpError(410, 'invalid_ticket', EXPIRED_INVITE);
      s.db
        .prepare(
          'INSERT OR IGNORE INTO trip_guests (trip_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)',
        )
        .run(invite.trip_id, user.id, invite.created_by, now);
    }
    if (invite) {
      const used = s.db
        .prepare(
          'UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL',
        )
        .run(now, user.id, invite.id);
      if (used.changes !== 1) throw new HttpError(410, 'invalid_ticket', EXPIRED_INVITE);
    }
    const { token, session } = createSession(
      s.db,
      {
        userId: user.id,
        method: credential.passkey ? 'passkey' : 'password',
        deviceLabel: label,
        deviceHash,
      },
      now,
    );
    recordDevice(s.db, user.id, deviceHash, label, now);
    logSecurityEvent(
      s.db,
      {
        type: isSetup ? 'setup_completed' : 'account_created',
        userId: user.id,
        actorId: invite?.created_by ?? null,
        address: req.ip,
        data: { method: credential.passkey ? 'passkey' : 'password', kind: user.kind },
      },
      now,
    );
    return { user, token, session, isSetup };
  });
  if (result.isSetup) s.setup.complete();
  setSessionCookie(req, reply, result.token);
  s.hub.broadcast({ type: 'people-changed' });
  return toMe(s.db, result.user, result.session, s.recentAuthMs);
}

function requireSecure(req: FastifyRequest): void {
  if (!requestOrigin(req).secure) {
    throw new HttpError(
      400,
      'insecure_context',
      'Open the app through its https:// address. Sign-in only works over a secure connection.',
    );
  }
}

function checkUserLimit(s: Services, key: string): void {
  if (s.limits.count(key, USER_LIMIT.windowMs) >= USER_LIMIT.tries) {
    const wait = Math.ceil(s.limits.retryAfter(key, USER_LIMIT.windowMs) / 1000);
    throw tooMany(
      `Too many tries for this username. Wait ${Math.max(1, Math.ceil(wait / 60))} min, or sign in with your passkey.`,
      wait,
    );
  }
}

function checkCeremonyLimit(s: Services, req: FastifyRequest): void {
  const key = `ceremony:${addressKey(req.ip)}`;
  if (s.limits.count(key, CEREMONY_LIMIT.windowMs) >= CEREMONY_LIMIT.tries) {
    const wait = Math.ceil(s.limits.retryAfter(key, CEREMONY_LIMIT.windowMs) / 1000);
    throw tooMany(
      'Too many sign-in attempts from this network. Wait a few minutes and try again.',
      wait,
    );
  }
  s.limits.hit(key, CEREMONY_LIMIT.windowMs);
}

const challengeBody = z.object({ challengeId: z.string().min(1).max(64), response: z.unknown() });

export function registerAuthRoutes(app: FastifyInstance, s: Services): void {
  // ---- First-run setup ----

  app.post('/api/setup/verify', async (req) => {
    requireSecure(req);
    const { code } = parse(setupCodeSchema, req.body);
    checkTicket(s, req, { type: 'setup', code });
    return { ok: true };
  });

  // ---- Invites ----

  app.get('/api/invites/:token', async (req): Promise<InvitePreview> => {
    const { token } = req.params as { token: string };
    if (s.setup.required) return { valid: false };
    const invite = /^[A-Za-z0-9]{16}$/.test(token)
      ? findInviteByToken(s.db, s.keys, token)
      : undefined;
    if (!invite) {
      s.blocker.strike('invite', req.ip);
      return { valid: false };
    }
    if (inviteStatus(invite, s.now()) !== 'pending') return { valid: false };
    const by = getUser(s.db, invite.created_by);
    const trip = invite.trip_id ? getTrip(s.db, invite.trip_id) : undefined;
    return {
      valid: true,
      kind: invite.kind,
      expiresAt: invite.expires_at,
      ...(trip
        ? { trip: { name: trip.name, startDate: trip.start_date, endDate: trip.end_date } }
        : {}),
      ...(by
        ? {
            invitedBy: {
              nickname: by.nickname,
              firstName: by.first_name,
              lastName: by.last_name,
              color: by.color,
              avatarUrl: toPerson(by).avatarUrl,
            },
          }
        : {}),
    };
  });

  // ---- Creating an account (with a setup code or an invite) ----

  app.post('/api/register/username', async (req) => {
    const { ticket, username } = parse(usernameCheckSchema, req.body);
    checkTicket(s, req, ticket);
    return { available: !usernameTaken(s.db, username) };
  });

  app.post('/api/register/passkey/options', async (req) => {
    requireSecure(req);
    const input = parse(newAccountSchema, req.body);
    checkTicket(s, req, input.ticket);
    checkCeremonyLimit(s, req);
    if (usernameTaken(s.db, input.username)) {
      throw new HttpError(409, 'username_taken', 'That username is taken. Try another.', {
        field: 'username',
      });
    }
    return startRegistration(
      s.db,
      {
        origin: requestOrigin(req),
        purpose: 'register',
        userId: newId(),
        userName: input.username,
        displayName: fullName(input),
        exclude: [],
        data: input,
      },
      s.now(),
    );
  });

  app.post('/api/register/passkey/verify', async (req, reply) => {
    requireSecure(req);
    const { challengeId, response } = parse(challengeBody, req.body);
    const origin = requestOrigin(req);
    const row = takeChallenge(s.db, challengeId, 'register', origin, s.now());
    const input = parse(newAccountSchema, JSON.parse(row.data));
    const passkey = await finishRegistration(row, response, origin);
    return { me: createAccount(s, req, reply, input, { userId: row.user_id!, passkey }) };
  });

  app.post('/api/register/password', async (req, reply) => {
    requireSecure(req);
    const input = parse(registerPasswordSchema, req.body);
    checkTicket(s, req, input.ticket);
    const problem = passwordProblem(input.password, [
      input.username,
      input.firstName,
      input.lastName,
    ]);
    if (problem) throw new HttpError(400, 'weak_password', problem, { field: 'password' });
    if (usernameTaken(s.db, input.username)) {
      throw new HttpError(409, 'username_taken', 'That username is taken. Try another.', {
        field: 'username',
      });
    }
    const passwordHash = await hashPassword(input.password);
    return { me: createAccount(s, req, reply, input, { userId: newId(), passwordHash }) };
  });

  // ---- Signing in ----

  app.post('/api/auth/passkey/options', async (req) => {
    requireSecure(req);
    if (s.setup.required)
      throw new HttpError(409, 'setup_required', 'This app is still being set up.');
    checkCeremonyLimit(s, req);
    return startAuthentication(s.db, { origin: requestOrigin(req), purpose: 'signin' }, s.now());
  });

  app.post('/api/auth/passkey/verify', async (req, reply) => {
    requireSecure(req);
    const { challengeId, response } = parse(challengeBody, req.body);
    const origin = requestOrigin(req);
    const row = takeChallenge(s.db, challengeId, 'signin', origin, s.now());
    let passkey;
    try {
      passkey = await finishAuthentication(s.db, row, response, origin, s.now());
    } catch (err) {
      s.blocker.strike('signIn', req.ip, 'passkey');
      throw err;
    }
    const user = getUser(s.db, passkey.user_id);
    if (!user || user.status !== 'active') {
      throw new HttpError(
        403,
        'forbidden',
        'This account no longer has access. Ask an admin if that’s a mistake.',
      );
    }
    return { me: completeSignIn(s, req, reply, user, 'passkey') };
  });

  app.post('/api/auth/password', async (req, reply) => {
    requireSecure(req);
    const { username, password } = parse(passwordSignInSchema, req.body);
    const key = `password:${username}`;
    checkUserLimit(s, key);
    const user = getUserByUsername(s.db, username);
    const ok = user?.password_hash
      ? await verifyPassword(user.password_hash, password)
      : (await burnPasswordCheck(password), false);
    if (!ok || !user) {
      s.limits.hit(key, USER_LIMIT.windowMs);
      s.blocker.strike('signIn', req.ip, 'password');
      logSecurityEvent(s.db, {
        type: 'sign_in_failed',
        userId: user?.id ?? null,
        address: req.ip,
        data: { method: 'password' },
      });
      throw new HttpError(401, 'bad_credentials', "That username and password don't match.");
    }
    if (user.status !== 'active') {
      throw new HttpError(
        403,
        'forbidden',
        'This account no longer has access. Ask an admin if that’s a mistake.',
      );
    }
    s.limits.clear(key);
    return { me: completeSignIn(s, req, reply, user, 'password') };
  });

  /** One-time recovery code from an admin: signs in, then the app asks for a new passkey or password. */
  app.post('/api/auth/recovery', async (req, reply) => {
    requireSecure(req);
    const { username, code } = parse(recoverySignInSchema, req.body);
    const key = `recovery:${username}`;
    checkUserLimit(s, key);
    const now = s.now();
    const user = getUserByUsername(s.db, username);
    const row = user
      ? (s.db
          .prepare(
            `SELECT * FROM recovery_codes WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
             ORDER BY created_at DESC LIMIT 1`,
          )
          .get(user.id, now) as { id: string; code_hash: string; attempts: number } | undefined)
      : undefined;
    const fail = () => {
      s.limits.hit(key, USER_LIMIT.windowMs);
      s.blocker.strike('signIn', req.ip, 'recovery code');
      logSecurityEvent(s.db, {
        type: 'recovery_failed',
        userId: user?.id ?? null,
        address: req.ip,
      });
      return new HttpError(
        401,
        'bad_credentials',
        "That code doesn't work. Check it, or ask an admin for a new one.",
      );
    };
    if (!user || !row) throw fail();
    if (!safeEqual(hmac(s.keys.tokens, `recovery:${code}`), row.code_hash)) {
      // Each code allows only a few wrong tries, then it's dead.
      s.db
        .prepare(
          `UPDATE recovery_codes SET attempts = attempts + 1,
             revoked_at = CASE WHEN attempts + 1 >= ? THEN ? ELSE revoked_at END WHERE id = ?`,
        )
        .run(RECOVERY_CODE_MAX_ATTEMPTS, now, row.id);
      throw fail();
    }
    if (user.status !== 'active') {
      throw new HttpError(
        403,
        'forbidden',
        'This account no longer has access. Ask an admin if that’s a mistake.',
      );
    }
    const claimed = s.db
      .prepare('UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL')
      .run(now, row.id);
    if (claimed.changes !== 1) throw fail();
    s.limits.clear(key);
    // The lost phone (or whoever has it) is signed out everywhere.
    deleteUserSessions(s.db, user.id);
    s.hub.signOut(user.id);
    logSecurityEvent(s.db, { type: 'recovery_used', userId: user.id, address: req.ip }, now);
    const me = completeSignIn(s, req, reply, user, 'recovery', { needsCredential: true });
    s.notifier.notify(user.id, 'recovery_used', { at: now });
    return { me };
  });

  app.post('/api/auth/sign-out', async (req, reply) => {
    const auth = req.auth;
    if (auth) {
      deleteSession(s.db, auth.session.id);
      logSecurityEvent(s.db, { type: 'sign_out', userId: auth.user.id });
      s.hub.signOut(auth.user.id, auth.session.id);
    }
    clearSessionCookie(req, reply);
    return { ok: true };
  });

  // ---- Confirming it's you before sensitive changes ----

  app.post('/api/auth/reauth/passkey/options', async (req) => {
    requireSecure(req);
    const auth = requireAuth(req);
    const origin = requestOrigin(req);
    const allow = userPasskeys(s.db, auth.user.id).filter((p) => p.rp_id === origin.hostname);
    if (!allow.length)
      throw badRequest('There’s no passkey for this address yet. Use your password instead.');
    return startAuthentication(
      s.db,
      { origin, purpose: 'reauth', userId: auth.user.id, sessionId: auth.session.id, allow },
      s.now(),
    );
  });

  app.post('/api/auth/reauth/passkey/verify', async (req) => {
    requireSecure(req);
    const auth = requireAuth(req);
    const { challengeId, response } = parse(challengeBody, req.body);
    const origin = requestOrigin(req);
    const row = takeChallenge(s.db, challengeId, 'reauth', origin, s.now());
    if (row.session_id !== auth.session.id)
      throw badRequest('That took too long or was interrupted. Try again.');
    const passkey = await finishAuthentication(s.db, row, response, origin, s.now());
    if (passkey.user_id !== auth.user.id)
      throw new HttpError(400, 'passkey_failed', 'Use your own passkey.');
    markReauth(s.db, auth.session, s.now());
    return { me: toMe(s.db, auth.user, auth.session, s.recentAuthMs) };
  });

  app.post('/api/auth/reauth/password', async (req) => {
    const auth = requireAuth(req);
    const { password } = parse(reauthPasswordSchema, req.body);
    const key = `password:${auth.user.username}`;
    checkUserLimit(s, key);
    const ok = auth.user.password_hash
      ? await verifyPassword(auth.user.password_hash, password)
      : false;
    if (!ok) {
      s.limits.hit(key, USER_LIMIT.windowMs);
      s.blocker.strike('signIn', req.ip, 'password re-check');
      throw new HttpError(401, 'bad_credentials', "That password doesn't match.", {
        field: 'password',
      });
    }
    markReauth(s.db, auth.session, s.now());
    return { me: toMe(s.db, auth.user, auth.session, s.recentAuthMs) };
  });
}
