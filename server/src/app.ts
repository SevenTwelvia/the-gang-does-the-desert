import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { ApiErrorBody } from '@dg/shared';
import { registerAuthLoader } from './auth/guards';
import { registerAuthRoutes } from './auth/routes';
import { registerAdminRoutes } from './admin/routes';
import { registerAssetRoutes } from './chat/assets';
import { registerChatRoutes } from './chat/routes';
import { registerSearchRoutes } from './chat/search';
import { HttpError } from './http/errors';
import { maskUrl, registerSecurity } from './http/security';
import { registerLiveRoutes } from './live/routes';
import { registerMediaDownloadRoutes } from './media/download';
import { registerMediaRoutes } from './media/routes';
import { registerMoneyRoutes } from './money/routes';
import { registerCeremonyRoutes } from './prizes/ceremony';
import { registerPrizeRoutes } from './prizes/routes';
import { registerTvRoutes } from './prizes/tv';
import type { PushTransport } from './notifications/push';
import { registerNotificationRoutes } from './notifications/routes';
import { isScannerPath } from './security/blocker';
import type { Config } from './config';
import type { DB } from './db';
import { createServices, type Services } from './services';
import { registerSystemRoutes } from './system/routes';
import { registerUserRoutes } from './users/routes';
import { registerTripRoutes } from './trips/routes';
import { registerUploadRoutes } from './uploads/routes';
import { registerWeatherRoutes } from './weather/routes';
import { rewordSystemPosts } from './chat/posts';
import { registerJobs } from './maintenance';
import type { FetchFn } from './outside/http';

export function loggerOptions(level: string): FastifyServerOptions['logger'] {
  return {
    level,
    redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    serializers: {
      req: (req: { method: string; url: string }) => ({
        method: req.method,
        url: maskUrl(req.url),
      }),
    },
  };
}

export interface AppDeps {
  config: Config;
  db: DB;
  masterKey: Buffer;
  /** Prints the first-run setup code (to the logs in production). */
  printSetupCode: (code: string, fromEnv: boolean) => void;
  logger?: FastifyServerOptions['logger'] | false;
  now?: () => number;
  /** Replaces the real push sender (tests). */
  pushTransport?: PushTransport;
  /** Replaces fetch for outside services (tests). */
  fetch?: FetchFn;
}

export async function buildApp(
  deps: AppDeps,
): Promise<{ app: FastifyInstance; services: Services }> {
  const app = Fastify({
    logger: deps.logger ?? loggerOptions(deps.config.logLevel),
    trustProxy: deps.config.trustedProxies,
    // Fastify's per-request logs are off; a short API log is written below instead.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 1024 * 1024,
    routerOptions: { ignoreTrailingSlash: true },
    // Close idle keep-alive connections on shutdown so updates restart promptly.
    forceCloseConnections: true,
  });

  const s = createServices({
    config: deps.config,
    db: deps.db,
    masterKey: deps.masterKey,
    log: app.log,
    printSetupCode: deps.printSetupCode,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.pushTransport ? { pushTransport: deps.pushTransport } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  registerJobs(s);
  // Automatic posts stored in an older wording: search should match what they show.
  rewordSystemPosts(s);

  await app.register(fastifyCookie);
  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

  registerSecurity(app, s);
  registerAuthLoader(app, s);

  // HEAD answers with a GET's headers only. Fastify reads a stream to the end and throws it away
  // for HEAD, which for an original or a whole trip's zip means decrypting gigabytes for nothing
  // (and nothing stops it): the stream is dropped unread instead, its headers (Content-Length,
  // Content-Range) kept.
  app.addHook('onSend', async (req, _reply, payload) => {
    if (req.method !== 'HEAD' || !(payload instanceof Readable)) return payload;
    payload.destroy();
    return Readable.from([]);
  });

  // Short access log for API calls only (tokens masked, no bodies).
  app.addHook('onResponse', async (req, reply) => {
    if (!req.url.startsWith('/api/') || req.url === '/api/health') return;
    req.log.info(
      {
        method: req.method,
        url: maskUrl(req.url),
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
        user: req.auth?.user.id,
      },
      'api',
    );
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof HttpError) {
      if (err.headers) reply.headers(err.headers);
      const body: ApiErrorBody = {
        error: { code: err.code, message: err.message, ...(err.field ? { field: err.field } : {}) },
      };
      return reply.code(err.status).send(body);
    }
    const e = err as { statusCode?: number; message?: string; code?: string };
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      const message =
        e.statusCode === 413
          ? 'That’s too big to send.'
          : e.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE'
            ? 'Unsupported content type.'
            : 'That request didn’t make sense.';
      return reply
        .code(e.statusCode)
        .send({ error: { code: 'bad_request', message } } satisfies ApiErrorBody);
    }
    req.log.error({ err }, 'Unhandled error');
    return reply.code(500).send({
      error: { code: 'server_error', message: 'Something went wrong on our side. Try again.' },
    } satisfies ApiErrorBody);
  });

  await app.register(async (api) => {
    registerSystemRoutes(api, s);
    registerAuthRoutes(api, s);
    registerUserRoutes(api, s);
    registerAdminRoutes(api, s);
    registerNotificationRoutes(api, s);
    registerLiveRoutes(api, s);
    registerTripRoutes(api, s);
    registerWeatherRoutes(api, s);
    registerMoneyRoutes(api, s);
    registerChatRoutes(api, s);
    registerAssetRoutes(api, s);
    registerSearchRoutes(api, s);
    registerUploadRoutes(api, s);
    registerMediaRoutes(api, s);
    registerMediaDownloadRoutes(api, s);
    registerPrizeRoutes(api, s);
    registerCeremonyRoutes(api, s);
    registerTvRoutes(api, s);
  });

  const webDir = s.config.webDir;
  const hasWeb = fs.existsSync(path.join(webDir, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webDir,
      prefix: '/',
      index: false,
      // Folders (including "/") are app screens: they fall through to the app shell below.
      allowedPath: (pathName) => !pathName.endsWith('/'),
      cacheControl: false,
      setHeaders(reply, filePath) {
        // Hashed build assets never change; everything else is checked each time.
        const immutable = filePath.includes(`${path.sep}assets${path.sep}`);
        reply.header(
          'cache-control',
          immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
        if (filePath.endsWith('.webmanifest'))
          reply.header('content-type', 'application/manifest+json');
      },
    });
  }

  app.setNotFoundHandler((req, reply) => {
    const url = req.url;
    if (url.startsWith('/api/')) {
      s.blocker.strike('notFound', req.ip, maskUrl(url));
      return reply
        .code(404)
        .send({ error: { code: 'not_found', message: 'Not found.' } } satisfies ApiErrorBody);
    }
    if (isScannerPath(url)) {
      s.blocker.strike('scan', req.ip, maskUrl(url));
      return reply.code(404).type('text/plain').send('Not found.');
    }
    const pathname = url.split('?')[0] ?? '/';
    if ((req.method !== 'GET' && req.method !== 'HEAD') || /\.[a-z0-9]{1,8}$/i.test(pathname)) {
      return reply.code(404).type('text/plain').send('Not found.');
    }
    // Everything else is a screen of the app: hand over the app shell.
    if (!hasWeb) {
      return reply
        .code(503)
        .type('text/plain')
        .send(
          'The web app isn’t built. Run "npm run build -w web", or use the dev server on port 5173.',
        );
    }
    reply.header('cache-control', 'no-cache');
    return reply.sendFile('index.html');
  });

  app.addHook('onClose', async () => {
    s.jobs.stop();
    s.hub.closeAll();
  });
  return { app, services: s };
}
