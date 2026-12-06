import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import type {
  CategoryKinds,
  CeremonyView,
  PrizeCategoryView,
  PrizeNominee,
  PrizesView,
} from '../../shared/src/prizes';
import type { MediaItem } from '../../shared/src/media';
import { uploadMediaApi, waitReady, type MediaFile } from './media';
import { pngBytes } from './money';
import { addDays, callApi, campToday, makeTrip } from './trips';

// Prizes through the API, for setting up and checking (the screens are what the specs drive).
// Voting opens at midnight camp time on the trip's first day, and the category list locks then,
// so a trip is made starting tomorrow (its list can change), then moved to start today (voting
// is open). Closing voting moves the close time to now rather than waiting.

const enc = encodeURIComponent;

export interface CategoryInput {
  name: string;
  emoji: string;
  description?: string;
  loser?: boolean;
  kinds?: CategoryKinds;
  crown?: boolean;
}

export interface PrizeTrip {
  tripId: string;
  /** Category ids by name. */
  categories: Record<string, string>;
}

/**
 * A trip with Prizes: made by `organizer` (whose page also answers for `organizerIds`), with
 * these categories, everyone on `going` RSVPed going. `open` (the default) moves it to start
 * today so voting is open; otherwise it starts tomorrow (before voting: the list can change).
 */
export async function setupPrizeTrip(
  organizer: Page,
  opts: {
    name?: string;
    organizerIds: string[];
    going?: Page[];
    categories?: CategoryInput[];
    open?: boolean;
    /** Days the trip lasts (default 3). */
    days?: number;
  },
): Promise<PrizeTrip> {
  const today = campToday();
  const days = opts.days ?? 3;
  const tripId = await makeTrip(organizer, {
    name: opts.name ?? 'Golden Hour',
    startDate: addDays(today, 1),
    endDate: addDays(today, days),
    organizerIds: opts.organizerIds,
  });
  for (const p of opts.going ?? []) {
    await callApi(p, 'PUT', `/api/trips/${tripId}/rsvp`, { status: 'going' });
  }
  for (const c of opts.categories ?? []) await addCategory(organizer, tripId, c);
  if (opts.open ?? true) await openVoting(organizer, tripId);
  return { tripId, categories: await categoryIds(organizer, tripId) };
}

/** Moves the trip to start today (camp time), which opens voting and locks the list. */
export async function openVoting(organizer: Page, tripId: string): Promise<void> {
  await callApi(organizer, 'PATCH', `/api/trips/${tripId}`, { startDate: campToday() });
  expect((await prizesView(organizer, tripId)).phase).toBe('voting');
}

/** Adds a category (organizers and admins, before voting opens) and answers its id. */
export async function addCategory(
  organizer: Page,
  tripId: string,
  input: CategoryInput,
): Promise<string> {
  const view = await callApi<PrizesView>(organizer, 'POST', '/api/prizes/categories', {
    tripId,
    ...input,
  });
  return view.categories.find((c) => c.name === input.name)!.id;
}

/** A trip's Desert Olympics as this person sees them. */
export function prizesView(page: Page, tripId: string): Promise<PrizesView> {
  return callApi<PrizesView>(page, 'GET', `/api/prizes?trip=${enc(tripId)}`);
}

/** One category as this person sees it. */
export function categoryView(page: Page, categoryId: string): Promise<PrizeCategoryView> {
  return callApi<PrizeCategoryView>(page, 'GET', `/api/prizes/categories/${enc(categoryId)}`);
}

/** Category ids by name. */
export async function categoryIds(page: Page, tripId: string): Promise<Record<string, string>> {
  const view = await prizesView(page, tripId);
  return Object.fromEntries(view.categories.map((c) => [c.name, c.id]));
}

export interface NomineeBody {
  kind: PrizeNominee['kind'];
  userIds?: string[];
  name?: string;
  forText?: string;
  mediaId?: string;
  messageId?: string;
  evidence?: { reason?: string; mediaIds?: string[]; messageIds?: string[] };
}

/** Adds a nominee through the API (people going, while voting is open) and answers its id. */
export async function nominate(page: Page, categoryId: string, body: NomineeBody): Promise<string> {
  const before = new Set((await categoryView(page, categoryId)).nominees.map((n) => n.id));
  const view = await callApi<PrizeCategoryView>(
    page,
    'POST',
    `/api/prizes/categories/${enc(categoryId)}/nominees`,
    body,
  );
  return view.nominees.find((n) => !before.has(n.id))!.id;
}

/** A vote for a nominee, a skip, or clearing it. */
export async function vote(
  page: Page,
  categoryId: string,
  pick: string | 'skip' | 'clear',
): Promise<PrizeCategoryView> {
  const body =
    pick === 'skip' ? { skip: true } : pick === 'clear' ? { clear: true } : { nomineeId: pick };
  return callApi<PrizeCategoryView>(
    page,
    'PUT',
    `/api/prizes/categories/${enc(categoryId)}/vote`,
    body,
  );
}

/** Evidence on a nominee: a reason, photos and videos, or chat messages. */
export function addEvidence(
  page: Page,
  nomineeId: string,
  body: { reason?: string; mediaIds?: string[]; messageIds?: string[] },
): Promise<PrizeCategoryView> {
  return callApi<PrizeCategoryView>(
    page,
    'POST',
    `/api/prizes/nominees/${enc(nomineeId)}/evidence`,
    body,
  );
}

/**
 * Closes voting by moving the close time (organizers and admins). Without `at` it closes now
 * (a time in the past closes it at once); `at` in the future moves it there.
 */
export async function closeVoting(
  organizer: Page,
  tripId: string,
  at?: number,
): Promise<PrizesView> {
  const view = await callApi<PrizesView>(
    organizer,
    'PUT',
    `/api/prizes/trips/${enc(tripId)}/close`,
    {
      closesAt: at ?? Date.now() - 1000,
    },
  );
  if (at === undefined) {
    await expect.poll(async () => (await prizesView(organizer, tripId)).phase).toBe('closed');
  }
  return view;
}

// ---- The ceremony ----

export function ceremonyView(page: Page, tripId: string): Promise<CeremonyView> {
  return callApi<CeremonyView>(page, 'GET', `/api/prizes/ceremony?trip=${enc(tripId)}`);
}

export function startCeremony(organizer: Page, tripId: string): Promise<CeremonyView> {
  return callApi<CeremonyView>(
    organizer,
    'POST',
    `/api/prizes/trips/${enc(tripId)}/ceremony/start`,
  );
}

/** The host's next, back or finish. */
export function ceremonyStep(
  host: Page,
  tripId: string,
  action: 'next' | 'back' | 'finish',
): Promise<CeremonyView> {
  return callApi<CeremonyView>(host, 'POST', `/api/prizes/trips/${enc(tripId)}/ceremony/step`, {
    action,
  });
}

/** "Reveal all results": skips the ceremony, everything is revealed and it's done. */
export function revealAll(organizer: Page, tripId: string): Promise<PrizesView> {
  return callApi<PrizesView>(organizer, 'POST', `/api/prizes/trips/${enc(tripId)}/reveal`);
}

/** A TV code from the host's sheet, through the API. */
export async function tvCode(organizer: Page, tripId: string): Promise<string> {
  return (
    await callApi<{ code: string }>(organizer, 'POST', `/api/prizes/trips/${enc(tripId)}/tv-code`)
  ).code;
}

// ---- Media for Photo of the Trip ----

/**
 * Uploads a small PNG (made in the browser) to the trip's Media and waits until it's processed:
 * nominees and evidence take only ready photos. Real processing needs libvips (as in CI).
 */
export async function uploadPhoto(
  page: Page,
  tripId: string,
  opts: { caption?: string; color?: string; name?: string } = {},
): Promise<MediaItem> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-prize-photo-'));
  try {
    const name = opts.name ?? `prize-${Date.now().toString(36)}.png`;
    const file: MediaFile = {
      path: path.join(dir, name),
      name,
      mime: 'image/png',
      takenAt: Date.now() - 60_000,
    };
    fs.writeFileSync(
      file.path,
      await pngBytes(page, { width: 320, height: 240, color: opts.color ?? '#e8a33c' }),
    );
    const item = await uploadMediaApi(page, tripId, file, {
      ...(opts.caption ? { caption: opts.caption } : {}),
    });
    return await waitReady(page, item.id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- The screens ----

/** The Prizes tab on a phone, or the Prizes link in the sidebar on a desktop. */
export function prizesTab(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Prizes/ });
}

/** Opens a trip's Prizes and waits for its heading ("Desert Olympics 2027"). */
export async function openPrizes(page: Page, tripId?: string): Promise<void> {
  await page.goto(tripId ? `/prizes?trip=${enc(tripId)}` : '/prizes');
  await expect(page.getByRole('heading', { name: /^Desert Olympics \d{4}$/ })).toBeVisible();
}

/** Opens one category (Vote) and waits for its name. */
export async function openCategory(page: Page, categoryId: string, name: string): Promise<void> {
  await page.goto(`/prizes/c/${enc(categoryId)}`);
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}

/** A nominee's radio button in a category (by its title, or its whole label for one you're in). */
export function nomineeRadio(page: Page | Locator, name: string | RegExp): Locator {
  return page.getByRole('radiogroup').first().getByRole('radio', { name });
}

/** The "Organizer tools" fold on Prizes, opened if someone folded it shut (it starts open). */
export async function openOrganizerTools(page: Page): Promise<Locator> {
  const fold = page.getByRole('region', { name: 'Organizer tools' });
  const head = fold.getByRole('button', { name: /^Organizer tools/ });
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  return fold;
}

// ---- Secrecy ----

/**
 * What in a Prizes answer would give other people's votes away: results, tallies, ballots,
 * counts per nominee. Answers the paths where any shows (empty: nothing leaks).
 */
export function leaks(body: unknown, where = '$'): string[] {
  const found: string[] = [];
  const walk = (v: unknown, at: string) => {
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${at}[${i}]`));
      return;
    }
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const here = `${at}.${k}`;
      if (['result', 'results', 'winners', 'winnerVotes'].includes(k) && x !== null) {
        found.push(here);
      } else if (['votes', 'voters', 'rows', 'tally', 'skipped'].includes(k) && x !== undefined) {
        // A ballot's own progress ({ voted, skipped, waiting }) is the viewer's, not a leak.
        if (!(k === 'skipped' && typeof x === 'number' && at.endsWith('.progress'))) {
          found.push(here);
        }
      }
      walk(x, here);
    }
  };
  walk(body, where);
  return found;
}

/**
 * Keeps every Prizes answer this page gets (its JSON), so a test can check later that none
 * gave other people's votes away. Answers a function that reads what was kept.
 */
export function recordPrizeAnswers(
  page: Page,
): () => Promise<Array<{ url: string; body: unknown }>> {
  const pending: Promise<{ url: string; body: unknown } | null>[] = [];
  page.on('response', (r) => {
    const url = r.url();
    if (!/\/api\/(prizes|tv|home)\b/.test(new URL(url).pathname)) return;
    if (!(r.headers()['content-type'] ?? '').includes('json')) return;
    pending.push(
      r
        .json()
        .then((body: unknown) => ({ url, body }))
        .catch(() => null),
    );
  });
  return async () =>
    (await Promise.all(pending)).filter((x): x is { url: string; body: unknown } => !!x);
}
