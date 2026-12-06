// Automatic posts (requirements §8): the sentence each one shows, built from its SystemPost data
// so names are today's nicknames and the viewer reads "your" for their own payment, and the
// screen each one opens. Tested in chatSystem.test.ts.

// The sentences live in @dg/shared (systemText.ts) so the server's stored body, which search
// and pushes use, says exactly what the chat shows.
export { possessive, systemText } from '@dg/shared/client';
import type { SystemPost } from '@dg/shared/client';

/**
 * Where an automatic post goes when tapped: the pool, Money, the person, or the trip (Home for
 * the current trip, its own page for others).
 */
export function systemLink(post: SystemPost, currentTripId: string | null): string {
  const trip = (id: string) => (id === currentTripId ? '/' : `/trips/${encodeURIComponent(id)}`);
  const withTrip = (path: string, tripId: string) =>
    tripId === currentTripId ? path : `${path}?trip=${encodeURIComponent(tripId)}`;
  switch (post.type) {
    case 'nickname':
      return `/people/${encodeURIComponent(post.person.id)}`;
    case 'pool_created':
    case 'pool_bought':
    case 'collector_changed':
      return `/money/pools/${encodeURIComponent(post.poolId)}?trip=${encodeURIComponent(post.tripId)}`;
    case 'payment_confirmed':
      return withTrip('/money', post.tripId);
    case 'countdown':
    case 'trip_created':
    case 'trip_changed':
    case 'trip_starts_soon':
      return trip(post.tripId);
    case 'prizes_open':
    case 'prizes_closing':
    case 'prizes_closed':
    case 'prizes_ceremony':
    case 'prizes_done':
      return `/prizes?trip=${encodeURIComponent(post.tripId)}`;
    default:
      return '/';
  }
}
