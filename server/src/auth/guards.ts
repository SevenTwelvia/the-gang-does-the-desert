import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError, forbidden, unauthorized } from '../http/errors';
import type { Services } from '../services';
import {
  findSession,
  readSessionToken,
  setSessionCookie,
  touchSession,
  type Auth,
} from './sessions';

declare module 'fastify' {
  interface FastifyRequest {
    auth: Auth | null;
  }
}

/** Reads the session cookie on every API request and keeps busy sessions alive (~1 year). */
export function registerAuthLoader(app: FastifyInstance, s: Services): void {
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    const token = readSessionToken(req);
    if (!token) return;
    const auth = findSession(s.db, token, s.now());
    if (!auth) return;
    // A request sent for one person (the upload queue, the chat outbox) after someone else signed
    // in on this browser counts as signed out, so it can't go through as the new person.
    const as = req.headers['x-dg-user'];
    if (typeof as === 'string' && as !== auth.user.id) return;
    req.auth = auth;
    if (touchSession(s.db, auth.session, s.now())) setSessionCookie(req, reply, token);
  });
}

export function requireAuth(req: FastifyRequest): Auth {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

/** Members, not guests. */
export function requireMember(req: FastifyRequest): Auth {
  const auth = requireAuth(req);
  if (auth.user.kind !== 'member') throw forbidden('Only members can do that.');
  return auth;
}

export function requireAdmin(req: FastifyRequest): Auth {
  const auth = requireAuth(req);
  if (auth.user.is_admin !== 1) throw forbidden('Only admins can do that.');
  return auth;
}

export function requireOwner(req: FastifyRequest): Auth {
  const auth = requireAuth(req);
  if (auth.user.is_owner !== 1) throw forbidden('Only the owner can do that.');
  return auth;
}

/** Sensitive changes need a sign-in (or a quick re-check) in the last few minutes. */
export function requireRecentAuth(s: Services, auth: Auth): void {
  if (s.now() - auth.session.reauth_at > s.recentAuthMs) {
    throw new HttpError(403, 'recent_auth_required', 'Confirm it’s you first.');
  }
}

/**
 * Adding a passkey or password: a recovery-code sign-in has nothing left to re-check with, so it
 * may add one whenever it's ready. Everyone else needs a recent sign-in.
 */
export function requireRecentAuthOrRecovery(s: Services, auth: Auth): void {
  if (auth.session.needs_credential === 1) return;
  requireRecentAuth(s, auth);
}
