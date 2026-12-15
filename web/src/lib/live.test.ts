import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { chatKeys, resetChatSession, useOnlineUsers } from '../api/chat';
import { mediaKeys } from '../api/media';
import { prizeKeys } from '../api/prizes';
import { handle, refreshAfterReconnect } from './live';

afterEach(() => {
  resetChatSession();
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

describe('live events that change who may do what in Prizes', () => {
  const prizes = JSON.stringify(prizeKeys.all);
  const invalidated = (type: 'trips-changed' | 'people-changed') => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    handle(client, { type }, 'me');
    return invalidate.mock.calls.map(([f]) => JSON.stringify(f?.queryKey));
  };

  it('refetches Prizes after an RSVP or organizer change (trips-changed)', () => {
    const keys = invalidated('trips-changed');
    expect(keys).toContain(prizes);
    expect(keys).toContain(JSON.stringify(chatKeys.members));
  });

  it('refetches Prizes after a role change (people-changed)', () => {
    expect(invalidated('people-changed')).toContain(prizes);
  });
});

describe('online presence over the live channel', () => {
  it('seeds online users on hello and updates them on presence events', () => {
    const client = new QueryClient();
    const { result, rerender } = renderHook(() => useOnlineUsers());
    expect([...result.current]).toEqual([]);

    handle(client, { type: 'hello', userId: 'me', serverTime: 1, online: ['me', 'u2'] }, 'me');
    rerender();
    expect([...result.current].sort()).toEqual(['me', 'u2']);

    handle(client, { type: 'presence', userId: 'u3', online: true }, 'me');
    rerender();
    expect([...result.current].sort()).toEqual(['me', 'u2', 'u3']);

    handle(client, { type: 'presence', userId: 'u2', online: false }, 'me');
    rerender();
    expect([...result.current].sort()).toEqual(['me', 'u3']);
  });
});
