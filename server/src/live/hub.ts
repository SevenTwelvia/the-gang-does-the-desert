import type { WebSocket } from 'ws';

/** Events the server pushes over the live channel. Chat, typing, ceremony etc. arrive later. */
export type LiveEvent =
  | { type: 'hello'; userId: string; serverTime: number }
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
  | { type: 'money-changed'; tripId: string };

/** Keeps each signed-in person's open live connections (phones, laptops, the TV). */
export class LiveHub {
  private readonly sockets = new Map<string, Set<{ ws: WebSocket; sessionId: string }>>();

  add(userId: string, sessionId: string, ws: WebSocket): void {
    let set = this.sockets.get(userId);
    if (!set) this.sockets.set(userId, (set = new Set()));
    const entry = { ws, sessionId };
    set.add(entry);
    ws.on('close', () => {
      set.delete(entry);
      if (!set.size) this.sockets.delete(userId);
    });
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
    for (const set of this.sockets.values())
      for (const { ws } of set) ws.close(1001, 'server stopping');
    this.sockets.clear();
  }
}
