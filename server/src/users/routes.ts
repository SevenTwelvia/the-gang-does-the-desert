import type { FastifyInstance } from 'fastify';
import {
  AVATAR_MAX_BYTES,
  fullName,
  nicknameChangeSchema,
  renamePasskeySchema,
  setPasswordSchema,
  updateMeSchema,
  usernameChangeSchema,
  type PersonProfile,
} from '@dg/shared';
import { z } from 'zod';
import { requireAuth, requireRecentAuth, requireRecentAuthOrRecovery } from '../auth/guards';
import { hashPassword, passwordProblem } from '../auth/passwords';
import { clearSessionCookie, deleteUserSessions } from '../auth/sessions';
import { deviceInfo } from '../auth/signin';
import {
  defaultPasskeyName,
  finishRegistration,
  insertPasskey,
  startRegistration,
  takeChallenge,
  toPasskeyInfo,
  userPasskeys,
} from '../auth/webauthn';
import { viewerFor } from '../chat/access';
import { postSystemSafely } from '../chat/posts';
import { reigning, trophies, votesCast } from '../prizes/repo';
import { endUserLocations } from '../chat/repo';
import { uploadsBy } from '../media/routes';
import { reindexPerson } from '../media/search';
import { tx } from '../db';
import { sniffImage } from '../files/store';
import { HttpError, badRequest, forbidden, notFound, parse } from '../http/errors';
import { requestOrigin } from '../http/origin';
import { logSecurityEvent } from '../security/events';
import type { Services } from '../services';
import { newId } from '../util/crypto';
import {
  getUser,
  nicknameHistory,
  notifyPrefs,
  payHandles,
  toMe,
  toPerson,
  usernameTaken,
  type UserRow,
} from './repo';

const challengeBody = z.object({ challengeId: z.string().min(1).max(64), response: z.unknown() });

/** Clears the "add a way to sign in" prompt once a recovered account has a new passkey or password. */
function credentialAdded(s: Services, sessionId: string): void {
  s.db.prepare('UPDATE sessions SET needs_credential = 0 WHERE id = ?').run(sessionId);
}

/**
 * Desert Olympics on a profile: votes cast (not skips, in revealed categories), trophies (newest first) and
 * the crown, from trips the viewer can see.
 */
function prizeStats(
  s: Services,
  viewer: UserRow,
  id: string,
): Pick<PersonProfile, 'votesCast' | 'trophies' | 'reigning'> {
  const v = viewerFor(s.db, viewer, s.now());
  return {
    votesCast: votesCast(s, v, id),
    trophies: trophies(s, v, id),
    reigning: reigning(s, v).filter((r) => r.userId === id),
  };
}

function reload(s: Services, id: string): UserRow {
  return getUser(s.db, id)!;
}

export function registerUserRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/me', async (req) => {
    const auth = requireAuth(req);
    return { me: toMe(s.db, auth.user, auth.session, s.recentAuthMs) };
  });

  app.patch('/api/me', async (req) => {
    const auth = requireAuth(req);
    const input = parse(updateMeSchema, req.body);
    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (input.firstName !== undefined) set('first_name', input.firstName);
    if (input.lastName !== undefined) set('last_name', input.lastName);
    if (input.payHandles !== undefined) set('pay_handles', JSON.stringify(input.payHandles));
    if (input.onboardingStep !== undefined) set('onboarding_step', input.onboardingStep);
    if (input.appearance !== undefined) set('appearance', input.appearance);
    if (input.lockScreenPreview !== undefined) set('lock_screen_preview', input.lockScreenPreview);
    if (input.notify !== undefined) {
      set('notify', JSON.stringify({ ...notifyPrefs(auth.user), ...input.notify }));
    }
    if (sets.length)
      s.db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...values, auth.user.id);
    if (input.firstName !== undefined || input.lastName !== undefined)
      s.hub.broadcast({ type: 'people-changed' });
    return { me: toMe(s.db, reload(s, auth.user.id), auth.session, s.recentAuthMs) };
  });

  // ---- Profile photo: cropped square and resized on the phone, encrypted here ----

  void app.register(async (avatars) => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      avatars.addContentTypeParser(
        type,
        { parseAs: 'buffer', bodyLimit: AVATAR_MAX_BYTES },
        (_req, body, done) => done(null, body),
      );
    }
    avatars.put('/api/me/avatar', { bodyLimit: AVATAR_MAX_BYTES }, async (req) => {
      const auth = requireAuth(req);
      const bytes = req.body;
      if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw badRequest('Choose a photo.');
      const mime = sniffImage(bytes);
      if (!mime) throw badRequest('Profile photos must be JPEG, PNG or WebP images.');
      const now = s.now();
      const fileId = s.files.put({ kind: 'avatar', mime, bytes, createdBy: auth.user.id }, now);
      const prev = auth.user.avatar_file_id;
      s.db.prepare('UPDATE users SET avatar_file_id = ? WHERE id = ?').run(fileId, auth.user.id);
      if (prev) s.files.remove(prev);
      s.hub.broadcast({ type: 'people-changed' });
      return { me: toMe(s.db, reload(s, auth.user.id), auth.session, s.recentAuthMs) };
    });
  });

  app.delete('/api/me/avatar', async (req) => {
    const auth = requireAuth(req);
    const prev = auth.user.avatar_file_id;
    if (prev) {
      s.db.prepare('UPDATE users SET avatar_file_id = NULL WHERE id = ?').run(auth.user.id);
      s.files.remove(prev);
      s.hub.broadcast({ type: 'people-changed' });
    }
    return { me: toMe(s.db, reload(s, auth.user.id), auth.session, s.recentAuthMs) };
  });

  app.get('/api/avatars/:id', async (req, reply) => {
    requireAuth(req);
    const { id } = req.params as { id: string };
    const owner = s.db.prepare('SELECT 1 FROM users WHERE avatar_file_id = ?').get(id);
    if (!owner) throw notFound();
    const file = s.files.read(id);
    if (!file) throw notFound();
    // Each uploaded photo gets a new file id, so a given id never changes.
    reply.header('cache-control', 'private, max-age=31536000, immutable');
    reply.type(file.row.mime);
    return reply.send(file.bytes);
  });

  // ---- Username (only you and admins see it; it's for password sign-in) ----

  app.put('/api/me/username', async (req) => {
    const auth = requireAuth(req);
    requireRecentAuth(s, auth);
    const { username } = parse(usernameChangeSchema, req.body);
    if (username !== auth.user.username) {
      tx(s.db, () => {
        if (usernameTaken(s.db, username, auth.user.id)) {
          throw new HttpError(409, 'username_taken', 'That username is taken. Try another.', {
            field: 'username',
          });
        }
        s.db.prepare('UPDATE users SET username = ? WHERE id = ?').run(username, auth.user.id);
      });
      logSecurityEvent(s.db, {
        type: 'username_changed',
        userId: auth.user.id,
        actorId: auth.user.id,
      });
    }
    return { me: toMe(s.db, reload(s, auth.user.id), auth.session, s.recentAuthMs) };
  });

  // ---- Backup password ----

  app.put('/api/me/password', async (req) => {
    const auth = requireAuth(req);
    requireRecentAuthOrRecovery(s, auth);
    const { password } = parse(setPasswordSchema, req.body);
    const u = auth.user;
    const problem = passwordProblem(password, [u.username, u.first_name, u.last_name, u.nickname]);
    if (problem) throw new HttpError(400, 'weak_password', problem, { field: 'password' });
    const hash = await hashPassword(password);
    s.db
      .prepare('UPDATE users SET password_hash = ?, password_set_at = ? WHERE id = ?')
      .run(hash, s.now(), u.id);
    credentialAdded(s, auth.session.id);
    auth.session.needs_credential = 0;
    logSecurityEvent(s.db, { type: 'password_set', userId: u.id, actorId: u.id });
    return { me: toMe(s.db, reload(s, u.id), auth.session, s.recentAuthMs) };
  });

  app.delete('/api/me/password', async (req) => {
    const auth = requireAuth(req);
    requireRecentAuth(s, auth);
    if (userPasskeys(s.db, auth.user.id).length === 0) {
      throw new HttpError(409, 'last_credential', 'Add a passkey first, so you can still sign in.');
    }
    s.db
      .prepare('UPDATE users SET password_hash = NULL, password_set_at = NULL WHERE id = ?')
      .run(auth.user.id);
    logSecurityEvent(s.db, {
      type: 'password_removed',
      userId: auth.user.id,
      actorId: auth.user.id,
    });
    return { me: toMe(s.db, reload(s, auth.user.id), auth.session, s.recentAuthMs) };
  });

  // ---- Passkeys ----

  app.get('/api/me/passkeys', async (req) => {
    const auth = requireAuth(req);
    const { hostname } = requestOrigin(req);
    return { passkeys: userPasskeys(s.db, auth.user.id).map((p) => toPasskeyInfo(p, hostname)) };
  });

  app.post('/api/me/passkeys/options', async (req) => {
    const auth = requireAuth(req);
    requireRecentAuthOrRecovery(s, auth);
    const origin = requestOrigin(req);
    if (!origin.secure) throw badRequest('Passkeys need the app’s https:// address.');
    const u = auth.user;
    return startRegistration(
      s.db,
      {
        origin,
        purpose: 'add-passkey',
        userId: u.id,
        userName: u.username,
        displayName: fullName({ firstName: u.first_name, lastName: u.last_name }),
        exclude: userPasskeys(s.db, u.id),
        sessionId: auth.session.id,
      },
      s.now(),
    );
  });

  app.post('/api/me/passkeys/verify', async (req, reply) => {
    const auth = requireAuth(req);
    const { challengeId, response } = parse(challengeBody, req.body);
    const origin = requestOrigin(req);
    const row = takeChallenge(s.db, challengeId, 'add-passkey', origin, s.now());
    if (row.session_id !== auth.session.id || row.user_id !== auth.user.id) {
      throw badRequest('That took too long or was interrupted. Try again.');
    }
    const passkey = await finishRegistration(row, response, origin);
    const { device } = deviceInfo(s, req, reply);
    try {
      insertPasskey(
        s.db,
        {
          ...passkey,
          userId: auth.user.id,
          rpId: origin.hostname,
          name: defaultPasskeyName(device),
        },
        s.now(),
      );
    } catch {
      throw new HttpError(409, 'conflict', 'That passkey is already saved.');
    }
    credentialAdded(s, auth.session.id);
    auth.session.needs_credential = 0;
    logSecurityEvent(s.db, {
      type: 'passkey_added',
      userId: auth.user.id,
      actorId: auth.user.id,
      data: { device },
    });
    return {
      me: toMe(s.db, reload(s, auth.user.id), auth.session, s.recentAuthMs),
      passkeys: userPasskeys(s.db, auth.user.id).map((p) => toPasskeyInfo(p, origin.hostname)),
    };
  });

  app.patch('/api/me/passkeys/:id', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const { name } = parse(renamePasskeySchema, req.body);
    const r = s.db
      .prepare('UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?')
      .run(name, id, auth.user.id);
    if (!r.changes) throw notFound('That passkey is gone.');
    const { hostname } = requestOrigin(req);
    return { passkeys: userPasskeys(s.db, auth.user.id).map((p) => toPasskeyInfo(p, hostname)) };
  });

  app.delete('/api/me/passkeys/:id', async (req) => {
    const auth = requireAuth(req);
    requireRecentAuth(s, auth);
    const { id } = req.params as { id: string };
    const mine = userPasskeys(s.db, auth.user.id);
    if (!mine.some((p) => p.id === id)) throw notFound('That passkey is gone.');
    if (mine.length === 1 && !auth.user.password_hash) {
      throw new HttpError(
        409,
        'last_credential',
        'This is your only way to sign in. Add a password or another passkey first.',
      );
    }
    s.db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(id, auth.user.id);
    logSecurityEvent(s.db, {
      type: 'passkey_removed',
      userId: auth.user.id,
      actorId: auth.user.id,
    });
    const { hostname } = requestOrigin(req);
    return {
      me: toMe(s.db, reload(s, auth.user.id), auth.session, s.recentAuthMs),
      passkeys: userPasskeys(s.db, auth.user.id).map((p) => toPasskeyInfo(p, hostname)),
    };
  });

  // ---- Leaving the group: content stays, access ends ----

  app.post('/api/me/leave', async (req, reply) => {
    const auth = requireAuth(req);
    requireRecentAuth(s, auth);
    if (auth.user.is_owner) {
      throw forbidden('The owner can’t leave the group. Ask for help to hand the app over first.');
    }
    const now = s.now();
    s.db
      .prepare(
        "UPDATE users SET status = 'left', is_admin = 0, status_changed_at = ?, status_changed_by = ? WHERE id = ?",
      )
      .run(now, auth.user.id, auth.user.id);
    deleteUserSessions(s.db, auth.user.id);
    logSecurityEvent(
      s.db,
      { type: 'member_left', userId: auth.user.id, actorId: auth.user.id },
      now,
    );
    s.hub.signOut(auth.user.id);
    endUserLocations(s, auth.user.id, now);
    s.hub.broadcast({ type: 'people-changed' });
    clearSessionCookie(req, reply);
    return { ok: true };
  });

  // ---- People and nicknames ----

  app.get('/api/people', async (req) => {
    requireAuth(req);
    const rows = s.db
      .prepare('SELECT * FROM users ORDER BY nickname COLLATE NOCASE')
      .all() as UserRow[];
    return { people: rows.map(toPerson) };
  });

  app.get('/api/people/:id', async (req): Promise<{ person: PersonProfile }> => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const row = getUser(s.db, id);
    if (!row) throw notFound('We couldn’t find that person.');
    return {
      person: {
        ...toPerson(row),
        payHandles: payHandles(row),
        nicknameHistory: nicknameHistory(s.db, row.id),
        joinedAt: row.created_at,
        uploads: uploadsBy(s, auth.user, row.id),
        ...prizeStats(s, auth.user, row.id),
      },
    };
  });

  /**
   * Anyone in the group can change anyone's nickname. History is kept, and each change is posted
   * in chat.
   */
  app.put('/api/people/:id/nickname', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const { nickname } = parse(nicknameChangeSchema, req.body);
    const target = getUser(s.db, id);
    if (!target || target.status !== 'active') throw notFound('We couldn’t find that person.');
    if (nickname !== target.nickname) {
      const now = s.now();
      tx(s.db, () => {
        s.db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run(nickname, target.id);
        s.db
          .prepare(
            `INSERT INTO nickname_changes (id, user_id, old_nickname, new_nickname, changed_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(newId(), target.id, target.nickname, nickname, auth.user.id, now);
      });
      s.hub.broadcast({ type: 'people-changed' });
      // Media search finds people tagged by their names: the new one too.
      reindexPerson(s.db, target.id);
      // Every change is posted in chat (requirements §8), except someone picking their own
      // nickname while signing up: that's their first one, not a change.
      const signingUp = target.id === auth.user.id && target.onboarding_step !== 'done';
      if (!signingUp)
        postSystemSafely(
          s,
          {
            type: 'nickname',
            personId: target.id,
            byId: auth.user.id,
            oldNickname: target.nickname,
            newNickname: nickname,
          },
          null,
        );
    }
    const row = getUser(s.db, target.id)!;
    return {
      person: {
        ...toPerson(row),
        payHandles: payHandles(row),
        nicknameHistory: nicknameHistory(s.db, row.id),
        joinedAt: row.created_at,
        uploads: uploadsBy(s, auth.user, row.id),
        ...prizeStats(s, auth.user, row.id),
      } satisfies PersonProfile,
    };
  });
}
