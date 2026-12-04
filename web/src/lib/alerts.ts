import { dayLabel, type AppNotification } from '@dg/shared/client';
import { formatDateTime } from './format';

const ACCOUNT_TYPES: ReadonlySet<AppNotification['type']> = new Set([
  'new_device',
  'recovery_used',
  'account_change',
]);

/** Alerts about someone's account (shown on Home until read, and in Settings). */
export function isAccountAlert(n: AppNotification): boolean {
  return ACCOUNT_TYPES.has(n.type);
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
    default:
      return {
        title: 'Recovery code made for your account',
        body: `${str(n.data.by, 'An admin')} made a one-time recovery code for your account. Not expecting it? Tell an admin.`,
      };
  }
}
