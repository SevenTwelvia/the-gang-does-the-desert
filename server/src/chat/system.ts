import { systemText, type PersonLite, type SystemPost } from '@dg/shared';

/**
 * Automatic posts as they're stored (messages.data.system): the same as `SystemPost`, with people
 * as ids, so a later nickname change shows everywhere. Resolved to people when loaded.
 */
export type StoredSystemPost =
  | {
      type: 'nickname';
      personId: string;
      byId: string | null;
      oldNickname: string | null;
      newNickname: string;
    }
  | {
      type: 'pool_created';
      tripId: string;
      poolId: string;
      poolName: string;
      byId: string;
      collectorId: string;
      mode: 'pledge' | 'even' | 'optin';
      bought?: boolean;
      goalCents: number;
      eachCents?: number | null;
      payBy: string | null;
    }
  | {
      type: 'pool_bought';
      tripId: string;
      poolId: string;
      poolName: string;
      byId: string;
      finalCents: number;
    }
  | {
      type: 'collector_changed';
      tripId: string;
      poolId: string;
      poolName: string;
      byId: string;
      collectorId: string;
    }
  | {
      type: 'payment_confirmed';
      tripId: string;
      recipientId: string;
      payerId: string;
      forPersonId: string | null;
      kind: 'pay' | 'refund';
      cents: number;
    }
  | Extract<SystemPost, { type: 'countdown' | 'trip_created' | 'trip_starts_soon' }>
  | Extract<
      SystemPost,
      { type: 'prizes_open' | 'prizes_closing' | 'prizes_closed' | 'prizes_done' }
    >
  | { type: 'prizes_ceremony'; tripId: string; year: number; hostId: string }
  | {
      type: 'trip_changed';
      tripId: string;
      tripName: string;
      fields: Array<'name' | 'dates' | 'offRamp'>;
      byId: string | null;
    };

/** Someone who's gone from the database (never expected; keeps old posts readable). */
const UNKNOWN: PersonLite = {
  id: '',
  nickname: 'Someone',
  firstName: '',
  lastName: '',
  color: '#8a8a8a',
  avatarUrl: null,
  kind: 'member',
};

/** A stored post with its people filled in, as the app gets it. */
export function resolveSystemPost(
  p: StoredSystemPost,
  person: (id: string) => PersonLite | undefined,
): SystemPost {
  const who = (id: string) => person(id) ?? { ...UNKNOWN, id };
  switch (p.type) {
    case 'nickname': {
      const { personId, byId, ...rest } = p;
      return { ...rest, person: who(personId), by: byId ? who(byId) : null };
    }
    case 'pool_created': {
      const { byId, collectorId, ...rest } = p;
      return { ...rest, by: who(byId), collector: who(collectorId) };
    }
    case 'pool_bought': {
      const { byId, ...rest } = p;
      return { ...rest, by: who(byId) };
    }
    case 'collector_changed': {
      const { byId, collectorId, ...rest } = p;
      return { ...rest, by: who(byId), collector: who(collectorId) };
    }
    case 'payment_confirmed': {
      const { recipientId, payerId, forPersonId, ...rest } = p;
      return {
        ...rest,
        recipient: who(recipientId),
        payer: who(payerId),
        forPerson: forPersonId ? who(forPersonId) : null,
      };
    }
    case 'trip_changed': {
      const { byId, ...rest } = p;
      return { ...rest, by: byId ? who(byId) : null };
    }
    case 'prizes_ceremony': {
      const { hostId, ...rest } = p;
      return { ...rest, host: who(hostId) };
    }
    default:
      return p;
  }
}

/**
 * An automatic post as one plain sentence (requirements §8): the same words the chat shows
 * (shared with the web app), so search finds a post by what it says. With `viewerId`, the
 * viewer reads "your" for their own payment; without it (the stored body for search) the
 * sentence names everyone.
 */
export function systemPostText(post: SystemPost, viewerId: string | null = null): string {
  return systemText(post, viewerId);
}
