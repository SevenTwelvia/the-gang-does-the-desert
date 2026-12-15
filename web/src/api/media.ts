// Media data (requirements §7, design/briefs/MEDIA-BUILD.md): query keys, reads and the changes.
// Every change answers the item as the server now has it; `itemChanged` puts it in the cache and
// refreshes the lists that show it. Other people's changes arrive as the live 'media-changed'
// event (`mediaChanged`).

import { keepPreviousData, useQuery, type QueryClient } from '@tanstack/react-query';
import type {
  AppNotification,
  ChatMessage,
  MediaBadge,
  MediaCheckResult,
  MediaItem,
  MediaTile,
  MediaTimeline,
  Trip,
} from '@dg/shared/client';
import { api, type RequestOptions } from './client';
import { keys } from './queries';

export const mediaKeys = {
  /** Everything in Media starts with 'media', so one invalidation refreshes all of it. */
  all: ['media'] as const,
  /** A trip's timeline; no trip means the current one. */
  timeline: (tripId?: string) => ['media', 'timeline', tripId ?? ''] as const,
  best: (tripId: string) => ['media', 'best', tripId] as const,
  trash: (tripId: string) => ['media', 'trash', tripId] as const,
  item: (id: string, trash = false) => ['media', 'item', id, trash ? 'trash' : ''] as const,
  badge: ['media', 'badge'] as const,
  /** Media alerts (comments, tags, take-downs): with the other notifications, so they refresh with them. */
  alerts: ['notifications', 'media'] as const,
};

const enc = encodeURIComponent;
const tripQuery = (tripId?: string) => (tripId ? `?trip=${enc(tripId)}` : '');

// ---- Reads ----

export function useMediaTimeline(
  tripId?: string,
  opts: { enabled?: boolean; keepPrevious?: boolean } = {},
) {
  return useQuery({
    queryKey: mediaKeys.timeline(tripId),
    enabled: opts.enabled ?? true,
    placeholderData: opts.keepPrevious ? keepPreviousData : undefined,
    queryFn: () => api.get<MediaTimeline>(`/api/media${tripQuery(tripId)}`),
  });
}

export function useBestOf(tripId: string | undefined) {
  return useQuery({
    queryKey: mediaKeys.best(tripId ?? ''),
    enabled: !!tripId,
    queryFn: () =>
      api.get<{ items: MediaTile[] }>(`/api/media/best${tripQuery(tripId)}`).then((r) => r.items),
  });
}

export function useMediaTrash(tripId: string | undefined) {
  return useQuery({
    queryKey: mediaKeys.trash(tripId ?? ''),
    enabled: !!tripId,
    queryFn: () =>
      api.get<{ items: MediaTile[] }>(`/api/media/trash${tripQuery(tripId)}`).then((r) => r.items),
  });
}

/** One item for the viewer (`trash`: one in the trash, for the uploader or an admin). */
export function fetchMediaItem(id: string, trash = false): Promise<MediaItem> {
  return api.get<MediaItem>(`/api/media/items/${enc(id)}${trash ? '?trash=1' : ''}`);
}

export function useMediaItem(id: string, opts: { trash?: boolean; enabled?: boolean } = {}) {
  return useQuery({
    queryKey: mediaKeys.item(id, opts.trash),
    enabled: opts.enabled ?? true,
    queryFn: () => fetchMediaItem(id, opts.trash),
  });
}

/** The Media tab's badge: ready items others added since the viewer last opened Media. */
export function useMediaBadge(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: mediaKeys.badge,
    enabled: opts.enabled ?? true,
    queryFn: () => api.get<MediaBadge>('/api/media/badge'),
  });
}

/** Media alerts, newest first: shown on Media for people who may not have push. */
export function useMediaAlerts(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: mediaKeys.alerts,
    enabled: opts.enabled ?? true,
    queryFn: () =>
      api
        .get<{ notifications: AppNotification[] }>('/api/notifications?kind=media')
        .then((r) => r.notifications),
  });
}

// ---- Cache upkeep ----

/** Someone changed a trip's Media (live 'media-changed'): refetch what shows it. */
export function mediaChanged(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: mediaKeys.all });
  void client.invalidateQueries({ queryKey: keys.home });
  // Alerts can be about what changed (a take-down dealt with, say).
  void client.invalidateQueries({ queryKey: mediaKeys.alerts });
}

/** Items were erased for good: forget them and refresh the lists and Home. */
export function itemsErased(client: QueryClient, ids: string[]): void {
  for (const id of ids) client.removeQueries({ queryKey: ['media', 'item', id] });
  void client.invalidateQueries({ queryKey: mediaKeys.all });
  void client.invalidateQueries({ queryKey: keys.home });
}

/**
 * The viewer changed an item: store the answer, refresh the lists and Home. The item is cached
 * apart in Media and in the trash; the other copy (now gone there, or back) is refetched.
 */
export function itemChanged(client: QueryClient, item: MediaItem): MediaItem {
  const key = mediaKeys.item(item.id, item.deletedAt !== null);
  client.setQueryData(key, item);
  void client.invalidateQueries({
    queryKey: mediaKeys.all,
    predicate: (q) =>
      !(q.queryKey[1] === 'item' && q.queryKey[2] === item.id && q.queryKey[3] === key[3]),
  });
  void client.invalidateQueries({ queryKey: keys.home });
  return item;
}

// ---- Changes (each answers the item) ----

const itemPath = (id: string) => `/api/media/items/${enc(id)}`;

export const mediaApi = {
  /** Opening Media clears the badge (call once per opening, not on every refetch). */
  seen: () => api.post<MediaBadge>('/api/media/seen'),
  check: (tripId: string, hashes: string[], opts?: RequestOptions) =>
    api.post<MediaCheckResult>('/api/media/check', { tripId, hashes }, opts),
  create: (
    body: {
      tripId: string;
      uploadId: string;
      caption?: string;
      tags?: string[];
      hashtags?: string[];
      lastModified?: number;
      sha256?: string;
    },
    opts?: RequestOptions,
  ) => api.post<MediaItem>('/api/media', body, opts),
  edit: (id: string, body: { caption?: string; hashtags?: string[] }) =>
    api.patch<MediaItem>(itemPath(id), body),
  tag: (id: string, userId: string, on: boolean) =>
    api.put<MediaItem>(`${itemPath(id)}/tags`, { userId, on }),
  favorite: (id: string, on: boolean) => api.put<MediaItem>(`${itemPath(id)}/favorite`, { on }),
  react: (id: string, emoji: string, on: boolean) =>
    api.put<MediaItem>(`${itemPath(id)}/reactions`, { emoji, on }),
  comment: (id: string, body: string) => api.post<MediaItem>(`${itemPath(id)}/comments`, { body }),
  deleteComment: (commentId: string) => api.del<MediaItem>(`/api/media/comments/${enc(commentId)}`),
  restoreComment: (commentId: string) =>
    api.post<MediaItem>(`/api/media/comments/${enc(commentId)}/restore`),
  hide: (id: string, hidden: boolean) => api.put<MediaItem>(`${itemPath(id)}/hidden`, { hidden }),
  /** To the trash (409 while it's in use, e.g. the trip's cover). */
  remove: (id: string) => api.del<MediaItem>(itemPath(id)),
  restore: (id: string) => api.post<MediaItem>(`${itemPath(id)}/restore`),
  /** Admins: erase one in the trash now, for good. */
  erase: (id: string) => api.post<{ erased: string[] }>(`${itemPath(id)}/erase`),
  /** Admins: erase everything in a trip's trash now, for good. */
  eraseTrash: (tripId: string) =>
    api.post<{ erased: string[] }>(`/api/media/trash/erase?trip=${enc(tripId)}`),
  requestTakedown: (id: string, reason: string) =>
    api.post<MediaItem>(`${itemPath(id)}/takedown`, { reason }),
  keepAfterTakedown: (takedownId: string) =>
    api.post<MediaItem>(`/api/media/takedowns/${enc(takedownId)}/resolve`, { outcome: 'kept' }),
  share: (id: string, clientId: string, text = '') =>
    api.post<ChatMessage>(`${itemPath(id)}/share`, { clientId, text }),
  /** The author adds a sent message's photos and videos to Media. */
  addChatToMedia: (messageId: string) =>
    api.post<ChatMessage>(`/api/chat/messages/${enc(messageId)}/add-to-media`),
  setCover: (tripId: string, mediaId: string) =>
    api
      .put<{ trip: Trip }>(`/api/trips/${enc(tripId)}/cover-media`, { mediaId })
      .then((r) => r.trip),
};

// ---- Links the browser opens itself ----

export const mediaUrls = {
  original: (id: string) => `${itemPath(id)}/original`,
  /** A zip of the whole trip, or of the picked items. */
  zip: (tripId: string, ids: string[] = []) =>
    `/api/media/zip?trip=${enc(tripId)}${ids.length ? `&ids=${ids.map(enc).join(',')}` : ''}`,
};
