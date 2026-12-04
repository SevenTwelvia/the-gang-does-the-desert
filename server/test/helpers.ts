import fs from 'node:fs';
import type { OutgoingHttpHeaders } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Me } from '@dg/shared';
import { buildApp } from '../src/app';
import { unlock } from '../src/boot';
import { loadConfig } from '../src/config';
import type { Services } from '../src/services';
import { SoftAuthenticator } from './authenticator';

export const SETUP_CODE = 'TEST-SETUP-CODE';
export const GOOD_PASSWORD = 'tacos-at-sunset-42';

export class Clock {
  constructor(public t = Date.UTC(2027, 0, 5, 18, 0, 0)) {}
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

export interface TestApp {
  app: FastifyInstance;
  s: Services;
  clock: Clock;
  dir: string;
  close: () => Promise<void>;
}

export async function makeApp(env: Record<string, string> = {}): Promise<TestApp> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-test-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    DATA_DIR: path.join(dir, 'data'),
    KEYS_DIR: path.join(dir, 'keys'),
    WEB_DIR: path.join(dir, 'web'),
    SETUP_CODE,
    LOG_LEVEL: 'silent',
    ...env,
  });
  const { db, masterKey } = unlock(config);
  const clock = new Clock();
  const { app, services } = await buildApp({
    config,
    db,
    masterKey,
    printSetupCode: () => undefined,
    logger: false,
    now: clock.now,
  });
  await app.ready();
  return {
    app,
    s: services,
    clock,
    dir,
    close: async () => {
      await app.close();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface Res<T = Record<string, unknown>> {
  status: number;
  body: T;
  headers: OutgoingHttpHeaders;
}

/** A browser-like client: keeps cookies, sends Origin, can pretend to be on https or an outside address. */
export class Client {
  readonly cookies = new Map<string, string>();
  readonly passkeys: SoftAuthenticator;

  constructor(
    private readonly app: FastifyInstance,
    readonly opts: { host?: string; https?: boolean; ip?: string; userAgent?: string } = {},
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

  /** A second device for the same person: same passkeys, no cookies. */
  newDevice(opts: Partial<Client['opts']> = {}): Client {
    return new Client(this.app, { ...this.opts, ...opts }, this.passkeys);
  }

  async req<T = Record<string, unknown>>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Res<T>> {
    const res = await this.app.inject({
      method,
      url,
      ...(body !== undefined ? { payload: body as object } : {}),
      headers: {
        host: this.host,
        'x-forwarded-proto': this.opts.https === false ? 'http' : 'https',
        ...(this.opts.ip ? { 'x-forwarded-for': this.opts.ip } : {}),
        origin: this.origin,
        'user-agent':
          this.opts.userAgent ??
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
        ...(this.cookies.size
          ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') }
          : {}),
        ...headers,
      },
    });
    for (const c of res.cookies as {
      name: string;
      value: string;
      maxAge?: number;
      expires?: Date;
    }[]) {
      const expired =
        c.maxAge === 0 || (c.expires && c.expires.getTime() < Date.now() - 1000) || c.value === '';
      if (expired) this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
    let parsed: unknown = res.body;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      /* text */
    }
    return { status: res.statusCode, body: parsed as T, headers: res.headers };
  }

  get = <T = Record<string, unknown>>(url: string) => this.req<T>('GET', url);
  post = <T = Record<string, unknown>>(url: string, body: unknown = {}) =>
    this.req<T>('POST', url, body);
  put = <T = Record<string, unknown>>(url: string, body: unknown = {}) =>
    this.req<T>('PUT', url, body);
  patch = <T = Record<string, unknown>>(url: string, body: unknown = {}) =>
    this.req<T>('PATCH', url, body);
  del = <T = Record<string, unknown>>(url: string) => this.req<T>('DELETE', url);

  /** Signs up with a ticket using a new passkey. */
  async registerWithPasskey(
    ticket: unknown,
    who: { firstName: string; lastName: string; username: string },
  ) {
    const opt = await this.post<{ challengeId: string; options: never }>(
      '/api/register/passkey/options',
      {
        ticket,
        ...who,
      },
    );
    if (opt.status !== 200) return opt as unknown as Res<{ me: Me }>;
    const response = this.passkeys.create(opt.body.options, this.origin);
    return this.post<{ me: Me }>('/api/register/passkey/verify', {
      challengeId: opt.body.challengeId,
      response,
    });
  }

  async signInWithPasskey(opts: { credentialId?: string; rpIdOverride?: string } = {}) {
    const opt = await this.post<{ challengeId: string; options: never }>(
      '/api/auth/passkey/options',
    );
    const response = this.passkeys.get(opt.body.options, this.origin, opts);
    return this.post<{ me: Me; error?: { code: string } }>('/api/auth/passkey/verify', {
      challengeId: opt.body.challengeId,
      response,
    });
  }

  async reauthWithPasskey() {
    const opt = await this.post<{ challengeId: string; options: never }>(
      '/api/auth/reauth/passkey/options',
    );
    const response = this.passkeys.get(opt.body.options, this.origin);
    return this.post<{ me: Me }>('/api/auth/reauth/passkey/verify', {
      challengeId: opt.body.challengeId,
      response,
    });
  }

  async addPasskey() {
    const opt = await this.post<{ challengeId: string; options: never }>(
      '/api/me/passkeys/options',
    );
    if (opt.status !== 200) return opt;
    const response = this.passkeys.create(opt.body.options, this.origin);
    return this.post('/api/me/passkeys/verify', { challengeId: opt.body.challengeId, response });
  }
}

/** Sets up the owner (with a password) and returns their client. */
export async function setupOwner(t: TestApp, opts: { passkey?: boolean } = {}): Promise<Client> {
  const owner = new Client(t.app);
  const who = { firstName: 'Dustin', lastName: 'Hale', username: 'dustin.hale' };
  const res = opts.passkey
    ? await owner.registerWithPasskey({ type: 'setup', code: SETUP_CODE }, who)
    : await owner.post('/api/register/password', {
        ticket: { type: 'setup', code: SETUP_CODE },
        ...who,
        password: GOOD_PASSWORD,
      });
  if (res.status !== 200) throw new Error(`owner setup failed: ${JSON.stringify(res.body)}`);
  return owner;
}

/** An admin invites someone, who signs up with a password. */
export async function addMember(
  t: TestApp,
  admin: Client,
  who: { firstName: string; lastName: string; username: string },
  opts: { passkey?: boolean } = {},
): Promise<{ client: Client; me: Me }> {
  const inv = await admin.post<{ url: string }>('/api/admin/invites', { kind: 'member' });
  if (inv.status !== 200) throw new Error(`invite failed: ${JSON.stringify(inv.body)}`);
  const token = inv.body.url.split('/i/')[1]!;
  const client = new Client(t.app);
  const res = opts.passkey
    ? await client.registerWithPasskey({ type: 'invite', token }, who)
    : await client.post<{ me: Me }>('/api/register/password', {
        ticket: { type: 'invite', token },
        ...who,
        password: GOOD_PASSWORD,
      });
  if (res.status !== 200) throw new Error(`sign-up failed: ${JSON.stringify(res.body)}`);
  return { client, me: (res.body as { me: Me }).me };
}
