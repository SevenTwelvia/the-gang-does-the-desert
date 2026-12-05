import { expect, type Page } from '@playwright/test';

/** Camp's time zone in the tests (the test server runs in it too). */
export const CAMP_TZ = 'America/Los_Angeles';

/** Exit 42, a made-up off-ramp in the Mojave. */
export const OFF_RAMP = { name: 'Exit 42 · Old Mine Rd', lat: 34.8461, lon: -116.3209 };

/** Today's date at camp, as YYYY-MM-DD. */
export function campToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: CAMP_TZ }).format(new Date());
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Calls the app's API as whoever is signed in on this page. */
export async function callApi<T = unknown>(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const result = await page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers: {
          'x-requested-with': 'fetch',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, data: (await res.json()) as unknown };
    },
    { method, path, body },
  );
  expect(result.status, `${method} ${path}: ${JSON.stringify(result.data)}`).toBeLessThan(300);
  return result.data as T;
}

export interface TripInput {
  name: string;
  startDate: string;
  endDate: string;
  description?: string;
  offRamp?: { name: string; lat: number; lon: number };
  organizerIds: string[];
}

/** Makes a trip through the API (for tests about other screens). */
export async function makeTrip(page: Page, input: TripInput): Promise<string> {
  const { trip } = await callApi<{ trip: { id: string } }>(page, 'POST', '/api/trips', input);
  return trip.id;
}

export async function myId(page: Page): Promise<string> {
  return (await callApi<{ me: { id: string } }>(page, 'GET', '/api/me')).me.id;
}

/** Text to match exactly in a regular expression ("Pledges (2)" has brackets in it). */
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Picks an option on a segmented control (they're radio buttons under the hood). */
export async function pick(page: Page, group: string, option: string): Promise<void> {
  await page
    .getByRole('group', { name: group })
    .locator('label')
    .filter({ hasText: new RegExp(`^${literal(option)}$`) })
    .click();
}
