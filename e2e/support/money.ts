import type { Locator, Page } from '@playwright/test';
import { callApi } from './trips';

/** What a new pool needs (POST /api/pools); amounts are in cents. */
export interface PoolInput {
  name: string;
  mode: 'pledge' | 'even' | 'optin';
  /** Marked bought for the goal straight after it's made. */
  bought?: boolean;
  goalCents: number;
  payBy?: string;
  buyOn?: string;
  collectorId?: string;
  notes?: string;
  link?: string;
  items?: { name: string; qty: number; unitCents: number }[];
}

/** Starts a pool through the API (for tests about other things) and returns its id. */
export async function newPool(page: Page, tripId: string, input: PoolInput): Promise<string> {
  const { bought, ...rest } = input;
  const { pool } = await callApi<{ pool: { id: string } }>(page, 'POST', '/api/pools', {
    tripId,
    ...rest,
  });
  if (bought) {
    await callApi(page, 'POST', `/api/pools/${pool.id}/bought`, {
      ...(input.mode === 'pledge' ? {} : { finalCents: input.goalCents }),
    });
  }
  return pool.id;
}

/** "I paid" through the API: returns the payment's id. */
export async function payApi(
  page: Page,
  input: {
    tripId: string;
    to: string;
    cents: number;
    kind?: 'pay' | 'refund';
    forUserId?: string;
    parts?: { poolId: string; cents: number }[];
  },
): Promise<string> {
  const { payment } = await callApi<{ payment: { id: string } }>(
    page,
    'POST',
    '/api/payments',
    input,
  );
  return payment.id;
}

/** The recipient's answer to a payment, through the API. */
export async function answer(
  page: Page,
  paymentId: string,
  action: 'confirm' | 'dispute' | 'undo',
): Promise<void> {
  await callApi(page, 'POST', `/api/payments/${paymentId}/${action}`);
}

/** Going or not going; organizers and admins can answer for someone else (past trips too). */
export async function rsvp(
  page: Page,
  tripId: string,
  status: 'going' | 'not_going',
  userId?: string,
): Promise<void> {
  await callApi(page, 'PUT', `/api/trips/${tripId}/rsvp`, {
    status,
    ...(userId ? { userId } : {}),
  });
}

/** A guest invite for one trip, made by an admin. */
export async function guestInvite(admin: Page, tripId: string): Promise<string> {
  const { url } = await callApi<{ url: string }>(admin, 'POST', '/api/admin/invites', {
    kind: 'guest',
    tripId,
  });
  return url;
}

/** The answer's status code, for requests that are meant to be refused. */
export async function apiStatus(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
): Promise<number> {
  const res = await page.request.fetch(path, {
    method,
    headers: { 'x-requested-with': 'fetch' },
    ...(body === undefined ? {} : { data: body }),
  });
  return res.status();
}

/** A PNG made on the spot in the browser: one colour, any size. */
export async function pngBytes(
  page: Page,
  opts: { width?: number; height?: number; color?: string } = {},
): Promise<Buffer> {
  const bytes = await page.evaluate(
    async ({ width, height, color }) => {
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#222222';
      ctx.fillRect(width / 10, height / 10, width / 2, height / 20);
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    },
    { width: opts.width ?? 120, height: opts.height ?? 180, color: opts.color ?? '#f4efe6' },
  );
  return Buffer.from(bytes);
}

/** Puts a receipt photo on a pool through the API (as the phone does once it's resized). */
export async function uploadReceipt(
  page: Page,
  poolId: string,
  png: Buffer,
): Promise<{ pool: { receipt: { id: string; url: string } | null } }> {
  const result = await page.evaluate(
    async ({ poolId, bytes }) => {
      const res = await fetch(`/api/pools/${poolId}/receipt`, {
        method: 'PUT',
        headers: { 'x-requested-with': 'fetch', 'content-type': 'image/png' },
        body: new Uint8Array(bytes),
      });
      return { status: res.status, data: (await res.json()) as unknown };
    },
    { poolId, bytes: Array.from(png) },
  );
  if (result.status >= 300) throw new Error(`Receipt upload: ${JSON.stringify(result.data)}`);
  return result.data as { pool: { receipt: { id: string; url: string } | null } };
}

/** "Thu, Jan 20", the way the app shows a date at camp. */
export function dayLabel(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** "Jan 20" */
export function monthDay(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** The Money tab on a phone, or the Money link in the sidebar on a desktop. */
export function moneyTab(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Money/ });
}

/** Whether an image has loaded, and how big it is ("2000x1000"). */
export function imageSize(image: Locator): Promise<string> {
  return image.evaluate((img: HTMLImageElement) =>
    img.complete && img.naturalWidth ? `${img.naturalWidth}x${img.naturalHeight}` : 'not loaded',
  );
}
