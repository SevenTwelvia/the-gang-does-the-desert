// The ceremony and the Hall of Fame (requirements §9; design/briefs/PRIZES-BUILD.md "The
// ceremony"). Phones and presenter mode ask for the ceremony again on the live 'prizes-changed'
// event (their keys start with 'prizes'); the TV has no account and no live channel, so it asks
// every TV_POLL_MS with its own TV sign-in.

import { useQuery, type QueryClient } from '@tanstack/react-query';
import { TV_POLL_MS, type CeremonyView, type HallOfFame } from '@dg/shared/client';
import { api, isApiError } from './client';
import { prizeKeys } from './prizes';

const enc = encodeURIComponent;

export const ceremonyKeys = {
  ceremony: (tripId: string) => ['prizes', 'ceremony', tripId] as const,
  hall: ['prizes', 'hall'] as const,
  /** Not under 'prizes': the TV isn't a person, and signing out mustn't matter to it. */
  tv: ['tv', 'ceremony'] as const,
};

export function useCeremony(tripId: string | undefined) {
  return useQuery({
    queryKey: ceremonyKeys.ceremony(tripId ?? ''),
    staleTime: 5_000,
    refetchOnWindowFocus: 'always',
    queryFn: () =>
      api.get<CeremonyView>(`/api/prizes/ceremony${tripId ? `?trip=${enc(tripId)}` : ''}`),
  });
}

export function useHallOfFame() {
  return useQuery({
    queryKey: ceremonyKeys.hall,
    staleTime: 30_000,
    queryFn: () => api.get<HallOfFame>('/api/prizes/hall'),
  });
}

/**
 * The TV's ceremony, asked for every TV_POLL_MS, failed loads included. null: this browser has
 * no TV sign-in (never had one, or it ended): the code form shows. A 401 here is the TV's own, so it's answered
 * inside the query and never reaches the app's "signed out" handling.
 */
export function useTvCeremony() {
  return useQuery({
    queryKey: ceremonyKeys.tv,
    // Keeps asking while it has no answer yet (a first load that failed: the app restarting, a
    // proxy hiccup) as well as during a ceremony; stops only at "no TV sign-in", where the code
    // form waits for a person.
    refetchInterval: (q) => (q.state.data === null ? false : TV_POLL_MS),
    refetchOnReconnect: 'always',
    refetchIntervalInBackground: true,
    staleTime: 0,
    retry: (count, err) => isApiError(err, 'network') && count < 2,
    queryFn: async (): Promise<CeremonyView | null> => {
      try {
        return await api.get<CeremonyView>('/api/tv/ceremony');
      } catch (err) {
        if (isApiError(err, 'unauthorized')) return null;
        throw err;
      }
    },
  });
}

export const ceremonyApi = {
  step: (tripId: string, action: 'next' | 'back' | 'finish') =>
    api.post<CeremonyView>(`/api/prizes/trips/${enc(tripId)}/ceremony/step`, { action }),
  takeOver: (tripId: string) =>
    api.post<CeremonyView>(`/api/prizes/trips/${enc(tripId)}/ceremony/host`),
  tvJoin: (code: string) => api.post<CeremonyView>('/api/tv/join', { code }),
  tvLeave: () => api.del<void>('/api/tv/session'),
};

/** The host moved the ceremony: store the step (under the key it was asked by), refresh the rest. */
export function ceremonyChanged(client: QueryClient, view: CeremonyView, asked?: string): void {
  const key = asked ?? '';
  client.setQueryData(ceremonyKeys.ceremony(key), view);
  void client.invalidateQueries({
    queryKey: prizeKeys.all,
    predicate: (q) => !(q.queryKey[1] === 'ceremony' && q.queryKey[2] === key),
  });
}
