import { dayLabel, formatMoney, shortRange, type PersonLite, type SystemPost } from '@dg/shared';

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
      bought: boolean;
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
    default:
      return p;
  }
}

const possessive = (name: string) => (name.endsWith('s') ? `${name}’` : `${name}’s`);
const money = (cents: number) => formatMoney(cents, { short: true });

function list(words: string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

const FIELD_WORDS: Record<'name' | 'dates' | 'offRamp', string> = {
  name: 'name',
  dates: 'dates',
  offRamp: 'off-ramp',
};

/**
 * An automatic post as one plain sentence (requirements §8), nickname first and never he/she.
 * With `viewerId`, the viewer reads "your" for their own payment ("Big Mike confirmed your
 * $38.31 payment"); without it (search, pushes) the sentence names everyone.
 */
export function systemPostText(post: SystemPost, viewerId: string | null = null): string {
  switch (post.type) {
    case 'nickname': {
      const old = post.oldNickname ?? post.person.firstName;
      if (!post.by) return `${possessive(old)} nickname is now ${post.newNickname}`;
      if (post.by.id === post.person.id)
        return `${old} changed their nickname to ${post.newNickname}`;
      return `${post.by.nickname} changed ${possessive(old)} nickname to ${post.newNickname}`;
    }
    case 'pool_created': {
      if (post.bought) {
        return `${post.by.nickname} added ${post.poolName} (already bought, ${money(post.goalCents)})`;
      }
      const amount =
        post.mode === 'even' && post.eachCents
          ? `${money(post.eachCents)} each`
          : post.mode === 'pledge'
            ? `${money(post.goalCents)} goal`
            : post.mode === 'even'
              ? `${money(post.goalCents)} split evenly`
              : `${money(post.goalCents)} split among who opts in`;
      const payBy = post.payBy ? ` · pay by ${dayLabel(post.payBy)}` : '';
      return `${post.by.nickname} started ${post.poolName} · ${amount}${payBy}`;
    }
    case 'pool_bought':
      return `${post.by.nickname} marked ${post.poolName} bought · ${money(post.finalCents)}`;
    case 'collector_changed':
      return post.by.id === post.collector.id
        ? `${post.collector.nickname} is collecting for ${post.poolName} now`
        : `${post.by.nickname} handed collecting for ${post.poolName} to ${post.collector.nickname}`;
    case 'payment_confirmed': {
      const payer =
        viewerId && post.payer.id === viewerId ? 'your' : possessive(post.payer.nickname);
      const what = post.kind === 'refund' ? 'refund' : 'payment';
      const forWhom = post.forPerson
        ? ` for ${viewerId && post.forPerson.id === viewerId ? 'you' : post.forPerson.nickname}`
        : '';
      return `${post.recipient.nickname} confirmed ${payer} ${money(post.cents)} ${what}${forWhom}`;
    }
    case 'countdown': {
      const days = post.daysToGo === 1 ? '1 day to go' : `${post.daysToGo} days to go`;
      if (!post.forecastCoversTrip) return `${post.tripName}: ${days}`;
      const covers =
        post.tripDays === 1
          ? 'The forecast now covers the whole trip'
          : `The forecast now covers all ${post.tripDays} days`;
      return `${days}. ${covers}`;
    }
    case 'trip_created':
      return `${post.tripName} is on: ${shortRange(post.startDate, post.endDate)}. RSVP on Home`;
    case 'trip_changed': {
      const what = list(post.fields.map((f) => FIELD_WORDS[f]));
      return post.by
        ? `${post.by.nickname} changed ${possessive(post.tripName)} ${what}`
        : `${possessive(post.tripName)} ${what} changed`;
    }
    case 'trip_starts_soon':
      return `${post.tripName} starts ${dayLabel(post.startDate)}. Check the forecast and grab directions before you lose signal`;
  }
}
