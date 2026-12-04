import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const LogLevel = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

const EnvSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  HOST: z.string().default('0.0.0.0'),
  /** Database and files. Put this on the encrypted dataset. */
  DATA_DIR: z.string().optional(),
  /** The master key. Keep this off the data dataset (the owner's choice: the boot drive). */
  KEYS_DIR: z.string().optional(),
  /** Built web app. */
  WEB_DIR: z.string().optional(),
  /** Optional comma-separated host names the app answers on. Empty = any host. */
  ALLOWED_HOSTS: z.string().optional(),
  /**
   * Which proxies may set X-Forwarded-* headers (Nginx Proxy Manager). Comma-separated
   * addresses/CIDRs or the names loopback, linklocal, uniquelocal (private ranges).
   */
  TRUSTED_PROXIES: z.string().default('loopback,linklocal,uniquelocal'),
  /** Optional first-run setup code. Otherwise one is made up and printed in the logs. */
  SETUP_CODE: z.string().optional(),
  LOG_LEVEL: LogLevel.default('info'),
  APP_VERSION: z.string().default('dev'),
  GIPHY_API_KEY: z.string().optional(),
  /** OpenRouteService key, for the in-app route preview (free account). */
  ORS_API_KEY: z.string().optional(),
  /**
   * Tests only: sends every outside request (weather, warnings, map tiles, routes) to this
   * address instead of the real services, e.g. http://127.0.0.1:9999.
   */
  OUTSIDE_SERVICES_URL: z.url({ protocol: /^https?$/ }).optional(),
});

export interface Config {
  production: boolean;
  port: number;
  host: string;
  dataDir: string;
  keysDir: string;
  webDir: string;
  allowedHosts: string[] | null;
  trustedProxies: string[];
  setupCode: string | null;
  logLevel: z.infer<typeof LogLevel>;
  version: string;
  orsApiKey: string | null;
  /** Tests only: one address that stands in for every outside service. */
  outsideServicesUrl: string | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Bad settings: ${problems}`);
  }
  const e = parsed.data;
  const production = e.NODE_ENV === 'production';
  const list = (s: string | undefined) =>
    (s ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  const allowed = list(e.ALLOWED_HOSTS).map((h) => h.toLowerCase());
  return {
    production,
    port: e.PORT,
    host: e.HOST,
    // Development keeps everything inside the repo (git-ignored); production uses mounted volumes.
    dataDir: path.resolve(e.DATA_DIR ?? (production ? '/data' : path.join(repoRoot, '.data'))),
    keysDir: path.resolve(e.KEYS_DIR ?? (production ? '/keys' : path.join(repoRoot, '.keys'))),
    webDir: path.resolve(e.WEB_DIR ?? path.join(repoRoot, 'web/dist')),
    allowedHosts: allowed.length ? allowed : null,
    trustedProxies: list(e.TRUSTED_PROXIES),
    setupCode: e.SETUP_CODE?.trim() || null,
    logLevel: e.LOG_LEVEL,
    version: e.APP_VERSION,
    orsApiKey: e.ORS_API_KEY?.trim() || null,
    outsideServicesUrl: e.OUTSIDE_SERVICES_URL?.replace(/\/+$/, '') || null,
  };
}
