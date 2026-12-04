import type { FastifyInstance } from 'fastify';
import { markReadSchema } from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { parse } from '../http/errors';
import type { Services } from '../services';

export function registerNotificationRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/notifications', async (req) => {
    const auth = requireAuth(req);
    return { notifications: s.notifier.list(auth.user.id) };
  });

  app.post('/api/notifications/read', async (req) => {
    const auth = requireAuth(req);
    const { ids } = parse(markReadSchema, req.body);
    s.notifier.markRead(auth.user.id, ids);
    return { notifications: s.notifier.list(auth.user.id) };
  });
}
