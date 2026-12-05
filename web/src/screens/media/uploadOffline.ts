// With no signal the Upload screen can't load its trip's Media, but files can still be queued
// (they go once signal is back): it stands in what Home last knew about the current trip.

import type { HomeData, MediaTimeline } from '@dg/shared/client';

/**
 * Enough of a timeline for the Upload screen from Home's data (the copy in memory, or the one
 * saved for the drive): the current trip only, nobody else to tag, no suggestions. Null when
 * Home doesn't know the trip asked for.
 */
export function offlineTimeline(
  home: HomeData | null | undefined,
  tripId: string | undefined,
): MediaTimeline | null {
  const trip = home?.current;
  if (!trip || !home?.media || home.media.tripId !== trip.id) return null;
  if (tripId && tripId !== trip.id) return null;
  return {
    trip: {
      id: trip.id,
      name: trip.name,
      startDate: trip.startDate,
      endDate: trip.endDate,
      timeZone: trip.timeZone,
    },
    trips: [],
    items: [],
    bestOf: { count: 0, preview: [] },
    hashtags: [],
    uploaders: [],
    tagged: [],
    taggable: [],
    canUpload: true,
    totals: { photos: 0, videos: 0, originalBytes: 0 },
    trashCount: 0,
  };
}
