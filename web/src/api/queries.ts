import {
  MutationCache,
  QueryCache,
  QueryClient,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import type {
  AdminMember,
  AppNotification,
  Bootstrap,
  Debt,
  HomeData,
  MoneyFilter,
  MoneyHistoryPage,
  PoolDetail,
  Trip,
  TripMoney,
  TripSetupData,
  TripSummary,
  WeatherReport,
  InviteSummary,
  Me,
  PasskeyInfo,
  Person,
  PersonProfile,
  PushStatus,
  SecuritySummary,
} from '@dg/shared/client';
import { measureClock, serverNow } from '../lib/clock';
import { forgetSaved, withSaved } from '../lib/saved';
import { resetChatSession } from './chat';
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
  /** Every kind of alert, newest first (invalidating it refreshes the account alerts too). */
  notifications: ['notifications'] as const,
  /** Only alerts about the viewer's account, kept apart so money alerts can't push them out. */
  accountAlerts: ['notifications', 'account'] as const,
  /** Only money alerts (Home's cards), kept apart so other alerts can't push them out. */
  moneyAlerts: ['notifications', 'money'] as const,
  push: ['push'] as const,
  home: ['home'] as const,
  trips: ['trips'] as const,
  trip: (id: string) => ['trips', id] as const,
  tripSetup: (id: string) => ['trips', id, 'setup'] as const,
  weather: (id: string, from?: string, to?: string) =>
    ['trips', id, 'weather', from ?? '', to ?? ''] as const,
  /** Everything in Money starts with 'money', so one invalidation refreshes all of it. */
  moneyAll: ['money'] as const,
  /** A trip's money; no trip means the current one. */
  money: (tripId?: string) => ['money', 'trip', tripId ?? ''] as const,
  pool: (id: string) => ['money', 'pool', id] as const,
  moneyHistory: (tripId: string | undefined, filter: MoneyFilter, pool?: string) =>
    ['money', 'history', tripId ?? '', filter, pool ?? ''] as const,
  owing: (tripId: string, to: string) => ['money', 'owing', tripId, to] as const,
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
  forgetSaved();
  resetChatSession();
  client.setQueryData<Bootstrap>(keys.bootstrap, (b) => (b ? { ...b, me: null } : b));
  client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'bootstrap' });
}

export function setMe(client: QueryClient, me: Me): void {
  client.setQueryData<Bootstrap>(keys.bootstrap, (b) =>
    b ? { ...b, me, setupRequired: false } : b,
  );
}

export { serverNow };

export function useBootstrap() {
  return useQuery({
    queryKey: keys.bootstrap,
    queryFn: () =>
      withSaved('bootstrap', async () => {
        const sent = Date.now();
        const b = await api.get<Bootstrap>('/api/bootstrap');
        measureClock(b.serverTime, sent);
        return b;
      }),
    staleTime: 60_000,
    // With nothing to show yet (server down, Wi-Fi still connecting, no saved copy), keep
    // trying, so "Can't reach the app" clears by itself once the server is back.
    refetchInterval: (q) => (q.state.data ? false : 5_000),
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

/** The newest 50 alerts of every kind (Home picks the unread money ones from it). */
export function useNotifications(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: keys.notifications,
    enabled: opts.enabled ?? true,
    queryFn: () =>
      api
        .get<{ notifications: AppNotification[] }>('/api/notifications')
        .then((r) => r.notifications),
  });
}

/** Money alerts (new pools, payments, reminders): Home shows the newest unread ones. */
export function useMoneyAlerts(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: keys.moneyAlerts,
    enabled: opts.enabled ?? true,
    queryFn: () =>
      api
        .get<{ notifications: AppNotification[] }>('/api/notifications?kind=money')
        .then((r) => r.notifications),
  });
}

/** Alerts about the viewer's own account (a new sign-in, a recovery code): Home and Settings. */
export function useAccountAlerts() {
  return useQuery({
    queryKey: keys.accountAlerts,
    queryFn: () =>
      api
        .get<{ notifications: AppNotification[] }>('/api/notifications?kind=account')
        .then((r) => r.notifications),
  });
}

export function usePushStatus() {
  return useQuery({ queryKey: keys.push, queryFn: () => api.get<PushStatus>('/api/push') });
}

// ---- Trips and weather (saved for the drive, see lib/saved.ts) ----

export function useHome() {
  return useQuery({
    queryKey: keys.home,
    queryFn: () => withSaved('home', () => api.get<HomeData>('/api/home')),
  });
}

export function useTrips() {
  return useQuery({
    queryKey: keys.trips,
    queryFn: () => api.get<{ trips: TripSummary[] }>('/api/trips').then((r) => r.trips),
  });
}

export function useTrip(id: string) {
  return useQuery({
    queryKey: keys.trip(id),
    queryFn: () =>
      withSaved(`trip:${id}`, () =>
        api.get<{ trip: Trip }>(`/api/trips/${encodeURIComponent(id)}`).then((r) => r.trip),
      ),
  });
}

export function useTripSetup(id: string | undefined) {
  return useQuery({
    queryKey: keys.tripSetup(id ?? ''),
    enabled: Boolean(id),
    queryFn: () => api.get<TripSetupData>(`/api/trips/${encodeURIComponent(id!)}/setup`),
  });
}

/** A trip's weather: its own dates, or other dates from the date picker (not saved). */
export function useWeather(id: string | undefined, range?: { from: string; to: string }) {
  return useQuery({
    queryKey: keys.weather(id ?? '', range?.from, range?.to),
    enabled: Boolean(id),
    staleTime: 10 * 60_000,
    retry: (count, err) => isApiError(err, 'network') && count < 2,
    queryFn: () => {
      const path = `/api/trips/${encodeURIComponent(id!)}/weather`;
      if (range) {
        const q = new URLSearchParams(range).toString();
        return api.get<{ weather: WeatherReport }>(`${path}?${q}`).then((r) => r.weather);
      }
      return withSaved(`weather:${id}`, () =>
        api.get<{ weather: WeatherReport }>(path).then((r) => r.weather),
      );
    },
  });
}

/** After a trip changes: Home, the trip, its setup and its weather all reload. */
export function tripsChanged(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: keys.home });
  void client.invalidateQueries({ queryKey: keys.trips });
  // Even splits follow who's going, so an RSVP can change everyone's share.
  void client.invalidateQueries({ queryKey: keys.moneyAll });
  // An RSVP decides who votes (and the turnout count), and the organizer list who runs the
  // ceremony: Prizes reloads too. The literal key is prizeKeys.all (api/prizes imports this file).
  void client.invalidateQueries({ queryKey: ['prizes'] });
}

// ---- Money ----

/** A trip's money: the current trip's, or another trip's (a past trip's Money tab). */
export function useMoney(tripId?: string | null, opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: keys.money(tripId ?? undefined),
    enabled: opts.enabled ?? true,
    queryFn: () =>
      api.get<TripMoney>(
        tripId ? `/api/money?${new URLSearchParams({ trip: tripId })}` : '/api/money',
      ),
  });
}

export function fetchPool(id: string): Promise<PoolDetail> {
  return api.get<{ pool: PoolDetail }>(`/api/pools/${encodeURIComponent(id)}`).then((r) => r.pool);
}

export function usePool(id: string) {
  return useQuery({ queryKey: keys.pool(id), queryFn: () => fetchPool(id) });
}

/** Everyone who owes one collector on a trip ("Paying for someone else?"). */
export function useOwing(tripId: string, to: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.owing(tripId, to),
    enabled,
    queryFn: () =>
      api
        .get<{ debts: Debt[] }>(`/api/money/owing?${new URLSearchParams({ trip: tripId, to })}`)
        .then((r) => r.debts),
  });
}

/** The change history, newest first, a page at a time ("Show earlier changes"). */
export function useMoneyHistory(tripId: string | undefined, filter: MoneyFilter, pool?: string) {
  return useInfiniteQuery({
    queryKey: keys.moneyHistory(tripId, filter, pool),
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams();
      if (tripId) q.set('trip', tripId);
      if (filter !== 'all') q.set('filter', filter);
      if (pool) q.set('pool', pool);
      if (pageParam) q.set('before', String(pageParam));
      return api.get<MoneyHistoryPage>(`/api/money/history?${q}`);
    },
    getNextPageParam: (last) => last.nextBefore,
  });
}

/** After any money change: every money screen and Home's card (and the tab badge) reload. */
export function moneyChanged(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: keys.moneyAll });
  void client.invalidateQueries({ queryKey: keys.home });
  // Dealing with a payment can mark its alerts read (cancelling it, say).
  void client.invalidateQueries({ queryKey: keys.moneyAlerts });
}
