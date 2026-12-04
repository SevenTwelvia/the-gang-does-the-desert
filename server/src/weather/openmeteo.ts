import type { DB } from '../db';
import { OutsideError, type Outside, type Service } from '../outside/http';

/** What Open-Meteo sends back (only the parts we ask for). Times are camp-local ISO strings. */
export interface MeteoResponse {
  timezone?: string;
  current?: {
    time: string;
    temperature_2m?: number | null;
    apparent_temperature?: number | null;
    weather_code?: number | null;
    wind_speed_10m?: number | null;
    wind_gusts_10m?: number | null;
    uv_index?: number | null;
  };
  hourly?: {
    time: string[];
    temperature_2m?: (number | null)[];
    weather_code?: (number | null)[];
    wind_speed_10m?: (number | null)[];
    us_aqi?: (number | null)[];
    dust?: (number | null)[];
  };
  daily?: {
    time: string[];
    weather_code?: (number | null)[];
    temperature_2m_max?: (number | null)[];
    temperature_2m_min?: (number | null)[];
    apparent_temperature_max?: (number | null)[];
    precipitation_sum?: (number | null)[];
    precipitation_probability_max?: (number | null)[];
    wind_speed_10m_max?: (number | null)[];
    wind_gusts_10m_max?: (number | null)[];
    uv_index_max?: (number | null)[];
  };
}

const UNITS = 'temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch';
const DAILY_ARCHIVE =
  'weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,precipitation_sum,wind_speed_10m_max,wind_gusts_10m_max';
const DAILY_FORECAST = `${DAILY_ARCHIVE},precipitation_probability_max,uv_index_max`;
const HOURLY = 'temperature_2m,weather_code,wind_speed_10m';
const CURRENT =
  'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_gusts_10m,uv_index';

const at = (lat: number, lon: number) => `latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`;

export const meteoPaths = {
  forecast: (lat: number, lon: number, from: string, to: string) =>
    `/v1/forecast?${at(lat, lon)}&daily=${DAILY_FORECAST}&hourly=${HOURLY}&current=${CURRENT}&${UNITS}&timezone=auto&start_date=${from}&end_date=${to}`,
  archive: (lat: number, lon: number, from: string, to: string) =>
    `/v1/archive?${at(lat, lon)}&daily=${DAILY_ARCHIVE}&hourly=${HOURLY}&${UNITS}&timezone=auto&start_date=${from}&end_date=${to}`,
  climate: (lat: number, lon: number, from: string, to: string) =>
    `/v1/archive?${at(lat, lon)}&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,wind_gusts_10m_max&${UNITS}&timezone=auto&start_date=${from}&end_date=${to}`,
  air: (lat: number, lon: number, from: string, to: string) =>
    `/v1/air-quality?${at(lat, lon)}&hourly=us_aqi,dust&timezone=auto&start_date=${from}&end_date=${to}`,
};

export interface Cached<T> {
  data: T;
  fetchedAt: number;
  /** Older than wanted: the service couldn't be reached. */
  stale: boolean;
}

/**
 * Keeps outside answers in the (encrypted) database: screens load fast, the same question isn't
 * asked twice at once, and the last answer is shown when a service is down.
 */
export class WeatherCache {
  private readonly inFlight = new Map<string, Promise<Cached<unknown>>>();

  constructor(
    private readonly db: DB,
    private readonly outside: Outside,
    private readonly now: () => number,
  ) {}

  async get<T>(
    service: Service,
    path: string,
    maxAgeMs: number,
    headers?: Record<string, string>,
  ): Promise<Cached<T>> {
    const key = `${service}:${path}`;
    const row = this.db
      .prepare('SELECT fetched_at, body FROM weather_cache WHERE key = ?')
      .get(key) as { fetched_at: number; body: string } | undefined;
    if (row && this.now() - row.fetched_at < maxAgeMs) {
      return { data: JSON.parse(row.body) as T, fetchedAt: row.fetched_at, stale: false };
    }
    const pending = this.inFlight.get(key);
    if (pending) return pending as Promise<Cached<T>>;
    const p = (async (): Promise<Cached<T>> => {
      try {
        const data = await this.outside.json<T>(service, path, headers ? { headers } : {});
        const t = this.now();
        this.db
          .prepare(
            `INSERT INTO weather_cache (key, fetched_at, body) VALUES (?, ?, ?)
             ON CONFLICT (key) DO UPDATE SET fetched_at = excluded.fetched_at, body = excluded.body`,
          )
          .run(key, t, JSON.stringify(data));
        return { data, fetchedAt: t, stale: false };
      } catch (err) {
        if (row && err instanceof OutsideError) {
          return { data: JSON.parse(row.body) as T, fetchedAt: row.fetched_at, stale: true };
        }
        throw err;
      } finally {
        this.inFlight.delete(key);
      }
    })();
    this.inFlight.set(key, p as Promise<Cached<unknown>>);
    return p;
  }

  /** Forgets answers nobody has needed for a while. */
  prune(olderThanMs: number): void {
    this.db
      .prepare('DELETE FROM weather_cache WHERE fetched_at <= ?')
      .run(this.now() - olderThanMs);
  }
}

/** Index of each time ("2028-01-27T09:00") in an hourly block. */
export function hourIndex(h: MeteoResponse['hourly']): Map<string, number> {
  const m = new Map<string, number>();
  h?.time.forEach((t, i) => m.set(t, i));
  return m;
}

export function num(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
