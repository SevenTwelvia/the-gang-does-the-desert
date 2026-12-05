// SCRATCH (queue reviewer): looks at the upload queue and the Media parts of other screens.
// Delete before finishing.
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { Cast, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { addDays, callApi, campToday, makeTrip, myId, OFF_RAMP } from './support/trips';

const FILES = '/tmp/claude-0/s/697707889658/scratchpad/rq-files';
const SHOTS = '/tmp/claude-0/s/697707889658/scratchpad/rq-shots';
const f = (n: string) => path.join(FILES, n);

test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

let app: TestApp;
let cast: Cast;
let owner: Person;
let mari: Person;
let tripId: string;
let pastId: string;

async function shot(page: Page, name: string, full = true) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: full });
}

async function bigText(page: Page) {
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '30px';
  });
}

const errors: string[] = [];

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(owner), { first: 'Marisol', last: 'Vega' });
  const today = campToday();
  const me = await myId(owner.page);
  pastId = await makeTrip(owner.page, {
    name: 'Mirage',
    startDate: addDays(today, -20),
    endDate: addDays(today, -17),
    organizerIds: [me],
  });
  tripId = await makeTrip(owner.page, {
    name: 'Golden Hour',
    startDate: addDays(today, -1),
    endDate: addDays(today, 3),
    offRamp: OFF_RAMP,
    organizerIds: [me],
  });
  for (const p of [owner.page, mari.page]) {
    p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console: ${m.text()}`);
    });
  }
});

test.afterAll(async () => {
  console.log('ERRORS:\n' + errors.join('\n'));
  await cast?.close();
  await app?.stop();
});

test('upload screen: details, order, RAW, duplicates', async () => {
  const p = owner.page;
  await p.goto('/media/upload');
  await expect(p.getByRole('heading', { name: 'Upload', exact: true })).toBeVisible();
  await shot(p, 'u1-empty');
  // Details first.
  await p.getByRole('button', { name: /Add details to all/ }).click();
  await p.getByRole('textbox', { name: /Caption for all/ }).fill('Dust day');
  await p.getByRole('button', { name: 'Tag people' }).click();
  await p.getByRole('dialog', { name: 'Tag people' }).getByText('Marisol').click();
  await p.getByRole('button', { name: 'Done' }).click();
  await p.getByRole('button', { name: 'Add hashtag' }).click();
  await p.getByRole('textbox', { name: 'New hashtag' }).fill('#dust');
  await p.getByRole('button', { name: 'Add', exact: true }).click();
  await shot(p, 'u2-details');
  const chooser = p.waitForEvent('filechooser');
  await p.getByRole('button', { name: 'Choose photos & videos' }).click();
  await (
    await chooser
  ).setFiles([f('clip.MP4'), f('IMG_0001.JPG'), f('IMG_0002.JPG'), f('DSC_0001.NEF')]);
  await expect(p.getByRole('status').filter({ hasText: 'RAW photos' }).first()).toBeVisible();
  await shot(p, 'u3-going', false);
  await expect(p.getByRole('heading', { name: 'All uploaded' })).toBeVisible({ timeout: 60_000 });
  await shot(p, 'u4-done');
  const tl = await callApi<{
    items: Array<{ caption: string; hashtags: string[]; tagged: string[]; type: string }>;
  }>(p, 'GET', `/api/media?trip=${tripId}`);
  console.log('ITEMS', JSON.stringify(tl.items.map((i) => [i.type, i.caption, i.hashtags, i.tagged])));
  // Pick one again after clearing: a duplicate.
  await p.getByRole('button', { name: 'Clear finished' }).click();
  const chooser2 = p.waitForEvent('filechooser');
  await p.getByRole('button', { name: 'Choose photos & videos' }).click();
  await (await chooser2).setFiles([f('IMG_0001.JPG')]);
  await expect(p.getByText('Skipped 1 duplicate')).toBeVisible({ timeout: 30_000 });
  await expect(p.getByText('Already uploaded by you')).toBeVisible();
  await shot(p, 'u5-dup');
  // Dark, desktop, big text.
  await p.emulateMedia({ colorScheme: 'dark' });
  await shot(p, 'u6-dark');
  await p.setViewportSize({ width: 1440, height: 900 });
  await shot(p, 'u7-desktop', false);
  await p.emulateMedia({ colorScheme: 'light' });
  await p.setViewportSize({ width: 390, height: 844 });
  await bigText(p);
  await shot(p, 'u8-bigtext');
  await p.reload();
});

test('offline, reload in the middle, needs-file', async () => {
  const p = owner.page;
  await p.goto('/');
  await p.evaluate(() => navigator.serviceWorker.ready);
  await expect(p.getByRole('link', { name: /Upload/ }).first()).toBeVisible();
  await p.context().setOffline(true);
  await p.getByRole('link', { name: /Upload/ }).first().click();
  await expect(p.getByText('No signal right now')).toBeVisible();
  const chooser = p.waitForEvent('filechooser');
  await p.getByRole('button', { name: 'Choose photos & videos' }).click();
  await (await chooser).setFiles([f('IMG_0003.JPG')]);
  await expect(p.getByText('Waiting for signal')).toBeVisible();
  await shot(p, 'o1-offline', false);
  await p.reload();
  await p.waitForTimeout(3000);
  await shot(p, 'o2-offline-reloaded', false);
  await p.context().setOffline(false);
  await p.goto('/media/upload');
  await expect(p.getByRole('heading', { name: 'All uploaded' })).toBeVisible({ timeout: 30_000 });
  // A big video, reload while it goes.
  await p.route('**/api/uploads/*?offset=*', async (route) => {
    await new Promise((r) => setTimeout(r, 400));
    await route.continue().catch(() => undefined);
  });
  const chooser2 = p.waitForEvent('filechooser');
  await p.getByRole('button', { name: 'Choose photos & videos' }).click();
  await (await chooser2).setFiles([f('big.MP4')]);
  await expect(p.getByText(/Uploading \d+%/)).toBeVisible({ timeout: 20_000 });
  await shot(p, 'o3-big', false);
  await p.waitForTimeout(2000);
  await p.reload();
  await expect(p.getByText(/Uploading \d+%|Waiting|Finishing/).first()).toBeVisible({
    timeout: 20_000,
  });
  await shot(p, 'o4-big-reloaded', false);
  await p.unroute('**/api/uploads/*?offset=*');
  await expect(p.getByRole('heading', { name: 'All uploaded' })).toBeVisible({ timeout: 90_000 });
  const ups = await callApi<{ items: Array<{ type: string }> }>(p, 'GET', `/api/media?trip=${tripId}`);
  console.log('COUNT AFTER BIG', ups.items.length);
});

test('home, desktop drop, trip setup, profile, search, chat', async () => {
  const p = owner.page;
  // Wait for processing.
  await expect
    .poll(
      async () => {
        const tl = await callApi<{ items: Array<{ status: string }> }>(
          p,
          'GET',
          `/api/media?trip=${tripId}`,
        );
        return tl.items.filter((i) => i.status === 'ready').length;
      },
      { timeout: 150_000 },
    )
    .toBeGreaterThanOrEqual(4);
  await p.goto('/');
  await shot(p, 'h1-home-during');
  await p.emulateMedia({ colorScheme: 'dark' });
  await shot(p, 'h2-home-during-dark');
  await p.emulateMedia({ colorScheme: 'light' });
  await bigText(p);
  await shot(p, 'h3-home-bigtext');
  // Desktop home: synthetic drop.
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.goto('/');
  const card = p.locator('.upload-drop-card');
  await card.scrollIntoViewIfNeeded();
  await shot(p, 'h4-desktop-home', false);
  // A drag without files does nothing.
  await card.dispatchEvent('dragenter', { dataTransfer: await p.evaluateHandle(() => new DataTransfer()) });
  await shot(p, 'h5-desktop-textdrag', false);
  const dt = await p.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], 'drop-a.jpg', { type: 'image/jpeg' }));
    d.items.add(new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 5, 6])], 'drop-b.jpg', { type: 'image/jpeg' }));
    return d;
  });
  await card.dispatchEvent('dragenter', { dataTransfer: dt });
  await shot(p, 'h6-desktop-dragging', false);
  await card.dispatchEvent('drop', { dataTransfer: dt });
  await expect(p.getByText(/2 added to the upload queue for/)).toBeVisible();
  await shot(p, 'h7-desktop-dropped', false);
  await p.locator('.drop-note').getByRole('button', { name: 'Change trip' }).click();
  await p.waitForTimeout(12_000);
  await shot(p, 'h8-sheet', false);
  console.log('DIALOGS', await p.evaluate(() => [...document.querySelectorAll('dialog')].map((d) => `${d.open} ${d.getAttribute('aria-label') ?? d.textContent?.slice(0, 40)} ${JSON.stringify(d.getBoundingClientRect())}`).join('\n')));
  const mb = p.getByRole('dialog', { name: 'Upload these to' }).getByRole('button', { name: /Mirage/ });
  const box = (await mb.boundingBox())!;
  console.log('HIT', await p.evaluate(({ x, y }) => {
    const el = document.querySelector('dialog[open] button.row') ?? document.elementFromPoint(x, y);
    let chain = '';
    for (let e: Element | null = el; e; e = e.parentElement) chain += `${e.tagName}.${e.className} ${getComputedStyle(e).pointerEvents} ${e.hasAttribute('inert')}\n`;
    return chain;
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 }));
  await mb.click({ timeout: 5000 });
  await expect(p.getByText(/2 added to the upload queue for .*Mirage/)).toBeVisible();
  await p.waitForTimeout(15_000);
  const mir = await callApi<{ items: Array<{ status: string; caption: string }> }>(
    p,
    'GET',
    `/api/media?trip=${pastId}`,
  );
  console.log('MIRAGE ITEMS', mir.items.length);
  // Trip setup cover.
  await p.goto(`/trips/${tripId}/setup`);
  await p.getByRole('button', { name: 'Pick from Media' }).click();
  await shot(p, 't1-cover-sheet', false);
  await p.getByRole('button', { name: /Use as cover/ }).first().click();
  await shot(p, 't2-cover-set');
  // Profile.
  await p.setViewportSize({ width: 390, height: 844 });
  const me = await myId(p);
  await p.goto(`/people/${me}`);
  await shot(p, 'p1-profile');
  // Search.
  await p.goto('/search?q=dust');
  await shot(p, 's1-search');
  // Past trip.
  await p.goto(`/trips/${pastId}`);
  await shot(p, 'pt1-past');
  // Chat: share an item, then hide it.
  const tl = await callApi<{ items: Array<{ id: string; type: string; status: string }> }>(
    p,
    'GET',
    `/api/media?trip=${tripId}`,
  );
  const photoItem = tl.items.find((i) => i.type === 'photo' && i.status === 'ready')!;
  await callApi(p, 'POST', `/api/media/items/${photoItem.id}/share`, {
    clientId: 'share-1234567890',
    text: 'Look at this',
  });
  await mari.page.goto('/chat');
  await mari.page.waitForTimeout(1500);
  await shot(mari.page, 'c1-chat-share', false);
  await callApi(p, 'PUT', `/api/media/items/${photoItem.id}/hidden`, { hidden: true });
  await mari.page.waitForTimeout(2500);
  await shot(mari.page, 'c2-chat-share-hidden', false);
});
