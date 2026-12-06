import type { Locator, Page } from '@playwright/test';
import type { PrizesView } from '../../shared/src/prizes';
import { callApi } from './trips';

// More Prizes helpers, for e2e/prizes-more.spec.ts and the layout checks (the main ones are in
// ./prizes.ts).

/** Suggests a category (members and people going, before the list is finalized). */
export function suggestApi(
  page: Page,
  tripId: string,
  s: { name: string; emoji: string; description?: string },
): Promise<PrizesView> {
  return callApi<PrizesView>(page, 'POST', '/api/prizes/suggestions', { tripId, ...s });
}

/** The alerts at the top of Prizes ("Sam nominated you for Funniest"). */
export function prizeAlerts(page: Page): Locator {
  return page.getByRole('region', { name: 'Prize alerts' });
}

/** The sheet that's open now (a `<dialog>`), whatever its name. */
export function openSheet(page: Page): Locator {
  return page.locator('dialog[open]');
}
