import type { FastifyInstance } from 'fastify';
import type { Bootstrap } from '@dg/shared';
import { requestOrigin } from '../http/origin';
import type { Services } from '../services';
import { toMe } from '../users/repo';

export function registerSystemRoutes(app: FastifyInstance, s: Services): void {
  /** For the container's health check (no host or block checks, no data). */
  app.get('/api/health', async () => ({ ok: true, version: s.config.version }));

  /** The first call the app makes: is setup needed, who am I, is this address secure? */
  app.get('/api/bootstrap', async (req): Promise<Bootstrap> => {
    const auth = req.auth;
    return {
      setupRequired: s.setup.required,
      me: auth ? toMe(s.db, auth.user, auth.session, s.recentAuthMs) : null,
      secureContext: requestOrigin(req).secure,
      version: s.config.version,
      serverTime: s.now(),
    };
  });
}
