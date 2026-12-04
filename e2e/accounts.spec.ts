import { expect, test } from '@playwright/test';
import { SETUP_CODE, startApp, type TestApp } from './support/app';
import { Cast, at, createInvite, joinWithInvite, onboard, type Person } from './support/people';

// One install, used by each step in turn: the owner sets it up, invites a member, and so on.
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'saguaro-lantern-quiver-87';

let app: TestApp;
let cast: Cast;
let owner: Person;
let mari: Person;
let newPhone: Person;
let inviteUrl: string;

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
});

test.afterAll(async () => {
  await cast?.close();
  await app?.stop();
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) await cast.attachFailure(testInfo);
  expect(cast.takeProblems(), 'console errors, page errors or server errors').toEqual([]);
});

test('a fresh install asks for the setup code and refuses a wrong one', async () => {
  owner = await cast.add('owner');
  const { page } = owner;
  await page.goto('/');
  await expect(page).toHaveURL(at('/setup'));
  await page.getByLabel('Setup code').fill('NOPE-NOPE');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText("That setup code doesn't match.", { exact: false })).toBeVisible();
  await expect(page).toHaveURL(at('/setup'));
});

test('the owner makes an account with a passkey and is welcomed', async () => {
  const { page } = owner;
  // Codes are forgiving: any case, spaces or dashes.
  await page.getByLabel('Setup code').fill(SETUP_CODE.toLowerCase().replaceAll('-', ' '));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(at('/setup/account'));
  await page.getByLabel('First name').fill('Dustin');
  await page.getByLabel('Last name').fill('Hale');
  await expect(page.getByLabel('Username')).toHaveValue('dustin.hale');
  await page.getByRole('button', { name: 'Create a passkey' }).click();
  await onboard(owner, { nickname: 'Dusty', installed: true });
  await expect(page.getByRole('heading', { name: 'Hi, Dusty', exact: true })).toBeVisible();
  expect(await owner.passkeyCount()).toBe(1);
});

test('an invite link brings in one member, and the owner sees them arrive live', async () => {
  inviteUrl = await createInvite(owner);
  expect(inviteUrl.startsWith(`${app.url}/i/`)).toBe(true);
  await expect(owner.page.getByRole('img', { name: 'QR code for the invite link' })).toBeVisible();
  await owner.page.goto('/');
  await expect(owner.page.getByRole('heading', { name: 'Hi, Dusty' })).toBeVisible();

  mari = await joinWithInvite(cast, inviteUrl, { first: 'Marisol', last: 'Vega' });
  await expect(mari.page.getByRole('heading', { name: 'Hi, Marisol', exact: true })).toBeVisible();
  await expect(mari.page.getByRole('link', { name: /Dusty/ })).toBeVisible();
  // No reload: the live channel tells the owner's open app.
  await expect(owner.page.getByRole('link', { name: /Marisol/ })).toBeVisible();
});

test('a used invite link says so', async () => {
  const latecomer = await cast.add('latecomer');
  await latecomer.page.goto(inviteUrl);
  await expect(
    latecomer.page.getByText(
      'This invite has expired or was already used. Ask an admin for a new one.',
    ),
  ).toBeVisible();
  await expect(latecomer.page.getByRole('link', { name: 'Get started' })).toHaveCount(0);
});

test('anyone can change a nickname; the person sees it live, with who changed it', async () => {
  await owner.page.getByRole('link', { name: /Marisol/ }).click();
  await expect(owner.page).toHaveURL(/\/people\/[^/]+$/);
  await owner.page.getByRole('button', { name: 'Change nickname' }).click();
  await owner.page.getByLabel('New nickname').fill('Mari');
  await owner.page.getByRole('button', { name: /^Save/ }).click();
  await expect(owner.page.getByText('Set by you', { exact: false }).first()).toBeVisible();

  await expect(mari.page.getByRole('heading', { name: 'Hi, Mari', exact: true })).toBeVisible();
});

test('an admin’s recovery code lets a member in on a new phone, and signs out the old one', async () => {
  await owner.page.goto('/admin/members');
  await owner.page.getByRole('button', { name: /Mari/ }).first().click();
  await owner.page.getByRole('button', { name: 'Issue recovery code' }).click();
  const code = (await owner.page.locator('.big-code').textContent())!.trim();
  expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  await owner.page.keyboard.press('Escape');
  // The member hears about it at once.
  await expect(mari.page.getByText('Recovery code made for your account')).toBeVisible();

  // From here on Mari's old phone waits for a tap, as a real one would on the sign-in screen.
  await mari.approvePasskeyPrompts(false);

  newPhone = await cast.add('new phone');
  const { page } = newPhone;
  await page.goto('/');
  await expect(page).toHaveURL(at('/sign-in'));
  await page.getByRole('button', { name: 'Use a recovery code' }).click();
  await page.getByLabel('Username').fill('marisol.vega');
  await page.getByLabel('Recovery code').fill(code.toLowerCase().replace('-', ' '));
  await page.getByRole('button', { name: 'Sign in with code' }).click();
  await expect(page).toHaveURL(at('/recover/finish'));
  await page.getByRole('button', { name: 'Create a passkey' }).click();
  await expect(page.getByRole('heading', { name: 'Hi, Mari', exact: true })).toBeVisible();
  await expect(page.getByText('Recovery code used')).toBeVisible();
  await expect(
    page.getByText('If a phone was lost, remove its passkey', { exact: false }),
  ).toBeVisible();
  expect(await newPhone.passkeyCount()).toBe(1);

  await expect(mari.page).toHaveURL(at('/sign-in'));
});

test('a password sign-in is refused for an account that has no password', async () => {
  const { page } = mari;
  await page.getByLabel('Username').fill('marisol.vega');
  await page.getByLabel('Password', { exact: true }).fill('not-a-real-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByText("That username and password don't match.")).toBeVisible();
  await expect(page).toHaveURL(at('/sign-in'));
});

test('after signing out, passkey autofill signs straight back in', async () => {
  const { page } = newPhone;
  await page.goto('/settings');
  await expect(page.getByText('Marisol Vega')).toBeVisible();
  const before = await newPhone.sessionCookie();
  expect(before).not.toBeNull();
  await page.getByRole('button', { name: /Sign out/ }).click();
  // The virtual phone answers the sign-in screen's autofill prompt by itself, which brings
  // the person back to where they were, with a new session.
  await expect.poll(() => newPhone.sessionCookie()).not.toBe(before);
  await expect.poll(() => newPhone.sessionCookie()).not.toBeNull();
  await expect(page).toHaveURL(at('/settings'));
  await expect(page.getByText('Marisol Vega')).toBeVisible();
});

test('a laptop without passkey autofill signs in with the passkey button', async () => {
  const laptop = await cast.add('laptop', { viewport: { width: 1280, height: 800 } });
  await laptop.context.addInitScript(() => {
    PublicKeyCredential.isConditionalMediationAvailable = async () => false;
  });
  await laptop.copyPasskeysFrom(owner);
  await laptop.page.goto('/');
  await expect(laptop.page).toHaveURL(at('/sign-in'));
  await laptop.page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(laptop.page.getByRole('heading', { name: 'Hi, Dusty', exact: true })).toBeVisible();
});

test('a backup password works on a phone with no passkey', async () => {
  await owner.page.goto('/settings/password');
  await owner.page.getByRole('button', { name: 'Add', exact: true }).click();
  await owner.page.getByLabel('New password for dustin.hale').fill(PASSWORD);
  await owner.page.getByRole('button', { name: 'Save password' }).click();
  await expect(owner.page.getByText('Password is set')).toBeVisible();

  // (A sign-in on a new device would also alert the owner, but not in an account's first
  // hour, while people set up the Home Screen app. The server tests cover that alert.)
  const borrowed = await cast.add('borrowed phone');
  await borrowed.page.goto('/sign-in');
  await borrowed.page.getByLabel('Username').fill('dustin.hale');
  await borrowed.page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await borrowed.page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    borrowed.page.getByRole('heading', { name: 'Hi, Dusty', exact: true }),
  ).toBeVisible();
  expect(await borrowed.passkeyCount()).toBe(0);
});

test('members can’t open admin screens', async () => {
  const { page, context } = newPhone;
  await page.goto('/admin/members');
  await expect(page.getByRole('heading', { name: 'Nothing out here' })).toBeVisible();
  const res = await context.request.get('/api/admin/members');
  expect(res.status()).toBe(403);
});

test('leaving the group signs the member out, and the gang list updates live', async () => {
  // Her passkey stops working once she has left; keep the phone from retrying it unasked.
  await newPhone.approvePasskeyPrompts(false);
  await owner.page.goto('/');
  await expect(owner.page.getByRole('link', { name: /Mari/ })).toBeVisible();

  const { page } = newPhone;
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Leave the group' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Leave the group' }).click();
  await expect(page).toHaveURL(at('/sign-in'));
  expect(await newPhone.sessionCookie()).toBeNull();

  await expect(owner.page.getByRole('link', { name: /Mari/ })).toHaveCount(0);
});
