import type { AppNotification, NotifyCategory } from '@dg/shared';
import type { DB } from '../db';
import type { LiveHub } from '../live/hub';
import { newId } from '../util/crypto';
import type { PushMessage, WebPush } from './push';

export type NotificationType = AppNotification['type'];

/**
 * In-app alerts: stored, sent live to open apps, and pushed to phones that have notifications
 * on. Friends without push still see them in the app (requirements §4).
 */
export class Notifier {
  constructor(
    private readonly db: DB,
    private readonly hub: LiveHub,
    private readonly push: Pick<WebPush, 'sendToUser'> | null,
    private readonly now: () => number = Date.now,
  ) {}

  notify(
    userId: string,
    type: NotificationType,
    data: Record<string, unknown>,
    push?: PushMessage,
    opts: { category?: NotifyCategory } = {},
  ): string {
    const id = newId();
    this.db
      .prepare(
        'INSERT INTO notifications (id, user_id, type, data, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, userId, type, JSON.stringify(data), this.now());
    this.hub.send(userId, { type: 'notification', id });
    if (push && this.push) void this.push.sendToUser(userId, push, opts).catch(() => undefined);
    return id;
  }

  /** The newest alerts (50 unless told), of every type or only the types given. */
  list(
    userId: string,
    opts: { limit?: number; types?: readonly NotificationType[] } = {},
  ): AppNotification[] {
    const types = opts.types ?? [];
    const rows = this.db
      .prepare(
        `SELECT id, type, data, created_at, read_at FROM notifications WHERE user_id = ?${
          types.length ? ` AND type IN (${types.map(() => '?').join(', ')})` : ''
        } ORDER BY created_at DESC LIMIT ?`,
      )
      .all(userId, ...types, opts.limit ?? 50) as {
      id: string;
      type: NotificationType;
      data: string;
      created_at: number;
      read_at: number | null;
    }[];
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      createdAt: r.created_at,
      readAt: r.read_at,
      data: JSON.parse(r.data) as Record<string, unknown>,
    }));
  }

  /**
   * Marks someone's unread alerts of these types about one payment read: once it's dealt with
   * (cancelled), its reminders shouldn't keep asking.
   */
  markReadAbout(userId: string, types: readonly NotificationType[], paymentId: string): void {
    if (!types.length) return;
    this.db
      .prepare(
        `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL
         AND type IN (${types.map(() => '?').join(', ')}) AND json_extract(data, '$.paymentId') = ?`,
      )
      .run(this.now(), userId, ...types, paymentId);
  }

  /** Marks these alerts read, or all of them (of these types, if given). */
  markRead(userId: string, ids?: string[], types: readonly NotificationType[] = []): void {
    const t = this.now();
    if (!ids) {
      this.db
        .prepare(
          `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL${
            types.length ? ` AND type IN (${types.map(() => '?').join(', ')})` : ''
          }`,
        )
        .run(t, userId, ...types);
      return;
    }
    const stmt = this.db.prepare(
      'UPDATE notifications SET read_at = ? WHERE user_id = ? AND id = ? AND read_at IS NULL',
    );
    for (const id of ids) stmt.run(t, userId, id);
  }
}
