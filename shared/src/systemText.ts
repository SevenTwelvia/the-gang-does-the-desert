// Automatic posts (requirements §8): the one sentence each shows, built from its SystemPost data
// so names are today's nicknames and the viewer reads "your" for their own payment. Shared so
// the chat (web) and the server's plain-text `body` (search, pushes) say exactly the same thing:
// search matches the words the result shows. The wording follows design/briefs/CHAT-BUILD.md.

import type { SystemPost } from './chat';
import { dayLabel, shortRange } from './dates';
import { formatMoney } from './money';

const money = (cents: number) => formatMoney(cents, { short: true });
/** "Smokey’s", "Jess’": a name's possessive, as every automatic post spells it. */
export const possessive = (name: string) => (name.endsWith('s') ? `${name}’` : `${name}’s`);
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** "Smokey's" or "your", for whoever's payment or nickname it is. */
function whose(person: { id: string; nickname: string }, viewerId: string | null): string {
  return person.id === viewerId ? 'your' : possessive(person.nickname);
}

function fieldsText(fields: ReadonlyArray<'name' | 'dates' | 'offRamp'>): string {
  const words = fields.map((f) => (f === 'offRamp' ? 'off-ramp' : f));
  if (words.length <= 1) return words[0] ?? 'details';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * The sentence an automatic post shows. With `viewerId`, the viewer reads "your"/"you" for
 * themselves; with null (the stored body for search) it names everyone.
 */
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
              : 'pledge any amount';
      const payBy = post.payBy ? ` · pay by ${dayLabel(post.payBy)}` : '';
      return `${post.by.nickname} started ${post.poolName} · ${how}${payBy}`;
    }
    case 'pool_bought':
      return `${post.by.nickname} bought ${post.poolName} for ${money(post.finalCents)}`;
    case 'collector_changed':
      // A manager who took over collecting themselves.
      if (post.by.id === post.collector.id)
        return `${post.collector.id === viewerId ? 'You’re' : `${post.collector.nickname} is`} collecting for ${post.poolName} now`;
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
        ? `${days}. The forecast now covers all ${count(post.tripDays, 'day')}`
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
    case 'prizes_open':
      return `The Desert Olympics ${post.year} are open: vote in ${post.categories} ${post.categories === 1 ? 'category' : 'categories'} by ${post.closesLabel}`;
    case 'prizes_closing':
      return `Voting for the Desert Olympics closes ${post.closesLabel} — ${post.voted} of ${post.going} have voted`;
    case 'prizes_closed':
      return `Voting for the Desert Olympics ${post.year} is closed. Results at the ceremony`;
    case 'prizes_ceremony':
      return `The ${post.year} ceremony is starting. ${post.host.id === viewerId ? 'You’re' : `${post.host.nickname} is`} hosting: follow along in Prizes`;
    case 'prizes_done':
      return `The ${post.year} winners are in: ${count(post.awards, 'award')} in the Hall of Fame`;
    default:
      return '';
  }
}
