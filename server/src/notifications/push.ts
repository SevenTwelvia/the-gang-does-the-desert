import type { FastifyBaseLogger } from 'fastify';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import type { LockScreenPreview, NotifyCategory } from '@dg/shared';
import type { DB } from '../db';
import { getUser, notifyPrefs } from '../users/repo';

/** What a push shows: a title, a line of text and the screen it opens. */
export interface PushMessage {
  title: string;
  body: string;
  url?: string;
  /** Pushes with the same tag replace each other on the lock screen. */
  tag?: string;
  /** Chat messages say "New message" when previews show names only. */
  kind?: 'message' | 'alert';
  /**
   * Who or what it's from ("Dustin", "Money"): all the lock screen shows, with "New
   * notification", when previews show names only. Without it the title shows. Not sent itself.
   */
  name?: string;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

interface StoredSubscription {
  id: string;
  user_id: string;
  session_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  origin: string;
  failures: number;
}

/** Sends one encrypted push. Swapped out in tests. */
export type PushTransport = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: {
    vapidDetails: { subject: string; publicKey: string; privateKey: string };
    TTL: number;
    urgency: 'very-low' | 'low' | 'normal' | 'high';
  },
) => Promise<{ statusCode: number }>;

const defaultTransport: PushTransport = (subscription, payload, options) =>
  sendNotification(subscription, payload, options);

/**
 * The push services phones and browsers use (Google for Chrome, Android and Edge on Android,
 * Apple for Safari and iPhone, Mozilla for Firefox, Microsoft for Edge on Windows). Only
 * these are accepted, so a subscription can't make the server call anything else.
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^web\.push\.apple\.com$/,
  /\.push\.apple\.com$/,
  /\.push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/,
];

export function isPushEndpointAllowed(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && !url.port && PUSH_HOSTS.some((h) => h.test(url.hostname));
}

/** The VAPID keys identify this server to push services. Made once, kept in the database. */
export function loadVapidKeys(db: DB): VapidKeys {
  const row = db.prepare("SELECT value FROM app_state WHERE key = 'vapid_keys'").get() as
    { value: string } | undefined;
  if (row) return JSON.parse(row.value) as VapidKeys;
  const keys = generateVAPIDKeys();
  db.prepare("INSERT INTO app_state (key, value) VALUES ('vapid_keys', ?)").run(
    JSON.stringify({ publicKey: keys.publicKey, privateKey: keys.privateKey }),
  );
  return { publicKey: keys.publicKey, privateKey: keys.privateKey };
}

/**
 * Each person picks what the lock screen shows: name and text, name only, or nothing. With
 * names only, a chat message keeps its title (who wrote it); an alert shows who or what it's from
 * (its `name`), since titles like "Dustin didn't get your $30" say too much.
 */
export function applyPreview(m: PushMessage, preview: LockScreenPreview): PushMessage {
  const { name, ...msg } = m;
  if (preview === 'full') return msg;
  if (preview === 'name') {
    if (msg.kind === 'message') return { ...msg, body: 'New message' };
    return { ...msg, title: name ?? msg.title, body: 'New notification' };
  }
  return { ...msg, title: 'Desert Gang', body: 'New notification' };
}

/** Push services want an https: address (or mailto:) to reach the sender. */
function vapidSubject(origin: string): string {
  return origin.startsWith('https://') ? origin : 'https://desert-gang.invalid';
}

const GIVE_UP_AFTER_FAILURES = 20;

/** Web Push: encrypted, so Apple and Google only carry it and can't read it. */
export class WebPush {
  constructor(
    private readonly db: DB,
    readonly keys: VapidKeys,
    private readonly log: FastifyBaseLogger,
    private readonly now: () => number = Date.now,
    private readonly transport: PushTransport = defaultTransport,
  ) {}

  /** Sends to every device of a person, unless they muted this type. Returns how many got it. */
  async sendToUser(
    userId: string,
    message: PushMessage,
    opts: { category?: NotifyCategory } = {},
  ): Promise<number> {
    const user = getUser(this.db, userId);
    if (!user || user.status !== 'active') return 0;
    if (opts.category && !notifyPrefs(user)[opts.category]) return 0;
    const subs = this.db
      .prepare('SELECT * FROM push_subscriptions WHERE user_id = ?')
      .all(userId) as StoredSubscription[];
    return this.sendAll(subs, applyPreview(message, user.lock_screen_preview));
  }

  /** Sends to the devices of one sign-in (the "Send a test" button). */
  async sendToSession(sessionId: string, message: PushMessage): Promise<number> {
    const subs = this.db
      .prepare('SELECT * FROM push_subscriptions WHERE session_id = ?')
      .all(sessionId) as StoredSubscription[];
    const user = subs[0] ? getUser(this.db, subs[0].user_id) : undefined;
    if (!user) return 0;
    return this.sendAll(subs, applyPreview(message, user.lock_screen_preview));
  }

  private async sendAll(subs: StoredSubscription[], message: PushMessage): Promise<number> {
    const results = await Promise.all(subs.map((sub) => this.send(sub, message)));
    return results.filter(Boolean).length;
  }

  private async send(sub: StoredSubscription, message: PushMessage): Promise<boolean> {
    try {
      await this.transport(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(message),
        {
          vapidDetails: {
            subject: vapidSubject(sub.origin),
            publicKey: this.keys.publicKey,
            privateKey: this.keys.privateKey,
          },
          TTL: 24 * 60 * 60,
          urgency: 'high',
        },
      );
      this.db
        .prepare('UPDATE push_subscriptions SET last_sent_at = ?, failures = 0 WHERE id = ?')
        .run(this.now(), sub.id);
      return true;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      // 404/410: the browser dropped the subscription (app removed, notifications turned off).
      if (status === 404 || status === 410 || sub.failures + 1 >= GIVE_UP_AFTER_FAILURES) {
        this.db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
      } else {
        this.db
          .prepare('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?')
          .run(sub.id);
      }
      this.log.warn(
        { status, host: new URL(sub.endpoint).hostname, err: (err as Error).message },
        'Push failed',
      );
      return false;
    }
  }
}
