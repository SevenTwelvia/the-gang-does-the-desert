import type { FastifyInstance, FastifyReply } from 'fastify';
import { WEATHER_RANGE_MAX, daysBetween, weatherRangeSchema, type WeatherReport } from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { HttpError, badRequest, notFound, parse, tooMany } from '../http/errors';
import { requestOrigin } from '../http/origin';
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
