import type { FastifyRequest } from 'fastify';

/**
 * The app answers on any host name Nginx Proxy Manager sends it (decision F3), so the origin,
 * the passkey "relying party" and the cookie scope all come from the request, never from config.
 * X-Forwarded-Host/Proto are only honoured from trusted proxies (Fastify's trustProxy).
 */
export interface RequestOrigin {
  protocol: 'http' | 'https';
  /** Host with port, if any (as the browser sees it). */
  host: string;
  /** Host without port: the passkey relying-party ID. */
  hostname: string;
  origin: string;
  /** Passkeys, secure cookies and Web Push need https (localhost counts as secure). */
  secure: boolean;
  /** Cookies get the Secure flag and the __Host- prefix. */
  https: boolean;
}

export function isLocalHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '::1'
  );
}

export function requestOrigin(req: FastifyRequest): RequestOrigin {
  const protocol = req.protocol === 'https' ? 'https' : 'http';
  const host = (req.host || 'localhost').toLowerCase();
  const hostname = (req.hostname || 'localhost').toLowerCase();
  const https = protocol === 'https';
  return {
    protocol,
    host,
    hostname,
    origin: `${protocol}://${host}`,
    secure: https || isLocalHostname(hostname),
    https,
  };
}
