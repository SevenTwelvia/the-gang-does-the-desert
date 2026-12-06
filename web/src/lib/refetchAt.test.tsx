import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { prizeKeys } from '../api/prizes';
import { useRefetchAt } from './refetchAt';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('refetching Prizes when voting opens or closes', () => {
  it('still refetches when the clock ticks between the close time and the refetch', () => {
    vi.useFakeTimers();
    const start = Date.now();
    // Voting closes 14 s from now; the screen's 15 s clock ticks 1 s later, before the refetch
    // (1.5 s after the close) is due.
    const closes = start + 14_000;
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useRefetchAt([closes]), { wrapper });
    const refetched = () =>
      invalidate.mock.calls.some(
        ([f]) => JSON.stringify(f?.queryKey) === JSON.stringify(prizeKeys.all),
      );
    act(() => vi.advanceTimersByTime(15_000));
    expect(refetched()).toBe(false);
    act(() => vi.advanceTimersByTime(1_000));
    expect(refetched()).toBe(true);
  });
});
