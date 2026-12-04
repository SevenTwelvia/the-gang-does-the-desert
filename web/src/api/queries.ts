import { MutationCache, QueryCache, QueryClient, useQuery } from '@tanstack/react-query';
import type {
  AdminMember,
  AppNotification,
  Bootstrap,
  InviteSummary,
  Me,
  PasskeyInfo,
  Person,
  PersonProfile,
  PushStatus,
  SecuritySummary,
} from '@dg/shared/client';
import { api, isApiError } from './client';

export const keys = {
  bootstrap: ['bootstrap'] as const,
  people: ['people'] as const,
  person: (id: string) => ['people', id] as const,
  passkeys: ['passkeys'] as const,
  admin: ['admin'] as const,
  members: ['admin', 'members'] as const,
  invites: ['admin', 'invites'] as const,
  security: ['admin', 'security'] as const,
  notifications: ['notifications'] as const,
  push: ['push'] as const,
};

export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    // A session that ended elsewhere (signed out, removed, expired) sends people to sign-in.
    queryCache: new QueryCache({
      onError: (err) => isApiError(err, 'unauthorized') && signedOut(client),
    }),
    mutationCache: new MutationCache({
      onError: (err) => isApiError(err, 'unauthorized') && signedOut(client),
    }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (count, err) => isApiError(err, 'network') && count < 2,
      },
      mutations: { retry: false },
    },
  });
  return client;
}

export function signedOut(client: QueryClient): void {
  client.setQueryData<Bootstrap>(keys.bootstrap, (b) => (b ? { ...b, me: null } : b));
  client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'bootstrap' });
}

export function setMe(client: QueryClient, me: Me): void {
  client.setQueryData<Bootstrap>(keys.bootstrap, (b) =>
    b ? { ...b, me, setupRequired: false } : b,
  );
}

/** How far the server's clock is ahead of this device's, from the last bootstrap. */
let clockSkew = 0;

/** The server's idea of now: "recently confirmed" and expiry times come from its clock. */
export function serverNow(): number {
  return Date.now() + clockSkew;
}

export function useBootstrap() {
  return useQuery({
    queryKey: keys.bootstrap,
    queryFn: async () => {
      const sent = Date.now();
      const b = await api.get<Bootstrap>('/api/bootstrap');
      clockSkew = b.serverTime - Math.round((sent + Date.now()) / 2);
      return b;
    },
    staleTime: 60_000,
  });
}

export function usePeople() {
  return useQuery({
    queryKey: keys.people,
    queryFn: () => api.get<{ people: Person[] }>('/api/people').then((r) => r.people),
  });
}

export function usePerson(id: string) {
  return useQuery({
    queryKey: keys.person(id),
    queryFn: () =>
      api
        .get<{ person: PersonProfile }>(`/api/people/${encodeURIComponent(id)}`)
        .then((r) => r.person),
  });
}

export function usePasskeys() {
  return useQuery({
    queryKey: keys.passkeys,
    queryFn: () => api.get<{ passkeys: PasskeyInfo[] }>('/api/me/passkeys').then((r) => r.passkeys),
  });
}

export function useMembers() {
  return useQuery({
    queryKey: keys.members,
    queryFn: () => api.get<{ members: AdminMember[] }>('/api/admin/members').then((r) => r.members),
  });
}

export function useInvites() {
  return useQuery({
    queryKey: keys.invites,
    queryFn: () =>
      api.get<{ invites: InviteSummary[] }>('/api/admin/invites').then((r) => r.invites),
  });
}

export function useSecurity() {
  return useQuery({
    queryKey: keys.security,
    queryFn: () => api.get<SecuritySummary>('/api/admin/security'),
  });
}

export function useNotifications() {
  return useQuery({
    queryKey: keys.notifications,
    queryFn: () =>
      api
        .get<{ notifications: AppNotification[] }>('/api/notifications')
        .then((r) => r.notifications),
  });
}

export function usePushStatus() {
  return useQuery({ queryKey: keys.push, queryFn: () => api.get<PushStatus>('/api/push') });
}
