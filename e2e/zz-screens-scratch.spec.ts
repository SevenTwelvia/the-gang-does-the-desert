// SCRATCH (screens agent): looks at the Media screens; delete before finishing.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startApp, type TestApp } from './support/app';
import { Cast, createInvite, joinWithInvite, setUpOwner, type Person } from './support/people';
import { addDays, callApi, campToday, makeTrip, myId, OFF_RAMP } from './support/trips';

const FILES = '/tmp/claude-0/s/697707889658/scratchpad/files';
const SHOTS = '/tmp/claude-0/s/697707889658/scratchpad/shots';

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

let app: TestApp;
let cast: Cast;
let owner: Person;
let mari: Person;
let tripId: string;

async function upload(
  page: Page,
  file: string,
  mime: string,
  body: { caption?: string; hashtags?: string[]; tags?: string[] },
): Promise<string> {
  const b64 = fs.readFileSync(path.join(FILES, file)).toString('base64');
  return page.evaluate(
    async ({ b64, mime, name, tripId, body }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const h = { 'x-requested-with': 'fetch', 'content-type': 'application/json' };
      const up = await (
        await fetch('/api/uploads', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({ purpose: 'media', mime, size: bytes.length, tripId, name }),
        })
      ).json();
      const r = await fetch(`/api/uploads/${up.id}?offset=0`, {
        method: 'PUT',
        headers: { 'x-requested-with': 'fetch', 'content-type': 'application/octet-stream' },
        body: bytes,
      });
      if (!r.ok) throw new Error(await r.text());
      const item = await (
        await fetch('/api/media', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({ tripId, uploadId: up.id, ...body }),
        })
      ).json();
      return item.id as string;
    },
    { b64, mime, name: file, tripId, body },
  );
}

async function shot(page: Page, name: string, full = true) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: full });
}

test.beforeAll(async ({ browser }) => {
  app = await startApp();
  cast = new Cast(browser, app);
  owner = await setUpOwner(cast);
  mari = await joinWithInvite(cast, await createInvite(owner), { first: 'Marisol', last: 'Vega' });
  const today = campToday();
  tripId = await makeTrip(owner.page, {
    name: 'Golden Hour',
    startDate: addDays(today, -1),
    endDate: addDays(today, 3),
    offRamp: OFF_RAMP,
    organizerIds: [await myId(owner.page)],
  });
});

test.afterAll(async () => {
  await cast?.close();
  await app?.stop();
});

test('looks at Media', async () => {
  const p = owner.page;
  const m = mari.page;
  const mariId = (await callApi<{ me: { id: string } }>(m, 'GET', '/api/bootstrap')).me.id;
  const ids: string[] = [];
  ids.push(await upload(p, 'photo-orange.jpg', 'image/jpeg', { caption: 'Golden hour from the ridge', hashtags: ['firstnight'], tags: [mariId] }));
  ids.push(await upload(m, 'photo-blue.jpg', 'image/jpeg', { caption: 'Star trails, 2 hrs', hashtags: ['stars'] }));
  ids.push(await upload(m, 'photo-green.jpg', 'image/jpeg', { caption: 'Tent city is up', hashtags: ['tentcity', 'firstnight'] }));
  ids.push(await upload(p, 'photo-purple.jpg', 'image/jpeg', { caption: '' }));
  ids.push(await upload(p, 'clip.mp4', 'video/mp4', { caption: 'Dust wall incoming', hashtags: ['dust'] }));
  await upload(p, 'broken.jpg', 'image/jpeg', { caption: 'broken' });
  // Wait for processing.
  await expect
    .poll(
      async () => {
        const tl = await callApi<{ items: Array<{ status: string }> }>(p, 'GET', '/api/media');
        return tl.items.filter((i) => i.status === 'ready').length;
      },
      { timeout: 120_000 },
    )
    .toBeGreaterThanOrEqual(5);
  // Favorites and a comment.
  for (const id of ids.slice(0, 3)) {
    await callApi(p, 'PUT', `/api/media/items/${id}/favorite`, { on: true });
    await callApi(m, 'PUT', `/api/media/items/${id}/favorite`, { on: true });
  }
  await callApi(m, 'POST', `/api/media/items/${ids[0]}/comments`, { body: 'Cover-worthy.' });
  await callApi(m, 'PUT', `/api/media/items/${ids[0]}/reactions`, { emoji: '❤️', on: true });
  await callApi(m, 'POST', `/api/media/items/${ids[0]}/takedown`, { reason: 'My eyes are closed' });

  await p.goto('/media');
  await expect(p.getByRole('heading', { name: 'Media', level: 1 })).toBeVisible();
  await expect(p.getByRole('link', { name: /Golden hour from the ridge, by/ })).toBeVisible();
  await shot(p, 'phone-media');

  // Filter by hashtag.
  await p.getByRole('button', { name: '#firstnight' }).click();
  await shot(p, 'phone-media-tag', false);
  await p.getByRole('button', { name: '#firstnight' }).click();

  // The viewer.
  await p.getByRole('link', { name: /Golden hour from the ridge, by/ }).click();
  await expect(p.getByRole('button', { name: 'More options' })).toBeVisible();
  await shot(p, 'phone-viewer', false);
  await p.locator('.media-viewer').evaluate((el) => el.scrollTo(0, 99999));
  await shot(p, 'phone-viewer-bottom', false);
  await p.locator('.media-viewer').evaluate((el) => el.scrollTo(0, 0));
  await p.getByRole('button', { name: /comment/ }).first().click();
  await shot(p, 'phone-viewer-comments', true);
  await p.getByRole('button', { name: 'More options' }).click();
  await shot(p, 'phone-viewer-menu', false);
  await p.keyboard.press('Escape');
  await p.keyboard.press('ArrowRight');
  await shot(p, 'phone-viewer-next', false);
  // The video.
  await p.goto(`/media/item/${ids[4]}`);
  await p.getByRole('button', { name: /Play video/ }).click();
  await p.waitForTimeout(1500);
  await shot(p, 'phone-viewer-video', false);

  await p.goto(`/media/best?trip=${tripId}`);
  await expect(p.getByRole('heading', { name: /Best of \d/, level: 2 })).toBeVisible();
  await shot(p, 'phone-best');
  await p.getByRole('button', { name: 'Select' }).click();
  await p.getByRole('button', { name: /Star trails/ }).click();
  await shot(p, 'phone-best-select', false);

  // Delete one, then the trash.
  await callApi(p, 'DELETE', `/api/media/items/${ids[3]}`);
  await p.goto(`/media/trash?trip=${tripId}`);
  await shot(p, 'phone-trash');
  await p.getByRole('link', { name: /deleted/ }).first().click();
  await shot(p, 'phone-trash-item', false);

  // Desktop.
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.goto('/media');
  await expect(p.getByRole('complementary', { name: 'Selected photo or video' })).toBeVisible();
  await shot(p, 'desktop-media', false);
  await p.getByRole('button', { name: /People filter/ }).click();
  await shot(p, 'desktop-media-people', false);
  await p.keyboard.press('Escape');
  await p.getByRole('button', { name: /Golden hour from the ridge/ }).click();
  await shot(p, 'desktop-media-panel', false);
  await p.getByRole('button', { name: 'Select' }).click();
  await p.getByRole('button', { name: /Star trails/ }).click();
  await shot(p, 'desktop-media-select', false);
  await p.goto(`/media/item/${ids[0]}`);
  await shot(p, 'desktop-viewer', false);

  // Dark.
  await p.emulateMedia({ colorScheme: 'dark' });
  await p.goto('/media');
  await shot(p, 'desktop-media-dark', false);
  await p.setViewportSize({ width: 390, height: 844 });
  await p.goto('/media');
  await shot(p, 'phone-media-dark');

  // Largest text.
  await p.emulateMedia({ colorScheme: 'light' });
  await p.evaluate(() => {
    document.documentElement.style.fontSize = '30px';
  });
  await shot(p, 'phone-media-bigtext');
  await p.goto(`/media/item/${ids[0]}`);
  await p.evaluate(() => {
    document.documentElement.style.fontSize = '30px';
  });
  await shot(p, 'phone-viewer-bigtext');

  // Mari's view of the owner's item (take-down asked).
  await m.goto(`/media/item/${ids[0]}`);
  await shot(m, 'mari-viewer');
  await m.locator('.media-viewer').evaluate((el) => el.scrollTo(0, 99999));
  await shot(m, 'mari-viewer-bottom', false);
});
