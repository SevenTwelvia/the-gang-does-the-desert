// Prizes data (requirements §9, design/briefs/PRIZES-BUILD.md): query keys, reads and changes.
// Changes answer the trip's view (the list, the close time, the ceremony) or one category's view
// (votes, nominees, evidence); `viewChanged` / `categoryChanged` store the answer and refresh the
// rest. Other people's changes, and every ceremony step, arrive as the live 'prizes-changed'
// event, which only says "refetch": what each person may see is decided by the server.

import { useQuery, type QueryClient } from '@tanstack/react-query';
import type {
  AppNotification,
  CategoryKinds,
  CeremonyView,
  NomineeKind,
  PrizeCategoryView,
  PrizePickList,
  PrizesBadge,
  PrizesView,
} from '@dg/shared/client';
import { api } from './client';
import { keys } from './queries';

export const prizeKeys = {
  /** Everything in Prizes starts with 'prizes', so one invalidation refreshes all of it. */
  all: ['prizes'] as const,
  /** A trip's Desert Olympics; no trip means the current one. */
  view: (tripId?: string) => ['prizes', 'view', tripId ?? ''] as const,
  category: (id: string) => ['prizes', 'category', id] as const,
  badge: ['prizes', 'badge'] as const,
  pick: (tripId: string, kind: 'media' | 'message' | 'people', purpose: string, q: string) =>
    ['prizes', 'pick', tripId, kind, purpose, q] as const,
  /** Prize alerts: with the other notifications, so they refresh with them. */
  alerts: ['notifications', 'prizes'] as const,
  /**
   * The last TV code this phone got for a trip, kept so the Present on TV sheet shows it again
   * after closing (the server says to reuse it). Only ever set, never fetched: outside 'prizes'
   * so a refresh of Prizes leaves it alone.
   */
  tvCode: (tripId: string) => ['tv-code', tripId] as const,
};

/** A TV code from Present on TV. */
export interface TvJoinCode {
  code: string;
  expiresAt: number;
}

const enc = encodeURIComponent;

// Votes and phases change while the app sits in a pocket: coming back always asks again.
const fresh = { staleTime: 10_000, refetchOnWindowFocus: 'always' as const };

// ---- Reads ----

export function usePrizes(tripId?: string, opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: prizeKeys.view(tripId),
    enabled: opts.enabled ?? true,
    ...fresh,
    queryFn: () => api.get<PrizesView>(`/api/prizes${tripId ? `?trip=${enc(tripId)}` : ''}`),
  });
}

export function usePrizeCategory(id: string) {
  return useQuery({
    queryKey: prizeKeys.category(id),
    ...fresh,
    queryFn: () => api.get<PrizeCategoryView>(`/api/prizes/categories/${enc(id)}`),
  });
}

/** The Prizes tab's dot: a vote waiting, or a live ceremony. */
export function usePrizesBadge(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: prizeKeys.badge,
    enabled: opts.enabled ?? true,
    ...fresh,
    queryFn: () => api.get<PrizesBadge>('/api/prizes/badge'),
  });
}

/** Pickers for nominees and evidence (only `kind`'s list comes back filled). */
export function usePrizePick(
  tripId: string,
  kind: 'media' | 'message' | 'people',
  opts: { purpose?: 'nominate' | 'evidence'; q?: string; enabled?: boolean } = {},
) {
  const purpose = opts.purpose ?? 'nominate';
  const q = opts.q?.trim() ?? '';
  return useQuery({
    queryKey: prizeKeys.pick(tripId, kind, purpose, q),
    enabled: opts.enabled ?? true,
    queryFn: () => {
      const params = new URLSearchParams({ trip: tripId, kind, purpose });
      if (q) params.set('q', q);
      return api.get<PrizePickList>(`/api/prizes/pick?${params}`);
    },
  });
}

/** Prize alerts, newest first: shown at the top of Prizes for people who may not have push. */
export function usePrizeAlerts(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: prizeKeys.alerts,
    enabled: opts.enabled ?? true,
    queryFn: () =>
      api
        .get<{ notifications: AppNotification[] }>('/api/notifications?kind=prizes')
        .then((r) => r.notifications),
  });
}

// ---- Cache upkeep ----

/** Something changed in a trip's Desert Olympics (live 'prizes-changed'): refetch what shows it. */
export function prizesChanged(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: prizeKeys.all });
  // Home's vote line and winners strip, and Trip setup's close time.
  void client.invalidateQueries({ queryKey: keys.home });
  void client.invalidateQueries({ queryKey: prizeKeys.alerts });
  // A ceremony starting (or results out) locks the close time, and only 'prizes-changed' says so.
  // Any trip's setup ['trips', id, 'setup'], not its weather or page.
  void client.invalidateQueries({
    queryKey: keys.trips,
    predicate: (q) => q.queryKey[2] === 'setup',
  });
}

/** The viewer changed the list or the close time: store the trip's view, refresh the rest. */
export function viewChanged(client: QueryClient, view: PrizesView, asked?: string): PrizesView {
  client.setQueryData(prizeKeys.view(asked), view);
  void client.invalidateQueries({
    queryKey: prizeKeys.all,
    predicate: (q) => !(q.queryKey[1] === 'view' && q.queryKey[2] === (asked ?? '')),
  });
  void client.invalidateQueries({ queryKey: keys.home });
  return view;
}

/** The viewer voted, nominated or added evidence: store the category, refresh the ballot. */
export function categoryChanged(client: QueryClient, view: PrizeCategoryView): PrizeCategoryView {
  client.setQueryData(prizeKeys.category(view.category.id), view);
  void client.invalidateQueries({
    queryKey: prizeKeys.all,
    predicate: (q) => !(q.queryKey[1] === 'category' && q.queryKey[2] === view.category.id),
  });
  void client.invalidateQueries({ queryKey: keys.home });
  return view;
}

// ---- Changes ----

export interface CategoryInput {
  name: string;
  description: string;
  emoji: string;
  loser: boolean;
  kinds: CategoryKinds;
  crown: boolean;
}

export interface EvidenceInput {
  reason?: string;
  mediaIds?: string[];
  messageIds?: string[];
}

export interface NomineeInput {
  kind: NomineeKind;
  userIds?: string[];
  name?: string;
  forText?: string;
  mediaId?: string;
  messageId?: string;
  evidence?: EvidenceInput;
}

const trip = (id: string) => `/api/prizes/trips/${enc(id)}`;

export const prizesApi = {
  // The list (organizers and admins, before voting opens).
  addCategory: (tripId: string, body: CategoryInput & { suggestionId?: string }) =>
    api.post<PrizesView>('/api/prizes/categories', { tripId, ...body }),
  editCategory: (id: string, body: Partial<CategoryInput>) =>
    api.patch<PrizesView>(`/api/prizes/categories/${enc(id)}`, body),
  removeCategory: (id: string) => api.del<PrizesView>(`/api/prizes/categories/${enc(id)}`),
  reorder: (tripId: string, ids: string[]) =>
    api.put<PrizesView>('/api/prizes/order', { tripId, ids }),
  copyCategories: (tripId: string) => api.post<PrizesView>(`${trip(tripId)}/copy-categories`),
  finalize: (tripId: string, finalized: boolean) =>
    api.put<PrizesView>(`${trip(tripId)}/finalized`, { finalized }),
  // Suggestions (members and people going, until the list is final).
  suggest: (tripId: string, body: { name: string; description: string; emoji: string }) =>
    api.post<PrizesView>('/api/prizes/suggestions', { tripId, ...body }),
  plusOne: (id: string, on: boolean) =>
    api.put<PrizesView>(`/api/prizes/suggestions/${enc(id)}/plus`, { on }),
  removeSuggestion: (id: string) => api.del<PrizesView>(`/api/prizes/suggestions/${enc(id)}`),
  /** null: back to the default (10 PM the night before the trip ends). */
  moveClose: (tripId: string, closesAt: number | null) =>
    api.put<PrizesView>(`${trip(tripId)}/close`, { closesAt }),
  // Voting (people going, while voting is open).
  vote: (categoryId: string, body: { nomineeId: string } | { skip: true } | { clear: true }) =>
    api.put<PrizeCategoryView>(`/api/prizes/categories/${enc(categoryId)}/vote`, body),
  nominate: (categoryId: string, body: NomineeInput) =>
    api.post<PrizeCategoryView>(`/api/prizes/categories/${enc(categoryId)}/nominees`, body),
  removeNominee: (id: string) => api.del<PrizeCategoryView>(`/api/prizes/nominees/${enc(id)}`),
  addEvidence: (nomineeId: string, body: EvidenceInput) =>
    api.post<PrizeCategoryView>(`/api/prizes/nominees/${enc(nomineeId)}/evidence`, body),
  removeEvidence: (id: string) => api.del<PrizeCategoryView>(`/api/prizes/evidence/${enc(id)}`),
  // The ceremony (organizers and admins, once voting has closed).
  startCeremony: (tripId: string) => api.post<CeremonyView>(`${trip(tripId)}/ceremony/start`),
  revealAll: (tripId: string) => api.post<PrizesView>(`${trip(tripId)}/reveal`),
  tvCode: (tripId: string) => api.post<TvJoinCode>(`${trip(tripId)}/tv-code`),
  stopTv: (tripId: string) => api.del<void>(`${trip(tripId)}/tv`),
};
