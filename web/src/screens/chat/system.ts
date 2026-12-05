// Automatic posts (requirements §8): the sentence each one shows, built from its SystemPost data
// so names are today's nicknames and the viewer reads "your" for their own payment, and the
// screen each one opens. The wording follows the brief (design/briefs/CHAT-BUILD.md), which
// the server's plain-text `body` (used for search) follows too. Tested in chatSystem.test.ts.

import { dayLabel, formatMoney, shortRange, type SystemPost } from '@dg/shared/client';
import { plural } from '../../lib/format';

const money = (cents: number) => formatMoney(cents, { short: true });
const possessive = (name: string) => (name.endsWith('s') ? `${name}’` : `${name}’s`);

/** "Smokey's" or "your", for whoever's payment or nickname it is. */
function whose(person: { id: string; nickname: string }, viewerId: string | null): string {
  return person.id === viewerId ? 'your' : possessive(person.nickname);
}

function fieldsText(fields: ReadonlyArray<'name' | 'dates' | 'offRamp'>): string {
  const words = fields.map((f) => (f === 'offRamp' ? 'off-ramp' : f));
  if (words.length <= 1) return words[0] ?? 'details';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** The sentence an automatic post shows. */
export function systemText(post: SystemPost, viewerId: string | null): string {
  switch (post.type) {
    case 'nickname': {
      const { person, by } = post;
      if (!by || by.id === person.id)
        return `${post.oldNickname ?? person.nickname} changed their nickname to ${post.newNickname}`;
      const old = post.oldNickname ?? person.nickname;
      const target = person.id === viewerId ? 'your' : possessive(old);
      return `${by.nickname} changed ${target} nickname to ${post.newNickname}`;
    }
    case 'pool_created': {
      if (post.bought)
        return `${post.by.nickname} added ${post.poolName} (already bought, ${money(post.goalCents)})`;
      const how =
        post.mode === 'even' && post.eachCents
          ? `${money(post.eachCents)} each`
          : post.mode === 'even'
            ? `${money(post.goalCents)} split evenly`
            : post.mode === 'optin'
              ? `${money(post.goalCents)} split among who opts in`
              : `${money(post.goalCents)} goal`;
      const payBy = post.payBy ? ` · pay by ${dayLabel(post.payBy)}` : '';
      return `${post.by.nickname} started ${post.poolName} · ${how}${payBy}`;
    }
    case 'pool_bought':
      return `${post.by.nickname} bought ${post.poolName} for ${money(post.finalCents)}`;
    case 'collector_changed':
      return `${post.by.nickname} handed collecting for ${post.poolName} to ${
        post.collector.id === viewerId ? 'you' : post.collector.nickname
      }`;
    case 'payment_confirmed': {
      const what = post.kind === 'refund' ? 'refund' : 'payment';
      const forWhom = post.forPerson
        ? ` for ${post.forPerson.id === viewerId ? 'you' : post.forPerson.nickname}`
        : '';
      const by = post.recipient.id === viewerId ? 'You' : post.recipient.nickname;
      return `${by} confirmed ${whose(post.payer, viewerId)} ${money(post.cents)} ${what}${forWhom}`;
    }
    case 'countdown': {
      const days = post.daysToGo === 1 ? '1 day to go' : `${post.daysToGo} days to go`;
      return post.forecastCoversTrip
        ? `${days}. The forecast now covers all ${plural(post.tripDays, 'day')}`
        : days;
    }
    case 'trip_created':
      return `${post.startDate.slice(0, 4)} · ${post.tripName} is on: ${shortRange(post.startDate, post.endDate)}. RSVP on Home`;
    case 'trip_changed':
      return post.by
        ? `${post.by.nickname} changed the ${fieldsText(post.fields)} for ${post.tripName}`
        : `The ${fieldsText(post.fields)} for ${post.tripName} changed`;
    case 'trip_starts_soon':
      return `${post.tripName} starts ${dayLabel(post.startDate)}`;
    default:
      return '';
  }
}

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
    default:
      return '/';
  }
}
