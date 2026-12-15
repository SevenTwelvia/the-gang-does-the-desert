import type { Services } from '../services';
import type { UserRow } from '../users/repo';
import { activeViewers, type Viewer } from './access';

/**
 * Who is currently online (at least one open live connection) in the chat.
 * Active members see all connected active members.
 */
export function visibleOnlineIds(s: Services, v: Viewer): string[] {
  if (v.user.status !== 'active') return [];
  const connected = new Set(s.hub.connectedUsers());
  if (!connected.size) return [];
  const members = s.db.prepare("SELECT id FROM users WHERE status = 'active'").all() as {
    id: string;
  }[];
  return members.map((m) => m.id).filter((id) => connected.has(id));
}

/**
 * Tells other connected active members that `userId` came online or went offline.
 * Never echoes back to `userId` (their own `hello` already carries the full online list).
 */
export function announcePresence(s: Services, userId: string, online: boolean): void {
  if (!s.db.open) return;
  if (online) {
    const user = s.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
      UserRow | undefined;
    if (!user || user.status !== 'active') return;
  }
  const others = new Set(
    activeViewers(s)
      .filter((x) => x.user.id !== userId)
      .map((x) => x.user.id),
  );
  s.hub.sendWhere((id) => others.has(id), { type: 'presence', userId, online });
}
