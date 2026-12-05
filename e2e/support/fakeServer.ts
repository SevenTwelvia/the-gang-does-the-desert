import http from 'node:http';
import type net from 'node:net';
import { FakeServices } from '../../server/test/fakeServices';

export interface FakeServer {
  /** What the app's OUTSIDE_SERVICES_URL points at. */
  url: string;
  services: FakeServices;
  stop(): Promise<void>;
}

/**
 * Serves the made-up weather, warnings, routes, map tiles, link preview pages and GIPHY
 * (server/test/fakeServices.ts) over HTTP, so the browser tests never reach Open-Meteo, the NWS,
 * OpenRouteService, OpenFreeMap, linked sites or GIPHY.
 */
export async function startFakeServices(): Promise<FakeServer> {
  const services = new FakeServices();
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization ?? null;
    const r = services.handle(req.url ?? '/', auth);
    res.writeHead(r.status, { 'content-type': r.type, ...r.headers });
    res.end(r.status === 204 ? undefined : r.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  // GIPHY's picture addresses point back here.
  services.origin = `http://127.0.0.1:${port}`;
  return {
    url: services.origin,
    services,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
