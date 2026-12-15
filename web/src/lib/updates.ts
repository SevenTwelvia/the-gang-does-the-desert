import { useSyncExternalStore } from 'react';
import { Workbox } from 'workbox-window';

/**
 * The service worker keeps the app shell for fast and offline starts. A new version waits until
 * the person taps "Reload", so nobody loses what they were typing.
 */
type Listener = () => void;
let applyUpdate: (() => void) | null = null;
let checkUpdate: (() => void) | null = null;
const listeners = new Set<Listener>();

function emit(): void {
  for (const l of listeners) l();
}

function setApplyUpdate(fn: (() => void) | null): void {
  if (applyUpdate === fn) return;
  applyUpdate = fn;
  emit();
}

const RELOAD_FALLBACK_MS = 1500;

/**
 * Wires up service-worker update detection and reloading against `navigator.serviceWorker`.
 * Exported separately so unit tests can exercise mobile PWA edge cases directly.
 */
export function attachServiceWorkerUpdates(opts: {
  sw: ServiceWorkerContainer;
  register: () => Promise<ServiceWorkerRegistration | undefined>;
  update: () => Promise<void>;
  onWaiting: (cb: () => void) => void;
  reload: () => void;
  fallbackMs?: number;
}): { sync: () => Promise<void>; cleanup: () => void } {
  let hadController = Boolean(opts.sw.controller);
  let userRequestedReload = false;
  let reloading = false;
  let fallbackTimer: number | null = null;
  let currentReg: ServiceWorkerRegistration | undefined;

  const doReload = () => {
    if (reloading) return;
    reloading = true;
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    setApplyUpdate(null);
    opts.reload();
  };

  const apply = () => {
    if (reloading) return;
    userRequestedReload = true;
    const trigger = (reg: ServiceWorkerRegistration | undefined) => {
      const waiting = reg?.waiting;
      if (!waiting || waiting.state === 'redundant') {
        // The waiting worker already activated (or disappeared) — reload into the latest shell.
        doReload();
        return;
      }
      if (fallbackTimer === null) {
        fallbackTimer = window.setTimeout(doReload, opts.fallbackMs ?? RELOAD_FALLBACK_MS);
      }
      waiting.postMessage({ type: 'SKIP_WAITING' });
    };
    void opts.sw
      .getRegistration('/')
      .then((reg) => trigger(reg ?? currentReg))
      .catch(() => trigger(currentReg));
  };

  const sync = async () => {
    try {
      const reg = (await opts.sw.getRegistration('/')) ?? currentReg;
      currentReg = reg;
      const waiting = reg?.waiting;
      if (waiting && waiting.state !== 'redundant') {
        setApplyUpdate(apply);
      } else {
        setApplyUpdate(null);
      }
    } catch {
      // Keep current state if the registration lookup fails while offline/backgrounded.
    }
  };

  const onControllerChange = () => {
    if (userRequestedReload) {
      doReload();
      return;
    }
    if (!hadController) {
      hadController = true;
      return;
    }
    // Another tab or the browser activated a newer service worker: clear any stale banner.
    void sync();
  };

  opts.sw.addEventListener('controllerchange', onControllerChange);
  opts.onWaiting(() => {
    void sync();
  });

  void opts
    .register()
    .then((reg) => {
      currentReg = reg;
      return sync();
    })
    .catch(() => undefined);

  // Look for a new version now and then, and whenever the app comes back to the front.
  const check = () => {
    void opts
      .update()
      .catch(() => undefined)
      .then(() => sync());
  };
  checkUpdate = check;
  const interval = window.setInterval(check, 60 * 60 * 1000);
  const onVisibility = () => {
    if (document.visibilityState === 'visible') check();
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    sync,
    cleanup: () => {
      window.clearInterval(interval);
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      opts.sw.removeEventListener('controllerchange', onControllerChange);
      if (checkUpdate === check) checkUpdate = null;
      setApplyUpdate(null);
    },
  };
}

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const wb = new Workbox('/sw.js', { scope: '/' });
  attachServiceWorkerUpdates({
    sw: navigator.serviceWorker,
    register: () => wb.register(),
    update: () => wb.update(),
    onWaiting: (cb) => wb.addEventListener('waiting', cb),
    reload: () => window.location.reload(),
  });
}

/** Asks the browser to check for a waiting service worker right away (e.g. after a render error). */
export function checkForUpdate(): void {
  checkUpdate?.();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Returns a function that reloads into the new version, or null when there's none. */
export function useUpdateReady(): (() => void) | null {
  return useSyncExternalStore(subscribe, () => applyUpdate);
}

/** Test helper to read current update callback outside React. */
export function getUpdateReadyForTest(): (() => void) | null {
  return applyUpdate;
}
