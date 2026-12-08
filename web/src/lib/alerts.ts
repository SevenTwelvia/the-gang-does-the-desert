import {
  ACCOUNT_ALERT_TYPES,
  MEDIA_ALERT_TYPES,
  MONEY_ALERT_TYPES,
  PRIZE_ALERT_TYPES,
  dayLabel,
  type AppNotification,
} from '@dg/shared/client';
import { formatDateTime } from './format';

const ACCOUNT_TYPES: ReadonlySet<AppNotification['type']> = new Set(ACCOUNT_ALERT_TYPES);

/**
 * Alerts about someone's account (shown on Home until read, and in Settings). They come from
 * their own list (/api/notifications?kind=account), so other alerts can't push them out.
 */
export function isAccountAlert(n: AppNotification): boolean {
  return ACCOUNT_TYPES.has(n.type);
}

const MONEY_TYPES: ReadonlySet<AppNotification['type']> = new Set(MONEY_ALERT_TYPES);

/**
 * Money alerts (new pools, payments, reminders): Home shows the newest unread ones, unless Money
 * is muted, so people without push see them too. They come from their own list
 * (/api/notifications?kind=money), so other alerts can't push them out.
 */
export function isMoneyAlert(n: AppNotification): boolean {
  return MONEY_TYPES.has(n.type);
}

/**
 * What a money alert is about, so repeats show as one card: a payment (its "paid", "didn't
 * arrive" and weekly "can't confirm" alerts), a trip's weekly debt reminder, or one kind of
 * alert about one pool. Anything else stands alone.
 */
export function moneyAlertKey(n: Pick<AppNotification, 'id' | 'type' | 'data'>): string {
  const d = n.data;
  if (typeof d.paymentId === 'string') return `payment-${d.paymentId}`;
  if (n.type === 'money_debt' && typeof d.tripId === 'string') return `debt-${d.tripId}`;
  if (typeof d.poolId === 'string') return `${n.type}-${d.poolId}`;
  return n.id;
}

/**
 * Unread money alerts as Home shows them: the newest of each group (by `moneyAlertKey`), up to
 * `max`, each with every unread id in its group, so dismissing the card marks them all read.
 * The list comes newest first.
 */
export function moneyAlertCards(
  list: AppNotification[],
  max = 3,
): { n: AppNotification; ids: string[] }[] {
  const groups = new Map<string, { n: AppNotification; ids: string[] }>();
  for (const n of list) {
    if (n.readAt || !isMoneyAlert(n)) continue;
    const key = moneyAlertKey(n);
    const g = groups.get(key);
    if (g) g.ids.push(n.id);
    else groups.set(key, { n, ids: [n.id] });
  }
  return [...groups.values()].slice(0, max);
}

const MEDIA_TYPES: ReadonlySet<AppNotification['type']> = new Set(MEDIA_ALERT_TYPES);

/**
 * Media alerts (comments, tags, take-downs): the Media screen shows the newest unread ones,
 * unless Media is muted, so people without push see them too (/api/notifications?kind=media).
 */
export function isMediaAlert(n: AppNotification): boolean {
  return MEDIA_TYPES.has(n.type);
}

/**
 * Unread Media alerts as the Media screen shows them: one card per kind of alert about one item
 * (three comments on a photo are one card, with the newest), up to `max`, each with every
 * unread id in its group so dismissing it marks them all read. The list comes newest first.
 */
export function mediaAlertCards(
  list: AppNotification[],
  max = 3,
): { n: AppNotification; ids: string[] }[] {
  const groups = new Map<string, { n: AppNotification; ids: string[] }>();
  for (const n of list) {
    if (n.readAt || !isMediaAlert(n)) continue;
    const key = typeof n.data.mediaId === 'string' ? `${n.type}-${n.data.mediaId}` : n.id;
    const g = groups.get(key);
    if (g) g.ids.push(n.id);
    else groups.set(key, { n, ids: [n.id] });
  }
  return [...groups.values()].slice(0, max);
}

const PRIZE_TYPES: ReadonlySet<AppNotification['type']> = new Set(PRIZE_ALERT_TYPES);

/**
 * Prize alerts (voting open, nominated, a vote removed, the ceremony, results): the Prizes screen
 * shows the newest unread ones, unless Prizes is muted (/api/notifications?kind=prizes).
 */
export function isPrizeAlert(n: AppNotification): boolean {
  return PRIZE_TYPES.has(n.type);
}

/**
 * Unread prize alerts as Prizes shows them: one card per kind of alert about one nominee or
 * category (two nominations for the same thing are one card), up to `max`, each with every unread
 * id in its group so dismissing it marks them all read. The list comes newest first.
 */
export function prizeAlertCards(
  list: AppNotification[],
  max = 3,
): { n: AppNotification; ids: string[] }[] {
  const groups = new Map<string, { n: AppNotification; ids: string[] }>();
  for (const n of list) {
    if (n.readAt || !isPrizeAlert(n)) continue;
    const about = n.data.nomineeId ?? n.data.categoryId ?? n.data.tripId;
    const key = typeof about === 'string' ? `${n.type}-${about}` : n.id;
    const g = groups.get(key);
    if (g) g.ids.push(n.id);
    else groups.set(key, { n, ids: [n.id] });
  }
  return [...groups.values()].slice(0, max);
}

/**
 * Where an alert leads in the app: its address, if it's a path on this site ("/money?trip=…").
 * Anything else (another site, "//host", a backslash browsers would read as one) isn't followed.
 */
export function alertLink(n: Pick<AppNotification, 'data'>): string | null {
  const url = n.data.url;
  return typeof url === 'string' && /^\/(?![/\\])[^\\\s]*$/.test(url) ? url : null;
}

const str = (v: unknown, fallback: string) => (typeof v === 'string' && v ? v : fallback);

/** Alerts in words (the same ones arrive as notifications). */
export function alertText(n: AppNotification, now: number): { title: string; body: string } {
  const at = typeof n.data.at === 'number' ? formatDateTime(n.data.at, now) : '';
  const trip = str(n.data.name, 'The trip');
  const by = str(n.data.by, 'An organizer');
  const start = typeof n.data.startDate === 'string' ? dayLabel(n.data.startDate) : '';
  switch (n.type) {
    case 'new_device':
      return {
        title: 'New sign-in to your account',
        body: `${str(n.data.device, 'A new device')}${at ? `, ${at}` : ''}. Not you? Ask an admin for help.`,
      };
    case 'recovery_used':
      return {
        title: 'Recovery code used',
        body: `Your account was opened with a recovery code${at ? ` (${at})` : ''}. Other devices were signed out. If a phone was lost, remove its passkey: You & settings, then Passkeys.`,
      };
    case 'trip_created':
      return {
        title: `New trip: ${trip}`,
        body: `${by} created it${start ? `. It starts ${start}` : ''}. Are you going?`,
      };
    case 'trip_changed': {
      const what = Array.isArray(n.data.what) ? n.data.what.map(String).join(' and ') : 'details';
      return { title: `${trip}: details changed`, body: `${by} changed the ${what}.` };
    }
    case 'trip_organizer':
      return {
        title: `You’re organizing ${trip}`,
        body: `${by} made you an organizer. Edit the trip from Home.`,
      };
    case 'rsvp_nudge':
      return {
        title: `${trip}: are you going?`,
        body: `${start ? `It starts ${start}. ` : ''}Answer going or not going on Home.`,
      };
    case 'trip_reminder':
      return {
        title: `${trip} starts soon`,
        body: 'Check the forecast and grab directions before you lose signal on the drive.',
      };
    case 'weather_alert':
      return {
        title: `NWS ${str(n.data.event, 'weather alert')}`,
        body: str(n.data.headline, 'A weather warning for camp.'),
      };
    case 'pool_created':
    case 'money_paid':
    case 'money_confirmed':
    case 'money_disputed':
    case 'money_paid_for_you':
    case 'money_collector':
    case 'money_bought':
    case 'money_forgiven':
    case 'money_due':
    case 'money_last_call':
    case 'money_debt':
    case 'money_confirm_nudge':
      return moneyText(n);
    case 'media_digest':
    case 'media_comment':
    case 'media_tagged':
    case 'media_takedown':
    case 'media_takedown_done':
      // Sent with their words, like money alerts.
      return {
        title: str(n.data.title, 'Media'),
        body: str(n.data.body, 'Open Media for the details.'),
      };
    case 'prize_voting_open':
    case 'prize_nominated':
    case 'prize_vote_removed':
    case 'prize_ceremony':
    case 'prize_results':
    case 'prize_won':
      return {
        title: str(n.data.title, 'Prizes'),
        body: str(n.data.body, 'Open Prizes for the details.'),
      };
    default:
      return {
        title: 'Recovery code made for your account',
        body: `${str(n.data.by, 'An admin')} made a one-time recovery code for your account. Not expecting it? Tell an admin.`,
      };
  }
}

/**
 * Money alerts carry the words they were sent with (the server writes the same title and text as
 * the push), so they read the same in the app as on the lock screen.
 */
function moneyText(n: AppNotification): { title: string; body: string } {
  const pool = str(n.data.name, 'A pool');
  const fallback: Record<string, { title: string; body: string }> = {
    pool_created: { title: `New pool: ${pool}`, body: 'Open Money to see how to chip in.' },
    money_paid: { title: 'Someone says they paid you', body: 'Tap Received once it arrives.' },
    money_confirmed: { title: 'Your payment was confirmed', body: 'It counts as paid now.' },
    money_disputed: {
      title: 'A payment didn’t arrive',
      body: 'Check your payment app, then tell them it’s sent or cancel it.',
    },
    money_paid_for_you: {
      title: 'Someone paid for you',
      body: 'It counts once the collector taps Received.',
    },
    money_collector: { title: `You collect ${pool} now`, body: 'Payments for it come to you.' },
    money_bought: { title: `${pool} was bought`, body: 'Open it to see your share.' },
    money_forgiven: { title: 'Part of your share was forgiven', body: `${pool}.` },
    money_due: { title: `${pool} is due soon`, body: 'Open Money to pay.' },
    money_last_call: { title: `${pool} buys soon`, body: 'Chip in by then if you want in.' },
    money_debt: { title: 'You still owe money', body: 'Open Money to pay.' },
    money_confirm_nudge: {
      title: 'A payment is waiting for you to confirm',
      body: 'Check your payment app, then tap Received or Not received.',
    },
  };
  const f = fallback[n.type] ?? { title: 'Money', body: 'Open Money for the details.' };
  return { title: str(n.data.title, f.title), body: str(n.data.body, f.body) };
}
