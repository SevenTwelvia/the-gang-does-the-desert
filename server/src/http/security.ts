import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Services } from '../services';
import { HttpError } from './errors';
import { requestOrigin } from './origin';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Content Security Policy: only our own scripts, styles, images and connections.
 * GIPHY (the one outside service phones talk to directly) gets added with Chat.
 */
function csp(https: boolean): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    ...(https ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}

const PERMISSIONS_POLICY = [
  'camera=(self)',
  'microphone=(self)',
  'geolocation=(self)',
  'fullscreen=(self)',
  'publickey-credentials-get=(self)',
  'publickey-credentials-create=(self)',
  'payment=()',
  'usb=()',
  'display-capture=()',
  'browsing-topics=()',
].join(', ');

function isHealthCheck(req: FastifyRequest): boolean {
  return req.url === '/api/health';
}

export function registerSecurity(app: FastifyInstance, s: Services): void {
  // 1. Optional host allow-list (ALLOWED_HOSTS). Health checks from inside the container pass.
  app.addHook('onRequest', async (req, reply) => {
    if (!s.config.allowedHosts || isHealthCheck(req)) return;
    const { hostname } = requestOrigin(req);
    if (!s.config.allowedHosts.includes(hostname)) {
      reply.code(421).type('text/plain').send('This app is not available on this address.');
      return reply;
    }
  });

  // 2. Blocked addresses get nothing but a short note.
  app.addHook('onRequest', async (req, reply) => {
    if (isHealthCheck(req) || !s.blocker.isBlocked(req.ip)) return;
    reply
      .code(403)
      .type('text/plain')
      .send(
        'This address is blocked for a while after suspicious activity. If this is you, ask an admin.',
      );
    return reply;
  });

  // 3. Cross-site request protection: changes must come from our own pages.
  app.addHook('onRequest', async (req) => {
    if (SAFE_METHODS.has(req.method) || !req.url.startsWith('/api/')) return;
    const expected = requestOrigin(req).origin;
    const origin = req.headers.origin;
    if (origin) {
      if (origin !== expected)
        throw new HttpError(403, 'forbidden', 'Requests from other sites are blocked.');
      return;
    }
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') {
      throw new HttpError(403, 'forbidden', 'Requests from other sites are blocked.');
    }
    if (!site && !req.headers['x-requested-with']) {
      throw new HttpError(403, 'forbidden', 'Requests from other sites are blocked.');
    }
  });

  // 4. Security headers on every response.
  app.addHook('onSend', async (req, reply: FastifyReply, payload) => {
    const { https } = requestOrigin(req);
    reply.header('x-content-type-options', 'nosniff');
    // Invite links carry their token in the path; never leak URLs to other sites.
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('cross-origin-opener-policy', 'same-origin');
    reply.header('cross-origin-resource-policy', 'same-origin');
    reply.header('permissions-policy', PERMISSIONS_POLICY);
    reply.header('content-security-policy', csp(https));
    if (https) reply.header('strict-transport-security', 'max-age=31536000');
    if (req.url.startsWith('/api/') && !reply.hasHeader('cache-control'))
      reply.header('cache-control', 'no-store');
    return payload;
  });
}

/** Hides secrets that travel in URLs (invite tokens) from the logs. */
export function maskUrl(url: string): string {
  return url.replace(/\/(i|invites)\/[A-Za-z0-9]{6,}/g, '/$1/***');
}
