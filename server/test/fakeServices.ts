/**
 * Stand-ins for every outside service (Open-Meteo, the National Weather Service,
 * OpenRouteService, OpenFreeMap, the pages behind link previews and GIPHY), so no test ever
 * calls the real ones. Server tests use
 * `fetch`; the browser tests serve `handle` over HTTP and point OUTSIDE_SERVICES_URL at it.
 *
 * The weather is made up but steady: each date always gets the same numbers, and camp is in
 * California's time zone. Self-contained (no workspace imports), so the browser tests can load it.
 */

export const FAKE_TIME_ZONE = 'America/Los_Angeles';

/** A day's made-up weather. Every 4th day (by date) is windy; every 5th has a little rain. */
export function fakeDay(date: string) {
  const n = Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
  const high = 60 + (n % 9);
  const windy = n % 4 === 0;
  const rainy = n % 5 === 0;
  return {
    code: rainy ? 61 : [0, 1, 2, 0][n % 4]!,
    high,
    low: high - 27,
    feels: high - 2,
    wind: windy ? 18 : 6 + (n % 3),
    gust: windy ? 34 : 12 + (n % 5),
    rainChance: rainy ? 40 : 5,
    rain: rainy ? 0.02 : 0,
    uv: 4,
    aqi: windy ? 88 : 30,
    dust: windy ? 140 : 8,
  };
}

export interface FakeResponse {
  status: number;
  type: string;
  body: string | Uint8Array<ArrayBuffer>;
  /** Extra headers (GIPHY's answers allow any page to read them, as GIPHY's do). */
  headers?: Record<string, string>;
}

/** A tiny real GIF (1×1), for GIPHY's pictures. */
export const FAKE_GIF = Uint8Array.from(
  atob('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='),
  (c) => c.charCodeAt(0),
);
/** A tiny real MP4 (16×12, H.264, one second), for GIPHY's "MP4" GIFs. */
export const FAKE_MP4 = Uint8Array.from(
  atob(
    'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAALzbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAA' +
      'AQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
      'AAAAAgAAAkJ0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAA' +
      'AAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAMAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAG6' +
      'bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRl' +
      'b0hhbmRsZXIAAAABZW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAA' +
      'AQAAASVzdGJsAAAAwXN0c2QAAAAAAAAAAQAAALFhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAADABIAAAASAAAAAAA' +
      'AAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAN2F2Y0MBZAAK/+EAGWdkAAqscgRf7wEQAAADABAA' +
      'AAMAIPEiWEYBAAdo6EODksiw/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAABZQAAAAuAAAABhzdHRzAAAAAAAA' +
      'AAEAAAABAABAAAAAABxzdHNjAAAAAAAAAAEAAAABAAAAAQAAAAEAAAAUc3RzegAAAAAAAAAXAAAAAQAAABRzdGNvAAAAAAAA' +
      'AAEAAAMjAAAAPXVkdGEAAAA1bWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAIaWxzdAAAAAhm' +
      'cmVlAAAAH21kYXQAAAATZYiBAAK//p674FKBUwgTAIIOKw==',
  ),
  (c) => c.charCodeAt(0),
);
/** A tiny real PNG (1×1), for link preview pictures. */
export const FAKE_PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
);

/** The page every link previews as unless a test sets another: Open Graph tags and a picture. */
export const FAKE_PREVIEW_PAGE = `<!doctype html>
<html><head>
<title>Fallback title</title>
<meta property="og:site_name" content="Desert Times">
<meta property="og:title" content="Wind advisory for the Mojave &amp; Joshua Tree">
<meta property="og:description" content="Gusts to 45 mph Friday afternoon. Secure your tents.">
<meta property="og:image" content="/preview-media/cactus.png">
</head><body><p>Hello</p></body></html>`;

/** A page with nothing to preview. */
export const FAKE_PLAIN_PAGE =
  '<!doctype html><html><head></head><body><p>Nothing to see here.</p></body></html>';

/** GIFs the fake GIPHY knows, by id (search matches their titles). */
export const FAKE_GIFS = [
  { id: 'fakeTumbleweed1', title: 'Tumbleweed rolling by' },
  { id: 'fakeCactusDance', title: 'Dancing cactus' },
  { id: 'fakeSunsetWow', title: 'Desert sunset wow' },
  { id: 'fakeCampfire', title: 'Campfire night' },
];

export interface NwsFeature {
  properties: {
    id: string;
    event: string;
    severity: string;
    status: string;
    messageType: string;
    headline: string;
    description: string;
    instruction: string;
    onset: string;
    ends: string;
    references: { identifier: string }[];
  };
}

/** A National Weather Service alert, as /alerts/active lists it. */
export function nwsAlert(
  id: string,
  event: string,
  opts: {
    severity?: string;
    references?: string[];
    hours?: number;
    messageType?: string;
    /** "Now", for tests with their own clock. */
    now?: number;
  } = {},
): NwsFeature {
  const now = opts.now ?? Date.now();
  const onset = new Date(now - 60 * 60 * 1000);
  const ends = new Date(now + (opts.hours ?? 12) * 60 * 60 * 1000);
  return {
    properties: {
      id,
      event,
      severity: opts.severity ?? 'Moderate',
      status: 'Actual',
      messageType: opts.messageType ?? (opts.references?.length ? 'Update' : 'Alert'),
      headline: `${event} until ${ends.toISOString().slice(11, 16)} UTC`,
      description: 'SW winds 20 to 30 mph with gusts to 45 mph. Blowing dust may cut visibility.',
      instruction: 'Secure tents and loose items.',
      onset: onset.toISOString(),
      ends: ends.toISOString(),
      references: (opts.references ?? []).map((identifier) => ({ identifier })),
    },
  };
}

function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

function campNow(now: number): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: FAKE_TIME_ZONE,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:00`;
}

export class FakeServices {
  /** Every request, as "service path?query". */
  readonly calls: string[] = [];
  alerts: NwsFeature[] = [];
  /** Services that answer 503 (e.g. 'forecast'). */
  readonly down = new Set<string>();
  /** The last route request's Authorization header. */
  lastRouteKey: string | null = null;
  /**
   * Link preview pages by address: HTML (or a whole answer). Addresses not listed get
   * FAKE_PREVIEW_PAGE; https://example.com/plain has nothing to preview, and
   * https://example.com/gone answers 404.
   */
  readonly pages = new Map<string, string | FakeResponse>([
    ['https://example.com/plain', FAKE_PLAIN_PAGE],
    ['https://example.com/gone', { status: 404, type: 'text/html', body: 'Not found' }],
  ]);
  /** GIPHY says the hourly search limit is used up (429). */
  giphyLimited = false;
  /**
   * Where this fake is reached, for the addresses it hands out (GIPHY's pictures). The browser
   * tests set it to the fake server's address.
   */
  origin = 'http://fake.test';

  constructor(public now: () => number = Date.now) {}

  count(service: string): number {
    return this.calls.filter((c) => c.startsWith(`${service} `)).length;
  }

  /** As fetch: answers requests to http://fake/<service>/<path>. */
  fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    const r = this.handle(url, headers.get('authorization'));
    return new Response(r.status === 204 ? null : r.body, {
      status: r.status,
      headers: { 'content-type': r.type, ...r.headers },
    });
  };

  handle(rawUrl: string, authorization: string | null = null): FakeResponse {
    const url = new URL(rawUrl, 'http://fake');
    const [, service = '', ...rest] = url.pathname.split('/');
    const path = `/${rest.join('/')}`;
    this.calls.push(`${service} ${path}${url.search}`);
    if (this.down.has(service)) return { status: 503, type: 'text/plain', body: 'down' };
    const q = url.searchParams;
    const json = (body: unknown, status = 200): FakeResponse => ({
      status,
      type: 'application/json',
      body: JSON.stringify(body),
    });

    if (
      (service === 'forecast' || service === 'archive') &&
      /\/v1\/(forecast|archive)$/.test(path)
    ) {
      const days = datesBetween(q.get('start_date')!, q.get('end_date')!);
      const want = (q.get('daily') ?? '').split(',');
      const daily: Record<string, unknown[]> = { time: days };
      const pick: Record<string, (d: ReturnType<typeof fakeDay>) => number> = {
        weather_code: (d) => d.code,
        temperature_2m_max: (d) => d.high,
        temperature_2m_min: (d) => d.low,
        apparent_temperature_max: (d) => d.feels,
        precipitation_sum: (d) => d.rain,
        precipitation_probability_max: (d) => d.rainChance,
        wind_speed_10m_max: (d) => d.wind,
        wind_gusts_10m_max: (d) => d.gust,
        uv_index_max: (d) => d.uv,
      };
      for (const k of want) if (pick[k]) daily[k] = days.map((d) => pick[k]!(fakeDay(d)));
      const out: Record<string, unknown> = { timezone: FAKE_TIME_ZONE, daily };
      if (q.get('hourly')) {
        const time: string[] = [];
        const temperature_2m: number[] = [];
        const weather_code: number[] = [];
        const wind_speed_10m: number[] = [];
        for (const d of days) {
          const f = fakeDay(d);
          for (let h = 0; h < 24; h++) {
            time.push(`${d}T${String(h).padStart(2, '0')}:00`);
            const warmth = Math.max(0, Math.sin(((h - 6) / 24) * 2 * Math.PI));
            temperature_2m.push(Math.round(f.low + (f.high - f.low) * warmth));
            weather_code.push(f.code);
            wind_speed_10m.push(Math.round(f.wind * (0.5 + warmth / 2)));
          }
        }
        out.hourly = { time, temperature_2m, weather_code, wind_speed_10m };
      }
      if (q.get('current')) {
        const t = campNow(this.now());
        const f = fakeDay(t.slice(0, 10));
        out.current = {
          time: t,
          temperature_2m: f.high - 1,
          apparent_temperature: f.high - 3,
          weather_code: f.code,
          wind_speed_10m: f.wind,
          wind_gusts_10m: f.gust,
          uv_index: 3,
        };
      }
      return json(out);
    }

    if (service === 'air' && path === '/v1/air-quality') {
      const days = datesBetween(q.get('start_date')!, q.get('end_date')!);
      const time: string[] = [];
      const us_aqi: number[] = [];
      const dust: number[] = [];
      for (const d of days) {
        const f = fakeDay(d);
        for (let h = 0; h < 24; h++) {
          time.push(`${d}T${String(h).padStart(2, '0')}:00`);
          us_aqi.push(h === 15 ? f.aqi : 20);
          dust.push(h === 15 ? f.dust : 2);
        }
      }
      return json({ timezone: FAKE_TIME_ZONE, hourly: { time, us_aqi, dust } });
    }

    if (service === 'nws' && path === '/alerts/active') {
      return {
        status: 200,
        type: 'application/geo+json',
        body: JSON.stringify({ features: this.alerts }),
      };
    }

    if (service === 'ors' && path === '/v2/directions/driving-car') {
      this.lastRouteKey = authorization;
      if (!authorization) return json({ error: 'no key' }, 403);
      const [sLon, sLat] = (q.get('start') ?? '0,0').split(',').map(Number) as [number, number];
      const [eLon, eLat] = (q.get('end') ?? '0,0').split(',').map(Number) as [number, number];
      const coordinates = Array.from({ length: 11 }, (_, i) => [
        sLon + ((eLon - sLon) * i) / 10,
        sLat + ((eLat - sLat) * i) / 10,
      ]);
      return {
        status: 200,
        type: 'application/geo+json',
        body: JSON.stringify({
          features: [
            {
              geometry: { type: 'LineString', coordinates },
              properties: { summary: { distance: 461_880, duration: 16_800 } },
            },
          ],
        }),
      };
    }

    // Link previews: <fake>/preview/<the page's address, encoded>.
    if (service === 'preview') {
      let target: URL;
      try {
        target = new URL(decodeURIComponent(rest.join('/')));
      } catch {
        return { status: 400, type: 'text/plain', body: 'bad address' };
      }
      if (/^\/preview-media\/[\w-]+\.png$/.test(target.pathname)) {
        return { status: 200, type: 'image/png', body: FAKE_PNG };
      }
      const page = this.pages.get(target.toString()) ?? FAKE_PREVIEW_PAGE;
      return typeof page === 'string'
        ? { status: 200, type: 'text/html; charset=utf-8', body: page }
        : page;
    }
    if (service === 'preview-media' && /^\/[\w-]+\.png$/.test(path)) {
      return { status: 200, type: 'image/png', body: FAKE_PNG };
    }

    // GIPHY, which phones call straight (requirements §4), in GIPHY's own shape.
    if (service === 'giphy' && /^\/v1\/gifs\/(search|trending)$/.test(path)) {
      const cors = { 'access-control-allow-origin': '*' };
      if (!q.get('api_key')) {
        return { ...json({ meta: { status: 401, msg: 'No API key found' } }, 401), headers: cors };
      }
      if (this.giphyLimited) {
        return {
          ...json({ meta: { status: 429, msg: 'API rate limit exceeded' } }, 429),
          headers: cors,
        };
      }
      const words = (q.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const found = path.endsWith('/search')
        ? FAKE_GIFS.filter((g) => words.some((w) => g.title.toLowerCase().includes(w)))
        : FAKE_GIFS;
      const offset = Number(q.get('offset') ?? 0);
      const limit = Number(q.get('limit') ?? 25);
      const page = found.slice(offset, offset + limit);
      const pic = (id: string, w: number, h: number) => ({
        url: `${this.origin}/giphy-media/${id}.gif`,
        width: String(w),
        height: String(h),
      });
      return {
        ...json({
          data: page.map((g) => ({
            id: g.id,
            title: g.title,
            images: {
              fixed_height: {
                ...pic(g.id, 267, 200),
                mp4: `${this.origin}/giphy-media/${g.id}.mp4`,
                webp: `${this.origin}/giphy-media/${g.id}.webp`,
              },
              fixed_width_small: pic(g.id, 100, 75),
              original: { ...pic(g.id, 480, 360), mp4: `${this.origin}/giphy-media/${g.id}.mp4` },
            },
          })),
          pagination: { total_count: found.length, count: page.length, offset },
          meta: { status: 200, msg: 'OK' },
        }),
        headers: cors,
      };
    }
    // GIPHY's pictures: the same tiny GIF for every one (and its "WebP"), and a tiny MP4.
    if (service === 'giphy-media' && /^\/[A-Za-z0-9]+\.(gif|mp4|webp)$/.test(path)) {
      const mp4 = path.endsWith('.mp4');
      return {
        status: 200,
        type: mp4 ? 'video/mp4' : 'image/gif',
        body: mp4 ? FAKE_MP4 : FAKE_GIF,
        headers: { 'access-control-allow-origin': '*' },
      };
    }

    if (service === 'tiles') {
      // Links point at the real OpenFreeMap; the app's proxy rewrites them to itself.
      const real = 'https://tiles.openfreemap.org';
      if (path === '/styles/liberty') {
        return json({
          version: 8,
          name: 'Fake Liberty',
          sources: { openmaptiles: { type: 'vector', url: `${real}/planet` } },
          layers: [
            { id: 'background', type: 'background', paint: { 'background-color': '#f2efe9' } },
            {
              id: 'water',
              type: 'fill',
              source: 'openmaptiles',
              'source-layer': 'water',
              paint: { 'fill-color': '#a0c8f0' },
            },
          ],
        });
      }
      if (path === '/planet') {
        return json({
          tilejson: '3.0.0',
          tiles: [`${real}/planet/20260101_000000_pt/{z}/{x}/{y}.pbf`],
          minzoom: 0,
          maxzoom: 14,
        });
      }
      // An empty vector tile: nothing drawn, nothing broken.
      if (/^\/planet\/[\w]+\/\d+\/\d+\/\d+\.pbf$/.test(path)) {
        return { status: 200, type: 'application/x-protobuf', body: new Uint8Array(0) };
      }
    }
    return { status: 404, type: 'text/plain', body: 'not found' };
  }
}
