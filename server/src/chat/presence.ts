import type { Services } from '../services';
import type { UserRow } from '../users/repo';
import { activeViewers, canPost, openGuestWindows, viewerFor, type Viewer } from './access';

/**
 * Who is currently online (at least one open live connection) that `v` may see in the chat.
 * Active members see connected members and connected guests with an open chat window.
 * Guests with an open window see connected members and themselves (never other guests).
 * Guests outside every window see nobody's live presence.
 */
export function visibleOnlineIds(s: Services, v: Viewer): string[] {
  if (!canPost(v)) return [];
  const connected = new Set(s.hub.connectedUsers());
  if (!connected.size) return [];

  const members = s.db
    .prepare("SELECT id FROM users WHERE status = 'active' AND kind = 'member'")
    .all() as { id: string }[];
  const out = new Set<string>();
  for (const { id } of members) {
    if (connected.has(id)) out.add(id);
  }
  if (v.member) {
    for (const w of openGuestWindows(s)) {
      if (connected.has(w.person.id)) out.add(w.person.id);
    }
  } else if (connected.has(v.user.id)) {
    out.add(v.user.id);
  }
  return [...out];
}

/**
 * Tells other connected people who may see `userId` in the chat that they came online or went
 * offline. Never echoes back to `userId` (their own `hello` already carries the full online list).
 */
export function announcePresence(
  s: Services,
  userId: string,
  online: boolean,
  opts: { forceGuestOffline?: boolean } = {},
): void {
  if (!s.db.open) return;
  const user = s.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
  const now = s.now();

  if (online) {
    if (!user || user.status !== 'active') return;
    if (user.kind === 'guest') {
      if (!canPost(viewerFor(s.db, user, now))) return;
      const members = new Set(
        activeViewers(s)
          .filter((x) => x.member && x.user.id !== userId)
          .map((x) => x.user.id),
      );
      s.hub.sendWhere((id) => members.has(id), { type: 'presence', userId, online: true });
      return;
    }
    const others = new Set(
      activeViewers(s)
        .filter((x) => x.user.id !== userId && canPost(x))
        .map((x) => x.user.id),
    );
    s.hub.sendWhere((id) => others.has(id), { type: 'presence', userId, online: true });
    return;
  }

  if (user?.kind === 'guest') {
    if (!opts.forceGuestOffline && !canPost(viewerFor(s.db, user, now))) return;
    const members = new Set(
      activeViewers(s)
        .filter((x) => x.member && x.user.id !== userId)
        .map((x) => x.user.id),
    );
    s.hub.sendWhere((id) => members.has(id), { type: 'presence', userId, online: false });
    return;
  }

  const others = new Set(
    activeViewers(s)
      .filter((x) => x.user.id !== userId && canPost(x))
      .map((x) => x.user.id),
  );
  s.hub.sendWhere((id) => others.has(id), { type: 'presence', userId, online: false });
}
