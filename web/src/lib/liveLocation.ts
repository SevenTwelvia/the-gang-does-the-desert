// Live location (requirements §8): while this person shares, the app sends the phone's position
// at most every 20 seconds, on any screen, for as long as it's open. Which shares are theirs
// comes from the Chat badge (/api/chat/badge lists live shares); one that has ended answers 409
// and stops. Mounted once, in App's signed-in effects.

import { useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ChatMessage } from '@dg/shared/client';
import { chatKeys, putMessage, useChatBadge } from '../api/chat';
import { api, isApiError } from '../api/client';

/** At most one position every 20 seconds (the server refuses more). */
export const LOCATION_EVERY_MS = 20_000;

export interface Position {
  lat: number;
  lon: number;
  accuracyM: number | null;
}

export function positionOf(p: GeolocationPosition): Position {
  return {
    lat: p.coords.latitude,
    lon: p.coords.longitude,
    accuracyM: Number.isFinite(p.coords.accuracy)
      ? Math.min(100_000, Math.round(p.coords.accuracy))
      : null,
  };
}

/** The phone's position, asked inside the tap (the permission prompt needs it). */
export function currentPosition(): Promise<Position> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error('This browser can’t share a location.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve(positionOf(p)),
      (err) =>
        reject(
          new Error(
            err.code === err.PERMISSION_DENIED
              ? 'No location permission. Allow location for this app in your browser or phone settings, then try again.'
              : 'Your location isn’t available right now. Try again in a moment.',
          ),
        ),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 },
    );
  });
}

/** Keeps this person's live shares up to date while the app is open. */
export function useLiveLocationSharing(meId: string): void {
  const client = useQueryClient();
  const badge = useChatBadge();
  const mine = useMemo(
    () =>
      (badge.data?.live ?? [])
        .filter((l) => l.person.id === meId)
        .map((l) => l.messageId)
        .sort()
        .join(' '),
    [badge.data, meId],
  );

  useEffect(() => {
    if (!mine || !('geolocation' in navigator)) return;
    const ids = new Set(mine.split(' '));
    // The share's own position (or the last update) is fresh: the next one in 20 s.
    const sentAt = new Map([...ids].map((id) => [id, Date.now()] as const));
    let latest: Position | null = null;
    let stopped = false;

    const send = () => {
      if (!latest || stopped || document.visibilityState === 'hidden') return;
      const now = Date.now();
      for (const id of ids) {
        if (now - (sentAt.get(id) ?? 0) < LOCATION_EVERY_MS) continue;
        sentAt.set(id, now);
        api
          .put<ChatMessage>(`/api/chat/locations/${encodeURIComponent(id)}`, latest)
          .then((m) => putMessage(client, m))
          .catch((err) => {
            // Ended (or no longer ours): stop sending for it.
            if (isApiError(err) && [403, 404, 409].includes(err.status)) {
              ids.delete(id);
              void client.invalidateQueries({ queryKey: chatKeys.badge });
            }
          });
      }
    };

    const watch = navigator.geolocation.watchPosition(
      (p) => {
        latest = positionOf(p);
        send();
      },
      () => undefined,
      { enableHighAccuracy: true, maximumAge: 10_000 },
    );
    // A phone that stays put sends no new positions; still say it's alive every 20 s.
    const timer = window.setInterval(send, LOCATION_EVERY_MS);
    return () => {
      stopped = true;
      navigator.geolocation.clearWatch(watch);
      window.clearInterval(timer);
    };
  }, [mine, client]);
}
