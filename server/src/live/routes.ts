import type { FastifyInstance } from 'fastify';
import { viewerFor } from '../chat/access';
import { announcePresence, visibleOnlineIds } from '../chat/presence';
import { onClientMessage, parseClientMessage } from '../chat/typing';
import { requestOrigin } from '../http/origin';
import type { Services } from '../services';

const PING_MS = 25_000;

/**
 * The live channel (one WebSocket per open app): changes go out, and the chat's typing and
 * "on screen" signals come in. The ceremony builds on this later. Behind Nginx Proxy Manager,
 * "Websockets Support" must be switched on.
 */
export function registerLiveRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/live', { websocket: true }, (socket, req) => {
    // Browsers always send Origin on WebSocket handshakes; refuse other sites' pages.
    const auth = req.auth;
    if (req.headers.origin !== requestOrigin(req).origin || !auth) {
      socket.close(4003, 'forbidden');
      return;
    }
    const { conn, becameOnline } = s.hub.add(auth.user.id, auth.session.id, socket, () => {
      announcePresence(s, auth.user.id, false);
    });
    const now = s.now();
    const online = visibleOnlineIds(s, viewerFor(s.db, auth.user, now));
    socket.send(JSON.stringify({ type: 'hello', userId: auth.user.id, serverTime: now, online }));
    if (becameOnline) announcePresence(s, auth.user.id, true);
    let alive = true;
    socket.on('pong', () => (alive = true));
    const timer = setInterval(() => {
      if (!alive) {
        socket.terminate();
        return;
      }
      alive = false;
      socket.ping();
    }, PING_MS);
    socket.on('close', () => clearInterval(timer));
    // The app sends "typing" and "viewing" (LiveClientMessage); anything else is ignored.
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) return;
      const m = parseClientMessage(data.toString());
      if (!m) return;
      try {
        onClientMessage(s, auth.user.id, conn, m);
      } catch (err) {
        req.log.warn({ err: (err as Error).message }, 'Live message failed');
      }
    });
  });
}
