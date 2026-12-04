import type { FastifyInstance } from 'fastify';
import { requestOrigin } from '../http/origin';
import type { Services } from '../services';

const PING_MS = 25_000;

/**
 * The live channel (one WebSocket per open app). Chat, typing, the ceremony and live location
 * build on this later. Behind Nginx Proxy Manager, "Websockets Support" must be switched on.
 */
export function registerLiveRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/live', { websocket: true }, (socket, req) => {
    // Browsers always send Origin on WebSocket handshakes; refuse other sites' pages.
    const auth = req.auth;
    if (req.headers.origin !== requestOrigin(req).origin || !auth) {
      socket.close(4003, 'forbidden');
      return;
    }
    s.hub.add(auth.user.id, auth.session.id, socket);
    socket.send(JSON.stringify({ type: 'hello', userId: auth.user.id, serverTime: s.now() }));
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
    // The app doesn't send anything yet; ignore stray messages.
    socket.on('message', () => undefined);
  });
}
