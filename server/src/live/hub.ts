import type { WebSocket } from 'ws';

/** Events the server pushes over the live channel. */
export type LiveEvent =
  | { type: 'hello'; userId: string; serverTime: number; online: string[] }
  | { type: 'presence'; userId: string; online: boolean }
  | { type: 'notification'; id: string }
  | { type: 'signed-out' }
  | { type: 'me-changed' }
  | { type: 'people-changed' }
  /** A trip, its RSVPs or its weather warnings changed: Home and trip screens refetch. */
  | { type: 'trips-changed' }
  /**
   * Pools, pledges, payments or the money history of a trip changed. Only people still in the
   * group who can see that trip get it (guests don't learn of other trips).
   */
  | { type: 'money-changed'; tripId: string }
  /**
   * A chat message changed (new, edited, reacted to…): the app catches up with
   * GET /api/chat/changes?since=. Only people who can see the message get it.
   */
  | { type: 'chat'; rev: number }
  /** Someone is typing in the chat (threadId null) or in a thread. */
  | { type: 'typing'; userId: string; nickname: string; threadId: string | null }
  /** Someone's read point moved ("Seen by"). */
  | { type: 'chat-read'; userId: string; seq: number }
  /** Custom emoji, stickers or house GIFs were added or removed: pickers and messages reload them. */
  | { type: 'chat-assets' }
  /**
   * A trip's Media changed (an item added, ready, edited, hidden, deleted or restored; a
   * favorite, comment, tag, reaction or take-down): Media screens, the badge and Home refetch.
   * Only people who can see that trip get it.
   */
  | { type: 'media-changed'; tripId: string }
  /**
   * A trip's Desert Olympics changed (categories, suggestions, nominees, evidence, the close
   * time, turnout, the viewer's own votes) or the ceremony moved a step: Prizes screens, the
   * badge, Home and the ceremony refetch. Only people who can see that trip get it. Never
   * carries results: what a viewer may see comes from the API.
   */
  | { type: 'prizes-changed'; tripId: string };

/** One open app. `viewing` is set while the chat (or a thread) is on its screen. */
export interface LiveConnection {
  ws: WebSocket;
  sessionId: string;
  viewing: boolean;
}

/** Keeps each signed-in person's open live connections (phones, laptops, the TV). */
export class LiveHub {
  private readonly sockets = new Map<string, Set<LiveConnection>>();
  private closed = false;

  add(
    userId: string,
    sessionId: string,
    ws: WebSocket,
    onOffline?: () => void,
  ): { conn: LiveConnection; becameOnline: boolean } {
    let set = this.sockets.get(userId);
    const becameOnline = !set || set.size === 0;
    if (!set) this.sockets.set(userId, (set = new Set()));
    const entry: LiveConnection = { ws, sessionId, viewing: false };
    set.add(entry);
    ws.on('close', () => {
      set.delete(entry);
      if (!set.size) {
        this.sockets.delete(userId);
        if (!this.closed) onOffline?.();
      }
    });
    return { conn: entry, becameOnline };
  }

  send(userId: string, event: LiveEvent): void {
    const data = JSON.stringify(event);
    for (const { ws } of this.sockets.get(userId) ?? [])
      if (ws.readyState === ws.OPEN) ws.send(data);
  }

  broadcast(event: LiveEvent): void {
    const data = JSON.stringify(event);
    for (const set of this.sockets.values())
      for (const { ws } of set) if (ws.readyState === ws.OPEN) ws.send(data);
  }

  /** Sends to the open connections of the people `allow` lets through (asked once per person). */
  sendWhere(allow: (userId: string) => boolean, event: LiveEvent): void {
    const data = JSON.stringify(event);
    for (const [userId, set] of this.sockets) {
      if (!allow(userId)) continue;
      for (const { ws } of set) if (ws.readyState === ws.OPEN) ws.send(data);
    }
  }

  /** People with at least one open app. */
  connectedUsers(): string[] {
    const out: string[] = [];
    for (const [userId, set] of this.sockets) {
      for (const { ws } of set) {
        if (ws.readyState === ws.OPEN) {
          out.push(userId);
          break;
        }
      }
    }
    return out;
  }

  /** Whether this person has at least one open app right now. */
  isOnline(userId: string): boolean {
    for (const { ws } of this.sockets.get(userId) ?? []) {
      if (ws.readyState === ws.OPEN) return true;
    }
    return false;
  }

  /** Whether the chat is on one of this person's screens now (so a chat push isn't needed). */
  isViewing(userId: string): boolean {
    for (const c of this.sockets.get(userId) ?? []) {
      if (c.viewing && c.ws.readyState === c.ws.OPEN) return true;
    }
    return false;
  }

  /** Tells and disconnects a person's connections, e.g. when their access ends. */
  signOut(userId: string, sessionId?: string): void {
    for (const entry of [...(this.sockets.get(userId) ?? [])]) {
      if (sessionId && entry.sessionId !== sessionId) continue;
      if (entry.ws.readyState === entry.ws.OPEN)
        entry.ws.send(JSON.stringify({ type: 'signed-out' }));
      entry.ws.close(4001, 'signed out');
    }
  }

  connectionCount(): number {
    let n = 0;
    for (const set of this.sockets.values()) n += set.size;
    return n;
  }

  closeAll(): void {
    this.closed = true;
    const all = [...this.sockets.values()];
    this.sockets.clear();
    for (const set of all) for (const { ws } of set) ws.close(1001, 'server stopping');
  }
}
