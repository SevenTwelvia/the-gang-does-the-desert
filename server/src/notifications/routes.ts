import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ACCOUNT_ALERT_TYPES,
  MEDIA_ALERT_TYPES,
  MONEY_ALERT_TYPES,
  PRIZE_ALERT_TYPES,
  markReadSchema,
  notificationsQuerySchema,
  pushSubscriptionSchema,
  type PushStatus,
} from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { HttpError, badRequest, parse, tooMany } from '../http/errors';
import { requestOrigin } from '../http/origin';
import type { Services } from '../services';
import { sha256 } from '../util/crypto';
import { isPushEndpointAllowed } from './push';

const TEST_LIMIT = { tries: 10, windowMs: 10 * 60_000 };

export function registerNotificationRoutes(app: FastifyInstance, s: Services): void {
  /**
   * Which alerts a request is about: all of them, or with ?kind=account only account alerts,
   * with ?kind=money only money alerts, with ?kind=media only Media alerts and with ?kind=prizes
   * only prize alerts (so lots of other
   * alerts can't push an unread one out of the newest 50).
   */
  const typesOf = (req: FastifyRequest) => {
    const { kind } = parse(notificationsQuerySchema, req.query);
    if (kind === 'account') return ACCOUNT_ALERT_TYPES;
    if (kind === 'money') return MONEY_ALERT_TYPES;
    if (kind === 'media') return MEDIA_ALERT_TYPES;
    if (kind === 'prizes') return PRIZE_ALERT_TYPES;
    return [];
  };

  app.get('/api/notifications', async (req) => {
    const auth = requireAuth(req);
    return { notifications: s.notifier.list(auth.user.id, { types: typesOf(req) }) };
  });

  /**
   * Marks alerts read (these ids, or all of them; with ?kind= all of that kind) and answers with
   * the list, filtered like the GET.
   */
  app.post('/api/notifications/read', async (req) => {
    const auth = requireAuth(req);
    const types = typesOf(req);
    const { ids } = parse(markReadSchema, req.body);
    s.notifier.markRead(auth.user.id, ids, types);
    return { notifications: s.notifier.list(auth.user.id, { types }) };
  });

  // ---- Web Push (one subscription per signed-in browser) ----

  const status = (sessionId: string): PushStatus => {
    const row = s.db
      .prepare('SELECT count(*) AS n FROM push_subscriptions WHERE session_id = ?')
      .get(sessionId) as { n: number };
    return { publicKey: s.push.keys.publicKey, subscribed: row.n > 0 };
  };

  app.get('/api/push', async (req): Promise<PushStatus> => {
    const auth = requireAuth(req);
    return status(auth.session.id);
  });

  app.post('/api/push/subscriptions', async (req): Promise<PushStatus> => {
    const auth = requireAuth(req);
    const sub = parse(pushSubscriptionSchema, req.body);
    const origin = requestOrigin(req);
    if (!origin.secure) throw badRequest('Notifications need the app’s https:// address.');
    if (!isPushEndpointAllowed(sub.endpoint)) {
      throw badRequest(
        'This browser’s notification service isn’t supported. Try Safari or Chrome.',
      );
    }
    // A browser has one subscription; if someone else signs in on it, it moves to them.
    s.db
      .prepare(
        `INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, origin, device_label, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, session_id = excluded.session_id,
           p256dh = excluded.p256dh, auth = excluded.auth, origin = excluded.origin,
           device_label = excluded.device_label, failures = 0`,
      )
      .run(
        sha256(sub.endpoint),
        auth.user.id,
        auth.session.id,
        sub.endpoint,
        sub.keys.p256dh,
        sub.keys.auth,
        origin.origin,
        auth.session.device_label,
        s.now(),
      );
    return status(auth.session.id);
  });

  app.delete('/api/push/subscriptions', async (req): Promise<PushStatus> => {
    const auth = requireAuth(req);
    s.db.prepare('DELETE FROM push_subscriptions WHERE session_id = ?').run(auth.session.id);
    return status(auth.session.id);
  });

  /** "Send a test": a push to this device only, so people know it works. */
  app.post('/api/push/test', async (req) => {
    const auth = requireAuth(req);
    const key = `pushtest:${auth.user.id}`;
    if (s.limits.count(key, TEST_LIMIT.windowMs) >= TEST_LIMIT.tries) {
      throw tooMany('That’s plenty of tests for now. Try again in a few minutes.');
    }
    s.limits.hit(key, TEST_LIMIT.windowMs);
    if (!status(auth.session.id).subscribed) {
      throw new HttpError(409, 'conflict', 'Turn on notifications on this device first.');
    }
    const sent = await s.push.sendToSession(auth.session.id, {
      title: 'Test notification',
      body: 'Notifications work on this device.',
      url: '/settings',
      tag: 'test',
    });
    if (!sent) {
      throw new HttpError(
        502,
        'server_error',
        'The notification service didn’t take it. Turn notifications off and on again, then retry.',
      );
    }
    return { sent };
  });
}
