import { useSyncExternalStore } from 'react';
import { Workbox } from 'workbox-window';

/**
 * The service worker keeps the app shell for fast and offline starts. A new version waits until
 * the person taps "Reload", so nobody loses what they were typing.
 */
type Listener = () => void;
let applyUpdate: (() => void) | null = null;
const listeners = new Set<Listener>();

function emit(): void {
  for (const l of listeners) l();
}

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const wb = new Workbox('/sw.js', { scope: '/' });
  wb.addEventListener('waiting', () => {
    applyUpdate = () => {
      wb.addEventListener('controlling', () => window.location.reload());
      wb.messageSkipWaiting();
    };
    emit();
  });
  void wb.register().catch(() => undefined);
  // Look for a new version now and then, and whenever the app comes back to the front.
  const check = () => void wb.update().catch(() => undefined);
  window.setInterval(check, 60 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Returns a function that reloads into the new version, or null when there's none. */
export function useUpdateReady(): (() => void) | null {
  return useSyncExternalStore(subscribe, () => applyUpdate);
}
