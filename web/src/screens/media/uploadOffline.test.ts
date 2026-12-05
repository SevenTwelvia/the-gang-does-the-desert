import { describe, expect, it } from 'vitest';
import type { HomeData } from '@dg/shared/client';
import { offlineTimeline } from './uploadOffline';

const trip = {
  id: 't1',
  name: 'Golden Hour',
  startDate: '2028-01-27',
  endDate: '2028-01-30',
  timeZone: 'America/Los_Angeles',
};
const home = {
  current: trip,
  media: { tripId: 't1', count: 3, bestOf: [] },
} as unknown as HomeData;

describe('the Upload screen with no signal', () => {
  it('stands in the current trip Home knows about', () => {
    const t = offlineTimeline(home, undefined)!;
    expect(t.trip).toEqual(trip);
    expect(t.canUpload).toBe(true);
    expect(t.trips).toEqual([]);
    expect(offlineTimeline(home, 't1')?.trip.id).toBe('t1');
  });

  it('knows nothing about other trips, or without Home', () => {
    expect(offlineTimeline(home, 't2')).toBeNull();
    expect(offlineTimeline(null, undefined)).toBeNull();
    expect(offlineTimeline({ ...home, media: null }, undefined)).toBeNull();
  });
});
