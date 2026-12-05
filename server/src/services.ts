import type { FastifyBaseLogger } from 'fastify';
import { RECENT_AUTH_MINUTES } from '@dg/shared';
import type { Config } from './config';
import type { DB } from './db';
import { deriveKeys, type DerivedKeys } from './keys';
import { LiveHub } from './live/hub';
import { Notifier } from './notifications/notifier';
import { WebPush, loadVapidKeys, type PushTransport } from './notifications/push';
import { Blocker } from './security/blocker';
import { SlidingWindow } from './security/limiter';
import { SetupGate } from './auth/setup';
import { FileStore } from './files/store';
import { JobRunner } from './jobs/runner';
import { Outside, type FetchFn } from './outside/http';
import { registerPreviews } from './chat/previews';
import { WeatherService } from './weather/service';

/**
 * Hooks the chat calls for work done elsewhere (link previews, filled in by the preview
 * fetcher). Each is called after the change is saved and must not throw; the default does
 * nothing, so the chat works without them.
 */
export interface ChatHooks {
  /**
   * A message was saved with this link (its first one) and `link_previews` has a 'pending' row
   * for it, or a preview older than a week. Fetch it, update the row, then call
   * `linkPreviewChanged(s, url)` from chat/repo.ts so the messages showing it update.
   */
  onPreviewNeeded(url: string): void;
}

/** Everything the routes share. Built once at startup (and per test). */
export interface Services {
  config: Config;
  db: DB;
  /** For work outside requests (jobs, link previews, media conversion). */
  log: FastifyBaseLogger;
  keys: DerivedKeys;
  /** Only for the owner's recovery sheet. Never log it. */
  masterKey: Buffer;
  blocker: Blocker;
  /** Per-username and per-feature rate limits. */
  limits: SlidingWindow;
  setup: SetupGate;
  hub: LiveHub;
  notifier: Notifier;
  push: WebPush;
  files: FileStore;
  /** Every request to an outside service goes through here. */
  outside: Outside;
  weather: WeatherService;
  jobs: JobRunner;
  chat: ChatHooks;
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
  pushTransport?: PushTransport;
  fetch?: FetchFn;
}): Services {
  const now = args.now ?? Date.now;
  const hub = new LiveHub();
  const push = new WebPush(args.db, loadVapidKeys(args.db), args.log, now, args.pushTransport);
  const keys = deriveKeys(args.masterKey);
  const notifier = new Notifier(args.db, hub, push, now);
  const outside = new Outside(args.config, args.log, args.fetch);
  const s: Services = {
    config: args.config,
    db: args.db,
    log: args.log,
    keys,
    masterKey: args.masterKey,
    blocker: new Blocker(args.db, args.log, now),
    limits: new SlidingWindow(now),
    setup: new SetupGate(args.db, args.config.setupCode, args.printSetupCode),
    hub,
    notifier,
    push,
    files: new FileStore(args.db, args.config.dataDir, keys.files),
    outside,
    weather: new WeatherService(args.db, outside, notifier, args.log, now),
    jobs: new JobRunner(args.db, args.log, now),
    chat: { onPreviewNeeded: () => undefined },
    recentAuthMs: RECENT_AUTH_MINUTES * 60_000,
    now,
  };
  // Link previews are fetched in the background just after a message is saved.
  registerPreviews(s);
  return s;
}
