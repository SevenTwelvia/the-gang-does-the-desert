// Prizes' phase changes with the clock, not with a live event: this refetches Prizes (the
// screens, the tab's dot and Home's Vote tile) when voting opens or closes while the app is open.
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { prizesChanged } from '../api/prizes';
import { serverNow } from '../api/queries';
import { useNow } from '../session';

/**
 * Refetches Prizes at the next of these times that is still ahead.
 */
export function useRefetchAt(times: Array<number | null | undefined>): void {
  const client = useQueryClient();
  const now = useNow(15_000);
  const next = times
    .filter((t): t is number => typeof t === 'number' && t > now)
    .sort((a, b) => a - b)[0];
  useEffect(() => {
    if (next === undefined) return;
    const wait = next - serverNow() + 1500;
    // Timers can't wait longer than about 24 days; the clock check above catches up later.
    if (wait > 2 ** 31 - 1) return;
    const t = window.setTimeout(() => prizesChanged(client), Math.max(1000, wait));
    return () => window.clearTimeout(t);
  }, [next, client]);
}
