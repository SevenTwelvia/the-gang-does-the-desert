import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { mediaKeys } from '../../api/media';
import { useMarkSeen } from './Media';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the Media badge while Media is open', () => {
  it('clears again when others add photos while it’s on screen', async () => {
    let fresh = 0;
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (path === '/api/media/seen' && init?.method === 'POST') {
        seen.push(path);
        fresh = 0;
      }
      return new Response(JSON.stringify({ count: fresh }), {
        headers: { 'content-type': 'application/json' },
      });
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useMarkSeen(), { wrapper });
    await waitFor(() => expect(seen).toHaveLength(1));
    await waitFor(() => expect(client.getQueryData(mediaKeys.badge)).toEqual({ count: 0 }));
    // Someone uploads (a live 'media-changed' refetches the badge): Media is still open.
    fresh = 3;
    await act(() => client.invalidateQueries({ queryKey: mediaKeys.badge }));
    await waitFor(() => expect(seen).toHaveLength(2));
    await waitFor(() => expect(client.getQueryData(mediaKeys.badge)).toEqual({ count: 0 }));
  });
});
