import {
  expect,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { SETUP_CODE, type TestApp } from './app';

export interface PersonOptions {
  viewport?: { width: number; height: number };
  colorScheme?: 'light' | 'dark';
  /** Starts with a copy of someone's cookies and storage: signed in as them, same device. */
  signedInLike?: Person;
}

/** Someone with their own browser and a (virtual) phone that holds passkeys. */
export class Person {
  private constructor(
    readonly name: string,
    readonly context: BrowserContext,
    readonly page: Page,
    private readonly cdp: CDPSession,
    private readonly authenticatorId: string,
  ) {}

  static async create(
    browser: Browser,
    app: TestApp,
    name: string,
    problems: string[],
    opts: PersonOptions = {},
  ): Promise<Person> {
    const context = await browser.newContext({
      baseURL: app.url,
      viewport: opts.viewport ?? { width: 390, height: 844 },
      colorScheme: opts.colorScheme ?? 'light',
      ...(opts.signedInLike
        ? { storageState: await opts.signedInLike.context.storageState() }
        : {}),
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push(`[${name}] page error: ${e.message}`));
    page.on('console', (m) => {
      // Answers the tests expect (a wrong code, a used invite) log "Failed to load resource".
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) {
        problems.push(`[${name}] console error: ${m.text()}`);
      }
    });
    page.on('response', (r) => {
      if (r.status() >= 500) {
        problems.push(`[${name}] HTTP ${r.status()} ${r.request().method()} ${r.url()}`);
      }
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        // Approves every passkey prompt at once, like a tap on Face ID. Note that this includes
        // the autofill prompt on the sign-in screen, which a real person would have to pick.
        automaticPresenceSimulation: true,
      },
    });
    return new Person(name, context, page, cdp, authenticatorId);
  }

  /** Whether the phone approves passkey prompts by itself (see `create`). */
  async approvePasskeyPrompts(on: boolean): Promise<void> {
    await this.cdp.send('WebAuthn.setAutomaticPresenceSimulation', {
      authenticatorId: this.authenticatorId,
      enabled: on,
    });
  }

  async passkeyCount(): Promise<number> {
    const { credentials } = await this.cdp.send('WebAuthn.getCredentials', {
      authenticatorId: this.authenticatorId,
    });
    return credentials.length;
  }

  /** Puts copies of another person's passkeys on this device, like a synced password manager. */
  async copyPasskeysFrom(other: Person): Promise<void> {
    const { credentials } = await other.cdp.send('WebAuthn.getCredentials', {
      authenticatorId: other.authenticatorId,
    });
    for (const credential of credentials) {
      await this.cdp.send('WebAuthn.addCredential', {
        authenticatorId: this.authenticatorId,
        credential,
      });
    }
  }

  /** The value of this browser's session cookie, if it has one. */
  async sessionCookie(): Promise<string | null> {
    const cookies = await this.context.cookies();
    return cookies.find((c) => c.name.endsWith('dg_session'))?.value ?? null;
  }

  async close(): Promise<void> {
    await this.context.close();
  }
}

/** Everyone in one test file, so failures can be shown and browsers closed together. */
export class Cast {
  readonly people: Person[] = [];
  private problems: string[] = [];

  constructor(
    private readonly browser: Browser,
    readonly app: TestApp,
  ) {}

  async add(name: string, opts?: PersonOptions): Promise<Person> {
    const person = await Person.create(this.browser, this.app, name, this.problems, opts);
    this.people.push(person);
    return person;
  }

  /** Console errors, uncaught page errors and server errors seen since the last call. */
  takeProblems(): string[] {
    const found = this.problems;
    this.problems = [];
    return found;
  }

  /** On a failed test: a screenshot of every open screen, plus the server's output. */
  async attachFailure(testInfo: TestInfo): Promise<void> {
    for (const person of this.people) {
      if (person.page.isClosed()) continue;
      const body = await person.page.screenshot({ fullPage: true }).catch(() => null);
      if (body) {
        await testInfo.attach(`${person.name} at ${person.page.url()}`, {
          body,
          contentType: 'image/png',
        });
      }
    }
    await testInfo.attach('server output', { body: this.app.logs(), contentType: 'text/plain' });
  }

  async close(): Promise<void> {
    await Promise.all(this.people.map((p) => p.close().catch(() => undefined)));
  }
}

/** The path the page is on, for `expect(...).toHaveURL(at('/settings'))`. */
export function at(pathname: string): (url: URL) => boolean {
  return (url) => url.pathname === pathname;
}

/** Steps through the welcome screens after making an account, and skips the tour. */
export async function onboard(
  person: Person,
  opts: { nickname?: string; installed?: boolean } = {},
): Promise<void> {
  const { page } = person;
  await expect(page).toHaveURL(at('/welcome/profile'));
  if (opts.nickname) await page.getByLabel('Nickname').fill(opts.nickname);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(at('/welcome/install'));
  await page
    .getByRole('button', { name: opts.installed ? 'I’ve installed it' : 'Not now' })
    .click();
  await expect(page).toHaveURL(at('/welcome/notifications'));
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page).toHaveURL(at('/'));
  const tour = page.getByRole('region', { name: 'Quick tour' });
  await expect(tour).toBeVisible();
  await page.getByRole('button', { name: 'Skip tour' }).click();
  await expect(tour).toHaveCount(0);
}

/** A fresh install: enters the setup code and makes the owner's account (Dustin, "Dusty"). */
export async function setUpOwner(cast: Cast, opts?: PersonOptions): Promise<Person> {
  const owner = await cast.add('owner', opts);
  const { page } = owner;
  await page.goto('/');
  await expect(page).toHaveURL(at('/setup'));
  await page.getByLabel('Setup code').fill(SETUP_CODE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(at('/setup/account'));
  await page.getByLabel('First name').fill('Dustin');
  await page.getByLabel('Last name').fill('Hale');
  await page.getByRole('button', { name: 'Create a passkey' }).click();
  await onboard(owner, { nickname: 'Dusty', installed: true });
  return owner;
}

/** Makes an invite link on the members screen and returns it. */
export async function createInvite(admin: Person): Promise<string> {
  const { page } = admin;
  await page.goto('/admin/members');
  await page.getByRole('button', { name: 'Create invite link' }).click();
  const link = page.locator('.code-box span');
  await expect(link).toHaveText(/\/i\//);
  return (await link.textContent())!.trim();
}

/** Opens an invite link as a newcomer, makes their account and goes through onboarding. */
export async function joinWithInvite(
  cast: Cast,
  url: string,
  name: { first: string; last: string },
  opts?: PersonOptions,
): Promise<Person> {
  const person = await cast.add(name.first.toLowerCase(), opts);
  const { page } = person;
  await page.goto(url);
  await page.getByRole('link', { name: 'Get started' }).click();
  await expect(page).toHaveURL(/\/account$/);
  await page.getByLabel('First name').fill(name.first);
  await page.getByLabel('Last name').fill(name.last);
  await page.getByRole('button', { name: 'Create a passkey' }).click();
  await onboard(person);
  return person;
}
