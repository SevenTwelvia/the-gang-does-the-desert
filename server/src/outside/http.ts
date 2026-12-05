import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config';

/**
 * The only way the server talks to outside services (requirements §4: weather, map tiles and
 * routes go through the NAS, so providers see the server rather than friends' phones). Nothing
 * personal is sent: no names, no accounts, and people's locations only rounded to about a mile.
 */
export type Service = 'forecast' | 'archive' | 'air' | 'nws' | 'ors' | 'tiles' | 'preview';

/**
 * Link previews (`preview`) fetch whatever page someone linked to, so they have no one address:
 * `previewFetch` goes straight to the page through the address guard below. Tests send them to
 * `<OUTSIDE_SERVICES_URL>/preview/<the page's address, encoded>`.
 */
const REAL: Record<Service, string> = {
  forecast: 'https://api.open-meteo.com',
  archive: 'https://archive-api.open-meteo.com',
  air: 'https://air-quality-api.open-meteo.com',
  nws: 'https://api.weather.gov',
  ors: 'https://api.openrouteservice.org',
  tiles: 'https://tiles.openfreemap.org',
  preview: '',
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

  /**
   * Fetches a linked page (HTML, the first PREVIEW_PAGE_BYTES) or its picture (an image up to
   * PREVIEW_IMAGE_BYTES) for a link preview. For real, only public addresses on ports 80 and
   * 443 (see guardedGet); in tests, through the fake services without the address checks.
   * Throws OutsideError when it can't or mustn't be fetched.
   */
  async previewFetch(url: string, what: 'page' | 'image'): Promise<Fetched> {
    const limits =
      what === 'page'
        ? { maxBytes: PREVIEW_PAGE_BYTES, truncate: true, accept: isHtml }
        : { maxBytes: PREVIEW_IMAGE_BYTES, truncate: false, accept: () => true };
    const fake = this.config.outsideServicesUrl;
    try {
      if (!fake) {
        return await guardedGet(url, {
          ...limits,
          headers: {
            'user-agent': USER_AGENT,
            accept: what === 'page' ? 'text/html,application/xhtml+xml' : 'image/*',
          },
        });
      }
      // Tests: pictures the fake serves itself come straight from it; anything else is asked
      // for by its address, so no test ever reaches a real site.
      const target = url.startsWith(`${fake}/`)
        ? url
        : `${this.base('preview')}/${encodeURIComponent(url)}`;
      const res = await this.fetchFn(target, {
        headers: { 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
        redirect: 'error',
      });
      if (!res.ok) throw new PreviewRefused(`answered ${res.status}`, res.status);
      const contentType = res.headers.get('content-type') ?? '';
      if (!limits.accept(contentType)) throw new PreviewRefused(`not HTML (${contentType})`);
      let body = Buffer.from(await res.arrayBuffer());
      if (body.length > limits.maxBytes) {
        if (!limits.truncate) throw new PreviewRefused('too big');
        body = body.subarray(0, limits.maxBytes);
      }
      return { url, contentType, body };
    } catch (err) {
      const status = err instanceof PreviewRefused ? err.status : 0;
      this.log.info(
        { service: 'preview', err: (err as Error).message },
        'Link preview not fetched',
      );
      throw new OutsideError(
        'preview',
        status,
        `Couldn't fetch a preview: ${(err as Error).message}`,
      );
    }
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

// ---- Link previews: fetching pages people link to, never from the home network ----

/** A link preview reads at most this much of a page, */
export const PREVIEW_PAGE_BYTES = 512 * 1024;
/** takes pictures up to this size, */
export const PREVIEW_IMAGE_BYTES = 2 * 1024 * 1024;
/** and gives up after this long (redirects included). */
export const PREVIEW_TIMEOUT_MS = 5000;
/** Redirects followed (each one checked again). */
export const PREVIEW_REDIRECTS = 3;

export interface Fetched {
  /** Where the body came from (after redirects): relative links resolve against it. */
  url: string;
  contentType: string;
  body: Buffer;
}

/** A fetch the guard refused, or that failed. */
export class PreviewRefused extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

export function isHtml(contentType: string): boolean {
  const type = contentType.split(';')[0]!.trim().toLowerCase();
  return type === 'text/html' || type === 'application/xhtml+xml';
}

function ipv4Number(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = n * 256 + Number(p);
  }
  return n;
}

/** [network, prefix length] of IPv4 ranges that aren't the public internet. */
const PRIVATE_V4: Array<[string, number]> = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (cloud metadata lives here)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and 255.255.255.255 (broadcast)
];

function publicV4(n: number): boolean {
  return PRIVATE_V4.every(([net, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (n & mask) >>> 0 !== (ipv4Number(net)! & mask) >>> 0;
  });
}

/** An IPv6 address as its eight 16-bit words (an IPv4 tail counts as two). Null if it isn't one. */
export function ipv6Words(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (!net.isIPv6(s)) return null;
  const tail: number[] = [];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const n = ipv4Number(v4[1]!);
    if (n === null) return null;
    tail.push(n >>> 16, n & 0xffff);
    s = s.slice(0, -v4[1]!.length);
    if (s.endsWith(':') && !s.endsWith('::')) s = s.slice(0, -1);
  }
  const [head, rest] = s.includes('::') ? s.split('::') : [s, null];
  const words = (x: string | undefined) => (x ? x.split(':').map((w) => parseInt(w, 16)) : []);
  const front = words(head);
  const back = [...words(rest ?? undefined), ...tail];
  if (rest === null) return [...front, ...tail].length === 8 ? [...front, ...tail] : null;
  const zeros = 8 - front.length - back.length;
  if (zeros < 0) return null;
  return [...front, ...new Array<number>(zeros).fill(0), ...back];
}

/**
 * Whether an address is on the public internet (link previews may connect only to those):
 * not private, loopback, link-local, carrier-grade NAT, multicast, documentation or otherwise
 * reserved, for IPv4 and IPv6 (IPv4 addresses mapped or translated into IPv6 are checked as
 * IPv4). Anything unreadable counts as not public.
 */
export function isPublicAddress(ip: string): boolean {
  const v4 = ipv4Number(ip);
  if (v4 !== null) return publicV4(v4);
  const w = ipv6Words(ip);
  if (!w) return false;
  const embedded = () => publicV4(((w[6]! << 16) >>> 0) + w[7]!);
  const zeroTo = (n: number) => w.slice(0, n).every((x) => x === 0);
  if (zeroTo(8)) return false; // ::
  if (zeroTo(7) && w[7] === 1) return false; // ::1
  if (zeroTo(5) && w[5] === 0xffff) return embedded(); // ::ffff:a.b.c.d
  if (zeroTo(6)) return false; // ::a.b.c.d (old IPv4-compatible)
  if (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0)) return embedded();
  if (w[0] === 0x64 && w[1] === 0xff9b) return false; // 64:ff9b:1::/48, local translation
  if (w[0] === 0x2002) return publicV4(((w[1]! << 16) >>> 0) + w[2]!); // 6to4
  if (w[0] === 0x2001 && w[1] === 0x0db8) return false; // documentation
  if (w[0] === 0x2001 && w[1] === 0) return false; // Teredo
  if (w[0] === 0x0100 && w[1] === 0 && w[2] === 0 && w[3] === 0) return false; // discard
  if ((w[0]! & 0xfe00) === 0xfc00) return false; // unique local
  if ((w[0]! & 0xffc0) === 0xfe80) return false; // link-local
  if ((w[0]! & 0xffc0) === 0xfec0) return false; // old site-local
  if ((w[0]! & 0xff00) === 0xff00) return false; // multicast
  return true;
}

export type Resolver = (host: string) => Promise<Array<{ address: string; family: number }>>;

const systemResolver: Resolver = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/**
 * The address to connect to for a host name: every address it resolves to must be public (a
 * name that answers with a mix of public and private addresses is refused, so a second lookup
 * can't swap in the private one).
 */
export async function resolvePublic(
  host: string,
  opts: { resolve?: Resolver; isAllowed?: (ip: string) => boolean } = {},
): Promise<{ address: string; family: number }> {
  const allowed = opts.isAllowed ?? isPublicAddress;
  const bare = host.replace(/^\[|\]$/g, '');
  if (net.isIP(bare)) {
    if (!allowed(bare)) throw new PreviewRefused(`${bare} isn't a public address`);
    return { address: bare, family: net.isIP(bare) };
  }
  let answers: Array<{ address: string; family: number }>;
  try {
    answers = await (opts.resolve ?? systemResolver)(bare);
  } catch {
    throw new PreviewRefused(`couldn't look up ${bare}`);
  }
  if (!answers.length) throw new PreviewRefused(`${bare} has no address`);
  const bad = answers.find((a) => !allowed(a.address));
  if (bad) throw new PreviewRefused(`${bare} leads to ${bad.address}, which isn't public`);
  return answers[0]!;
}

export interface GuardOptions {
  maxBytes: number;
  /** Cut the body at maxBytes (pages) instead of refusing it (pictures). */
  truncate: boolean;
  /** Checks the content type of the final answer. */
  accept: (contentType: string) => boolean;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Tests only: other ports, addresses and name lookups. */
  ports?: number[];
  isAllowed?: (ip: string) => boolean;
  resolve?: Resolver;
}

/**
 * GETs a page or picture for a link preview, only from the public internet: http(s) on ports
 * 80 and 443, the host's addresses checked before connecting and the connection made to the
 * checked address (so a second DNS answer can't point it elsewhere), redirects followed by hand
 * (up to PREVIEW_REDIRECTS, each checked again), within PREVIEW_TIMEOUT_MS and maxBytes.
 */
export async function guardedGet(url: string, opts: GuardOptions): Promise<Fetched> {
  const deadline = Date.now() + (opts.timeoutMs ?? PREVIEW_TIMEOUT_MS);
  let current = url;
  for (let hop = 0; ; hop++) {
    let u: URL;
    try {
      u = new URL(current);
    } catch {
      throw new PreviewRefused('not an address');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new PreviewRefused(`${u.protocol} isn't allowed`);
    }
    if (u.username || u.password) throw new PreviewRefused('addresses with a password aren’t');
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    if (!(opts.ports ?? [80, 443]).includes(port)) throw new PreviewRefused(`port ${port}`);
    const left = deadline - Date.now();
    if (left <= 0) throw new PreviewRefused('timed out');
    const target = await withTimeout(
      resolvePublic(u.hostname, { resolve: opts.resolve, isAllowed: opts.isAllowed }),
      left,
    );
    const res = await requestOnce(u, port, target, opts, deadline);
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      res.discard();
      if (!res.location) throw new PreviewRefused('a redirect without an address');
      if (hop >= PREVIEW_REDIRECTS) throw new PreviewRefused('too many redirects');
      current = new URL(res.location, u).toString();
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      res.discard();
      throw new PreviewRefused(`answered ${res.status}`, res.status);
    }
    if (!opts.accept(res.contentType)) {
      res.discard();
      throw new PreviewRefused(`not the right kind (${res.contentType || 'no type'})`);
    }
    const body = await res.read();
    return { url: u.toString(), contentType: res.contentType, body };
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new PreviewRefused('timed out')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

interface OpenResponse {
  status: number;
  location: string | null;
  contentType: string;
  discard(): void;
  read(): Promise<Buffer>;
}

function requestOnce(
  u: URL,
  port: number,
  target: { address: string; family: number },
  opts: GuardOptions,
  deadline: number,
): Promise<OpenResponse> {
  const lib = u.protocol === 'https:' ? https : http;
  return new Promise<OpenResponse>((resolve, reject) => {
    const req = lib.request(
      {
        protocol: u.protocol,
        hostname: u.hostname.replace(/^\[|\]$/g, ''),
        port,
        path: `${u.pathname}${u.search}`,
        method: 'GET',
        headers: { 'accept-encoding': 'gzip, deflate, br', ...opts.headers },
        agent: false,
        // Connect to the address that was checked, whatever DNS says now. The host name still
        // goes in the Host header and TLS (SNI and the certificate check).
        lookup: ((_host: string, o: { all?: boolean }, cb: (...args: unknown[]) => void) => {
          if (o?.all) cb(null, [{ address: target.address, family: target.family }]);
          else cb(null, target.address, target.family);
        }) as unknown as net.LookupFunction,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const header = (name: string) => {
          const v = res.headers[name];
          return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
        };
        const declared = Number(header('content-length') ?? NaN);
        resolve({
          status,
          location: header('location'),
          contentType: header('content-type') ?? '',
          discard: () => {
            res.resume();
            req.destroy();
          },
          read: () =>
            new Promise<Buffer>((done, fail) => {
              if (!opts.truncate && declared > opts.maxBytes) {
                req.destroy();
                fail(new PreviewRefused('too big'));
                return;
              }
              const encoding = (header('content-encoding') ?? '').toLowerCase();
              // A few KB of brotli can unpack to gigabytes: the decoder is torn down the moment
              // we have enough, and nothing it makes after that is kept.
              const decoder =
                encoding === 'gzip' || encoding === 'x-gzip'
                  ? zlib.createGunzip()
                  : encoding === 'deflate'
                    ? zlib.createInflate()
                    : encoding === 'br'
                      ? zlib.createBrotliDecompress()
                      : null;
              const stream = decoder ? res.pipe(decoder) : res;
              const parts: Buffer[] = [];
              let size = 0;
              let settled = false;
              const finish = (err: Error | null) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                stream.removeAllListeners('data');
                if (decoder) {
                  res.unpipe(decoder);
                  decoder.destroy();
                }
                req.destroy();
                if (err) fail(err);
                else done(Buffer.concat(parts).subarray(0, opts.maxBytes));
                parts.length = 0;
              };
              const timer = setTimeout(
                () => finish(new PreviewRefused('timed out')),
                Math.max(1, deadline - Date.now()),
              );
              stream.on('data', (chunk: Buffer) => {
                if (settled) return;
                parts.push(chunk);
                size += chunk.length;
                if (size > opts.maxBytes) {
                  finish(opts.truncate ? null : new PreviewRefused('too big'));
                }
              });
              stream.on('end', () => finish(null));
              stream.on('error', (err) => finish(new PreviewRefused(err.message)));
              res.on('error', (err) => finish(new PreviewRefused(err.message)));
            }),
        });
      },
    );
    const timer = setTimeout(
      () => req.destroy(new PreviewRefused('timed out')),
      Math.max(1, deadline - Date.now()),
    );
    req.on('response', () => clearTimeout(timer));
    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err instanceof PreviewRefused ? err : new PreviewRefused(err.message));
    });
    req.end();
  });
}
