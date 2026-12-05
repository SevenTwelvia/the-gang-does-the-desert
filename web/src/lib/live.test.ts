import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { mediaKeys } from '../api/media';
import { refreshAfterReconnect } from './live';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('after a live reconnect', () => {
  it('refetches Media too, since its live events may have been missed', async () => {
    // The chat's catch-up asks the server; nothing answers here.
    vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    refreshAfterReconnect(client);
    const keys = invalidate.mock.calls.map(([f]) => JSON.stringify(f?.queryKey));
    expect(keys).toContain(JSON.stringify(mediaKeys.all));
    await new Promise((r) => setTimeout(r, 0));
  });
});
