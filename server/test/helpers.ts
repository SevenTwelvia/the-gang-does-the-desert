import fs from 'node:fs';
import type { OutgoingHttpHeaders } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Me } from '@dg/shared';
import { buildApp } from '../src/app';
import { unlock } from '../src/boot';
import { loadConfig, type Config } from '../src/config';
import type { DB } from '../src/db';
import type { Services } from '../src/services';
import { SoftAuthenticator } from './authenticator';
import { FakeServices } from './fakeServices';

export const SETUP_CODE = 'TEST-SETUP-CODE';
export const GOOD_PASSWORD = 'tacos-at-sunset-42';
export const OWNER = { firstName: 'Dustin', lastName: 'Hale', username: 'dustin.hale' };
export const MARISOL = { firstName: 'Marisol', lastName: 'Vega', username: 'mari' };
export const THEO = { firstName: 'Theo', lastName: 'Park', username: 'theo.p' };

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export class Clock {
  constructor(public t = Date.UTC(2027, 0, 5, 18, 0, 0)) {}
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

export interface SentPush {
  endpoint: string;
  message: { title: string; body: string; url?: string; tag?: string };
  subject: string;
}

export interface TestApp {
  /** Pushes "sent" so far (nothing leaves the machine in tests). */
  pushes: SentPush[];
  /** Set a status code for an endpoint to make its push fail (e.g. 410 Gone). */
  pushFailures: Map<string, number>;
  /** The stand-in weather, warnings, routing and map services. */
  fake: FakeServices;
  app: FastifyInstance;
  s: Services;
  db: DB;
  config: Config;
  clock: Clock;
  dir: string;
  /** Stops the server (and closes the database), keeping the data. */
  stop: () => Promise<void>;
  start: () => Promise<void>;
  /** Stops the server and starts it again on the same data, like a container restart. */
  restart: () => Promise<void>;
  close: () => Promise<void>;
}

/** A server on throwaway encrypted data, with a clock the test controls. */
export async function makeApp(
  env: Record<string, string> = {},
  opts: { web?: boolean } = {},
): Promise<TestApp> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-test-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    DATA_DIR: path.join(dir, 'data'),
    KEYS_DIR: path.join(dir, 'keys'),
    WEB_DIR: path.join(dir, 'web'),
    SETUP_CODE,
    LOG_LEVEL: 'silent',
    OUTSIDE_SERVICES_URL: 'http://fake.test',
    ORS_API_KEY: 'test-ors-key',
    ...env,
  });
  if (opts.web) {
    fs.mkdirSync(path.join(config.webDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(config.webDir, 'index.html'),
      '<!doctype html><title>Desert Gang</title>',
    );
    fs.writeFileSync(path.join(config.webDir, 'assets', 'app-1234.js'), 'console.log(1)');
  }
  const clock = new Clock();
  const fake = new FakeServices(clock.now);
  const t = {
    config,
    clock,
    dir,
    fake,
    pushes: [],
    pushFailures: new Map(),
  } as unknown as TestApp;
  let running = false;
  t.start = async () => {
    const { db, masterKey } = unlock(config);
    const { app, services } = await buildApp({
      config,
      db,
      masterKey,
      printSetupCode: () => undefined,
      logger: false,
      now: clock.now,
      fetch: fake.fetch,
      pushTransport: async (sub, payload, options) => {
        const status = t.pushFailures.get(sub.endpoint);
        if (status)
          throw Object.assign(new Error(`push failed: ${status}`), { statusCode: status });
        t.pushes.push({
          endpoint: sub.endpoint,
          message: JSON.parse(payload) as SentPush['message'],
          subject: options.vapidDetails.subject,
        });
        return { statusCode: 201 };
      },
    });
    await app.ready();
    Object.assign(t, { app, s: services, db });
    running = true;
  };
  t.stop = async () => {
    if (!running) return;
    running = false;
    await t.app.close();
    t.db.close();
  };
  t.restart = async () => {
    await t.stop();
    await t.start();
  };
  t.close = async () => {
    await t.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  await t.start();
  return t;
}

export interface Res<T = Record<string, unknown>> {
  status: number;
  body: T;
  text: string;
  headers: OutgoingHttpHeaders;
}

export interface ClientOpts {
  host?: string;
  /** Plain http instead of https (as told by the proxy). */
  https?: boolean;
  /** The visitor's address, as Nginx Proxy Manager would pass it on. */
  ip?: string;
  /** The address the connection itself comes from (default: the proxy, on loopback). */
  remoteAddress?: string;
  userAgent?: string;
}

export const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
export const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

type HeaderOverrides = Record<string, string | null>;

/** A browser-like client: keeps cookies, sends Origin, can pretend to be on http or an outside address. */
export class Client {
  readonly cookies = new Map<string, string>();
  passkeys: SoftAuthenticator;

  constructor(
    private readonly t: { app: FastifyInstance },
    readonly opts: ClientOpts = {},
    passkeys?: SoftAuthenticator,
  ) {
    this.passkeys = passkeys ?? new SoftAuthenticator();
  }

  get host() {
    return this.opts.host ?? 'desert.example.com';
  }
  get origin() {
    return `${this.opts.https === false ? 'http' : 'https'}://${this.host}`;
  }

  /** Another device of the same person: the same (synced) passkeys, but no cookies. */
  newDevice(opts: ClientOpts = {}): Client {
    return new Client(this.t, { ...this.opts, ...opts }, this.passkeys);
  }

  /** The same browser (same cookies), changed in some way: another address or authenticator. */
  fork(opts: ClientOpts = {}, passkeys: SoftAuthenticator = this.passkeys): Client {
    const c = new Client(this.t, { ...this.opts, ...opts }, passkeys);
    for (const [k, v] of this.cookies) c.cookies.set(k, v);
    return c;
  }

  /** Request headers as a browser on this page would send them (null removes one). */
  headers(extra: HeaderOverrides = {}): Record<string, string> {
    const h: Record<string, string> = {
      host: this.host,
      'x-forwarded-proto': this.opts.https === false ? 'http' : 'https',
      origin: this.origin,
      'user-agent': this.opts.userAgent ?? IPHONE_SAFARI,
    };
    if (this.opts.ip) h['x-forwarded-for'] = this.opts.ip;
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    for (const [k, v] of Object.entries(extra)) {
      if (v === null) delete h[k];
      else h[k] = v;
    }
    return h;
  }

  async req<T = Record<string, unknown>>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: unknown,
    headers: HeaderOverrides = {},
  ): Promise<Res<T>> {
    const res = await this.t.app.inject({
      method,
      url,
      ...(body !== undefined ? { payload: body as object } : {}),
      headers: this.headers(headers),
      ...(this.opts.remoteAddress ? { remoteAddress: this.opts.remoteAddress } : {}),
    });
    for (const c of res.cookies as {
      name: string;
      value: string;
      maxAge?: number;
      expires?: Date;
    }[]) {
      const cleared =
        c.value === '' || c.maxAge === 0 || (c.expires && c.expires.getTime() < Date.now());
      if (cleared) this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
    let parsed: unknown = res.body;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      /* plain text */
    }
    return { status: res.statusCode, body: parsed as T, text: res.body, headers: res.headers };
  }

  get = <T = Record<string, unknown>>(url: string, headers?: HeaderOverrides) =>
    this.req<T>('GET', url, undefined, headers);
  post = <T = Record<string, unknown>>(
    url: string,
    body: unknown = {},
    headers?: HeaderOverrides,
  ) => this.req<T>('POST', url, body, headers);
  put = <T = Record<string, unknown>>(url: string, body: unknown = {}) =>
    this.req<T>('PUT', url, body);
  patch = <T = Record<string, unknown>>(url: string, body: unknown = {}) =>
    this.req<T>('PATCH', url, body);
  del = <T = Record<string, unknown>>(url: string) => this.req<T>('DELETE', url);

  async me(): Promise<Me | null> {
    const r = await this.get<{ me: Me }>('/api/me');
    return r.status === 200 ? r.body.me : null;
  }

  /** Creates an account with a new passkey, using a setup code or invite. */
  async registerWithPasskey(
    ticket: unknown,
    who: { firstName: string; lastName: string; username: string },
  ): Promise<Res<{ me: Me }>> {
    const opt = await this.post<{ challengeId: string; options: never }>(
      '/api/register/passkey/options',
      { ticket, ...who },
    );
    if (opt.status !== 200) return opt as unknown as Res<{ me: Me }>;
    const response = this.passkeys.create(opt.body.options, this.origin);
    return this.post<{ me: Me }>('/api/register/passkey/verify', {
      challengeId: opt.body.challengeId,
      response,
    });
  }

  passkeyOptions(url = '/api/auth/passkey/options') {
    return this.post<{ challengeId: string; options: never }>(url);
  }

  async signInWithPasskey(opts: Parameters<SoftAuthenticator['get']>[2] = {}) {
    const opt = await this.passkeyOptions();
    if (opt.status !== 200) return opt as unknown as Res<{ me: Me }>;
    const response = this.passkeys.get(opt.body.options, this.origin, opts);
    return this.post<{ me: Me }>('/api/auth/passkey/verify', {
      challengeId: opt.body.challengeId,
      response,
    });
  }

  signInWithPassword(username: string, password = GOOD_PASSWORD) {
    return this.post<{ me: Me }>('/api/auth/password', { username, password });
  }

  async reauthWithPasskey() {
    const opt = await this.passkeyOptions('/api/auth/reauth/passkey/options');
    if (opt.status !== 200) return opt as unknown as Res<{ me: Me }>;
    const response = this.passkeys.get(opt.body.options, this.origin);
    return this.post<{ me: Me }>('/api/auth/reauth/passkey/verify', {
      challengeId: opt.body.challengeId,
      response,
    });
  }

  async addPasskey() {
    const opt = await this.passkeyOptions('/api/me/passkeys/options');
    if (opt.status !== 200) return opt as unknown as Res<{ me: Me; passkeys: PasskeyListItem[] }>;
    const response = this.passkeys.create(opt.body.options, this.origin);
    return this.post<{ me: Me; passkeys: PasskeyListItem[] }>('/api/me/passkeys/verify', {
      challengeId: opt.body.challengeId,
      response,
    });
  }
}

interface PasskeyListItem {
  id: string;
  name: string;
}

/** The first person: sets up the app with the setup code (password by default). */
export async function setupOwner(t: TestApp, opts: { passkey?: boolean } = {}): Promise<Client> {
  const owner = new Client(t);
  const ticket = { type: 'setup', code: SETUP_CODE };
  const res = opts.passkey
    ? await owner.registerWithPasskey(ticket, OWNER)
    : await owner.post('/api/register/password', { ticket, ...OWNER, password: GOOD_PASSWORD });
  if (res.status !== 200) throw new Error(`owner setup failed: ${JSON.stringify(res.body)}`);
  return owner;
}

/** Makes a single-use invite link and returns its token. */
export async function invite(admin: Client, body: Record<string, unknown> = {}): Promise<string> {
  const res = await admin.post<{ url: string }>('/api/admin/invites', { kind: 'member', ...body });
  if (res.status !== 200) throw new Error(`invite failed: ${JSON.stringify(res.body)}`);
  return res.body.url.split('/i/')[1]!;
}

/** An admin invites someone, who signs up (with a password unless passkey is set). */
export async function addMember(
  t: TestApp,
  admin: Client,
  who: { firstName: string; lastName: string; username: string },
  opts: { passkey?: boolean; client?: Client } = {},
): Promise<{ client: Client; me: Me }> {
  const token = await invite(admin);
  const client = opts.client ?? new Client(t);
  const ticket = { type: 'invite', token };
  const res = opts.passkey
    ? await client.registerWithPasskey(ticket, who)
    : await client.post<{ me: Me }>('/api/register/password', {
        ticket,
        ...who,
        password: GOOD_PASSWORD,
      });
  if (res.status !== 200) throw new Error(`sign-up failed: ${JSON.stringify(res.body)}`);
  return { client, me: res.body.me };
}
