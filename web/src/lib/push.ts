import type { PushStatus } from '@dg/shared/client';
import { api } from '../api/client';
import { pushNeedsInstall, pushSupported } from './platform';

/** Where notifications stand on this device. */
export type PushState =
  | 'unsupported' // the browser can't do Web Push
  | 'needs-install' // iPhone in Safari: only the Home Screen app can
  | 'blocked' // the person (or the browser) said no
  | 'off'
  | 'on';

export function permission(): NotificationPermission | 'unsupported' {
  return pushSupported() ? Notification.permission : 'unsupported';
}

export function pushState(status: PushStatus | undefined): PushState {
  if (pushNeedsInstall()) return 'needs-install';
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return status?.subscribed && Notification.permission === 'granted' ? 'on' : 'off';
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function sameKey(sub: PushSubscription, publicKey: string): boolean {
  const current = sub.options.applicationServerKey;
  if (!current) return false;
  const a = new Uint8Array(current);
  const b = keyBytes(publicKey);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) throw new Error('The app is still setting up on this device. Reload and try again.');
  return navigator.serviceWorker.ready;
}

async function browserSubscription(publicKey: string): Promise<PushSubscription> {
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  // A subscription made for a different server key (e.g. after a restore) can't be used.
  if (sub && !sameKey(sub, publicKey)) {
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }
  return (
    sub ??
    reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) })
  );
}

/**
 * Asks for permission. Call it straight from a tap, before anything else: phones only show the
 * prompt in answer to one.
 */
export function askPermission(): Promise<NotificationPermission> {
  if (pushNeedsInstall()) {
    return Promise.reject(
      new Error('On iPhone, notifications need the Home Screen app. Add it first.'),
    );
  }
  if (!pushSupported()) return Promise.reject(new Error('This browser can’t show notifications.'));
  return Notification.requestPermission();
}

/** Turns notifications on for this device, once askPermission() has an answer. */
export async function turnOnPush(
  publicKey: string,
  asked: Promise<NotificationPermission>,
): Promise<PushStatus> {
  const answer = await asked;
  if (answer !== 'granted') {
    throw new Error(
      answer === 'denied'
        ? 'Notifications are blocked for this app. Allow them in your phone or browser settings, then try again.'
        : 'Notifications stay off for now. Tap again when you’re ready.',
    );
  }
  const sub = await browserSubscription(publicKey);
  return api.post<PushStatus>('/api/push/subscriptions', sub.toJSON());
}

/** Turns notifications off for this device only. */
export async function turnOffPush(): Promise<PushStatus> {
  if (pushSupported()) {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    await sub?.unsubscribe().catch(() => undefined);
  }
  return api.del<PushStatus>('/api/push/subscriptions');
}

/** Before signing out, so the next person on this browser starts with notifications off. */
export async function forgetPushOnThisDevice(): Promise<void> {
  if (!pushSupported()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  await sub?.unsubscribe().catch(() => undefined);
}

/**
 * Keeps the server in step with this browser after a sign-in: re-sends a subscription the
 * server dropped (a new sign-in on this device) and replaces one made for an old key.
 */
export async function syncPush(status: PushStatus): Promise<PushStatus | null> {
  if (!pushSupported() || Notification.permission !== 'granted') return null;
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return null;
  const existing = await reg.pushManager.getSubscription();
  if (!existing) {
    return status.subscribed ? api.del<PushStatus>('/api/push/subscriptions') : null;
  }
  if (status.subscribed && sameKey(existing, status.publicKey)) return null;
  const sub = await browserSubscription(status.publicKey);
  return api.post<PushStatus>('/api/push/subscriptions', sub.toJSON());
}
