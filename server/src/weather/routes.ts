import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  WEATHER_RANGE_MAX,
  daysBetween,
  round,
  routeRequestSchema,
  weatherRangeSchema,
  type RoutePreview,
  type WeatherReport,
} from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { HttpError, badRequest, notFound, parse, tooMany } from '../http/errors';
import { requestOrigin } from '../http/origin';
import { OutsideError } from '../outside/http';
import type { Services } from '../services';
import { canSeeTrip, getTrip, type TripRow } from '../trips/repo';
import type { UserRow } from '../users/repo';

const HOUR = 60 * 60 * 1000;

function limit(s: Services, key: string, tries: number, windowMs: number, message: string) {
  if (s.limits.count(key, windowMs) >= tries) {
    throw tooMany(message, Math.ceil(s.limits.retryAfter(key, windowMs) / 1000));
  }
  s.limits.hit(key, windowMs);
}

function seeTrip(s: Services, user: UserRow, id: string): TripRow {
  const trip = getTrip(s.db, id);
  if (!trip || !canSeeTrip(s.db, user, trip, s.now()))
    throw notFound('We couldn’t find that trip.');
  return trip;
}

const unavailable = (message: string) => new HttpError(503, 'unavailable', message);

/** Simplifies a long route line for the phone: keeps at most `max` evenly spaced points. */
export function thin(points: [number, number][], max = 400): [number, number][] {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  const out: [number, number][] = [];
  for (let i = 0; i < max; i++) out.push(points[Math.round(i * step)]!);
  return out;
}

/** The map files the proxy passes on (OpenFreeMap's style, tiles, fonts and icons). */
const TILE_PATH = /^(styles|planet|natural_earth|fonts|sprites)(\/[A-Za-z0-9_.,~%+\- /]+)?$/;
const PASS_TYPES =
  /^(application\/(json|x-protobuf|vnd\.mapbox-vector-tile|octet-stream)|image\/(png|webp|jpeg))\b/;

export function registerWeatherRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/trips/:id/weather', async (req): Promise<{ weather: WeatherReport }> => {
    const { user } = requireAuth(req);
    const trip = seeTrip(s, user, (req.params as { id: string }).id);
    const q = parse(weatherRangeSchema, req.query);
    const from = q.from ?? trip.start_date;
    const to = q.to ?? (q.from ? q.from : trip.end_date);
    if (to < from) throw badRequest('Pick an end date after the start date.', 'to');
    if (daysBetween(from, to) + 1 > WEATHER_RANGE_MAX) {
      throw badRequest(`Check up to ${WEATHER_RANGE_MAX} days at a time.`, 'to');
    }
    if (trip.offramp_lat === null) {
      throw new HttpError(409, 'conflict', 'Weather shows once the trip has an off-ramp location.');
    }
    if (q.from || q.to) {
      limit(s, `weather:${user.id}`, 60, HOUR, 'That’s a lot of weather checks. Try again soon.');
    }
    return { weather: await s.weather.report(trip, from, to) };
  });

  // ---- Hiding a warning banner (it comes back if the warning is upgraded) ----

  const alertFor = (user: UserRow, id: string) => {
    const alert = s.weather.alertRow(id);
    if (!alert) throw notFound('That warning has ended.');
    seeTrip(s, user, alert.trip_id);
    return alert;
  };

  app.post('/api/alerts/:id/hide', async (req) => {
    const { user } = requireAuth(req);
    const alert = alertFor(user, (req.params as { id: string }).id);
    s.db
      .prepare(
        `INSERT INTO alert_dismissals (user_id, chain_id, level, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id, chain_id) DO UPDATE SET level = excluded.level,
           created_at = excluded.created_at`,
      )
      .run(user.id, alert.chain_id, alert.level, s.now());
    return { ok: true };
  });

  app.delete('/api/alerts/:id/hide', async (req) => {
    const { user } = requireAuth(req);
    const alert = alertFor(user, (req.params as { id: string }).id);
    s.db
      .prepare('DELETE FROM alert_dismissals WHERE user_id = ? AND chain_id = ?')
      .run(user.id, alert.chain_id);
    return { ok: true };
  });

  // ---- Route preview (OpenRouteService), from you to the off-ramp ----

  app.post('/api/trips/:id/route', async (req): Promise<{ route: RoutePreview }> => {
    const { user } = requireAuth(req);
    const trip = seeTrip(s, user, (req.params as { id: string }).id);
    if (trip.offramp_lat === null || trip.offramp_lon === null) {
      throw new HttpError(409, 'conflict', 'The trip has no off-ramp location yet.');
    }
    const key = s.config.orsApiKey;
    if (!key) {
      throw unavailable(
        'Route previews aren’t set up on this server yet. The maps buttons still work.',
      );
    }
    const from = parse(routeRequestSchema, req.body);
    limit(s, `route:${user.id}`, 30, HOUR, 'That’s a lot of route checks. Try again soon.');
    // Where you are, rounded to about half a mile, is all the routing service sees.
    const start = `${round(from.lon, 2)},${round(from.lat, 2)}`;
    const end = `${trip.offramp_lon},${trip.offramp_lat}`;
    type OrsAnswer = {
      features?: {
        geometry?: { coordinates?: [number, number][] };
        properties?: { summary?: { distance?: number; duration?: number } };
      }[];
    };
    let answer: OrsAnswer;
    try {
      answer = await s.outside.json<OrsAnswer>(
        'ors',
        `/v2/directions/driving-car?start=${start}&end=${end}`,
        { headers: { authorization: key, accept: 'application/geo+json' } },
      );
    } catch (err) {
      if (err instanceof OutsideError && (err.status === 404 || err.status === 400)) {
        throw new HttpError(
          422,
          'bad_request',
          'We couldn’t find a driving route from where you are.',
        );
      }
      throw unavailable('The route service isn’t answering. The maps buttons still work.');
    }
    const f = answer.features?.[0];
    const summary = f?.properties?.summary;
    const line = f?.geometry?.coordinates ?? [];
    if (!summary?.distance || !summary.duration || line.length < 2) {
      throw new HttpError(
        422,
        'bad_request',
        'We couldn’t find a driving route from where you are.',
      );
    }
    return {
      route: {
        miles: Math.round((summary.distance / 1609.344) * 10) / 10,
        minutes: Math.round(summary.duration / 60),
        line: thin(line.map(([lon, lat]) => [round(lon, 5), round(lat, 5)])),
      },
    };
  });

  // ---- Map tiles (OpenFreeMap), through the server so phones only talk to us ----

  const rewrite = (text: string, origin: string) => {
    const proxy = `${origin}/api/map/t`;
    return text
      .split(s.outside.realBase('tiles'))
      .join(proxy)
      .split(s.outside.base('tiles'))
      .join(proxy);
  };

  const passOn = async (reply: FastifyReply, origin: string, upstreamPath: string) => {
    let res: Response;
    try {
      res = await s.outside.request('tiles', `/${upstreamPath}`, { timeoutMs: 20_000 });
    } catch {
      throw unavailable('The map isn’t loading right now.');
    }
    const type = res.headers.get('content-type') ?? 'application/octet-stream';
    if (res.status === 204 || res.status === 404) return reply.code(res.status).send();
    if (!res.ok || !PASS_TYPES.test(type)) throw unavailable('The map isn’t loading right now.');
    reply.header('cache-control', 'private, max-age=86400');
    reply.type(type);
    if (/json/.test(type)) return reply.send(rewrite(await res.text(), origin));
    return reply.send(Buffer.from(await res.arrayBuffer()));
  };

  app.get('/api/map/style.json', async (req, reply) => {
    const { user } = requireAuth(req);
    limit(s, `map:${user.id}`, 5000, HOUR, 'The map needs a short break. Try again soon.');
    return passOn(reply, requestOrigin(req).origin, 'styles/liberty');
  });

  app.get('/api/map/t/*', async (req, reply) => {
    const { user } = requireAuth(req);
    const rest = (req.params as { '*': string })['*'];
    if (!TILE_PATH.test(rest) || rest.includes('..')) throw notFound();
    limit(s, `map:${user.id}`, 5000, HOUR, 'The map needs a short break. Try again soon.');
    const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    return passOn(reply, requestOrigin(req).origin, rest + query);
  });
}
