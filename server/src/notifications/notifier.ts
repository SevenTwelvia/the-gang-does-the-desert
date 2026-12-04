import type { AppNotification } from '@dg/shared';
import type { DB } from '../db';
import type { LiveHub } from '../live/hub';
import { newId } from '../util/crypto';

export type NotificationType = AppNotification['type'];

/** Something that can deliver a push to a person's devices (Web Push; added separately). */
export interface PushSender {
  sendToUser(
    userId: string,
    payload: { title: string; body: string; url?: string; tag?: string },
  ): Promise<void>;
}

/**
 * In-app alerts: stored, sent live to open apps, and pushed to phones when push is on.
 * Friends without push still see them in the app (requirements §4).
 */
export class Notifier {
  push: PushSender | null = null;

  constructor(
    private readonly db: DB,
    private readonly hub: LiveHub,
    private readonly now: () => number = Date.now,
  ) {}

  notify(
    userId: string,
    type: NotificationType,
    data: Record<string, unknown>,
    push?: { title: string; body: string; url?: string; tag?: string },
  ): string {
    const id = newId();
    this.db
      .prepare(
        'INSERT INTO notifications (id, user_id, type, data, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, userId, type, JSON.stringify(data), this.now());
    this.hub.send(userId, { type: 'notification', id });
    if (push && this.push) void this.push.sendToUser(userId, push).catch(() => undefined);
    return id;
  }

  list(userId: string, limit = 50): AppNotification[] {
    const rows = this.db
      .prepare(
        'SELECT id, type, data, created_at, read_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
      )
      .all(userId, limit) as {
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

  markRead(userId: string, ids?: string[]): void {
    const t = this.now();
    if (!ids) {
      this.db
        .prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
        .run(t, userId);
      return;
    }
    const stmt = this.db.prepare(
      'UPDATE notifications SET read_at = ? WHERE user_id = ? AND id = ? AND read_at IS NULL',
    );
    for (const id of ids) stmt.run(t, userId, id);
  }
}
