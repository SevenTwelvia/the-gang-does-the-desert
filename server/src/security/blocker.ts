import type { FastifyBaseLogger } from 'fastify';
import type { BlockedAddress } from '@dg/shared';
import type { DB } from '../db';
import { addressKey, isPrivateAddress } from './addresses';
import { logSecurityEvent } from './events';
import { SlidingWindow } from './limiter';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** When an address gets blocked automatically, and for how long. */
export const BLOCK_RULES = {
  /** Failed sign-ins (wrong password, recovery code, setup code or unknown username). */
  signIn: { limit: 10, windowMs: 15 * MIN, blockMs: HOUR },
  /** Requests for paths only vulnerability scanners ask for (/wp-login.php, /.env…). */
  scan: { limit: 3, windowMs: HOUR, blockMs: DAY },
  /** Bad invite links (someone guessing). */
  invite: { limit: 20, windowMs: HOUR, blockMs: HOUR },
  /** Unknown API routes. */
  notFound: { limit: 60, windowMs: 10 * MIN, blockMs: HOUR },
  /** Repeat offenders within a week are blocked for a day. */
  repeatBlockMs: DAY,
  repeatWindowMs: 7 * DAY,
} as const;

type Rule = 'signIn' | 'scan' | 'invite' | 'notFound';

const SCANNER_PATH =
  /(\.(php\d?|aspx?|jsp|cgi|env|git|svn|hg|htaccess|htpasswd|ds_store|bak|old|orig|sql|ini|cfg|swp)(\/|$|\?))|^\/(wp-|wordpress|xmlrpc|phpmyadmin|pma|myadmin|cgi-bin|boaform|actuator|vendor\/|hnap1|owa\/|ecp\/|autodiscover|solr|jenkins|manager\/html|druid|_ignition|telescope|server-status|\.aws|\.ssh|\.vscode|\.idea|config\.json|admin\/config)/i;

export function isScannerPath(url: string): boolean {
  const path = url.split('?')[0] ?? '';
  if (path.startsWith('/.well-known/')) return false; // legitimate (security.txt, app links)
  return SCANNER_PATH.test(path);
}

export class Blocker {
  private readonly windows: SlidingWindow;
  private readonly cache = new Map<string, { expiresAt: number; reason: string }>();

  constructor(
    private readonly db: DB,
    private readonly log: FastifyBaseLogger,
    private readonly now: () => number = Date.now,
  ) {
    this.windows = new SlidingWindow(now);
    for (const row of db
      .prepare('SELECT address, reason, expires_at FROM blocked_addresses WHERE expires_at > ?')
      .all(now()) as { address: string; reason: string; expires_at: number }[]) {
      this.cache.set(row.address, { expiresAt: row.expires_at, reason: row.reason });
    }
  }

  isBlocked(ip: string): boolean {
    const key = addressKey(ip);
    const entry = this.cache.get(key);
    if (!entry) return false;
    // Double-check the database, so an unblock from the command line takes effect at once.
    const row = this.db
      .prepare('SELECT expires_at FROM blocked_addresses WHERE address = ?')
      .get(key) as { expires_at: number } | undefined;
    if (!row || row.expires_at <= this.now()) {
      this.cache.delete(key);
      return false;
    }
    return true;
  }

  /** Counts an offence; blocks the address once its rule's limit is reached. */
  strike(rule: Rule, ip: string, detail?: string): void {
    const r = BLOCK_RULES[rule];
    const key = addressKey(ip);
    const n = this.windows.hit(`${rule}:${key}`, r.windowMs);
    if (n >= r.limit) {
      this.windows.clear(`${rule}:${key}`);
      this.block(ip, reasonFor(rule), r.blockMs, detail);
    }
  }

  /** Blocks an address. Returns false for addresses we never block (local and private). */
  block(ip: string, reason: string, durationMs: number, detail?: string): boolean {
    const key = addressKey(ip);
    if (isPrivateAddress(ip)) {
      this.log.warn({ address: key, reason }, 'Not blocking a local or private address');
      return false;
    }
    const t = this.now();
    const prev = this.db
      .prepare('SELECT blocked_at, strikes FROM blocked_addresses WHERE address = ?')
      .get(key) as { blocked_at: number; strikes: number } | undefined;
    const repeat = prev && prev.blocked_at > t - BLOCK_RULES.repeatWindowMs;
    const strikes = repeat ? prev.strikes + 1 : 1;
    const ms = repeat ? Math.max(durationMs, BLOCK_RULES.repeatBlockMs) : durationMs;
    const expiresAt = t + ms;
    this.db
      .prepare(
        `INSERT INTO blocked_addresses (address, reason, blocked_at, expires_at, strikes)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(address) DO UPDATE SET reason = excluded.reason, blocked_at = excluded.blocked_at,
           expires_at = excluded.expires_at, strikes = excluded.strikes`,
      )
      .run(key, reason, t, expiresAt, strikes);
    this.cache.set(key, { expiresAt, reason });
    logSecurityEvent(
      this.db,
      { type: 'address_blocked', address: key, data: { reason, detail, strikes } },
      t,
    );
    this.log.warn(
      { address: key, reason, until: new Date(expiresAt).toISOString() },
      'Blocked an address',
    );
    return true;
  }

  unblock(address: string, actorId: string | null): boolean {
    const result = this.db
      .prepare('UPDATE blocked_addresses SET expires_at = ? WHERE address = ? AND expires_at > ?')
      .run(this.now(), address, this.now());
    this.cache.delete(address);
    if (result.changes) logSecurityEvent(this.db, { type: 'address_unblocked', address, actorId });
    return result.changes > 0;
  }

  list(): BlockedAddress[] {
    return (
      this.db
        .prepare(
          `SELECT address, reason, blocked_at, expires_at, strikes FROM blocked_addresses
           WHERE expires_at > ? ORDER BY blocked_at DESC LIMIT 100`,
        )
        .all(this.now()) as {
        address: string;
        reason: string;
        blocked_at: number;
        expires_at: number;
        strikes: number;
      }[]
    ).map((r) => ({
      address: r.address,
      reason: r.reason,
      blockedAt: r.blocked_at,
      expiresAt: r.expires_at,
      strikes: r.strikes,
    }));
  }

  blockedSince(since: number): number {
    const row = this.db
      .prepare(
        "SELECT count(*) AS n FROM security_events WHERE type = 'address_blocked' AND created_at >= ?",
      )
      .get(since) as { n: number };
    return row.n;
  }

  sweep(): void {
    this.windows.sweep(BLOCK_RULES.repeatWindowMs);
  }
}

function reasonFor(rule: Rule): string {
  switch (rule) {
    case 'signIn':
      return 'Repeated failed sign-ins';
    case 'scan':
      return 'Scanning for weak spots';
    case 'invite':
      return 'Guessing invite links';
    case 'notFound':
      return 'Probing unknown pages';
  }
}
