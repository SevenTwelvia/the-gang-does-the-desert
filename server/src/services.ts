import type { FastifyBaseLogger } from 'fastify';
import { RECENT_AUTH_MINUTES } from '@dg/shared';
import type { Config } from './config';
import type { DB } from './db';
import { deriveKeys, type DerivedKeys } from './keys';
import { LiveHub } from './live/hub';
import { Notifier } from './notifications/notifier';
import { Blocker } from './security/blocker';
import { SlidingWindow } from './security/limiter';
import { SetupGate } from './auth/setup';

/** Everything the routes share. Built once at startup (and per test). */
export interface Services {
  config: Config;
  db: DB;
  keys: DerivedKeys;
  /** Only for the owner's recovery sheet. Never log it. */
  masterKey: Buffer;
  blocker: Blocker;
  /** Per-username and per-feature rate limits. */
  limits: SlidingWindow;
  setup: SetupGate;
  hub: LiveHub;
  notifier: Notifier;
  recentAuthMs: number;
  now: () => number;
}

export function createServices(args: {
  config: Config;
  db: DB;
  masterKey: Buffer;
  log: FastifyBaseLogger;
  printSetupCode: (code: string, fromEnv: boolean) => void;
  now?: () => number;
}): Services {
  const now = args.now ?? Date.now;
  const hub = new LiveHub();
  return {
    config: args.config,
    db: args.db,
    keys: deriveKeys(args.masterKey),
    masterKey: args.masterKey,
    blocker: new Blocker(args.db, args.log, now),
    limits: new SlidingWindow(now),
    setup: new SetupGate(args.db, args.config.setupCode, args.printSetupCode),
    hub,
    notifier: new Notifier(args.db, hub, now),
    recentAuthMs: RECENT_AUTH_MINUTES * 60_000,
    now,
  };
}
