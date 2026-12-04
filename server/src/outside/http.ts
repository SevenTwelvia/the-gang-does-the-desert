import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config';

/**
 * The only way the server talks to outside services (requirements §4: weather, map tiles and
 * routes go through the NAS, so providers see the server rather than friends' phones). Nothing
 * personal is sent: no names, no accounts, and people's locations only rounded to about a mile.
 */
export type Service = 'forecast' | 'archive' | 'air' | 'nws' | 'ors' | 'tiles';

const REAL: Record<Service, string> = {
  forecast: 'https://api.open-meteo.com',
  archive: 'https://archive-api.open-meteo.com',
  air: 'https://air-quality-api.open-meteo.com',
  nws: 'https://api.weather.gov',
  ors: 'https://api.openrouteservice.org',
  tiles: 'https://tiles.openfreemap.org',
};

/** The National Weather Service asks every client for a User-Agent; this one names no one. */
const USER_AGENT = 'DesertGang/1.0 (self-hosted trip app)';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export class OutsideError extends Error {
  constructor(
    readonly service: Service,
    readonly status: number,
    message: string,
    readonly body?: string,
  ) {
    super(message);
  }
}

export class Outside {
  constructor(
    private readonly config: Pick<Config, 'outsideServicesUrl'>,
    private readonly log: FastifyBaseLogger,
    private readonly fetchFn: FetchFn = (url, init) => fetch(url, init),
  ) {}

  /** The service's base address (tests point all of them at one fake server). */
  base(service: Service): string {
    const fake = this.config.outsideServicesUrl;
    return fake ? `${fake}/${service}` : REAL[service];
  }

  /** The real service's address, for rewriting links inside its answers. */
  realBase(service: Service): string {
    return REAL[service];
  }

  async request(
    service: Service,
    pathAndQuery: string,
    init: { headers?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<Response> {
    const url = this.base(service) + pathAndQuery;
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        headers: { 'user-agent': USER_AGENT, ...init.headers },
        signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
        redirect: 'error',
      });
    } catch (err) {
      this.log.warn({ service, err: (err as Error).message }, 'Outside service unreachable');
      throw new OutsideError(service, 0, `Couldn't reach ${service}.`);
    }
    return res;
  }

  /** GETs JSON. Throws OutsideError for anything but a 2xx JSON answer. */
  async json<T>(
    service: Service,
    pathAndQuery: string,
    init: { headers?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<T> {
    const res = await this.request(service, pathAndQuery, init);
    const text = await res.text();
    if (!res.ok) {
      this.log.warn({ service, status: res.status }, 'Outside service said no');
      throw new OutsideError(service, res.status, `${service} answered ${res.status}.`, text);
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new OutsideError(service, res.status, `${service} sent something unreadable.`);
    }
  }
}
